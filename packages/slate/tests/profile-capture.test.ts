import { Camera } from '@camera/index'
import type { RawCompression } from '@camera/settings/values'
import { SonyCamera } from '@vendors/sony/sony-camera'
import { runBenchmark } from '@workflows/telemetry-benchmark'
import { protocolEvidence, propertyWriteEvidence, stateSnapshotEvidence } from '@vendors/protocol-evidence'
import { DeviceInfoCodec, type DeviceInfo } from '@ptp/datasets/device-info-dataset'
import { createPTPRegistry, createNikonRegistry } from '@vendors/registry'
import { TransportType } from '@transport/interfaces/transport.interface'
import { recordPtpTransport, type CapturedPtpTransaction } from '@transport/ptp-trace'
import {
    captureCameraProfile,
    redactDeviceInfoSerial,
    sanitizeProfileTransaction,
    type ProfileObservation,
} from '@vendors/profile-capture'
import { GenericCamera } from '@vendors/generic/generic-camera'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { answeringTransport, ptpContainer } from '@tests/fixtures/ptp-wire'
import { qualifyProfileProperty } from '@vendors/profile-qualification'
import { configureSlateTelemetry } from '@core/telemetry'
import { createApplicationDiagnostics } from '@contribute/application'
import { protocolSession } from '@camera/protocol-session'

