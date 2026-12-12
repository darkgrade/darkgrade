/**
 * Regression tests for failures a misbehaving camera or cable produces: stalls, broken container
 * framing, late replies, DeviceBusy storms, malformed datasets and vanished transports. Each test
 * scripts the exact bytes on a stub transport; none of this is recorded camera behaviour.
 */
import { NikonCamera } from '@vendors/nikon/nikon-camera'
import { CanonCamera } from '@vendors/canon/canon-camera'
import { SonyCamera } from '@vendors/sony/sony-camera'
import { GenericCamera } from '@vendors/generic/generic-camera'
import { Camera } from '@camera/index'
import { Logger } from '@core/logger'
import {
    PTPDecodeError,
    PTPDisconnectedError,
    PTPProtocolError,
    PTPRecoveryRequiredError,
    PTPResponseError,
    PTPTimeoutError,
} from '@core/ptp-errors'
import { SDIO_GetPartialLargeObject } from '@vendors/sony/definitions/sony-operation-definitions'
import type { OperationDefinition } from '@ptp/types/operation'
import { TransportType } from '@transport/interfaces/transport-types'
import type { PTPEvent, TransportInterface } from '@transport/interfaces/transport.interface'
import { IPTransport } from '@transport/ip/ip-transport'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { protocolSession } from '@camera/protocol-session'

const CONTAINER = { command: 1, data: 2, response: 3, event: 4 }

function container(type: number, code: number, transactionId: number, payload: ArrayLike<number> = []): Uint8Array {
    const bytes = new Uint8Array(12 + payload.length)
    const view = new DataView(bytes.buffer)
    view.setUint32(0, bytes.length, true)
    view.setUint16(4, type, true)
    view.setUint16(6, code, true)
    view.setUint32(8, transactionId, true)
    bytes.set(Array.from(payload), 12)
    return bytes
}

const ok = (transactionId: number) => container(CONTAINER.response, 0x2001, transactionId)

interface Command {
    operation: number
    transactionId: number
    parameters: number[]
}

/** Answers each command with whatever `reply` returns; `'stall'` never answers until a reset. */
type Reply = (command: Command, index: number) => Uint8Array[] | 'stall'

class ScriptedTransport implements TransportInterface {
    readonly commands: Command[] = []
    readonly sent: Uint8Array[] = []
    resets = 0
    connected = true
    type = TransportType.USB
    private queue: Uint8Array[] = []
    private stalled: ((error: Error) => void)[] = []
    private handler?: (event: PTPEvent) => void

    constructor(private readonly reply: Reply) {}

    async connect(): Promise<void> {
        this.connected = true
    }
    async disconnect(): Promise<void> {
        this.connected = false
    }
    isConnected(): boolean {
        return this.connected
    }
    getType(): TransportType {
        return this.type
    }
    isLittleEndian(): boolean {
        return true
    }
    on(handler: (event: PTPEvent) => void): void {
        this.handler = handler
    }
    off(): void {
        this.handler = undefined
    }
    emit(event: PTPEvent): void {
        this.handler?.(event)
    }

    async classRequestReset(): Promise<void> {
        this.resets++
        this.queue = []
        for (const reject of this.stalled.splice(0)) reject(new Error('cancelled by device reset'))
    }

    async send(data: Uint8Array): Promise<void> {
        if (!this.connected) throw new Error('stub transport is not connected')
        this.sent.push(data)
        const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
        if (view.getUint16(4, true) !== CONTAINER.command) return
        const parameters: number[] = []
        for (let offset = 12; offset + 4 <= data.length; offset += 4) parameters.push(view.getUint32(offset, true))
        const command = { operation: view.getUint16(6, true), transactionId: view.getUint32(8, true), parameters }
        this.commands.push(command)
        const answer = this.reply(command, this.commands.length - 1)
        this.queue = answer === 'stall' ? [] : [...this.queue, ...answer]
        if (answer === 'stall') this.queue.push(new Uint8Array(0))
    }

    async receive(): Promise<Uint8Array> {
        const next = this.queue.shift()
        if (next === undefined) throw new Error('stub transport has nothing queued')
        if (next.length === 0) return new Promise((_, reject) => this.stalled.push(reject))
        return next
    }
}

const quietLogger = () => new Logger()

function cameraOn(reply: Reply, policy = { timeoutMilliseconds: 50, deviceBusyBackoffMilliseconds: 1 }) {
    const transport = new ScriptedTransport(reply)
    const camera = new GenericCamera(transport, quietLogger())
    camera.configureTransactions(policy)
    return { camera, transport, operations: camera.registry.operations }
}

