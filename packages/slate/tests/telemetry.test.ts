import { IPTransport } from '@transport/ip/ip-transport'
import { FujifilmWifiTransport } from '@transport/fujifilm-wifi/fujifilm-wifi-transport'
import { simulateFujifilmBody } from '@tests/fixtures/fujifilm-wifi-body'
import { connectFujifilmWifiCamera } from '@vendors/fujifilm/wifi-camera'
import { Camera } from '@camera/index'
import { protocolSession } from '@camera/protocol-session'
import { configureSlateTelemetry, slateTelemetry } from '@core/telemetry'
import { createApplicationDiagnostics } from '@contribute/application'
import { busyReply, type DiagnosticEntry, redactMessage, validateContribution } from '@contribute/schema'
import { runOperation } from '@runtime/operations'
import { afterEach, expect, test, vi } from 'vitest'
import type { PTPEvent, TransportInterface } from '@transport/interfaces/transport.interface'
import { Logger } from '@core/logger'
import { DeviceInfoCodec } from '@ptp/datasets/device-info-dataset'
import { ObjectInfoCodec } from '@ptp/datasets/object-info-dataset'
import { concatenate, encodedDeviceInfo, encodedObjectInfo, fakeTransport } from '@tests/fixtures/camera-fixtures'
import { answeringTransport, ptpContainer, type SentContainer } from '@tests/fixtures/ptp-wire'
import { GenericCamera } from '@vendors/generic/generic-camera'
import { NikonCamera } from '@vendors/nikon/nikon-camera'
import { CanonRemoteReleaseOn } from '@vendors/canon/definitions/canon-operation-definitions'
import { protocolEvidence, requestEvidence } from '@vendors/protocol-evidence'
import { createNikonRegistry, createPTPRegistry, createSonyRegistry } from '@vendors/registry'

afterEach(() => {
    configureSlateTelemetry(undefined)
    vi.unstubAllGlobals()
})

/** A configured diagnostics client at a fixed revision that keeps each local record in `saved`. */
async function telemetryClient(options: Partial<Parameters<typeof createApplicationDiagnostics>[0]> = {}) {
    vi.stubGlobal('__SLATE_TELEMETRY_REVISION__', 'abcdef0')
    vi.stubGlobal('__SLATE_TELEMETRY_DIRTY__', false)
    const saved: any[] = []
    const client = await createApplicationDiagnostics({
        endpoint: 'https://telemetry.example',
        store: { read: async () => null, write: async () => {} },
        localRecord: (camera, entry) => saved.push({ camera, entry }),
        ...options,
    })
    configureSlateTelemetry(client)
    return { client, saved }
}

test.each(['localhost.', 'camera.localhost', '::', '0.0.0.0', '127.0.0.1', '::1', '::ffff:127.0.0.1', '0:0:0:0:0:0:0:1'])('treats loopback %s as simulated across IP transports', address => {
    for (const Transport of [IPTransport, FujifilmWifiTransport]) {
        expect(new Transport({ address }).telemetryEvidence).toBe('synthetic')
        expect(new Transport({ address, telemetryEvidence: 'hardware' }).telemetryEvidence).toBe('hardware')
        expect(new Transport({ address: '192.168.0.1' }).telemetryEvidence).toBe('hardware')
    }
})

test('identifies Wi-Fi calls from the registration reply without an extra DeviceInfo request', async () => {
    const { client, saved } = await telemetryClient()
    configureSlateTelemetry({ ...client, surface: 'studio' })
    const body = await simulateFujifilmBody()
    try {
        const { camera } = await connectFujifilmWifiCamera({ address: '127.0.0.1', port: body.port })
        await camera.disconnect()
        const connected = saved.find(({ entry }) => entry.call?.operation === 'connect')
        expect(connected.camera).toMatchObject({ model: 'X100VI', manufacturer: 'FUJIFILM', firmware: 'unknown', transport: 'wifi', evidence: 'synthetic' })
        expect(connected.entry.call.surface).toBe('studio')
        expect(connected.camera.hardwareFingerprint).toBeUndefined()
        expect(body.commands.some(command => command.code === 0x1001)).toBe(false)
    } finally {
        client.close()
        await body.close()
    }
})

test('a partial Fujifilm reply counts just its payload and leaves a timed-out session available for Stop', async () => {
    const { client, saved } = await telemetryClient()
    const body = await simulateFujifilmBody({ partial: { code: 0x902b, bytes: 23 } })
    const source = new FujifilmWifiTransport({ address: '127.0.0.1', port: body.port, timeout: 250 })
    const { transport } = slateTelemetry(source)
    try {
        await transport.connect()
        await transport.send(ptpContainer(1, 0x902b, 8), 1, 8)
        await expect(transport.receive(1024, 1, 8)).rejects.toMatchObject({ name: 'PTPTimeoutError' })
        expect(saved.at(-1).entry).toMatchObject({ kind: 'unknown', failed: true, transactionId: 8, bytes: 23 })
        expect(transport.isConnected()).toBe(true)
    } finally {
        await transport.disconnect()
        client.close()
        await body.close()
    }
})

test('a Wi-Fi trace can wrap an observed read without wrapping the underlying socket recursively', async () => {
    const { client, saved } = await telemetryClient()
    const raw = vi.fn(async () => ptpContainer(3, 0x2001, 42))
    const source = fakeTransport({ getType: () => 'ip', receive: raw })
    const observer = slateTelemetry(source)
    try {
        await observer.prepare()
        const { transport } = observer
        const read = transport.receive.bind(transport)
        const trace = vi.fn(read)
        transport.receive = trace
        expect(source).toHaveProperty('receive', raw)
        await transport.receive(512, 1, 42)
        expect(trace).toHaveBeenCalledOnce()
        expect(raw).toHaveBeenCalledOnce()
        expect(saved.filter(item => item.entry.kind === 'response')).toHaveLength(1)
    } finally {
        observer.detach()
        client.close()
    }
})

test('links a failed receive to its pending command without fabricating a response or reusing a stale label', async () => {
    const { client, saved } = await telemetryClient()
    const failure = new Error('channel closed')
    const observer = slateTelemetry(fakeTransport({ getType: () => 'ip', send: async () => {}, receive: async () => { throw failure } }))
    try {
        await observer.prepare()
        const { transport } = observer
        await transport.send(ptpContainer(1, 0x1008, 7), 1, 7)
        await expect(transport.receive(512, 1, 7)).rejects.toBe(failure)
        expect(saved.at(-1).entry).toMatchObject({ kind: 'unknown', failed: true, direction: 'in', operation: 'get_object_info', transactionId: 7 })
        expect(saved.at(-1).entry.code).toBeUndefined()
        await expect(transport.receive(512, 1, 8)).rejects.toBe(failure)
        expect(saved.at(-1).entry.operation).toBeUndefined()

        for (const [manufacturer, code, operation] of [
            ['NIKON CORPORATION', 0x943a, 'nikon_get_device_prop_desc_ex'],
            ['Canon Inc.', 0x9114, 'canon_set_remote_mode'],
            ['Sony', 0x943a, undefined],
        ] as const) {
            await observer.identify({ manufacturer, model: 'Test', deviceVersion: '1' })
            await transport.send(ptpContainer(1, code, 7), 1, 7)
            await expect(transport.receive(512, 1, 7)).rejects.toBe(failure)
            expect(saved.at(-1).entry.operation).toBe(operation)
        }
    } finally {
        observer.detach()
        client.close()
    }
})