const codecs = createPTPRegistry(true).codecs
it('retains numeric Canon write intent and rejection without inventing a readback or retaining opaque bytes', () => {
    const backing = new Uint8Array(32)
    const data = backing.subarray(5, 17)
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
    view.setUint32(0, 12, true)
    view.setUint32(4, 0xd1b8, true)
    view.setUint32(8, 4, true)
    expect(propertyWriteEvidence(0x04a9, 0x9110, data, 23, 0x2019)).toEqual({
        type: 'property-write', vendorId: 0x04a9, property: 0xd1b8, dataType: 6,
        requested: 4, transactionId: 23, outcome: 'response', response: 0x2019,
    })
    expect(propertyWriteEvidence(0x04a9, 0x9110, data, 24)).toMatchObject({ outcome: 'error' })
    expect(propertyWriteEvidence(0x054c, 0x9110, data, 23, 0x2001)).toBeUndefined()
    expect(propertyWriteEvidence(0x04a9, 0x100d, data, 23, 0x2001)).toBeUndefined()
    expect(propertyWriteEvidence(0x04a9, 0x9110, backing, 23, 0x2001)).toBeUndefined()
    view.setUint32(4, 0xd115, true)
    expect(propertyWriteEvidence(0x04a9, 0x9110, data, 23, 0x2001)).toBeUndefined()
    view.setUint32(4, 0xd11c, true)
    expect(propertyWriteEvidence(0x04a9, 0x9110, data, 23, 0x2001)).toMatchObject({ property: 0xd11c })
    view.setUint32(0, 16, true)
    expect(propertyWriteEvidence(0x04a9, 0x9110, data, 23, 0x2001)).toBeUndefined()
})
it('initial generic discovery recognizes vendor definitions without borrowing another vendor’s codes', () => {
    const data={operationsSupportedRaw:[0x9209,0x9fff],eventsSupportedRaw:[],devicePropertiesSupported:[]}
    const sony=protocolEvidence(0x054c,createPTPRegistry(true),0x1001,data)
    expect(sony.filter(item=>item.type==='unknown').map(item=>(item as any).code)).toEqual([0x9fff])
    const generic=protocolEvidence(0,createPTPRegistry(true),0x1001,data)
    expect(generic.filter(item=>item.type==='unknown').map(item=>(item as any).code)).toEqual([0x9209,0x9fff])
})
it('Sony profile storage reads enter transfer mode and restore shooting after a failed read', async () => {
    const calls:string[]=[]
    const instance=Object.assign(Object.create(SonyCamera.prototype),{
        vendorId:0x054c,registry:createPTPRegistry(true),
        observeProfile:()=>()=>{},recordProtocol:()=>{},
        transport:{getType:()=>TransportType.USB},
        prepareStorageRead:async()=>{calls.push('prepare')},
        resumeShooting:async()=>{calls.push('restore')},
    })
    const camera={get driver(){return instance},send:async(operation:any)=>{
        if(operation.code===0x1001)return {code:0x2001,data:identity}
        calls.push('storage')
        throw new Error('Read refused')
    }} as unknown as Camera
    const result=await runBenchmark(camera)
    expect(result.profile.status).toBe('partial')
    expect(calls).toEqual(['prepare','storage','restore'])
})
it('rejects invalid or unintended media recording requests before connecting', async () => {
    for (const extra of [
        { repetitions: 2 },
        { initialize: true, repetitions: 4, liveView: true },
        { initialize: true, takePhoto: { autofocus: false, destination: 'other' } },
        { initialize: true, takePhoto: { autofocus: false, rawCompression: 'lossless' } },
        { liveView: true },
    ]) {
        const source = fixture()
        await expect(captureCameraProfile(source.transport, {
            vendorId: 0x054c, productId: 1, revision: 'test', ...extra,
        } as Parameters<typeof captureCameraProfile>[1])).rejects.toThrow()
        expect(source.commands).toEqual([])
    }
})
const join = (...bytes: Uint8Array[]) => new Uint8Array(bytes.flatMap(bytes => [...bytes]))
const information = new DeviceInfoCodec(createPTPRegistry(true))
const identity: DeviceInfo = {
    standardVersion: 100,
    vendorExtensionID: 0,
    vendorExtensionVersion: 100,
    vendorExtensionDesc: '',
    functionalMode: 0,
    operationsSupportedRaw: [0x1001, 0x1002, 0x1003, 0x1014],
    eventsSupportedRaw: [],
    devicePropertiesSupported: [0x5001, 0x5011],
    captureFormats: [],
    imageFormatsRaw: [],
    manufacturer: 'Bench',
    model: 'Test Body',
    deviceVersion: '1.0',
    serialNumber: 'PRIVATE_SERIAL',
    operationsSupportedDecoded: [],
    eventsSupportedDecoded: [],
    devicePropertiesSupportedDecoded: [],
    imageFormatsDecoded: [],
}
const packet = ptpContainer
function fixture(refuseProperty = false, nikonEventResponse?: number, inventory = identity) {
    const commands: number[] = []
    const eventParameters: number[][] = []
    const replies: Uint8Array[] = []
    const descriptor = join(
        codecs.uint16.encode(0x5001),
        codecs.uint16.encode(4),
        Uint8Array.of(0),
        codecs.uint16.encode(100),
        codecs.uint16.encode(75),
        Uint8Array.of(0)
    )
    const { transport } = answeringTransport(({ type, code, transactionId: id, parameters }) => {
        if (type !== 1) throw new Error('Unexpected settings write')
        commands.push(code)
        if (code === 0x1001) replies.push(packet(2, code, id, information.encode(nikonEventResponse === undefined ? inventory : {
            ...identity, manufacturer: 'Nikon', model: 'Z 6', operationsSupportedRaw: [...identity.operationsSupportedRaw, 0x941c],
        })))
        if (code === 0x1004) replies.push(packet(2, code, id, codecs.uint32.encode(0)))
        if (code === 0x1014 && !refuseProperty) replies.push(packet(2, code, id, descriptor))
        if (code === 0x941c) {
            eventParameters.push(parameters)
            const response = parameters.length ? nikonEventResponse! : 0x2001
            if (response === 0x2001) replies.push(packet(2, code, id, codecs.uint32.encode(0)))
            replies.push(packet(3, response, id))
            return
        }
        replies.push(packet(3, code === 0x1014 && refuseProperty ? 0x200a : 0x2001, id))
    }, { connected: false })
    transport.classRequestReset = async () => {
        throw new Error('Capture must not reset hardware')
    }
    transport.receive = async () => {
        const bytes = replies.shift()
        if (!bytes) throw new Error('Unexpected read')
        return bytes
    }
    return { transport, commands, descriptor, eventParameters }
}
function transaction(operation: number, data: Uint8Array, parameters: number[] = []): CapturedPtpTransaction {
    return { operation, transactionId: 7, parameters, response: { code: 0x2001, parameters: [], data } }
}

afterEach(() => vi.restoreAllMocks())