it('keeps a native preview quantum ahead of the next command; only a Nikon header reaches the decoder', async () => {
    const usb = new ScriptedTransport(({ transactionId }) => [ok(transactionId)])
    const camera = new Camera({ vendorId: 0x04b0, transport: usb })
    const session = protocolSession(camera), driver = session.driver
    if (!(driver instanceof NikonCamera)) throw new Error('Expected Nikon driver')
    driver.sessionId = 7
    vi.spyOn(driver, 'get').mockResolvedValue('ON') // inherited: no StartLiveView or EndLiveView
    const recipe = await session.prepareNativeLiveView()
    expect(recipe).toMatchObject({ operation: 0x9428, parameters: [], layout: { kind: 'ranges', littleEndian: false, image: { offsetAt: 8, lengthAt: 12 }, metadata: { lengthAt: 8 } } })
    const header = new Uint8Array(56), fields = new DataView(header.buffer)
    fields.setUint32(8, 56); fields.setUint32(12, 1024) // advertised JPEG is never passed to JS
    for (const [at, size] of [[16, 100], [18, 100], [48, 20], [50, 10], [52, 75], [54, 25]]) fields.setUint16(at, size)
    let entered!: () => void, release!: () => void
    const reserved = new Promise<void>(resolve => { entered = resolve })
    const gate = new Promise<void>(resolve => { release = resolve })
    const frame = session.readNativeLiveView(async request => {
        expect(request).toMatchObject({ ...recipe, sessionId: 7, transactionId: 1 })
        entered(); await gate
        return { code: 0x2001, metadata: header }
    })
    await reserved
    const command = driver.send(driver.registry.operations.DeviceReady, {})
    await Promise.resolve(); expect(usb.commands).toEqual([])
    release()
    await expect(frame).resolves.toEqual({ code: 0x2001, focusFrames: [{ kind: 'focus', focused: false, centerX: .75, centerY: .25, width: .2, height: .1 }] })
    await command
    expect(usb.commands).toEqual([{ operation: 0x90c8, parameters: [], transactionId: 2 }])
    const busy = { code: 0x2019, metadata: new Uint8Array() }
    await expect(session.readNativeLiveView(async () => busy)).resolves.toEqual({ code: busy.code, focusFrames: [] })
    await expect(session.readNativeLiveView(async () => ({ code: 0x2001, metadata: header.subarray(1) }))).rejects.toThrow('metadata length')
    driver.sessionId = null; driver.sessionId = 7 // reconnect with a reused numeric id
    const stale = vi.fn(async () => busy)
    await expect(session.readNativeLiveView(stale)).rejects.toThrow('Prepare')
    expect(stale).not.toHaveBeenCalled()
    await session.prepareNativeLiveView(); await session.stopNativeLiveView()
    await expect(session.readNativeLiveView(stale)).rejects.toThrow('Prepare')
    expect(usb.commands).toHaveLength(1)
})

it('rearms Nikon after a native NotLiveView response on the same queue, with a bounded retry', async () => {
    const usb = new ScriptedTransport(({ transactionId }) => [ok(transactionId)])
    const session = protocolSession(new Camera({ vendorId: 0x04b0, transport: usb }))
    const driver = session.driver
    if (!(driver instanceof NikonCamera)) throw new Error('Expected Nikon')
    driver.sessionId = 1
    vi.spyOn(driver, 'get').mockResolvedValue('ON')
    const recipe = await session.prepareNativeLiveView()
    expect(recipe.busyCodes).toContain(0xa00b)
    const ids: number[] = []
    const tick = (code: number) => session.readNativeLiveView(async request => {
        ids.push(request.transactionId); return { code, metadata: new Uint8Array() }
    })
    await tick(0xa00b); await tick(0x2001); await tick(0xa00b); await tick(0xa00b)
    await expect(tick(0xa00b)).rejects.toThrow('two restarts')
    expect(ids).toEqual([1, 4, 5, 8, 11])
    expect(usb.commands.map(c => c.operation)).toEqual(Array(3).fill([0x9201, 0x90c8]).flat())
    await session.stopNativeLiveView()
    expect(usb.commands.slice(-2).map(c => c.operation)).toEqual([0x9202, 0x90c8])
})

it('retains all five rejected Canon write attempts with their exact transaction IDs', async () => {
    // Replay the observed response pattern, not an invented R8 property dump.
    // 0xd1b8 is the test's explicit request; the original upload omitted that payload.
    const transport = new ScriptedTransport(command => [container(CONTAINER.response, 0x2019, command.transactionId)])
    const camera = new CanonCamera(transport, quietLogger())
    const evidence: any[] = []
    const stop = camera.observeProfile('a2e40c0c-4695-4e0a-a80b-b63caac50001', entry => evidence.push(entry))
    try {
        await expect(camera.set(camera.registry.properties.CanonRecordStatus, 'CARD')).rejects.toMatchObject({ code: 0x2019 })
        expect(evidence).toHaveLength(5)
        expect(evidence.map(entry => entry.transactionId)).toEqual(transport.commands.map(command => command.transactionId))
        expect(evidence.every(entry => entry.type === 'property-write' && entry.property === 0xd1b8 &&
            entry.requested === 4 && entry.response === 0x2019 && entry.outcome === 'response')).toBe(true)
        expect(transport.resets).toBe(0)
    } finally { stop() }
})

describe('Sony partial-image data container opcode', () => {
    it.each([0x9211, 0x101b])('accepts opcode 0x%s only on the matching extended download', async code => {
        const { camera } = cameraOn(({ transactionId }) => [
            container(CONTAINER.data, code, transactionId, [1, 2, 3, 4]), ok(transactionId),
        ])
        const result = await camera.send(SDIO_GetPartialLargeObject,
            { ObjectHandle: 1, OffsetLower: 0, OffsetUpper: 0, MaxBytes: 4 })
        expect(result.data).toEqual(Uint8Array.of(1, 2, 3, 4))
    })
})

/** A DeviceInfo dataset with every list empty and the given model string. */
function deviceInfo(model = 'Stub'): number[] {
    const string = (text: string) =>
        text.length === 0
            ? [0]
            : [text.length + 1, ...[...text].flatMap(character => [character.charCodeAt(0), 0]), 0, 0]
    const emptyArray = [0, 0, 0, 0]
    return [
        100,
        0, // StandardVersion
        0,
        0,
        0,
        0, // VendorExtensionID
        0,
        0, // VendorExtensionVersion
        ...string(''),
        0,
        0, // FunctionalMode
        ...emptyArray,
        ...emptyArray,
        ...emptyArray,
        ...emptyArray,
        ...emptyArray,
        ...string('Stub'),
        ...string(model),
        ...string('1.0'),
        ...string('1'),
    ]
}