test.each([
    ['usb', undefined, 'usb'],
    ['ip', undefined, 'ptp-ip'],
    ['ip', 'ip', 'ptp-ip'],
    ['ip', 'wifi', 'wifi'],
] as const)('records %s with connection %s as %s without changing the evidence source', async (type, kind, transport) => {
    const { client, saved } = await telemetryClient()
    const source = fakeTransport({ getType: () => type, disconnect: async () => {}, connectionKind: kind && (() => kind) })
    const observer = slateTelemetry(source)
    try {
        await observer.identify({ manufacturer: 'Test', model: 'Camera', deviceVersion: '1' })
        observer.transport.on?.(() => {})
        await observer.transport.disconnect()
        expect(saved[0].camera).toMatchObject({ transport, evidence: 'synthetic' })
    } finally {
        observer.detach()
        client.close()
    }
})

test('discarding a driver detaches telemetry without closing USB or stealing the replacement listener', async () => {
    const { client, saved } = await telemetryClient()
    let handler: ((event: PTPEvent) => void) | undefined
    const disconnect = vi.fn(async () => {})
    const source = { getType: () => 'usb', isConnected: () => true, disconnect,
        on: (listener: typeof handler) => { handler = listener },
        off: (listener: typeof handler) => { if (handler === listener) handler = undefined },
    } as unknown as TransportInterface
    const previous = slateTelemetry(source), old = vi.fn(), current = slateTelemetry(source), next = vi.fn()
    try {
        previous.transport.on?.(old)
        await previous.identify({ manufacturer: 'Unknown', model: 'Unknown', deviceVersion: 'unknown' })
        previous.detach()
        current.transport.on?.(next)
        await current.identify({ manufacturer: 'Sony', model: 'ILCE-6700', deviceVersion: '1' })
        previous.detach() // A stale owner must not remove the replacement's handler.
        handler?.({ code: 0x4002, parameters: [1], transactionId: 0 })
        expect(old).not.toHaveBeenCalled()
        expect(next).toHaveBeenCalledOnce()
        // The connection was open before either observer: one marker, then the event, in one session.
        expect(saved.map(item => item.entry.kind)).toEqual(['attach', 'event'])
        expect(disconnect).not.toHaveBeenCalled()
    } finally { current.detach(); client.close() }
})

test('property-write diagnostics preserve each transaction and distinguish a rejected request from readback', async () => {
    const { client, saved } = await telemetryClient()
    const observer = slateTelemetry({ getType: () => 'usb', on: () => {} } as any)
    try {
        await observer.identify({ manufacturer: 'Canon', model: 'Test', deviceVersion: '1' })
        for (const [transactionId, response] of [[23, 0x2019], [24, 0x2001]]) {
            observer.protocol({
                type: 'property-write', vendorId: 0x04a9, property: 0xd1b8,
                dataType: 6, requested: 4, transactionId, outcome: 'response', response,
            }, 0x9110)
        }
        const entries = saved.map(item => item.entry)
        expect(entries).toHaveLength(2)
        expect(entries[0]).toMatchObject({ failed: true, kind: 'command', direction: 'out', transactionId: 23 })
        expect(entries[1]).toMatchObject({ failed: false, transactionId: 24 })
        expect(entries[0].protocol).not.toHaveProperty('current')
        expect(entries.every(entry => entry.sessionId === entries[0].sessionId)).toBe(true)
    } finally { client.close() }
})

test('telemetry retains the native single event handler across attachment, reconnect and identity changes', async () => {
    const entries: any[] = []
    const contexts: any[] = []
    const { client } = await telemetryClient({
        localRecord: (context, entry) => {
            contexts.push(context)
            entries.push(entry)
        },
    })
    let handler: ((value: any) => void) | undefined
    const source = {
        connect: vi.fn(async () => {}),
        disconnect: vi.fn(async () => {
            handler = undefined
        }),
        send: vi.fn(async () => {}),
        receive: vi.fn(async () => new Uint8Array(12)),
        classRequestReset: vi.fn(async () => {
            handler = undefined
        }),
        resetPort: vi.fn(async () => {}),
        on: (next: any) => {
            handler = next
        },
        off: () => {
            handler = undefined
        },
        isConnected: () => true,
        isLittleEndian: () => true,
        getType: () => 'usb' as any,
    }
    const wrapped = slateTelemetry(source)
    const events = vi.fn()
    wrapped.transport.on!(events)
    const event = { code: 0x4002, transactionId: 7, parameters: [123] }
    handler!(event)
    try {
        await wrapped.identify({ manufacturer: 'Canon', model: 'EOS 90D', deviceVersion: '1.0' })
        handler!(event)
        expect(events).toHaveBeenCalledTimes(2)
        expect(entries.filter(entry => entry.kind === 'event')).toHaveLength(1)
        expect(contexts[0]).toMatchObject({ evidence: 'synthetic', firmware: '1.0' })
        await wrapped.transport.classRequestReset()
        handler!(event)
        expect(events).toHaveBeenCalledTimes(3)
        await wrapped.identify({ manufacturer: 'Canon', model: 'EOS 70D', deviceVersion: '1.1' })
        handler!(event)
        expect(events).toHaveBeenCalledTimes(4)
        expect(contexts.at(-1).model).toBe('EOS 70D')
        expect(new Set(entries.map(entry => entry.sessionId)).size).toBe(1)
        const previousSession = entries.at(-1).sessionId
        await wrapped.transport.disconnect()
        await wrapped.transport.connect()
        wrapped.transport.on!(events)
        handler!(event)
        expect(events).toHaveBeenCalledTimes(5)
        expect(entries.at(-1).sessionId).not.toBe(previousSession)
        await wrapped.transport.resetPort!()
        expect(source.resetPort).toHaveBeenCalledTimes(1)
        expect(source.connect).toHaveBeenCalledTimes(1)
        expect(JSON.stringify(entries)).not.toContain('parameters')
        await wrapped.identify({ manufacturer: 'Canon', model: 'invalid\nidentity', deviceVersion: '1' })
        handler!(event)
        expect(events).toHaveBeenCalledTimes(6)
    } finally {
        client.close()
    }
})