describe('explicit profile capture', () => {
    it.each([0x2001, 0x2006, 0x2005, 0x200f, 0x2019])('preserves Nikon event refusals except unsupported retention (0x%s)', async response => {
        const { transport, commands, eventParameters } = fixture(false, response)
        const result = await captureCameraProfile(transport, { vendorId: 0x04b0, productId: 1, revision: 'fixture' })
        expect(result.checks.find(check => check.id === 'nikon-events')?.status).toBe(
            response === 0x2001 || response === 0x2006 ? 'pass' : 'error')
        expect(eventParameters).toEqual(response === 0x2006 ? [[1], []] : [[1]])
        expect(commands.at(-1)).toBe(0x1003)
        expect(transport.isConnected()).toBe(false)
    })

    it.each([0x2005, 0x200a, 0x200f, 0x2019])('qualifies older Nikon properties only when the extension is unsupported (0x%s)', async responseCode => {
        let current = '100'
        const operations: number[] = [], writes: string[] = []
        const camera = {
            registry: createNikonRegistry(true),
            send: async (operation: { code: number }) => {
                operations.push(operation.code)
                return operation.code === 0x943a ? { code: responseCode } : {
                    code: 0x2001, data: { devicePropertyCode: 0x500f, currentValueDecoded: current, getSet: 'GET_SET', supportedValuesDecoded: ['100', '200'] },
                }
            },
            set: async (_property: unknown, value: string) => { writes.push(value); current = value },
        }
        const result = qualifyProfileProperty(camera as any, 0x04b0, 0x500f, '200')
        if (responseCode === 0x2005)
            await expect(result).resolves.toMatchObject({ passed: true, restored: true, restoredValue: '100' })
        else await expect(result).rejects.toThrow('Camera did not return a property descriptor')
        expect(writes).toEqual(responseCode === 0x2005 ? ['200', '100'] : [])
        expect(operations.includes(0x1014)).toBe(responseCode === 0x2005)
    })
    it('records a qualified native property with independent reads and restoration after an ambiguous write', async () => {
        let current = '100', ambiguous = false
        const writes: string[] = []
        const camera = {
            registry: createPTPRegistry(true),
            send: async () => ({ code: 0x2001, data: { devicePropertyCode: 0x500f, currentValueDecoded: current, getSet: 'GET_SET', supportedValuesDecoded: ['100', '200'] } }),
            set: async (_property: unknown, value: string) => { writes.push(value); current = value; if (ambiguous && value === '200') throw new Error('Ambiguous response') },
        }
        const passed = await qualifyProfileProperty(camera as any, 0x04b0, 0x500f, '200')
        expect(passed).toMatchObject({ property: 0x500f, passed: true, restored: true, observed: '200', restoredValue: '100' })
        ambiguous = true
        const failed = await qualifyProfileProperty(camera as any, 0x04b0, 0x500f, '200')
        expect(failed).toMatchObject({ passed: false, restored: true, error: 'Ambiguous response' })
        expect(writes).toEqual(['200', '100', '200', '100'])
        await expect(qualifyProfileProperty(camera as any, 0x04b0, 0x5011, 'private')).rejects.toThrow('allowlist')
    })
    it('retains allowlisted native write bytes without retaining unrelated payloads', () => {
        const data = join(codecs.uint32.encode(12), codecs.uint32.encode(0xd103), codecs.uint32.encode(0x50))
        const write = { operation: 0x9110, transactionId: 1, parameters: [], dataFromHost: data, response: { code: 0x2001, parameters: [] } }
        expect(sanitizeProfileTransaction(write, 0x04a9, []).dataFromHost).toBe(Buffer.from(data).toString('hex'))
        const privateWrite = { ...write, dataFromHost: join(codecs.uint32.encode(12), codecs.uint32.encode(0xd115), codecs.uint32.encode(1)) }
        expect(sanitizeProfileTransaction(privateWrite, 0x04a9, []).dataFromHost).toBeUndefined()
        expect(sanitizeProfileTransaction({ ...write, operation: 0x9205, parameters: [0xd21e, 1], dataFromHost: codecs.uint32.encode(800) }, 0x054c, []).dataFromHost).toBe('20030000')
    })
    it("keeps a Nikon's ImageSize descriptor only when every value is a pixel size", () => {
        // Matrix needs it to read a Nikon's photo size; any other text stays out (2026-12-02).
        const ptpString = (value: string) => {
            const units = [...value].map(char => char.charCodeAt(0))
            const bytes = new Uint8Array(1 + (units.length + 1) * 2)
            bytes[0] = units.length + 1
            units.forEach((unit, index) => { bytes[1 + index * 2] = unit & 0xff; bytes[2 + index * 2] = unit >> 8 })
            return bytes
        }
        const descriptor = (values: string[]) => {
            const header = new Uint8Array(7)
            new DataView(header.buffer).setUint32(0, 0x5003, true)
            new DataView(header.buffer).setUint16(4, 0xffff, true)
            header[6] = 1
            const count = new Uint8Array(2)
            new DataView(count.buffer).setUint16(0, values.length, true)
            return join(header, ptpString(values[0]!), ptpString(values[0]!), Uint8Array.of(2), count, ...values.map(ptpString))
        }
        const read = (data: Uint8Array) => ({ operation: 0x943a, transactionId: 3, parameters: [0x5003], response: { code: 0x2001, parameters: [], data } })
        const sizes = descriptor(['6048x4032', '4528x3024', '3024x2016'])
        expect(sanitizeProfileTransaction(read(sizes), 0x04b0, []).response.data).toBe(Buffer.from(sizes).toString('hex'))
        expect(sanitizeProfileTransaction(read(descriptor(['6048x4032', 'Owner name'])), 0x04b0, []).response.data).toBeUndefined()
        expect(sanitizeProfileTransaction(read(sizes), 0x04a9, []).response.data).toBeUndefined()
    })
    it('captures complete identity and numeric descriptors without writes, serials or private text properties', async () => {
        const { transport, commands, descriptor } = fixture()
        const result = await captureCameraProfile(transport, { vendorId: 0x1234, productId: 1, revision: 'fixture' })
        expect(commands).toEqual([0x1002, 0x1001, 0x1014, 0x1003])
        expect(result.schema).toBe('darkgrade.ptp-trace/v1')
        expect(result.mode).toBe('read-only')
        expect(result.checks.every(check => check.status === 'pass')).toBe(true)
        expect(result.skippedIncomplete).toBe(0)
        const info = result.transactions.find(item => item.operation === 0x1001)!
        expect(information.decode(Buffer.from(info.response.data!, 'hex')).value).toEqual({
            ...identity,
            serialNumber: '',
            operationsSupportedDecoded: expect.any(Array),
            devicePropertiesSupportedDecoded: expect.any(Array),
        })
        expect(info.redactions).toEqual(['device-serial'])
        expect(result.transactions.find(item => item.operation === 0x1014)?.response.data).toBe(
            Buffer.from(descriptor).toString('hex')
        )
        expect(JSON.stringify(result)).not.toContain(Buffer.from('PRIVATE_SERIAL', 'utf16le').toString('hex'))
        expect(transport.isConnected()).toBe(false)
    })

    it('initializes a generic body through Camera.connect and reads on the driver that holds the session', async () => {
        const { transport, commands } = fixture()
        const configured = new Map<GenericCamera, Parameters<GenericCamera['configureTransactions']>[0]>()
        const configure = GenericCamera.prototype.configureTransactions
        vi.spyOn(GenericCamera.prototype, 'configureTransactions').mockImplementation(function (this: GenericCamera, policy) {
            configured.set(this, { ...configured.get(this), ...policy })
            return configure.call(this, policy)
        })
        const senders: Array<{ driver: GenericCamera; sessionId: number | null }> = []
        const send = GenericCamera.prototype.send
        vi.spyOn(GenericCamera.prototype, 'send').mockImplementation(function (this: GenericCamera, ...parameters) {
            senders.push({ driver: this, sessionId: this.sessionId })
            return send.apply(this, parameters)
        } as typeof send)
        const result = await captureCameraProfile(transport, { vendorId: 0x1234, productId: 1, revision: 'fixture', initialize: true })
        expect(commands).toEqual([0x1002, 0x1001, 0x1014, 0x1003])
        expect(result.mode).toBe('initialized')
        expect(result.checks.every(check => check.status === 'pass')).toBe(true)
        const reads = senders.filter((_, index) => index > 0 && index < senders.length - 1)
        const [session] = senders
        expect(reads.length).toBeGreaterThan(0)
        for (const read of reads) {
            expect(read.driver).toBe(session!.driver)
            expect(read.sessionId).not.toBeNull()
        }
        expect(configured.get(session!.driver)).toMatchObject({ timeoutMilliseconds: 2000, deviceBusyRetries: 0, automaticUSBReset: false })
    })

    it.each([3, 2])('takes the still through Camera with its card file\'s bytes (%s bytes received)', async received => {
        const { transport, commands } = fixture()
        const take = vi.spyOn(Camera.prototype, 'takePhoto').mockResolvedValue({
            destination: 'computer', mediaId: 'card-7', name: 'NEW.JPG', sizeBytes: 3, data: new Uint8Array(received),
        })
        const result = await captureCameraProfile(transport, {
            vendorId: 0x1234, productId: 1, revision: 'fixture', initialize: true, takePhoto: { autofocus: false },
        })
        expect(take.mock.calls[0]?.[0]).toEqual({ autofocus: false, destination: 'computer' })
        expect(result.checks.find(check => check.id === 'take-photo')?.status).toBe(received === 3 ? 'pass' : 'error')
        expect(result.media).toEqual(received === 3 ? [{ check: 'take-photo', bytes: 3, metadataPresent: true }] : [])
        expect(commands.at(-1)).toBe(0x1003)
    })

    it('holds lossless RAW for the still only and puts the body back however it ends', async () => {
        for (const fails of [false, true]) {
            vi.restoreAllMocks()
            const { transport } = fixture()
            let compression: RawCompression = 'High efficiency'
            const order: string[] = []
            vi.spyOn(Camera.prototype, 'getRawCompression').mockImplementation(async () => compression)
            vi.spyOn(Camera.prototype, 'setRawCompression').mockImplementation(async value => {
                order.push(value)
                compression = value
                return compression
            })
            vi.spyOn(Camera.prototype, 'takePhoto').mockImplementation(async () => {
                order.push(`photo at ${compression}`)
                if (fails) throw new Error('Shutter refused')
                return { destination: 'computer', mediaId: '1', name: 'NEW.NEF', sizeBytes: 2, data: new Uint8Array(2) }
            })
            const result = await captureCameraProfile(transport, {
                vendorId: 0x04b0, productId: 1, revision: 'fixture', initialize: true,
                takePhoto: { autofocus: true, rawCompression: 'lossless' },
            })
            expect(order).toEqual(['Lossless', 'photo at Lossless', 'High efficiency'])
            expect(result.checks.find(check => check.id === 'take-photo')?.status).toBe(fails ? 'error' : 'pass')
        }
    })

    it('keeps camera refusals as errors and still closes its session', async () => {
        const { transport, commands } = fixture(true)
        const result = await captureCameraProfile(transport, { vendorId: 0x1234, productId: 1, revision: 'fixture' })
        expect(result.checks.find(check => check.id === 'property-0x5001')).toMatchObject({
            status: 'error',
            detail: 'Error (0x200a)',
        })
        expect(result.transactions.find(item => item.operation === 0x1014)?.response.code).toBe(0x200a)
        expect(commands.at(-1)).toBe(0x1003)
    })
})