describe('transaction timeouts', () => {
    const OPEN_SESSION = 0x1002
    const GET_DEVICE_INFO = 0x1001
    /** OpenSession answers `open` (OK by default); the first GetDeviceInfo stalls, later ones answer. */
    const stallOnceThenAnswer =
        (open: (index: number) => number = () => 0x2001): Reply =>
        (command, index) => {
            if (command.operation === OPEN_SESSION)
                return [container(CONTAINER.response, open(index), command.transactionId)]
            if (index === 1) return 'stall'
            return [
                container(CONTAINER.data, GET_DEVICE_INFO, command.transactionId, deviceInfo()),
                ok(command.transactionId),
            ]
        }

    it('resets a USB transport automatically after a timeout and reopens the session', async () => {
        const { camera, transport, operations } = cameraOn(stallOnceThenAnswer())
        camera.configureTransactions({ minimumThroughputBytesPerSecond: Number.MAX_SAFE_INTEGER })
        await camera.connect()
        const firstSession = camera.sessionId
        await expect(camera.send(operations.GetDeviceInfo, {})).rejects.toBeInstanceOf(PTPTimeoutError)
        const response = await camera.send(operations.GetDeviceInfo, {})
        expect(response.code).toBe(0x2001)
        expect(response.data?.model).toBe('Stub')
        // One still-image class Device Reset Request, then a fresh session before the retried command.
        expect(transport.resets).toBe(1)
        expect(transport.commands.map(command => command.operation)).toEqual([
            OPEN_SESSION,
            GET_DEVICE_INFO,
            OPEN_SESSION,
            GET_DEVICE_INFO,
        ])
        expect(transport.commands[2].parameters[0]).toBe(camera.sessionId)
        expect(camera.sessionId).not.toBe(firstSession)
        expect((await camera.send(operations.GetDeviceInfo, {})).code).toBe(0x2001)
        expect(transport.resets).toBe(1)
    })

    it('keeps the session the camera still holds after the automatic reset', async () => {
        const { camera, transport, operations } = cameraOn(
            stallOnceThenAnswer(index => (index === 0 ? 0x2001 : 0x201e))
        )
        camera.configureTransactions({ minimumThroughputBytesPerSecond: Number.MAX_SAFE_INTEGER })
        await camera.connect()
        const session = camera.sessionId
        await expect(camera.send(operations.GetDeviceInfo, {})).rejects.toBeInstanceOf(PTPTimeoutError)
        expect((await camera.send(operations.GetDeviceInfo, {})).code).toBe(0x2001)
        expect(camera.sessionId).toBe(session)
        expect(transport.resets).toBe(1)
    })

    it('resets without opening a session when none was open', async () => {
        const { camera, transport, operations } = cameraOn((command, index) =>
            index === 0 ? 'stall' : [ok(command.transactionId)]
        )
        camera.configureTransactions({ minimumThroughputBytesPerSecond: Number.MAX_SAFE_INTEGER })
        await expect(camera.send(operations.GetDeviceInfo, {})).rejects.toBeInstanceOf(PTPTimeoutError)
        expect((await camera.send(operations.CloseSession, {})).code).toBe(0x2001)
        expect(transport.resets).toBe(1)
        expect(transport.commands.map(command => command.operation)).toEqual([GET_DEVICE_INFO, 0x1003])
    })

    it('latches PTPRecoveryRequiredError only when the automatic USB reset fails', async () => {
        const { camera, transport, operations } = cameraOn(stallOnceThenAnswer())
        camera.configureTransactions({ minimumThroughputBytesPerSecond: Number.MAX_SAFE_INTEGER })
        await camera.connect()
        const cause = new Error('control transfer stalled')
        const reset = transport.classRequestReset.bind(transport)
        transport.classRequestReset = async () => {
            transport.resets++
            throw cause
        }
        await expect(camera.send(operations.GetDeviceInfo, {})).rejects.toBeInstanceOf(PTPTimeoutError)
        await expect(camera.send(operations.GetDeviceInfo, {})).rejects.toMatchObject({
            name: 'PTPRecoveryRequiredError',
            cause,
        })
        // A failed automatic reset is not retried implicitly; commands stay blocked.
        await expect(camera.send(operations.GetDeviceInfo, {})).rejects.toBeInstanceOf(PTPRecoveryRequiredError)
        expect(transport.resets).toBe(1)
        expect(transport.commands).toHaveLength(2)
        // Disconnect/connect establishes a fresh transport and clears the latch.
        await reset()
        await camera.disconnect()
        await camera.connect()
        expect((await camera.send(operations.GetDeviceInfo, {})).code).toBe(0x2001)
    })

    it.each([
        ['an automatic reset that does not cancel it', /did not settle/, 1,
            (_camera: GenericCamera, transport: ScriptedTransport) => { transport.classRequestReset = async () => { transport.resets++ } }],
        ['a recovery callback that returns without cancelling it', /abandoned transport I\/O is still running/, 0,
            (camera: GenericCamera) => camera.configureTransactions({ recoverTransport: async () => undefined })],
    ] as const)('latches when abandoned I/O outlives %s', async (_label, message, resets, breakRecovery) => {
        const { camera, transport, operations } = cameraOn(stallOnceThenAnswer())
        camera.configureTransactions({
            timeoutMilliseconds: 20,
            minimumThroughputBytesPerSecond: Number.MAX_SAFE_INTEGER,
        })
        await camera.connect()
        const reset = transport.classRequestReset.bind(transport)
        breakRecovery(camera, transport)
        await expect(camera.send(operations.GetDeviceInfo, {})).rejects.toBeInstanceOf(PTPTimeoutError)
        await expect(camera.send(operations.GetDeviceInfo, {})).rejects.toThrow(message)
        await expect(camera.send(operations.GetDeviceInfo, {})).rejects.toBeInstanceOf(PTPRecoveryRequiredError)
        expect(transport.resets).toBe(resets)
        expect(transport.commands).toHaveLength(2)
        await reset()
    })

    it('latches when the camera refuses a new session after the automatic reset', async () => {
        const { camera, transport, operations } = cameraOn(
            stallOnceThenAnswer(index => (index === 0 ? 0x2001 : 0x2002))
        )
        camera.configureTransactions({ minimumThroughputBytesPerSecond: Number.MAX_SAFE_INTEGER })
        await camera.connect()
        await expect(camera.send(operations.GetDeviceInfo, {})).rejects.toBeInstanceOf(PTPTimeoutError)
        await expect(camera.send(operations.GetDeviceInfo, {})).rejects.toThrow(/reopen the session/)
        await expect(camera.send(operations.GetDeviceInfo, {})).rejects.toBeInstanceOf(PTPRecoveryRequiredError)
        expect(transport.resets).toBe(1)
        expect(transport.commands.map(command => command.operation)).toEqual([
            OPEN_SESSION,
            GET_DEVICE_INFO,
            OPEN_SESSION,
        ])
        expect(camera.sessionId).toBeNull()
    })

    it.each([
        ['on transports without a class reset', { type: TransportType.IP, policy: {} }],
        ['when the automatic USB reset is turned off', { type: TransportType.USB, policy: { automaticUSBReset: false } }],
    ] as const)('keeps the latch %s', async (_label, { type, policy }) => {
        const { camera, transport, operations } = cameraOn(() => 'stall')
        transport.type = type
        camera.configureTransactions({ ...policy, minimumThroughputBytesPerSecond: Number.MAX_SAFE_INTEGER })
        await expect(camera.send(operations.GetDeviceInfo, {})).rejects.toBeInstanceOf(PTPTimeoutError)
        await expect(camera.send(operations.CloseSession, {})).rejects.toBeInstanceOf(PTPRecoveryRequiredError)
        expect(transport.resets).toBe(0)
        expect(transport.commands).toHaveLength(1)
        // Only this fixture cleanup cancels the abandoned read.
        await transport.classRequestReset()
    })

    it('preserves a rejected recovery cause and never retries it implicitly', async () => {
        const { camera, transport, operations } = cameraOn(() => 'stall')
        const cause = new Error('recording guard denied recovery')
        let attempts = 0
        camera.configureTransactions({
            minimumThroughputBytesPerSecond: Number.MAX_SAFE_INTEGER,
            recoverTransport: async () => {
                attempts++
                throw cause
            },
        })
        await expect(camera.send(operations.GetDeviceInfo, {})).rejects.toBeInstanceOf(PTPTimeoutError)
        await expect(camera.send(operations.CloseSession, {})).rejects.toMatchObject({
            name: 'PTPRecoveryRequiredError',
            cause,
        })
        await expect(camera.send(operations.CloseSession, {})).rejects.toBeInstanceOf(PTPRecoveryRequiredError)
        expect(attempts).toBe(1)
        expect(transport.resets).toBe(0)
        expect(transport.commands).toHaveLength(1)
        await transport.classRequestReset()
    })

    it('keeps pending recovery exclusive until both recovery and old I/O settle', async () => {
        const { camera, transport, operations } = cameraOn((command, index) =>
            index === 0 ? 'stall' : [ok(command.transactionId)]
        )
        let release!: () => void
        const pending = new Promise<void>(resolve => {
            release = resolve
        })
        let attempts = 0
        camera.configureTransactions({
            timeoutMilliseconds: 20,
            minimumThroughputBytesPerSecond: Number.MAX_SAFE_INTEGER,
            recoverTransport: async () => {
                attempts++
                await pending
                await transport.classRequestReset()
            },
        })
        await expect(camera.send(operations.GetDeviceInfo, {})).rejects.toBeInstanceOf(PTPTimeoutError)
        await expect(camera.send(operations.CloseSession, {})).rejects.toBeInstanceOf(PTPRecoveryRequiredError)
        await expect(camera.disconnect()).rejects.toBeInstanceOf(PTPRecoveryRequiredError)
        await expect(camera.connect()).rejects.toBeInstanceOf(PTPRecoveryRequiredError)
        await expect(camera.send(operations.CloseSession, {})).rejects.toBeInstanceOf(PTPRecoveryRequiredError)
        expect(attempts).toBe(1)
        expect(transport.commands).toHaveLength(1)
        release()
        expect((await camera.send(operations.CloseSession, {})).code).toBe(0x2001)
        expect(transport.resets).toBe(1)
    })

    it('recovers a stalled fixture only through an explicitly authorized synthetic callback', async () => {
        const { camera, transport, operations } = cameraOn((command, index) =>
            index === 0
                ? 'stall'
                : [container(CONTAINER.data, 0x1001, command.transactionId, deviceInfo()), ok(command.transactionId)]
        )
        camera.configureTransactions({ recoverTransport: () => transport.classRequestReset() })
        await expect(camera.send(operations.GetDeviceInfo, {})).rejects.toBeInstanceOf(PTPTimeoutError)
        const response = await camera.send(operations.GetDeviceInfo, {})
        expect(response.code).toBe(0x2001)
        expect(response.data?.model).toBe('Stub')
        // The device was returned to idle before the next transaction (USB still-image Device Reset Request).
        expect(transport.resets).toBe(1)
    })
})