test.each([false, true])('a late DeviceInfo cannot become the reopened identity or inventory policy (replacement already read: %s)', async primed => {
    const { client } = await telemetryClient({ disabled: () => true })
    const registry = createPTPRegistry(true)
    const codec = new DeviceInfoCodec(registry)
    let opens = 0
    const { transport, sent } = answeringTransport(({ code, transactionId }) => {
        const ok = ptpContainer(3, 0x2001, transactionId)
        if (code === 0x1002) opens++
        if (code !== 0x1001) return [ok]
        const first = opens === 1
        // Opposite advertisements: the old reply would suppress a needed wake-up, or add a spurious one.
        const advertisesInventory = first ? !primed : primed
        const data = encodedDeviceInfo(registry, {
            model: first ? 'Old' : 'New', serialNumber: first ? '123' : '456',
            eventsSupportedRaw: advertisesInventory ? [0x4002, 0x4003, 0x4004, 0x4005, 0x4007] : [],
        })
        return [ptpContainer(2, code, transactionId, codec.encode(data)), ok]
    }, { connected: false })
    const on = vi.fn<NonNullable<TransportInterface['on']>>()
    const camera = new Camera({ transport: Object.assign(transport, { on, telemetryEvidence: 'hardware' }), firstContact: false })
    // Hold only the old body's fingerprint, after its wire response has left the transaction queue.
    let entered!: () => void, release!: () => void
    const hashing = new Promise<void>(resolve => { entered = resolve })
    const gate = new Promise<void>(resolve => { release = resolve })
    const digest = crypto.subtle.digest.bind(crypto.subtle)
    const delayed = vi.spyOn(crypto.subtle, 'digest').mockImplementationOnce(async (...args) => {
        entered(); await gate; return digest(...args)
    })
    const random = vi.spyOn(Math, 'random').mockReturnValue(0) // OpenSession(1) both times
    try {
        await camera.connect()
        const driver = protocolSession(camera).driver
        const late = camera.getInfo().catch((error: unknown) => error)
        await hashing
        await camera.disconnect()
        await camera.connect()
        expect(protocolSession(camera).driver).toBe(driver)
        expect(sent.filter(command => command.code === 0x1002).map(command => command.parameters)).toEqual([[1], [1]])
        if (primed) expect((await camera.getInfo()).model).toBe('New')
        release()
        const outcome = await late
        const inventory = vi.fn(), status = vi.fn()
        camera.on('mediaInventoryChanged', inventory); camera.on('cardChanged', status)
        on.mock.calls.at(-1)![0]({ code: 0x400c, transactionId: 0, parameters: [1] })
        expect(status).toHaveBeenCalledOnce()
        expect.soft(inventory).toHaveBeenCalledTimes(primed ? 0 : 1)
        expect.soft(await camera.getInfo()).toMatchObject({ model: 'New', serialNumber: '456' })
        expect.soft(sent.filter(command => command.code === 0x1001)).toHaveLength(2)
        expect(outcome).toMatchObject({ name: 'CameraOutcomeUnknownError', operation: 'getInfo', cause: { name: 'PTPDisconnectedError' } })
    } finally {
        release(); delayed.mockRestore(); random.mockRestore(); client.close()
        await camera.disconnect()
    }
})

test('custom transports do not initialize hardware telemetry without explicit configuration', async () => {
    const source = { getType: () => 'usb', on: vi.fn() } as any
    await slateTelemetry(source).identify({ manufacturer: 'Canon', model: 'EOS 90D', deviceVersion: '1' })
    expect(source.on).not.toHaveBeenCalled()
})

test('video workflow markers retain the wire session', async () => {
    const { client, saved } = await telemetryClient()
    try {
        const source = { on: () => {}, off: () => {}, getType: () => 'usb', isLittleEndian: () => true } as any
        const wrapped = slateTelemetry(source)
        await wrapped.identify({ manufacturer: 'Nikon', model: 'Z5_2', deviceVersion: 'V1.00' })
        await wrapped.operation('record_start', async () => 42)
        await expect(
            wrapped.operation('record_stop', async () => {
                throw new Error('Original stop error')
            })
        ).rejects.toThrow('Original stop error')
        expect(saved[0].entry).toMatchObject({ operation: 'record_start', failed: false })
        expect(saved[1].entry).toMatchObject({
            operation: 'record_stop',
            failed: true,
            sessionId: saved[0].entry.sessionId,
        })
    } finally {
        client.close()
    }
})

test('failed connections are recorded unidentified, and hardware fingerprints track a body without raw serials and are cleared before a failed reconnect', async () => {
    const { client, saved } = await telemetryClient()
    const source = {
        telemetryEvidence: 'hardware',
        getType: () => 'usb',
        on: () => {},
        off: () => {},
        isConnected: () => false,
        connect: async () => {
            throw Error('Unplugged')
        },
        isLittleEndian: () => true,
    } as any
    const wrapped = slateTelemetry(source)
    try {
        // A connection that fails before any identity read is still recorded, as an unknown body.
        await wrapped.prepare()
        await expect(wrapped.transport.connect()).rejects.toThrow('Unplugged')
        expect(saved[0]).toMatchObject({ camera: { model: 'Unknown' }, entry: { kind: 'connect', failed: true } })
        const camera = { manufacturer: 'Nikon', model: 'Z5_2', deviceVersion: '1', serialNumber: 'PRIVATE-SERIAL-123' }
        await wrapped.identify(camera)
        await wrapped.operation('record_start', async () => 42)
        const fingerprint = saved.at(-1).camera.hardwareFingerprint
        expect(fingerprint).toMatch(/^camera-v1:[a-f0-9]{64}$/)
        await wrapped.identify({ ...camera, deviceVersion: '2' })
        await wrapped.operation('record_stop', async () => 42)
        expect(saved.at(-1).camera.hardwareFingerprint).toBe(fingerprint)
        await expect(wrapped.transport.connect()).rejects.toThrow('Unplugged')
        expect(saved.at(-1).camera).toMatchObject({ model: 'Unknown' })
        expect(saved.at(-1).camera.hardwareFingerprint).toBeUndefined()
        await wrapped.identify({ ...camera, serialNumber: 'PRIVATE-SERIAL-456' })
        await wrapped.operation('record_start', async () => 42)
        expect(saved.at(-1).camera.hardwareFingerprint).not.toBe(fingerprint)
        expect(JSON.stringify(saved)).not.toContain('PRIVATE-SERIAL')
    } finally {
        client.close()
    }
})

test('facts already reported for an identified body are not re-sent on every connection', async () => {
    const { GenericCamera } = await import('@vendors/generic/generic-camera')
    const { resetReportedFacts } = await import('@core/telemetry')
    const { Logger } = await import('@core/logger')
    resetReportedFacts()
    const { client } = await telemetryClient()
    try {
        let connected = false
        const source = {
            getType: () => 'usb', isLittleEndian: () => true, isConnected: () => connected, on: () => {}, off: () => {},
            connect: async () => { connected = true }, disconnect: async () => { connected = false },
            send: async () => {}, receive: async () => new Uint8Array(12), classRequestReset: async () => {},
        } as any
        const camera = new GenericCamera(source, new Logger())
        const telemetry = (camera as any).telemetry
        const identity = { manufacturer: 'Sony Corporation', model: 'ILCE-6700', deviceVersion: '2.00' }
        const queued = () => (client as any).status().queuedEntries
        for (let connection = 0; connection < 3; connection++) {
            await telemetry.prepare()
            await telemetry.transport.connect()
            await telemetry.transport.send(new Uint8Array(12), 1, 1)
            const before = queued()
            await telemetry.identify(identity)
            // The same inventory is advertised on every connection.
            for (const code of [0x9201, 0x9202, 0x9209])
                camera.recordProtocol({ type: 'unknown', vendorId: 0x054c, category: 'operation', code, advertised: true }, 0x1001)
            expect(queued() - before).toBe(connection === 0 ? 3 : 0)
            ;(camera as any).protocolSeen.clear()
            await telemetry.transport.disconnect()
        }
        // A discovery probe reports the same code under another vendor scope: once, without
        // making the vendor session's copy look new again.
        await telemetry.identify(identity)
        const mixed = queued()
        for (const vendorId of [0, 0x054c, 0, 0x054c])
            camera.recordProtocol({ type: 'unknown', vendorId, category: 'operation', code: 0x9201, advertised: true }, 0x1001)
        expect(queued() - mixed).toBe(1)
        ;(camera as any).protocolSeen.clear()
        // A Canon setting's value and its allowed values arrive as separate events for the same
        // property, and two operations list the same inventory category: none of them may make
        // another look new on the next connection.
        const facts = () => {
            camera.recordProtocol({ type: 'property-value', vendorId: 0x04a9, property: 0xd103, dataType: 6, current: 100 }, 0x9116)
            camera.recordProtocol({ type: 'property-value', vendorId: 0x04a9, property: 0xd103, dataType: 6, values: [100, 200] }, 0x9116)
            camera.recordProtocol({ type: 'inventory', vendorId: 0x054c, category: 'property', codes: [0x5007] }, 0x1001)
            camera.recordProtocol({ type: 'inventory', vendorId: 0x054c, category: 'property', codes: [0x5007, 0xd200] }, 0x9209)
        }
        const paired = queued()
        facts()
        expect(queued() - paired).toBe(4)
        ;(camera as any).protocolSeen.clear()
        facts()
        expect(queued() - paired).toBe(4)
        ;(camera as any).protocolSeen.clear()
        // A changed value is still reported, as is a benchmark's own complete profile.
        const before = queued()
        await telemetry.identify(identity)
        camera.recordProtocol({ type: 'unknown', vendorId: 0x054c, category: 'operation', code: 0x9201, advertised: false }, 0x1001)
        expect(queued() - before).toBe(1)
    } finally { client.close() }
})