describe('retained payload privacy', () => {
    it('retains complete Sony protocol/property/control code lists but rejects trailing opaque bytes', () => {
        const data = join(
            codecs.uint16.encode(300),
            codecs.uint32.encode(1),
            codecs.uint16.encode(0x5001),
            codecs.uint32.encode(1),
            codecs.uint16.encode(0xd309)
        )
        expect(sanitizeProfileTransaction(transaction(0x9202, data), 0x054c, []).response.data).toBe(
            Buffer.from(data).toString('hex')
        )
        expect(() => sanitizeProfileTransaction(transaction(0x9202, join(data, Uint8Array.of(1))), 0x054c, [])).toThrow(
            'trailer'
        )
    })

    it('changes only the DeviceInfo serial field and rejects truncated datasets', () => {
        const original = information.encode(identity)
        const sanitized = redactDeviceInfoSerial(original)
        expect(sanitized.slice(0, -1)).toEqual(original.slice(0, sanitized.length - 1))
        expect(sanitized.at(-1)).toBe(0)
        expect(() => redactDeviceInfoSerial(original.slice(0, -1))).toThrow()
    })

    it.each([1, 2, 3])('retains the empty documented Sony connect phase %i for replay', phase => {
        const handshake = transaction(0x9201, new Uint8Array(), [phase, 0, 0])
        expect(sanitizeProfileTransaction(handshake, 0x054c, [])).toEqual({
            operation: 0x9201,
            transactionId: handshake.transactionId,
            parameters: [phase, 0, 0],
            response: { code: 0x2001, parameters: [] },
        })
    })

    it('retains only public zero-key phase acknowledgement when Sony returns an opaque unused reply', () => {
        const handshake = transaction(0x9201, Buffer.from('PRIVATE_REPLY'), [2, 0, 0])
        handshake.response.parameters = [123456]
        expect(sanitizeProfileTransaction(handshake, 0x054c, [])).toEqual({
            operation: 0x9201, transactionId: handshake.transactionId, parameters: [2, 0, 0],
            response: { code: 0x2001, parameters: [] }, redactions: ['unused-sony-handshake-reply'],
        })
    })

    it('omits media and authentication bytes, including authentication response words and undocumented connect parameters with an empty response', () => {
        const secret = Buffer.from('PRIVATE_PASSWORD')
        const auth = transaction(0x9201, secret, [1, 123, 456])
        auth.response.parameters = [987, 654]
        const output = sanitizeProfileTransaction(auth, 0x054c, [])
        expect(output).toMatchObject({
            parameters: [],
            response: { parameters: [] },
            redactions: ['authentication-payload'],
        })
        expect(output.response.data).toBeUndefined()
        expect(sanitizeProfileTransaction(transaction(0x1009, secret), 0x054c, []).response.data).toBeUndefined()
        expect(sanitizeProfileTransaction(transaction(0x9201, new Uint8Array(), [1, 123, 0]), 0x054c, [])).toMatchObject({
            parameters: [],
            redactions: ['authentication-payload'],
        })
    })

    it('retains only complete safe Canon records and omits opaque bulk event payloads', () => {
        const safe = join(
            codecs.uint32.encode(16),
            codecs.uint32.encode(0xc189),
            codecs.uint32.encode(0xd101),
            codecs.uint32.encode(0x38)
        )
        const privateRecord = join(
            codecs.uint32.encode(20),
            codecs.uint32.encode(0xc189),
            codecs.uint32.encode(0xd115),
            Buffer.from('SECRET!!')
        )
        const records: ProfileObservation[] = []
        const output = sanitizeProfileTransaction(
            transaction(0x9116, join(safe, privateRecord, new Uint8Array(8))),
            0x04a9,
            records
        )
        expect(records).toEqual([
            {
                kind: 'canon-event-record',
                operation: 0x9116,
                transactionId: 7,
                code: 0xc189,
                property: 0xd101,
                data: Buffer.from(safe).toString('hex'),
            },
        ])
        expect(output.response.data).toBeUndefined()
        expect(output.redactions).toEqual(['private-or-unscoped-payload'])
    })

    it('extracts original Sony numeric descriptors while dropping private string properties', () => {
        const safe = join(
            codecs.uint16.encode(0x5001),
            codecs.uint16.encode(4),
            Uint8Array.of(0, 1),
            codecs.uint16.encode(100),
            codecs.uint16.encode(75),
            Uint8Array.of(0)
        )
        const privateRecord = join(
            codecs.uint16.encode(0xffff),
            codecs.uint16.encode(0xffff),
            Uint8Array.of(0, 1),
            codecs.string.encode('PRIVATE_PASSWORD'),
            codecs.string.encode('PRIVATE_PASSWORD'),
            Uint8Array.of(0)
        )
        const records: ProfileObservation[] = []
        const output = sanitizeProfileTransaction(
            transaction(0x9209, join(codecs.uint32.encode(2), new Uint8Array(4), safe, privateRecord)),
            0x054c,
            records
        )
        expect(records).toEqual([
            {
                kind: 'sony-property-descriptor',
                operation: 0x9209,
                transactionId: 7,
                property: 0x5001,
                data: Buffer.from(safe).toString('hex'),
            },
        ])
        expect(output.response.data).toBeUndefined()
    })

    it('does not retain a string descriptor disguised as a numeric control', () => {
        const unsafe = join(
            codecs.uint16.encode(0x5001),
            codecs.uint16.encode(0xffff),
            Uint8Array.of(0),
            codecs.string.encode('PASSWORD'),
            codecs.string.encode('PASSWORD'),
            Uint8Array.of(0)
        )
        expect(() => sanitizeProfileTransaction(transaction(0x1014, unsafe, [0x5001]), 0x054c, [])).toThrow(
            'numeric control'
        )
    })
})