describe('container framing', () => {
    const partialObject = { ObjectHandle: 1, OffsetLower: 0, OffsetUpper: 0, MaxBytes: 1 }
    it.each([
        ['another operation with a matching transaction ID', 0x1008, 0, 'operation-mismatch', false],
        ['an unrelated opcode on the Sony extended download', 0x1009, 0, 'operation-mismatch', true],
        ['a later transaction on the Sony extended download', 0x101b, 1, 'transaction-mismatch', true],
    ] as const)('rejects a data container for %s', async (_label, code, offset, violation, partial) => {
        const { camera, operations } = cameraOn(command => [
            container(CONTAINER.data, code, command.transactionId + offset, deviceInfo()),
            ok(command.transactionId),
        ])
        const sent = partial ? camera.send(SDIO_GetPartialLargeObject, partialObject) : camera.send(operations.GetDeviceInfo, {})
        await expect(sent).rejects.toMatchObject({ violation })
    })

    it('uses one receive deadline across stale packets', async () => {
        const { camera, transport, operations } = cameraOn(command =>
            command.operation === 0x1002
                ? [ok(command.transactionId)]
                : [...Array.from({ length: 8 }, () => ok(command.transactionId - 1)), ok(command.transactionId)]
        )
        camera.configureTransactions({
            timeoutMilliseconds: 30,
            minimumThroughputBytesPerSecond: Number.MAX_SAFE_INTEGER,
        })
        await camera.send(operations.OpenSession, { SessionID: 1 })
        const originalReceive = transport.receive.bind(transport)
        transport.receive = async () => {
            await new Promise(resolve => setTimeout(resolve, 18))
            return originalReceive()
        }
        const start = Date.now()
        await expect(camera.send(operations.CloseSession, {})).rejects.toBeInstanceOf(PTPTimeoutError)
        expect(Date.now() - start).toBeLessThan(120)
    })

    it('keeps transaction IDs unsigned through the sign boundary and skips zero on wrap', async () => {
        const { camera, transport, operations } = cameraOn(command => [ok(command.transactionId)])
        Reflect.set(camera, 'transactionId', 0x7fffffff)
        await camera.send(operations.CloseSession, {})
        await camera.send(operations.CloseSession, {})
        Reflect.set(camera, 'transactionId', 0xffffffff)
        await camera.send(operations.CloseSession, {})
        await camera.send(operations.CloseSession, {})
        expect(transport.commands.map(command => command.transactionId)).toEqual([0x80000000, 0x80000001, 1, 2])
    })

    it('rejects a container shorter than its declared length', async () => {
        const { camera, operations } = cameraOn(command => [
            container(CONTAINER.data, 0x1001, command.transactionId, deviceInfo()).slice(0, 20),
            ok(command.transactionId),
        ])
        const failure = camera.send(operations.GetDeviceInfo, {})
        await expect(failure).rejects.toBeInstanceOf(PTPProtocolError)
        await expect(failure).rejects.toMatchObject({ violation: 'truncated-container' })
    })

    it('ignores bytes after the declared container length', async () => {
        const { camera, operations } = cameraOn(command => [
            Uint8Array.from([
                ...container(CONTAINER.data, 0x1001, command.transactionId, deviceInfo('Oversized')),
                0xee,
                0xee,
            ]),
            ok(command.transactionId),
        ])
        const response = await camera.send(operations.GetDeviceInfo, {})
        expect(response.data?.model).toBe('Oversized')
    })

    it('rejects a reply for a transaction that has not happened yet, including 0xFFFFFFFF', async () => {
        for (const offset of [1, 1000]) {
            const { camera, operations } = cameraOn(command => [ok(command.transactionId + offset)])
            await expect(camera.send(operations.CloseSession, {})).rejects.toMatchObject({
                violation: 'transaction-mismatch',
            })
        }
        const { camera, operations } = cameraOn(() => [ok(0xffffffff)])
        await expect(camera.send(operations.CloseSession, {})).rejects.toMatchObject({
            violation: 'transaction-mismatch',
        })
    })

    it('discards a late reply from an earlier transaction and returns this transaction’s reply', async () => {
        const { camera, operations } = cameraOn(command =>
            command.operation === 0x1002
                ? [ok(command.transactionId)]
                : [
                      ok(command.transactionId - 1),
                      container(CONTAINER.data, 0x1001, command.transactionId, deviceInfo('Late')),
                      ok(command.transactionId),
                  ]
        )
        await camera.send(operations.OpenSession, { SessionID: 1 })
        const response = await camera.send(operations.GetDeviceInfo, {})
        expect(response.code).toBe(0x2001)
        expect(response.data?.model).toBe('Late')
    })

    it('accepts transaction 0 only on a CloseSession response (Leica behaviour noted in libgphoto2)', async () => {
        const { camera, operations } = cameraOn(() => [ok(0)])
        expect((await camera.send(operations.CloseSession, {})).code).toBe(0x2001)
        await expect(camera.send(operations.PowerDown, {})).rejects.toMatchObject({ violation: 'transaction-mismatch' })
    })

    it('rejects a data container where the response belongs, and an event container in the data phase', async () => {
        const typedAsData = cameraOn(command => [container(CONTAINER.data, 0x2001, command.transactionId)])
        await expect(typedAsData.camera.send(typedAsData.operations.CloseSession, {})).rejects.toMatchObject({
            violation: 'unexpected-container-type',
        })
        const typedAsEvent = cameraOn(command => [
            container(CONTAINER.event, 0x1001, command.transactionId, deviceInfo()),
        ])
        await expect(typedAsEvent.camera.send(typedAsEvent.operations.GetDeviceInfo, {})).rejects.toMatchObject({
            violation: 'unexpected-container-type',
        })
    })

    it('reports a dataset that overruns its container as PTPDecodeError after draining the response', async () => {
        const broken = deviceInfo()
        broken[8] = 0xff // VendorExtensionDesc claims 255 characters
        const { camera, transport, operations } = cameraOn(command =>
            command.operation === 0x1001
                ? [container(CONTAINER.data, 0x1001, command.transactionId, broken), ok(command.transactionId)]
                : [ok(command.transactionId)]
        )
        await expect(camera.send(operations.GetDeviceInfo, {})).rejects.toBeInstanceOf(PTPDecodeError)
        expect((await camera.send(operations.CloseSession, {})).code).toBe(0x2001)
        expect(transport.commands.map(command => command.transactionId)).toEqual([1, 2])
    })
})