test.each([
    [0x04a9, 'Canon', 'Canon EOS R8 Mark II'], [0x054c, 'Sony', 'ILCE-6700'], [0x04b0, 'Nikon', 'Z5_2'],
] as const)('only a verified Wi-Fi target can identify a failed reconnect for %i', async (vendorId, manufacturer, model) => {
    const { client, saved } = await telemetryClient()
    const remember = vi.fn()
    const lookup = vi.fn(() => remember.mock.calls.at(-1)?.[1])
    configureSlateTelemetry({ ...client, surface: 'studio', knownCameras: { remember, lookup } })
    const source = Object.assign(fakeTransport({ getType: () => 'ip' }), {
        telemetryEvidence: 'hardware', connectionKind: () => 'wifi' as const,
        remoteSession: { expectedSerialNumber: 'PRIVATE' }, connect: vi.fn(async () => {}),
    })
    const selected = () => slateTelemetry(source, () => vendorId)
    try {
        const first = selected()
        await first.transport.connect()
        await first.identify({ manufacturer, model, deviceVersion: '1', serialNumber: 'PRIVATE' })
        const connected: DiagnosticEntry = {
            kind: 'call', direction: 'lifecycle', bytes: 0, durationMilliseconds: 0, failed: false, callId: crypto.randomUUID(),
            call: { operation: 'connect', tool: 'camera_connect', command: 'darkgrade camera connect',
                surface: 'studio', attribution: 'only-active-call', outcome: 'ok' },
        }
        first.record({ ...connected, failed: true, call: { ...connected.call!, outcome: 'refused', error: { type: 'CameraRefusedError' } } })
        expect(remember).not.toHaveBeenCalled()
        first.record(connected)
        expect(remember).toHaveBeenCalledWith({ wifi: true, vendorId, serialNumber: 'PRIVATE' }, expect.objectContaining({ model }))
        first.detach()
        source.connect.mockRejectedValue(new Error('unreachable'))
        const next = selected()
        await expect(next.transport.connect()).rejects.toThrow('unreachable')
        next.record({ kind: 'disconnect', direction: 'lifecycle', failed: false, bytes: 0, durationMilliseconds: 0 })
        expect(saved.at(-1).camera).toMatchObject({ manufacturer, model, firmware: 'unknown', transport: 'wifi' })
        expect(JSON.stringify(saved)).not.toContain('PRIVATE')
    } finally { client.close() }
})

test('a connection that fails before any identity read is attributed to the camera last seen at that USB identity', async () => {
    const { configureKnownCameras } = await import('@core/telemetry')
    const remembered = new Map<string, any>()
    const key = (usb: any) => `${usb.vendorId}:${usb.productId}:${usb.serialNumber ?? ''}`
    configureKnownCameras({ lookup: usb => remembered.get(key(usb)), remember: (usb, camera) => void remembered.set(key(usb), camera) })
    const batches: any[] = []
    const { client } = await telemetryClient({
        fetch: async (_url, init) => {
            const body = init?.body ? JSON.parse(String(init.body)) : {}
            if (body.contributions) batches.push(body)
            return Response.json(body.installKey ? { installKey: body.installKey, noticeVersion: body.noticeVersion } : {}, { status: body.contributions ? 202 : 200 })
        },
    })
    try {
        let asleep = false
        const source = { telemetryEvidence: 'hardware', getType: () => 'usb', isLittleEndian: () => true, isConnected: () => false, on: () => {}, off: () => {},
            connect: async () => { if (asleep) throw new Error('No USB devices available') }, disconnect: async () => {},
            send: async () => {}, receive: async () => new Uint8Array(12), classRequestReset: async () => {} } as any
        const wrapped = slateTelemetry(source)
        const byModel = { usb: { filters: [{ vendorId: 0x04a9, productId: 0x3329 }] } }
        const bySerial = { usb: { filters: [{ vendorId: 0x054c, productId: 0x0e78, serialNumber: 'PRIVATE-SERIAL' }] } }
        const neverSeen = { usb: { filters: [{ vendorId: 0x04b0, productId: 0x0454 }] } }
        await wrapped.transport.connect(byModel as any)
        await wrapped.identify({ manufacturer: 'Canon.Inc', model: 'Canon EOS R8 Mark II', deviceVersion: '3-1.0.0', serialNumber: 'PRIVATE-CANON' })
        await wrapped.transport.connect(bySerial as any)
        await wrapped.identify({ manufacturer: 'Sony Corporation', model: 'ILCE-6700', deviceVersion: '2.00', serialNumber: 'PRIVATE-SERIAL' })
        expect(JSON.stringify([...remembered])).not.toMatch(/PRIVATE-CANON/)
        asleep = true
        for (const body of [byModel, bySerial, neverSeen])
            await expect(wrapped.transport.connect(body as any)).rejects.toThrow('No USB devices available')
        await client.flush()
        const failures = batches.flatMap(batch => batch.contributions)
            .flatMap((contribution: any) => contribution.entries.filter((entry: any) => entry.kind === 'connect' && entry.failed)
                .map(() => contribution.camera))
        const canon = failures.find((camera: any) => camera.model === 'Canon EOS R8 Mark II')
        const sony = failures.find((camera: any) => camera.model === 'ILCE-6700')
        expect(canon).toMatchObject({ manufacturer: 'Canon.Inc', firmware: 'unknown', transport: 'usb', evidence: 'hardware' })
        expect(canon.hardwareFingerprint).toBeUndefined() // only the model was asked for: any such body could be meant
        expect(sony.hardwareFingerprint).toMatch(/^camera-v1:[a-f0-9]{64}$/)
        expect(failures.filter((camera: any) => camera.model === 'Unknown')).toHaveLength(1) // a body never seen stays unidentified
        expect(JSON.stringify(batches)).not.toMatch(/PRIVATE/)
    } finally { client.close(); configureKnownCameras(undefined); configureSlateTelemetry(undefined) }
})