describe('complete transaction observation', () => {
    it('preserves request words, uploaded bytes and response words independently', async () => {
        const accepted: CapturedPtpTransaction[] = []
        const source = fixture().transport
        source.send = async () => undefined
        source.receive = async () => packet(3, 0x2001, 7, codecs.uint32.encode(99))
        const trace = recordPtpTransport(source, value => accepted.push(value))
        await trace.transport.send(packet(1, 0x1016, 7, codecs.uint32.encode(0x500f)), 1, 7)
        await trace.transport.send(packet(2, 0x1016, 7, codecs.uint16.encode(800)), 1, 7)
        await trace.transport.receive(512, 1, 7)
        expect(accepted).toEqual([
            {
                operation: 0x1016,
                transactionId: 7,
                parameters: [0x500f],
                dataFromHost: codecs.uint16.encode(800),
                response: { code: 0x2001, parameters: [99] },
            },
        ])
    })

    it('does not upgrade a truncated data phase to a complete response-only exchange', async () => {
        const accepted: CapturedPtpTransaction[] = []
        const source = fixture().transport
        source.send = async () => undefined
        const truncated = packet(2, 0x1001, 7, new Uint8Array(20)).slice(0, -1)
        const replies = [truncated, packet(3, 0x2001, 7)]
        source.receive = async () => replies.shift()!
        const trace = recordPtpTransport(source, value => accepted.push(value))
        await trace.transport.send(packet(1, 0x1001, 7), 1, 7)
        await trace.transport.receive(512, 1, 7)
        await trace.transport.receive(512, 1, 7)
        expect(accepted).toEqual([])
        expect(trace.skippedIncomplete()).toBe(1)
    })
})