describe('DeviceBusy', () => {
    it('retries standard operations with backoff until the camera is ready', async () => {
        const { camera, transport, operations } = cameraOn((command, index) =>
            index < 3 ? [container(CONTAINER.response, 0x2019, command.transactionId)] : [ok(command.transactionId)]
        )
        expect((await camera.send(operations.InitiateCapture, {})).code).toBe(0x2001)
        // Every retry is a new transaction with the next transaction ID.
        expect(transport.commands.map(command => command.transactionId)).toEqual([1, 2, 3, 4])
    })

    describe('backoff', () => {
        afterEach(() => vi.useRealTimers())

        async function busyStorm(policy: Parameters<GenericCamera['configureTransactions']>[0]) {
            vi.useFakeTimers()
            const { camera, transport, operations } = cameraOn(command => [
                container(CONTAINER.response, 0x2019, command.transactionId),
            ])
            camera.configureTransactions({ deviceBusyBackoffMilliseconds: 50, ...policy })
            const delays: number[] = []
            const wait = (camera as any).waitMs.bind(camera)
            ;(camera as any).waitMs = (milliseconds: number) => (delays.push(milliseconds), wait(milliseconds))
            const startedAt = Date.now()
            const sent = camera.send(operations.InitiateCapture, {})
            await vi.runAllTimersAsync()
            return { code: (await sent).code, delays, elapsed: Date.now() - startedAt, transport }
        }

        it('doubles each delay and stops within the two-second budget', async () => {
            const { code, delays, elapsed, transport } = await busyStorm({ timeoutMilliseconds: 30_000 })
            expect(code).toBe(0x2019)
            expect(delays).toEqual([50, 100, 200, 400, 800, 450])
            expect(elapsed).toBeLessThanOrEqual(2_000)
            expect(transport.commands).toHaveLength(7)
        })

        it('keeps deviceBusyRetries as the retry count', async () => {
            const { delays, transport } = await busyStorm({ timeoutMilliseconds: 30_000, deviceBusyRetries: 1 })
            expect(delays).toEqual([50])
            expect(transport.commands).toHaveLength(2)
        })

        it('ends retries when the budget is spent even with retries left', async () => {
            const { delays } = await busyStorm({ timeoutMilliseconds: 30_000, deviceBusyRetries: 32, deviceBusyBudgetMilliseconds: 300 })
            expect(delays).toEqual([50, 100, 150])
        })
    })

    it('leaves vendor operations alone: their busy answers carry vendor meaning', async () => {
        const { camera, transport } = cameraOn(command => [
            container(CONTAINER.response, 0x2019, command.transactionId),
        ])
        const vendorOperation = {
            code: 0x9128,
            name: 'VendorRelease',
            description: 'test',
            dataDirection: 'none',
            operationParameters: [],
            responseParameters: [],
        } as const satisfies OperationDefinition
        expect((await camera.send(vendorOperation, {})).code).toBe(0x2019)
        expect(transport.commands).toHaveLength(1)
    })
})