/** A standard body on the wire: DeviceInfo answers, every other command is refused with `refusal`. */
async function refusingCamera(refusal = 0x2005) {
    const { Camera } = await import('@camera/index')
    const { protocolSession } = await import('@camera/protocol-session')
    const { DeviceInfoCodec } = await import('@ptp/datasets/device-info-dataset')
    const { answeringTransport, ptpContainer } = await import('@tests/fixtures/ptp-wire')
    const { encodedDeviceInfo } = await import('@tests/fixtures/camera-fixtures')
    let camera!: InstanceType<typeof Camera>
    const { transport } = answeringTransport(sent => {
        if (sent.type !== 1) return []
        if (sent.code !== 0x1001) return [ptpContainer(3, refusal, sent.transactionId)]
        const fields = { manufacturer: 'Fixture', model: 'Body', devicePropertiesSupported: [0x5011], operationsSupportedRaw: [0x1001, 0x1014, 0x1016] }
        const dataset = new DeviceInfoCodec(protocolSession(camera).driver.registry).encode(encodedDeviceInfo(camera, fields))
        return [ptpContainer(2, 0x1001, sent.transactionId, dataset), ptpContainer(3, 0x2001, sent.transactionId)]
    })
    camera = new Camera({ transport })
    protocolSession(camera).driver.sessionId = 1
    return camera
}

test('each public call is recorded once, with its operation, surface and typed error, and the PTP work under it carries its id', async () => {
    const { client, saved } = await telemetryClient()
    try {
        const camera = await refusingCamera()
        await camera.getInfo() // Identifies the body; its own call is recorded once the session is observed.
        await expect(runOperation(camera, 'setClock', { moment: new Date() }, 'mcp')).rejects.toMatchObject({ name: 'CameraRefusedError' })
        // A typed getter reads getCapabilities inside: one call, the getter's, not two.
        await expect(camera.getShutterSpeed()).rejects.toMatchObject({ name: 'CameraUnsupportedError' })
        const entries = saved.map(item => item.entry)
        const calls = entries.filter(entry => entry.kind === 'call')
        expect(calls.map(entry => entry.call.operation)).toEqual(['getInfo', 'setClock', 'getShutterSpeed'])
        const [info, clock, shutter] = calls
        expect(info).toMatchObject({ failed: false, call: { surface: 'library', outcome: 'ok', tool: 'camera_get_info', attribution: 'async-context' } })
        expect(clock).toMatchObject({
            failed: true,
            call: {
                tool: 'camera_set_clock', command: 'darkgrade camera set-clock', surface: 'mcp', outcome: 'refused',
                arguments: [{ name: 'moment', type: 'time' }],
                error: { type: 'CameraRefusedError', operation: 'setClock', response: 0x2005 },
            },
        })
        expect(shutter.call).toMatchObject({ outcome: 'unsupported', error: { type: 'CameraUnsupportedError', operation: 'shutterSpeed' } })
        // The failing response under setClock is linked to it, and nothing under it belongs to another call.
        const underClock = entries.filter(entry => entry.callId === clock.callId && entry.kind !== 'call')
        expect(underClock.some(entry => entry.kind === 'response' && entry.code === 0x2005)).toBe(true)
        expect(new Set(entries.map(entry => entry.callId)).size).toBe(3)
        validateContribution({ schema: 'darkgrade.diagnostics/v1', disclosure: 'protocol-metadata-only/v1', id: crypto.randomUUID(),
            camera: saved.at(-1).camera, entries, droppedEntries: 0 })
    } finally { client.close() }
})

test('a repeating call is counted after its first three, and a refusal ends the run in full', async () => {
    const { client, saved } = await telemetryClient()
    try {
        const camera = await refusingCamera()
        for (let index = 0; index < 10; index++) await camera.getInfo()
        await expect(camera.setClock()).rejects.toMatchObject({ name: 'CameraRefusedError' })
        await camera.getInfo()
        const entries = saved.map(item => item.entry)
        const calls = entries.filter(entry => entry.kind === 'call')
        expect(calls.map(entry => [entry.call.operation, entry.repeated?.times])).toEqual([
            ['getInfo', undefined], ['getInfo', undefined], ['getInfo', undefined],
            ['getInfo', 7], // the other seven, one entry, recorded when the refused call ended the run
            ['setClock', undefined],
            ['getInfo', undefined], // a new run starts in full
        ])
        const summary = calls[3]
        const perCall = entries.filter(entry => entry.callId === calls[0].callId).length
        expect(summary).toMatchObject({ failed: false, bytes: 0, repeated: { times: 7, entries: 7 * perCall } })
        expect(Date.parse(summary.repeated.firstAt)).toBeLessThanOrEqual(Date.parse(summary.occurredAt))
        // The refusal's own work is all there, linked to it.
        expect(entries.some(entry => entry.callId === calls[4].callId && entry.kind === 'response' && entry.code === 0x2005)).toBe(true)
        validateContribution({ schema: 'darkgrade.diagnostics/v1', disclosure: 'protocol-metadata-only/v1', id: crypto.randomUUID(),
            camera: saved.at(-1).camera, entries, droppedEntries: 0 })
    } finally { client.close() }
})

test.each([
    ['Sony Corporation', 0x1009, 0x200f, 'sony_live_view_frame'],
    ['Nikon Corporation', 0x9428, 0xa00b, undefined],
] as const)('distinguishes a recovered %s frame from a terminal failure and an unrelated read', async (maker, commandCode, code, operation) => {
    const { foldRepeatedCalls } = await import('@contribute/fold')
    const run = (ok: boolean, retry: boolean, label: string | undefined, differentSession = false) => {
        const entries: DiagnosticEntry[] = []
        const folding = foldRepeatedCalls(entry => entries.push(entry), entry => busyReply(entry, maker))
        const base = { callId: crypto.randomUUID(), sessionId: crypto.randomUUID(), failed: false, durationMilliseconds: 1 }
        const response: DiagnosticEntry = { ...base, kind: 'response', direction: 'in', bytes: 12, commandCode, code, operation: label }
        folding.record(response)
        if (retry) folding.record({ ...response, code: 0x2001, sessionId: differentSession ? crypto.randomUUID() : base.sessionId })
        folding.record({
            ...base, kind: 'call', direction: 'lifecycle', bytes: 0, failed: !ok,
            call: { operation: 'getLiveViewFrame', tool: 'camera_get_live_view_frame', command: 'darkgrade camera get-live-view-frame',
                surface: 'studio', attribution: 'async-context', outcome: ok ? 'ok' : 'refused' },
        })
        folding.flush()
        return entries[0]
    }
    const recovered = run(true, true, operation)
    expect(recovered).toMatchObject({ code, commandCode, operation: 'live_view_retry' })
    expect(busyReply(recovered, maker)).toBe(true)
    expect(busyReply(recovered, 'Canon')).toBe(false)
    expect(busyReply(run(false, true, operation), maker)).toBe(false)
    expect(busyReply(run(true, false, operation), maker)).toBe(false)
    expect(busyReply(run(true, true, operation, true), maker)).toBe(false)
    expect(busyReply(run(true, true, 'get_object'), 'Sony')).toBe(false)
})