it('deep benchmark exports a sanitized profile on the owned session and preserves partial/cancelled outcomes',async()=>{
    const source=fixture(false,undefined,{...identity,operationsSupportedRaw:[...identity.operationsSupportedRaw,0x9fff]})
    const camera=new Camera({transport:source.transport,logger:{renderInTerminal:false,captureConsole:false}})
    await camera.connect()
    let flushes=0
    const result=await runBenchmark(camera,{flushEvidence:async()=>{flushes++;if(flushes===2)throw new Error('Collector offline')}})
    expect(result.passed).toBe(true)
    expect(flushes).toBeGreaterThanOrEqual(3)
    expect(result.profile.status).toBe('complete')
    expect(result.profile.evidence).toBe('synthetic')
    expect(result.profile.datasets).toContainEqual(expect.objectContaining({type:'unknown',category:'operation',code:0x9fff}))
    expect(result.profile.datasets).toContainEqual(expect.objectContaining({type:'descriptor',property:0x5001,current:75}))
    expect(JSON.stringify(result)).not.toContain('PRIVATE_SERIAL')
    expect(result.profile.datasets.some(item=>'property' in item&&item.property===0x5011)).toBe(false)
    expect(source.transport.isConnected()).toBe(true)
    const cancel=new AbortController();cancel.abort()
    expect((await runBenchmark(camera,{signal:cancel.signal})).profile.status).toBe('cancelled')
    await camera.disconnect()
    const failed=fixture(true),other=new Camera({transport:failed.transport,logger:{renderInTerminal:false,captureConsole:false}})
    await other.connect();const partial=await runBenchmark(other)
    expect(partial.profile.status).toBe('partial');expect(partial.checks.some(check=>!check.passed)).toBe(true)
    await other.disconnect()
})
it('repeated protocol refreshes retain changed values and each new benchmark has its own inventory',async()=>{
    const source=fixture(),camera=new Camera({transport:source.transport,logger:{renderInTerminal:false,captureConsole:false}})
    await camera.connect()
    const instance=protocolSession(camera).driver,seen:any[]=[]
    const detach=instance.observeProfile(crypto.randomUUID(),value=>seen.push(value))
    for(const current of [75,75,50,75])instance.recordProtocol({type:'descriptor',vendorId:0,property:0x5001,dataType:4,writable:false,current},0x1014)
    expect(seen.map(value=>value.current)).toEqual([75,50,75])
    detach()
    const next=instance.observeProfile(crypto.randomUUID(),value=>seen.push(value))
    instance.recordProtocol({type:'descriptor',vendorId:0,property:0x5001,dataType:4,writable:false,current:75},0x1014)
    next()
    expect(seen).toHaveLength(4)
    await camera.disconnect()
})
it('retains reviewed FixedMovie numeric events while excluding private property values',()=>{
 const events=[0xd1c2,0xd115].map(property=>({code:0xc189,parameters:[property,1],valueData:new Uint8Array([1,0,0,0])}))
 const observed=protocolEvidence(0x04a9,createPTPRegistry(true),0x9116,events)
 expect(observed.filter(item=>item.type==='property-value')).toEqual([{type:'property-value',vendorId:0x04a9,property:0xd1c2,dataType:6,current:1}])
})