describe('local failures and vanished transports', () => {
    it('rejects invalid transaction policies before any camera command', () => {
        const { camera, transport } = cameraOn(command => [ok(command.transactionId)])
        for (const timeoutMilliseconds of [0, -1, NaN, Infinity, 0x80000000])
            expect(() => camera.configureTransactions({ timeoutMilliseconds })).toThrow()
        for (const deviceBusyRetries of [-1, 0.5, 33])
            expect(() => camera.configureTransactions({ deviceBusyRetries })).toThrow()
        for (const deviceBusyBudgetMilliseconds of [-1, 0.5, Infinity])
            expect(() => camera.configureTransactions({ deviceBusyBudgetMilliseconds })).toThrow()
        expect(() => camera.configureTransactions({ minimumThroughputBytesPerSecond: 0 })).toThrow()
        expect(() => camera.configureTransactions({ automaticUSBReset: 'yes' as unknown as boolean })).toThrow()
        expect(transport.sent).toHaveLength(0)
    })

    it('permits an explicit new connection after closing a tainted transport without another command', async () => {
        const { camera, transport, operations } = cameraOn((command, index) =>
            index === 0 ? 'stall' : [ok(command.transactionId)]
        )
        camera.configureTransactions({ minimumThroughputBytesPerSecond: Number.MAX_SAFE_INTEGER })
        await expect(camera.send(operations.GetDeviceInfo, {})).rejects.toBeInstanceOf(PTPTimeoutError)
        await camera.disconnect()
        expect(transport.commands).toHaveLength(1)
        // The fixture's reset explicitly settles its old read; it isn't library recovery.
        await transport.classRequestReset()
        await camera.connect()
        expect(transport.commands.map(command => command.operation)).toEqual([0x1001, 0x1002])
    })

    it('refuses a data-in operation without data before sending its command or spending a transaction ID', async () => {
        const { camera, transport, operations } = cameraOn(command => [ok(command.transactionId)])
        await expect(camera.send(operations.SetDevicePropValue, { DevicePropCode: 0x5005 })).rejects.toThrow(
            'Data required'
        )
        expect(transport.sent).toHaveLength(0)
        await camera.send(operations.CloseSession, {})
        expect(transport.commands[0]?.transactionId).toBe(1)
    })

    it('raises PTPDisconnectedError without spending a transaction ID when the transport is gone', async () => {
        const { camera, transport, operations } = cameraOn(command => [ok(command.transactionId)])
        transport.connected = false
        await expect(camera.send(operations.GetDeviceInfo, {})).rejects.toBeInstanceOf(PTPDisconnectedError)
        transport.connected = true
        await camera.send(operations.CloseSession, {})
        expect(transport.commands[0]?.transactionId).toBe(1)
    })

    it.each([GenericCamera, CanonCamera])('%s disconnects cleanly, more than once, after the camera has vanished', async CameraType => {
        const transport = new ScriptedTransport(command => [ok(command.transactionId)])
        const camera = new CameraType(transport, quietLogger())
        camera.sessionId = 7
        transport.connected = false
        await expect(camera.disconnect()).resolves.toBeUndefined()
        await expect(camera.disconnect()).resolves.toBeUndefined()
        expect(camera.sessionId).toBeNull()
        expect(transport.sent).toHaveLength(0)
    })

    it('releases the transport even when CloseSession fails', async () => {
        const { camera, transport } = cameraOn(command => [ok(command.transactionId)])
        camera.sessionId = 41
        const failure = new Error('USB gone during CloseSession')
        vi.spyOn(camera, 'send').mockRejectedValue(failure)
        const disconnect = vi.spyOn(transport, 'disconnect')
        await expect(camera.disconnect()).rejects.toBe(failure)
        expect(disconnect).toHaveBeenCalledOnce()
        expect(camera.sessionId).toBeNull()
    })

    it('retains session and transport cleanup errors independently', async () => {
        const { camera, transport } = cameraOn(command => [ok(command.transactionId)])
        camera.sessionId = 41
        const sessionError = new Error('session close failed')
        const transportError = new Error('handle close failed')
        vi.spyOn(camera, 'send').mockRejectedValue(sessionError)
        vi.spyOn(transport, 'disconnect').mockRejectedValue(transportError)
        const failure = await camera.disconnect().catch(error => error)
        expect(failure).toBeInstanceOf(AggregateError)
        expect(failure.errors).toEqual([sessionError, transportError])
        expect(camera.sessionId).toBeNull()
    })
})