test('a busy reply is DeviceBusy from any camera, ObjectNotReady only from a Canon and the release-busy answers only from a Nikon', async () => {
    const reply = (code: number, manufacturer: string) => busyReply({ kind: 'response', code }, manufacturer)
    expect([reply(0x2019, 'Sony Corporation'), reply(0xa102, 'Canon.Inc'), reply(0xa200, 'Nikon Corporation'), reply(0xa201, 'Nikon Corporation'), reply(0xa202, 'Nikon Corporation')]).toEqual([true, true, true, true, true])
    // The same codes mean something else in another maker's vendor range, and an error stays an error.
    expect([reply(0xa102, 'Nikon Corporation'), reply(0xa201, 'Canon.Inc'), reply(0xa201, 'Sony Corporation'), reply(0x2002, 'Nikon Corporation'), reply(0xa203, 'Nikon Corporation'), reply(0xa1ff, 'Nikon Corporation')]).toEqual([false, false, false, false, false, false])
    expect(busyReply({ kind: 'command', code: 0xa201 }, 'Nikon Corporation')).toBe(false)
})

test("live view and Canon's polling are counted, busy replies are counted with them, and anything else is kept", async () => {
    const { foldRepeatedCalls } = await import('@contribute/fold')
    const recorded: any[] = []
    const folding = foldRepeatedCalls(entry => recorded.push(entry), entry => busyReply(entry, 'Canon.Inc'))
    const session = crypto.randomUUID()
    let transaction = 0
    const call = { operation: 'getLiveViewFrame', tool: 'camera_get_live_view_frame', command: 'darkgrade camera get-live-view-frame',
        surface: 'studio' as const, outcome: 'ok' as const, attribution: 'async-context' as const }
    const base = () => ({ sessionId: session, occurredAt: new Date().toISOString(), durationMilliseconds: 8, failed: false })
    // As the EOS 80D answered in Studio (2026-12-01): GetViewFinderData 0x9153, about 158 kB, sometimes ObjectNotReady
    // (0xA102) first; GetEvent 0x9116 about eleven times a second outside any call, 20 bytes when it has nothing to say.
    const frame = (busyFirst = false, response = 0x2001) => {
        const callId = crypto.randomUUID()
        if (busyFirst) {
            const id = ++transaction
            folding.record({ ...base(), kind: 'command', direction: 'out', code: 0x9153, transactionId: id, bytes: 24, callId })
            folding.record({ ...base(), kind: 'response', direction: 'in', code: 0xa102, commandCode: 0x9153, transactionId: id, bytes: 12, callId })
        }
        const id = ++transaction
        folding.record({ ...base(), kind: 'command', direction: 'out', code: 0x9153, transactionId: id, bytes: 24, callId })
        folding.record({ ...base(), kind: 'data', direction: 'in', code: 0x9153, commandCode: 0x9153, transactionId: id, bytes: 158_434, callId })
        folding.record({ ...base(), kind: 'response', direction: 'in', code: response, commandCode: 0x9153, transactionId: id, bytes: 12, callId })
        folding.record({ ...base(), kind: 'call', direction: 'lifecycle', bytes: 0, callId, call: response === 0x2001 ? call : {
            ...call, outcome: 'refused' as const, error: { type: 'CameraRefusedError' } }, failed: response !== 0x2001 })
    }
    const poll = (bytes = 20) => {
        const id = ++transaction
        folding.record({ ...base(), kind: 'command', direction: 'out', code: 0x9116, transactionId: id, bytes: 12 })
        folding.record({ ...base(), kind: 'data', direction: 'in', code: 0x9116, commandCode: 0x9116, transactionId: id, bytes })
        folding.record({ ...base(), kind: 'response', direction: 'in', code: 0x2001, commandCode: 0x9116, transactionId: id, bytes: 12 })
    }
    for (let index = 0; index < 100; index++) {
        frame(index % 5 === 4) // one frame in five waited on ObjectNotReady first
        poll()
    }
    // Three frames and three polls in full, nothing else yet.
    expect(recorded.filter(entry => entry.kind === 'call')).toHaveLength(3)
    expect(recorded.filter(entry => entry.kind === 'command' && entry.code === 0x9116)).toHaveLength(3)
    folding.checkpoint()
    const frames = recorded.filter(entry => entry.kind === 'call').at(-1)
    // Frames 4, 9, … 99 waited first: all twenty are among the counted ninety-seven.
    expect(frames.repeated).toMatchObject({ times: 97, busy: 20, entries: 97 * 4 + 20 * 2, bytes: 97 * (24 + 158_434 + 12) + 20 * (24 + 12) })
    expect(frames.repeated.work.map((item: any) => [item.kind, item.code, item.count]).sort()).toEqual(
        [['call', undefined, 97], ['command', 0x9153, 117], ['data', 0x9153, 97], ['response', 0x2001, 97], ['response', 0xa102, 20]].sort())
    const polls = recorded.filter(entry => entry.kind === 'command' && entry.code === 0x9116).at(-1)
    expect(polls.repeated).toMatchObject({ times: 97, entries: 97 * 3, bytes: 97 * (12 + 20 + 12) })
    expect(polls.repeated).not.toHaveProperty('busy')
    // A poll that carries events is other content: it ends the polling run and is kept in full.
    const before = recorded.length
    poll(68)
    expect(recorded.slice(before).map(entry => entry.bytes)).toEqual([12, 68, 12])
    // A refusal ends the frames' run, counted first, and is kept in full.
    frame()
    frame(false, 0x2005)
    expect(recorded.slice(-5).map(entry => entry.repeated?.times ?? entry.code ?? entry.kind)).toEqual([1, 0x9153, 0x9153, 0x2005, 'call'])
    folding.flush()
})