it('snapshot age is explicit, excludes future/stale cache entries and preserves empty observations',()=>{
 const sample={property:0xd1c2,dataType:6,current:1,observedAt:100}
 expect(stateSnapshotEvidence(0x04a9,[sample],'recording','after-prepare',450)).toMatchObject({settings:[{property:0xd1c2,current:1,ageMilliseconds:350}]})
 expect(stateSnapshotEvidence(0x04a9,[sample],'recording','after-prepare',99)).toMatchObject({settings:[]})
 expect(stateSnapshotEvidence(0x04a9,[sample],'recording','after-prepare',0x100000100)).toMatchObject({settings:[]})
})

it('benchmark includes preexisting observations with age and never substitutes an acknowledged write',async()=>{
 const source=fixture(),camera=new Camera({transport:source.transport,logger:{renderInTerminal:false,captureConsole:false}})
 await camera.connect()
 try {
  const instance=protocolSession(camera).driver
  instance.recordProtocol({type:'property-value',vendorId:0,property:0x5001,dataType:4,current:63},0x1015)
  instance.recordProtocol({type:'property-write',vendorId:0,property:0x5001,dataType:4,requested:99,transactionId:8,outcome:'response',response:0x2001},0x1016)
  const result=await runBenchmark(camera)
  const snapshot=result.profile.datasets.find(item=>item.type==='state-snapshot')
  expect(snapshot).toMatchObject({workflow:'benchmark',phase:'before-prepare',basis:'observed-cache',benchmarkId:result.profile.id,
   settings:expect.arrayContaining([expect.objectContaining({property:0x5001,current:63,ageMilliseconds:expect.any(Number)})])})
  expect(result.profile.datasets.filter(item=>item.type==='state-snapshot')).toHaveLength(1)
  const next=await runBenchmark(camera)
  expect(next.profile.datasets.find(item=>item.type==='state-snapshot')).toMatchObject({benchmarkId:next.profile.id,
   settings:expect.arrayContaining([expect.objectContaining({property:0x5001,current:75})])})
  expect(next.profile.id).not.toBe(result.profile.id)
 } finally {await camera.disconnect()}
})

it('initial benchmark settings share the discovered camera identity without adding an identity read',async()=>{
 const retained:{context:any;entry:any}[]=[]
 const client=await createApplicationDiagnostics({
  endpoint:'https://telemetry.example',store:{read:async()=>null,write:async()=>{}},
  localRecord:(context,entry)=>{retained.push({context,entry})},
 })
 configureSlateTelemetry(client)
 const source=fixture(),camera=new Camera({transport:source.transport,logger:{renderInTerminal:false,captureConsole:false}})
 try{
  await camera.connect()
  const start=source.commands.length
  const result=await runBenchmark(camera)
  const initial=retained.filter(item=>item.entry.protocol?.benchmarkId===result.profile.id&&
   (item.entry.protocol.type==='state-snapshot'||item.entry.protocol.status==='started'))
  expect(initial).toHaveLength(2)
  expect(initial.every(item=>item.context.model===result.profile.identity?.model&&item.context.firmware===result.profile.identity?.firmware)).toBe(true)
  expect(initial.every(item=>item.context.model!=='Unknown')).toBe(true)
  expect(source.commands.slice(start).filter(command=>command===0x1001)).toHaveLength(1)
 }finally{await camera.disconnect();configureSlateTelemetry(undefined);client.close()}
})