describe('session and responses', () => {
    const answering = (codes: number[]): Reply => (command, index) =>
        [container(CONTAINER.response, codes[index] ?? 0x2001, command.transactionId)]

    it.each([
        ['refuses', [0x201e, 0x2001, 0x200f], false],
        ['accepts', [0x201e, 0x2001, 0x2001], true],
    ] as const)('reopens over an existing session and reports whether the camera %s it', async (_label, codes, opened) => {
        const { camera } = cameraOn(answering([...codes]))
        const connected = camera.connect()
        if (opened) await connected
        else await expect(connected).rejects.toThrow('OpenSession failed')
        expect(camera.sessionId === null).toBe(!opened)
    })

    it('does not open over a session that failed to close', async () => {
        const { camera, transport } = cameraOn(answering([0x201e, 0x2002]))
        await expect(camera.connect()).rejects.toThrow('CloseSession failed')
        expect(transport.commands.map(command => command.operation)).toEqual([0x1002, 0x1003])
    })

    it('reports a busy GetDeviceInfo during property listing as PTPResponseError, not a TypeError', async () => {
        const { camera } = cameraOn(command => [container(CONTAINER.response, 0x2019, command.transactionId)], {
            timeoutMilliseconds: 50,
            deviceBusyBackoffMilliseconds: 1,
        })
        await expect(camera.getStandardPropertyStates()).rejects.toBeInstanceOf(PTPResponseError)
    })

    it('passes the transaction policy from Camera options to the vendor camera', async () => {
        const transport = new ScriptedTransport(() => 'stall')
        const camera = new Camera({
            transport,
            transactionPolicy: { timeoutMilliseconds: 20 },
        })
        await expect(protocolSession(camera).send(protocolSession(camera).driver.registry.operations.GetDeviceInfo, {})).rejects.toBeInstanceOf(
            PTPTimeoutError
        )
    })
})

describe('library objects stay out of the host process', () => {
    it('an IPTransport created without a logger installs no process-wide handlers', () => {
        const before = process.listenerCount('uncaughtException') + process.listenerCount('unhandledRejection')
        new IPTransport({ address: '127.0.0.1' })
        new IPTransport({ address: '127.0.0.1' })
        expect(process.listenerCount('uncaughtException') + process.listenerCount('unhandledRejection')).toBe(before)
    })
})


describe('vendor reconnect after a failed transaction', () => {
    it.each([CanonCamera, SonyCamera])('%s clears taint only after reopening the transport', async CameraType => {
        let broken = true
        const transport = new ScriptedTransport(command => {
            if (broken) return [container(CONTAINER.response, 0x2001, command.transactionId + 1000)]
            if (command.operation === 0x1001)
                return [container(CONTAINER.data, command.operation, command.transactionId, deviceInfo('Fresh')), ok(command.transactionId)]
            // Refuse the vendor handshake: connection must reach this reply, rather than an old recovery error.
            return [container(CONTAINER.response, 0x2005, command.transactionId)]
        })
        const camera = new CameraType(transport, quietLogger())
        camera.configureTransactions({ timeoutMilliseconds: 20, automaticUSBReset: false })
        await expect(camera.send(camera.registry.operations.GetDeviceInfo, {})).rejects.toBeInstanceOf(PTPProtocolError)
        await expect(camera.connect()).rejects.toBeInstanceOf(PTPRecoveryRequiredError)
        await camera.disconnect().catch(() => undefined)
        broken = false
        await camera.connect().catch(error => expect(error).not.toBeInstanceOf(PTPRecoveryRequiredError))
        const response = await camera.send(camera.registry.operations.GetDeviceInfo, {})
        expect(response.data?.model).toBe('Fresh')
        await camera.disconnect().catch(() => undefined)
    })
})