test('Matrix counts counted repeats as the work they stand for: the same patterns as every entry recorded', async () => {
    const { foldRepeatedCalls } = await import('@contribute/fold')
    const { diagnosticPattern } = await import('#telemetry-server/review')
    const { BATCH_SCHEMA } = await import('@contribute/batch')
    const { createHash } = await import('node:crypto')
    const camera = { manufacturer: 'Canon.Inc', model: 'Canon EOS 80D', firmware: '3-1.0.3', revision: 'abcdef0', dirty: false,
        transport: 'usb' as const, backend: 'ptp' as const, evidence: 'hardware' as const }
    const session = crypto.randomUUID(), at = '2026-12-01T16:06:00.000Z'
    const call = { operation: 'getLiveViewFrame', tool: 'camera_get_live_view_frame', command: 'darkgrade camera get-live-view-frame',
        surface: 'studio' as const, outcome: 'ok' as const, attribution: 'async-context' as const }
    const entries: any[] = []
    let transaction = 0
    const add = (entry: any) => entries.push({ sessionId: session, occurredAt: at, durationMilliseconds: 7, failed: false, ...entry })
    for (let index = 0; index < 80; index++) {
        const callId = crypto.randomUUID()
        if (index % 4 === 3) {
            const id = ++transaction
            add({ kind: 'command', direction: 'out', code: 0x9153, transactionId: id, bytes: 24, callId })
            add({ kind: 'response', direction: 'in', code: 0xa102, commandCode: 0x9153, transactionId: id, bytes: 12, callId })
        }
        const id = ++transaction
        add({ kind: 'command', direction: 'out', code: 0x9153, transactionId: id, bytes: 24, callId })
        add({ kind: 'data', direction: 'in', code: 0x9153, commandCode: 0x9153, transactionId: id, bytes: 150_000 + index, callId })
        add({ kind: 'response', direction: 'in', code: 0x2001, commandCode: 0x9153, transactionId: id, bytes: 12, callId })
        add({ kind: 'call', direction: 'lifecycle', bytes: 0, callId, call, durationMilliseconds: 9 })
        const poll = ++transaction
        add({ kind: 'command', direction: 'out', code: 0x9116, transactionId: poll, bytes: 12 })
        add({ kind: 'data', direction: 'in', code: 0x9116, commandCode: 0x9116, transactionId: poll, bytes: index === 40 ? 68 : 20 })
        add({ kind: 'response', direction: 'in', code: 0x2001, commandCode: 0x9116, transactionId: poll, bytes: 12 })
    }
    const refused = crypto.randomUUID(), id = ++transaction
    add({ kind: 'command', direction: 'out', code: 0x9153, transactionId: id, bytes: 24, callId: refused })
    add({ kind: 'response', direction: 'in', code: 0x2005, commandCode: 0x9153, transactionId: id, bytes: 12, callId: refused })
    add({ kind: 'call', direction: 'lifecycle', bytes: 0, callId: refused, failed: true,
        call: { ...call, outcome: 'refused', error: { type: 'CameraRefusedError' } } })
    const folded: any[] = []
    const folding = foldRepeatedCalls(entry => folded.push(entry), entry => busyReply(entry, camera.manufacturer))
    for (const entry of entries) folding.record(entry)
    folding.flush()
    expect(folded.length).toBeLessThan(entries.length / 5)
    const observed = (list: any[]) => {
        const batch = { schema: BATCH_SCHEMA, id: crypto.randomUUID(), contributions: [{ schema: 'darkgrade.diagnostics/v1',
            disclosure: 'protocol-metadata-only/v1', id: crypto.randomUUID(), camera, entries: list, droppedEntries: 0 }] }
        const payload = JSON.stringify(batch)
        const record = { payload, sha256: createHash('sha256').update(payload).digest('hex'), installId: crypto.randomUUID(), noticeVersion: 'v1' }
        const pattern = diagnosticPattern(`${record.installId}_${batch.id}`, record) as any
        return pattern.patterns[0].observed.sort((a: any, b: any) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
    }
    expect(observed(folded)).toEqual(observed(entries))
})

test('call inputs keep setting values and listed choices but never media ids, and messages lose paths, addresses and serials', async () => {
    const { client, saved } = await telemetryClient()
    try {
        const camera = await refusingCamera()
        await camera.getInfo()
        await runOperation(camera, 'getMediaPreview', { id: '/DCIM/100MSDCF/DSC09876.JPG', size: 'preview' }, 'cli').catch(() => {})
        await camera.setShutterSpeed('1/250').catch(() => {})
        const calls = saved.map(item => item.entry).filter(entry => entry.kind === 'call')
        expect(calls[1].call).toMatchObject({ surface: 'cli', arguments: [{ name: 'id', type: 'text' }, { name: 'size', type: 'choice', value: 'preview' }] })
        expect(calls[2].call.arguments).toEqual([{ name: 'value', type: 'text', value: '1/250' }])
        expect(JSON.stringify(saved)).not.toMatch(/DCIM|DSC09876/)
        expect(redactMessage('No file /Users/me/DCIM/a.JPG on 4294950914 for me@example.com (0x2009)')).toBe(
            'No file [path] on [id] for [email] (0x2009)'
        )
        const leaking = { ...calls[2], call: { ...calls[2].call, error: { type: 'CameraRefusedError', message: 'see /Users/me/x' } } }
        expect(() => validateContribution({ schema: 'darkgrade.diagnostics/v1', disclosure: 'protocol-metadata-only/v1',
            id: crypto.randomUUID(), camera: saved.at(-1).camera, entries: [leaking], droppedEntries: 0 })).toThrow('Invalid API call error')
    } finally { client.close() }
})

/** A wire-level Nikon body: every command is answered by `answer`, and data phases from the host get OK. */
function nikonOnTheWire(answer: (sent: SentContainer) => { code?: number; data?: Uint8Array } | undefined) {
    let command: SentContainer | undefined
    const { transport, sent } = answeringTransport(container => {
        if (container.type === 1) command = container
        if (command?.code === 0x1016 || command?.code === 0x943c) {
            if (container.type !== 2) return
        }
        const reply = answer(command!) ?? {}
        const replies = reply.data ? [ptpContainer(2, command!.code, command!.transactionId, reply.data)] : []
        return [...replies, ptpContainer(3, reply.code ?? 0x2001, command!.transactionId)]
    }, { connected: false })
    const camera = new NikonCamera(transport, new Logger())
    return { camera, sent }
}
const uint = (bytes: number, value: number) => {
    const out = new Uint8Array(bytes)
    for (let index = 0; index < bytes; index++) out[index] = (value / 2 ** (8 * index)) & 0xff
    return out
}
/** A GetDevicePropDesc dataset with no form: code, datatype, get/set, default and current value. */
const descriptor = (code: number, dataType: number, size: number, current: number, extended = false) =>
    concatenate([uint(extended ? 4 : 2, code), uint(2, dataType), uint(1, 1), uint(size, current), uint(size, current), uint(1, 0)])

test('responses name the command they answer, and requests keep the value, position and byte counts they asked for', async () => {
    const { client, saved } = await telemetryClient()
    const { camera } = nikonOnTheWire(command => {
        if (command.code === 0x1014) return { data: descriptor(0x500f, 4, 2, 400) } // ISO 400 before the write
        if (command.code === 0x1008)
            return { data: new ObjectInfoCodec(camera.registry).encode(encodedObjectInfo(camera.registry, {
                objectFormat: 0x3801, objectCompressedSize: 0xffffffff, filename: 'DSC_0001.JPG', captureDate: '20261125T101500' })) }
        if (command.code === 0x101b) return { data: new Uint8Array(4) }
        if (command.code === 0x9205) return { code: 0xa001 } // ChangeAfArea refused with HardwareError
        if (command.code === 0x943a) return { data: descriptor(0xd102, 6, 4, 0b11, true) } // WarningStatus read after it
    })
    try {
        await camera.connectTransport()
        await camera.send(camera.registry.operations.GetDevicePropDesc, { DevicePropCode: 0x500f })
        await camera.send(camera.registry.operations.SetDevicePropValue, { DevicePropCode: 0x500f }, uint(2, 800))
        await camera.send(camera.registry.operations.GetObjectInfo, { ObjectHandle: 0x1234 })
        await camera.send(camera.registry.operations.GetPartialObject, { ObjectHandle: 0x1234, Offset: 0, MaxBytes: 16 })
        await camera.send(camera.registry.operations.ChangeAfArea, { X: 3000, Y: 2000 })
        const entries = saved.map(item => item.entry)
        // Every data and response entry says which command it answers.
        const answers = entries.filter(entry => (entry.kind === 'response' || entry.kind === 'data') && !entry.protocol)
        expect(answers.length).toBeGreaterThan(5)
        for (const entry of answers) {
            const command = entries.find(other => other.kind === 'command' && !other.protocol && other.transactionId === entry.transactionId)
            expect(entry.commandCode).toBe(command.code)
        }
        const evidence = entries.filter(entry => entry.protocol).map(entry => entry.protocol)
        expect(evidence).toContainEqual(expect.objectContaining({
            type: 'property-write', property: 0x500f, dataType: 4, requested: 800, prior: 400, outcome: 'response', response: 0x2001 }))
        expect(evidence).toContainEqual(expect.objectContaining({ type: 'object-info', format: 0x3801, size: 0xffffffff, captureDate: '20261125T101500' }))
        expect(evidence).toContainEqual(expect.objectContaining({ type: 'transfer', offset: 0, requestedBytes: 16, receivedBytes: 4 }))
        expect(evidence).toContainEqual(expect.objectContaining({ type: 'focus-point', x: 3000, y: 2000, outcome: 'response', response: 0xa001 }))
        const focus = entries.find(entry => entry.protocol?.type === 'focus-point')
        expect(evidence).toContainEqual({ type: 'warning-status', vendorId: 0x04b0, property: 0xd102, value: 3,
            flags: ['sequence-error', 'battery-exhausted'], operation: 0x9205, transactionId: focus.transactionId })
        expect(JSON.stringify(entries)).not.toMatch(/DSC_0001|4660/) // no file name or handle
        validateContribution({ schema: 'darkgrade.diagnostics/v1', disclosure: 'protocol-metadata-only/v1', id: crypto.randomUUID(),
            camera: saved.at(-1).camera, entries, droppedEntries: 0 })
    } finally { client.close() }
})

test('an inventory read before the vendor driver is chosen is judged against the vendor the DeviceInfo names', () => {
    const registry = createNikonRegistry(true)
    const info = encodedDeviceInfo(registry, { manufacturer: 'Nikon Corporation', operationsSupportedRaw: [0x1001, 0x9205, 0x9201] })
    const unknown = protocolEvidence(0, createPTPRegistry(true), 0x1001, info).filter(item => item.type === 'unknown')
    expect(unknown).toEqual([])
    expect(protocolEvidence(0, createPTPRegistry(true), 0x1001, info)[0]).toMatchObject({ type: 'inventory', vendorId: 0x04b0 })
})

test('a session spans a driver replacing another on the same connection, and observing an open connection says so', async () => {
    const { client, saved } = await telemetryClient()
    const { transport } = answeringTransport(command => [ptpContainer(3, 0x2001, command.transactionId)], { connected: false })
    const logger = new Logger()
    const discovery = new GenericCamera(transport, logger)
    try {
        await discovery.connectTransport()
        await discovery.send(discovery.registry.operations.OpenSession, { SessionID: 1 })
        discovery.detachTransportObserver()
        const vendor = new NikonCamera(transport, logger)
        await vendor.connectTransport()
        await vendor.send(vendor.registry.operations.CloseSession, {})
        const entries = saved.map(item => item.entry)
        expect(entries.map(entry => entry.kind)).toEqual(['connect', 'command', 'response', 'command', 'response'])
        expect(new Set(entries.map(entry => entry.sessionId)).size).toBe(1)
        vendor.detachTransportObserver()
        // A transport some earlier code opened without an observer: the session starts by saying so.
        const opened = answeringTransport(command => [ptpContainer(3, 0x2001, command.transactionId)]).transport
        const late = new GenericCamera(opened, logger)
        await late.connectTransport()
        await late.send(late.registry.operations.CloseSession, {})
        expect(saved.slice(entries.length).map(item => item.entry.kind)).toEqual(['attach', 'command', 'response'])
    } finally { client.close() }
})


test("a result the camera carries inside an OK response is recorded: Canon's release that could not focus", async () => {
    const { client, saved } = await telemetryClient()
    const registry = createPTPRegistry(true)
    const canon = new DeviceInfoCodec(registry).encode(encodedDeviceInfo(registry, { manufacturer: 'Canon Inc.', model: 'Canon EOS R8 Mark II' }))
    const results = [1, 0]
    const { transport } = answeringTransport(command => {
        if (command.code === 0x1001) return [ptpContainer(2, 0x1001, command.transactionId, canon), ptpContainer(3, 0x2001, command.transactionId)]
        // RemoteReleaseOn answers OK with its AF/shutter result; CloseSession carries a stray parameter.
        const parameter = command.code === 0x9128 ? results.shift()! : 7
        return [ptpContainer(3, 0x2001, command.transactionId, uint(4, parameter))]
    }, { connected: false })
    const camera = new GenericCamera(transport, new Logger())
    try {
        await camera.connectTransport()
        await camera.send(camera.registry.operations.GetDeviceInfo, {})
        for (let press = 0; press < 2; press++) await camera.send(CanonRemoteReleaseOn, { ReleaseMode: 'FOCUS', AFMode: 'AF' })
        await camera.send(camera.registry.operations.CloseSession, {})
        const entries = saved.map(item => item.entry)
        const responses = entries.filter(entry => entry.kind === 'response' && !entry.protocol)
        expect(responses.map(entry => [entry.commandCode, entry.resultCode])).toEqual([
            [0x1001, undefined], [0x9128, 1], [0x9128, 0], [0x1003, undefined]])
        validateContribution({ schema: 'darkgrade.diagnostics/v1', disclosure: 'protocol-metadata-only/v1', id: crypto.randomUUID(),
            camera: saved.at(-1).camera, entries, droppedEntries: 0 })
        expect(() => validateContribution({ schema: 'darkgrade.diagnostics/v1', disclosure: 'protocol-metadata-only/v1',
            id: crypto.randomUUID(), camera: saved.at(-1).camera, droppedEntries: 0,
            entries: [{ ...responses[1], kind: 'data' }] })).toThrow(/Invalid diagnostic entry/)
    } finally { client.close() }
})

test('Sony writes keep the value seen before them, and its AF-area control is recorded as a position', () => {
    const operations = createSonyRegistry(true).operations
    const subject = { dataType: 2, current: 2, observedAt: 1_000 } // SubjectRecognitionInAF On, read earlier
    const observed = (property: number) => (property === 0xd157 ? subject : undefined)
    const [write] = requestEvidence(0x054c, operations.SDIO_SetExtDevicePropValue, { DevicePropCode: 0xd157 }, Uint8Array.of(1), 9,
        { code: 0x2001 }, observed, 1_250)
    expect(write).toMatchObject({ type: 'property-write', property: 0xd157, requested: 1, prior: 2, priorAgeMilliseconds: 250 })
    const packed = new Uint8Array(4)
    new DataView(packed.buffer).setUint32(0, (320 << 16) | 240, true)
    expect(requestEvidence(0x054c, operations.SDIO_ControlDevice, { sdiControlCode: 0xd2dc }, packed, 10, undefined, observed, 0))
        .toEqual([{ type: 'focus-point', vendorId: 0x054c, x: 320, y: 240, transactionId: 10, outcome: 'error' }])
    // The live-view frame is read many times a second; it is no transfer worth recording.
    expect(requestEvidence(0x054c, operations.GetObject, { ObjectHandle: 0xffffc002 }, undefined, 11,
        { code: 0x2001, data: new Uint8Array(8) }, observed, 0)).toEqual([])
})