/** Sony's 0x9202 dataset: UINT16 version, then counted UINT16 property and control codes. */
function sonyExtendedDeviceInfo(version: number, propertyCodes: number[] = [0x5007], controlCodes: number[] = [0xd2c1]) {
    const bytes = new Uint8Array(2 + 4 + propertyCodes.length * 2 + 4 + controlCodes.length * 2)
    const view = new DataView(bytes.buffer)
    view.setUint16(0, version, true)
    let offset = 2
    for (const codes of [propertyCodes, controlCodes]) {
        view.setUint32(offset, codes.length, true)
        offset += 4
        for (const code of codes) {
            view.setUint16(offset, code, true)
            offset += 2
        }
    }
    return bytes
}

describe('Sony connect handshake', () => {
    const SDIO_CONNECT = 0x9201
    const SDIO_GET_EXT_DEVICE_INFO = 0x9202

    function sonyOn(options: { refusedVersions?: number[]; extendedInfo?: Uint8Array } = {}) {
        const transport = new ScriptedTransport(command => {
            if (command.operation !== SDIO_GET_EXT_DEVICE_INFO) return [ok(command.transactionId)]
            const announced = command.parameters[0]
            if (options.refusedVersions?.includes(announced))
                return [container(CONTAINER.response, 0x2006, command.transactionId)]
            const dataset = options.extendedInfo ?? sonyExtendedDeviceInfo(announced === 300 ? 0x012c : 0x00c8)
            return [container(CONTAINER.data, command.operation, command.transactionId, dataset), ok(command.transactionId)]
        })
        const camera = new SonyCamera(transport, quietLogger())
        camera.configureTransactions({ timeoutMilliseconds: 50 })
        camera.refreshPropertyStates = async () => []
        const set = vi.fn(async () => undefined)
        camera.set = set as typeof camera.set
        return { camera, transport, set }
    }
    const handshake = (transport: ScriptedTransport) =>
        transport.commands.filter(command => [SDIO_CONNECT, SDIO_GET_EXT_DEVICE_INFO].includes(command.operation))
            .map(command => [command.operation, ...command.parameters])

    it('announces 3.00, records the version the camera returns and clears it on disconnect', async () => {
        const { camera, transport } = sonyOn()
        await camera.connect()
        expect(handshake(transport)).toEqual([
            [SDIO_CONNECT, 1, 0, 0], [SDIO_CONNECT, 2, 0, 0], [SDIO_GET_EXT_DEVICE_INFO, 300, 1], [SDIO_CONNECT, 3, 0, 0],
        ])
        expect(camera.sdioProtocolVersion).toBe(300)
        await camera.disconnect()
        expect(camera.sdioProtocolVersion).toBeUndefined()
    })

    it('restarts the handshake announcing 2.00 when 3.00 is refused', async () => {
        const { camera, transport } = sonyOn({ refusedVersions: [300] })
        await camera.connect()
        expect(handshake(transport)).toEqual([
            [SDIO_CONNECT, 1, 0, 0], [SDIO_CONNECT, 2, 0, 0], [SDIO_GET_EXT_DEVICE_INFO, 300, 1],
            [SDIO_CONNECT, 1, 0, 0], [SDIO_CONNECT, 2, 0, 0], [SDIO_GET_EXT_DEVICE_INFO, 200], [SDIO_CONNECT, 3, 0, 0],
        ])
        expect(camera.sdioProtocolVersion).toBe(200)
    })

    it('fails naming both versions when 3.00 and 2.00 are refused', async () => {
        const { camera, transport } = sonyOn({ refusedVersions: [300, 200] })
        const failure = camera.connect()
        await expect(failure).rejects.toBeInstanceOf(PTPResponseError)
        await expect(failure).rejects.toThrow('refused initiator versions 3.00 (0x2006) and 2.00 (0x2006)')
        expect(handshake(transport).filter(([operation, phase]) => operation === SDIO_CONNECT && phase === 3)).toEqual([])
        expect(camera.sdioProtocolVersion).toBeUndefined()
    })

    it('stays connected without a version when the accepted dataset is unreadable', async () => {
        const { camera } = sonyOn({ extendedInfo: Uint8Array.of(0x2c, 0x01, 9, 0, 0, 0) })
        await camera.connect()
        expect(camera.sdioProtocolVersion).toBeUndefined()
    })

    it('treats refused host-preference writes as warnings, but not transport failures', async () => {
        const refused = sonyOn()
        refused.set.mockRejectedValue(new PTPResponseError(0x2005))
        await expect(refused.camera.connect()).resolves.toBeUndefined()
        expect(refused.set).toHaveBeenCalledTimes(2)

        const timedOut = sonyOn()
        timedOut.set.mockRejectedValue(new PTPTimeoutError('response', 50, {}))
        await expect(timedOut.camera.connect()).rejects.toBeInstanceOf(PTPTimeoutError)
        expect(timedOut.set).toHaveBeenCalledTimes(1)
    })
})
