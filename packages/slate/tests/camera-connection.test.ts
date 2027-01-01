/**
 * The connection operations on simulated Sony, Canon, Nikon and generic PTP bodies: connect and
 * connect({ observeOnly }), getInfo from a DeviceInfo dataset encoded with the real codec,
 * disconnect/connect on the same Camera, and the protocol session that replaces getInstance().
 */
import type { CanonCamera } from '@vendors/canon/canon-camera'
import { CameraOutcomeUnknownError, CameraRefusedError, CameraUnsupportedError } from '@camera/errors'
import { GenericCamera } from '@vendors/generic/generic-camera'
import { Camera } from '@camera/index'
import { usbCameraProfile } from '@vendors/vendors'
import { protocolAccess, protocolSession } from '@camera/protocol-session'
import { PTPDecodeError, PTPResponseError, PTPTimeoutError } from '@core/ptp-errors'
import type { SonyCamera } from '@vendors/sony/sony-camera'
import type { DeviceInfo } from '@ptp/datasets/device-info-dataset'
import type { OperationDefinition } from '@ptp/types/operation'
import { TransportType } from '@transport/interfaces/transport-types'
import { USBTransport } from '@transport/usb/usb-transport'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { encodedDeviceInfo, fakeTransport } from '@tests/fixtures/camera-fixtures'
import { canonEvents, canonValue } from '@tests/fixtures/canon-events'

// macOS's camera daemons are stopped with killall; here each call is recorded and finds nothing running.
const killed = vi.hoisted(() => [] as string[])
vi.mock('node:child_process', async () => {
    const actual = await vi.importActual<typeof import('node:child_process')>('node:child_process')
    const execFile = (_file: string, parameters: string[], done: (error: Error | null) => void) => {
        killed.push(parameters.at(-1) ?? '')
        done(new Error('No matching processes'))
    }
    return { ...actual, execFile }
})

const platform = process.platform
afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
    Object.defineProperty(process, 'platform', { value: platform })
    killed.length = 0
})


const transport = (type = TransportType.USB) => fakeTransport({ getType: () => type, disconnect: async () => undefined })

const identity = { manufacturer: 'Sony Corporation', model: 'ILCE-7M5', deviceVersion: '1.00', serialNumber: '0123456789' }

/** What a newer Sony (such as the ILCE-7SM3) lists: the PTP session operations and the SDIO ones, with SDIO_OpenSession (0x9210). */
const currentSonyOperations = [0x1001, 0x1002, 0x1003, 0x9201, 0x9202, 0x9205, 0x9207, 0x9209, 0x9210, 0x9212]
/** The complete list of an ILCE-7M3, firmware 4.01, in PC Remote: no SDIO_OpenSession. */
const olderSonyOperations = [
    0x1002, 0x1003, 0x1001, 0x1004, 0x1005, 0x1006, 0x1007, 0x1008, 0x1009, 0x100a, 0x101b, 0x9201, 0x9202, 0x9205, 0x9207, 0x9209,
]

/** A DeviceInfo dataset as the body sends it: encoded and decoded with the real codec. */
const deviceInfo = (driver: GenericCamera, fields: Partial<DeviceInfo> = {}) =>
    encodedDeviceInfo(driver.registry, {
        vendorExtensionID: 0x11,
        operationsSupportedRaw: driver.vendorId === 0x054c ? currentSonyOperations : [0x1001, 0x1002, 0x1003],
        ...identity,
        ...fields,
    })

/** Simulated Sony body: the session and SDIO authentication, then the two host-preference writes. */
function sonyBody(eventsSupportedRaw: number[] = [], operationsSupportedRaw: number[] = currentSonyOperations) {
    const peer = transport()
    const subscribe = vi.spyOn(peer, 'on')
    const emit = (code: number, parameters: number[] = []) => subscribe.mock.calls.at(-1)![0]({ code, parameters, transactionId: 0 })
    const camera = new Camera({ vendorId: 0x054c, transport: peer, firstContact: false })
    const driver = protocolSession(camera).driver as SonyCamera
    const sent: string[] = []
    vi.spyOn(driver, 'send').mockImplementation((async (operation: OperationDefinition) => {
        sent.push(operation.name)
        if (operation.name === 'GetDeviceInfo')
            return { code: 0x2001, data: deviceInfo(driver, { eventsSupportedRaw, operationsSupportedRaw }) }
        // An ILCE-7M3 answers an operation it does not list with a stalled pipe, not with a response code.
        if (!operationsSupportedRaw.includes(operation.code)) throw new Error('Bulk IN failed: stall')
        return { code: 0x2001 }
    }) as never)
    vi.spyOn(driver, 'refreshPropertyStates').mockResolvedValue([])
    const writes = vi.spyOn(driver, 'set').mockResolvedValue(undefined)
    return { camera, driver, sent, writes, emit }
}

describe('connect', () => {
    it.each([0xc234, 0xc229, undefined])('separates Sony status from inventory with advertised list signal %s', async signal => {
        const { camera, emit } = sonyBody(signal ? [signal] : [])
        await camera.connect({ observeOnly: true })
        const inventory = vi.fn(), status = vi.fn()
        camera.on('mediaInventoryChanged', inventory); camera.on('cardChanged', status)
        emit(0xc203, [0]); expect(status).toHaveBeenCalledOnce()
        expect(inventory).toHaveBeenCalledTimes(signal ? 0 : 1)
        for (const code of [0xc201, 0xc202, 0xc206, 0xc210, 0xc229, 0xc234, 0xc20b, 0xc240]) {
            inventory.mockClear(); emit(code, [1, 2]); expect(inventory, code.toString(16)).toHaveBeenCalledOnce()
        }
        camera.off('mediaInventoryChanged'); inventory.mockClear()
        emit(0xc203); emit(0xc234); expect(inventory).not.toHaveBeenCalled()
        await camera.disconnect()
    })

    it('opens a Sony remote session that claims host priority and saves to the card', async () => {
        const { camera, sent, writes } = sonyBody()
        await camera.connect()
        expect(sent.slice(0, 6)).toEqual(['GetDeviceInfo', 'SDIO_OpenSession', 'SDIO_Connect', 'SDIO_Connect', 'SDIO_GetExtDeviceInfo', 'SDIO_Connect'])
        expect(writes.mock.calls.map(([property, value]) => `${property.name}=${value}`)).toEqual([
            'PositionKeySetting=HOST_PRIORITY',
            'StillImageSaveDestination=CAMERA_DEVICE',
        ])
    })

    it('opens the standard session, then authenticates, on a Sony body that does not list SDIO_OpenSession', async () => {
        const { camera, driver, sent } = sonyBody([], olderSonyOperations)
        await camera.connect({ observeOnly: true })
        expect(sent.filter(name => name !== 'GetDeviceInfo')).toEqual([
            'OpenSession', 'SDIO_Connect', 'SDIO_Connect', 'SDIO_GetExtDeviceInfo', 'SDIO_Connect',
        ])
        expect(driver.sessionId).not.toBeNull()
        await camera.disconnect()
        expect(sent.at(-1)).toBe('CloseSession')
    })

    it('refuses a menu session on a Sony body that does not list SDIO_OpenSession, and keeps its remote session', async () => {
        const { camera, driver, sent } = sonyBody([], olderSonyOperations)
        await camera.connect({ observeOnly: true })
        const { sessionId } = driver
        const before = sent.length
        const failure = await protocolSession(camera).connectSonyMenuSession().catch(error => error)
        expect(failure).toBeInstanceOf(CameraUnsupportedError)
        expect(failure).toMatchObject({ operation: 'connect', message: expect.stringContaining('no menu session') })
        expect(sent.slice(before)).toEqual(['GetDeviceInfo'])
        expect(driver.sessionId).toBe(sessionId)
        // The driver's own reopen uses the mode of the session that stayed open.
        await driver.reopenSession()
        expect(driver.sessionId).not.toBeNull()
    })

    it.each([
        ['refuses DeviceInfo', 'SDIO_OpenSession', async () => ({ code: 0x2005 })],
        ['sends an unreadable DeviceInfo', 'SDIO_OpenSession', async () => { throw new PTPDecodeError('truncated') }],
        ['sends an empty DeviceInfo', 'SDIO_OpenSession', async () => ({ code: 0x2001, data: new Uint8Array() })],
        ['lists no operation', 'SDIO_OpenSession', async (driver: GenericCamera) => ({ code: 0x2001, data: deviceInfo(driver, { operationsSupportedRaw: [] }) })],
        ['refuses DeviceInfo after its dataset', 'SDIO_OpenSession', async (driver: GenericCamera) =>
            ({ code: 0x2002, data: deviceInfo(driver, { operationsSupportedRaw: olderSonyOperations }) })],
        ['stalls on DeviceInfo', 'nothing', async () => { throw new Error('Bulk IN failed: stall') }],
    ] as const)('on a Sony body that %s before the session, connect sends %s next', async (_case, next, answer) => {
        const { camera, driver, sent } = sonyBody()
        vi.mocked(driver.send).mockImplementationOnce((() => answer(driver)) as never)
        const failed = await camera.connect({ observeOnly: true }).then(() => false, () => true)
        expect(failed).toBe(next === 'nothing')
        expect(sent[0] ?? 'nothing').toBe(next)
        expect(driver.sessionId === null).toBe(next === 'nothing')
    })

    it('getCapabilities says that an empty DeviceInfo has no information', async () => {
        const { camera, driver } = sonyBody()
        await camera.connect({ observeOnly: true })
        vi.mocked(driver.send).mockImplementationOnce((async () => ({ code: 0x2001, data: new Uint8Array() })) as never)
        await expect(camera.getCapabilities()).rejects.toThrow('has no DeviceInfo')
    })

    it('a verified reopen checks model and serial before configuring the authenticated Sony', async () => {
        const { camera, writes } = sonyBody()
        const events: string[] = []
        try {
            await camera.connect({ expectedIdentity: { model: identity.model, serialNumber: 'replacement' } })
            events.push('admitted')
        } catch (error) { events.push(String(error)) }
        expect({ preferenceWrites: writes.mock.calls.map(([p]) => p.name), events }).toEqual({ preferenceWrites: [], events: [expect.stringContaining('identity changed')] })
        await camera.disconnect()
    })

    it('still configures a matching pinned Sony, unless the caller requested observation only', async () => {
        for (const observeOnly of [false, true]) {
            const { camera, writes } = sonyBody()
            await camera.connect({ expectedIdentity: { model: identity.model, serialNumber: identity.serialNumber }, observeOnly })
            expect(writes).toHaveBeenCalledTimes(observeOnly ? 0 : 2)
            await camera.disconnect()
        }
    })

    it('does not open a transport for an incomplete physical pin', async () => {
        const { camera, sent } = sonyBody()
        for (const serialNumber of ['', '000000'])
            await expect(camera.connect({ expectedIdentity: { model: identity.model, serialNumber } })).rejects.toThrow('PTP serial')
        expect(sent).toEqual([])
    })

    it('observeOnly opens the same Sony session without changing a setting', async () => {
        const { camera, driver, sent, writes } = sonyBody()
        const opened = vi.spyOn(driver, 'connect')
        await camera.connect({ observeOnly: true })
        expect(opened).toHaveBeenCalledWith(undefined, { configure: false })
        expect(sent).toEqual(['GetDeviceInfo', 'SDIO_OpenSession', 'SDIO_Connect', 'SDIO_Connect', 'SDIO_GetExtDeviceInfo', 'SDIO_Connect', 'GetDeviceInfo'])
        expect(writes).not.toHaveBeenCalled()
    })

    it('opens Canon remote and event modes unchanged under observeOnly, writing no property', async () => {
        const sessionOperations = ['OpenSession', 'GetDeviceInfo', 'CanonSetRemoteMode', 'CanonSetEventMode', 'CanonGetEventData']
        for (const observeOnly of [false, true]) {
            const { camera, sent } = canonBody()
            await camera.connect({ observeOnly })
            expect(new Set(sent)).toEqual(new Set(sessionOperations))
            expect(sent.slice(0, 4)).toEqual(sessionOperations.slice(0, 4))
            await camera.disconnect()
        }
    })

    it('opens a Nikon and a generic PTP session with OpenSession alone', async () => {
        for (const vendorId of [0x04b0, undefined]) {
            const camera = new Camera({ vendorId, transport: transport(), firstContact: false })
            const driver = protocolSession(camera).driver
            const sent: string[] = []
            vi.spyOn(driver, 'send').mockImplementation((async (operation: OperationDefinition) => {
                sent.push(operation.name)
                return { code: 0x2001 }
            }) as never)
            await camera.connect({ observeOnly: true })
            expect(sent).toEqual(['OpenSession'])
            expect(driver.sessionId).not.toBeNull()
            await camera.disconnect()
            expect(sent.at(-1)).toBe('CloseSession')
        }
    })

    it('opens the device given as { device }, and refuses a descriptor passed as the options', async () => {
        const { camera, driver } = sonyBody()
        const opened = vi.spyOn(driver, 'connect')
        const device = { usb: { filters: [{ vendorId: 0x054c, serialNumber: 'other-body' }] } }
        await camera.connect({ device, observeOnly: true })
        expect(opened).toHaveBeenCalledWith(device, { configure: false })
        const legacy = device as unknown as Parameters<Camera['connect']>[0]
        await expect(camera.connect(legacy)).rejects.toThrow(TypeError)
    })

})

describe('getInfo', () => {
    // The make is the name people use for the USB vendor; the mount follows only from a Sony ILCE model.
    it.each([
        [0x054c, TransportType.USB, 'usb', 'Sony', 'E'],
        [0x04a9, TransportType.USB, 'usb', 'Canon', undefined],
        [0x04b0, TransportType.IP, 'ip', 'Nikon', undefined],
        [undefined, TransportType.USB, 'usb', 'Sony Corporation', undefined],
    ] as const)('reads vendor %s identity from DeviceInfo over %s', async (vendorId, type, connection, manufacturer, lensMount) => {
        const camera = new Camera({ vendorId, transport: transport(type), keepAlive: false })
        const driver = protocolSession(camera).driver
        const send = vi.spyOn(driver, 'send').mockResolvedValue({ code: 0x2001, data: deviceInfo(driver) } as never)
        expect(await camera.getInfo()).toEqual({
            manufacturer,
            model: 'ILCE-7M5',
            name: `${manufacturer} ILCE-7M5`,
            firmware: '1.00',
            serialNumber: '0123456789',
            ...(lensMount && { lensMount }),
            connection,
        })
        expect(send).toHaveBeenCalledTimes(1)
    })

    it.each([
        ['a refused GetDeviceInfo', { code: 0x2019 }, CameraRefusedError],
        ['a GetDeviceInfo without a dataset', { code: 0x2001 }, CameraOutcomeUnknownError],
    ] as const)('reports %s as its public error', async (_case, reply, ErrorType) => {
        const camera = new Camera({ vendorId: 0x04b0, transport: transport() })
        vi.spyOn(protocolSession(camera).driver, 'send').mockResolvedValue(reply as never)
        const failure = await camera.getInfo().catch(error => error)
        expect(failure).toBeInstanceOf(ErrorType)
        expect(failure).toMatchObject({ operation: 'getInfo' })
        if (reply.code !== 0x2001) expect(failure.message).toContain('0x2019')
    })

})

describe('USB power and shutdown', () => {
    it('uses the vendor entry for powered-down identities and model-specific startup constraints', () => {
        const profile = (vendorId: number, productId: number) => usbCameraProfile({ vendorId, productId })
        expect(profile(0x054c, 0x0d68)?.charging).toBe(true)
        expect(profile(0x054c, 0x0e78)?.charging).toBe(false)
        expect(profile(0x04a9, 0x0d68)?.charging).toBe(false)
        expect(profile(0x04b0, 0x0456)?.externalPower).toEqual({ dischargeMs: 8000, usbDelayMs: 15000, keepHdmi: true })
        expect(profile(0x04b0, 0x0454)?.externalPower).toBeUndefined()
        expect(profile(0x054c, 0x0456)?.externalPower).toBeUndefined()
        expect(profile(0xffff, 0x0456)).toBeUndefined()
    })

    it('requires a fresh idle reading, including pending card writes when available', async () => {
        const camera = new Camera({ vendorId: 0x04b0, transport: transport() })
        const session = protocolSession(camera)
        const send = vi.spyOn(session.driver, 'send')
        for (const [flags, state] of [[0, 'idle'], [0x400, 'busy'], [0x200, 'busy'], [-1, 'unknown']] as const) {
            const response = { code: 0x2001, data: { devicePropertyCode: 0xd0a4, currentValueRaw: flags } }
            send.mockResolvedValueOnce(response)
            expect(await session.getShutdownState()).toBe(state)
        }
        send.mockRejectedValueOnce(new Error('unavailable'))
        expect(await session.getShutdownState()).toBe('unknown')
        expect(send).toHaveBeenCalledTimes(5)
    })

    it('keeps unknown and transitional recording states distinct from idle on other drivers', async () => {
        const camera = new Camera({ vendorId: 0x04a9, transport: transport() })
        const recording = vi.spyOn(camera, 'getRecordingState')
        for (const state of ['unknown', 'idle', 'recording', 'starting', 'stopping'] as const) {
            recording.mockResolvedValueOnce(state)
            expect(await protocolSession(camera).getShutdownState()).toBe(['unknown', 'idle'].includes(state) ? state : 'busy')
        }
    })
})

describe('protocol session', () => {
    it('refuses anything but a Camera; the internal accessor passes a session-shaped helper value through', () => {
        // A Camera-shaped object without a Camera's state, like one built by another copy of Slate.
        const foreign: Camera = Object.create(Camera.prototype)
        expect(() => protocolSession(foreign)).toThrow('protocolSession must be called on a Camera instance')
        const double = { vendorId: 0x04b0, sessionId: 1 }
        expect(protocolAccess(double)).toBe(double)
        const camera = new Camera({ transport: transport(), firstContact: false })
        expect(protocolAccess(camera)).toBe(protocolSession(camera))
    })

    it('reports vendor diagnostics on another vendor as CameraUnsupportedError, sending nothing', async () => {
        const camera = new Camera({ vendorId: 0x04a9, transport: transport(), keepAlive: false })
        const send = vi.spyOn(protocolSession(camera).driver, 'send')
        const session = protocolSession(camera)
        for (const attempt of [
            () => session.sonyPressButton('menu'),
            () => session.getSonyPropertyStates(),
            () => session.connectSonyMenuSession(),
            () => session.getNikonVendorPropertyCodes(),
        ]) {
            const failure = await attempt().catch(error => error)
            expect(failure).toBeInstanceOf(CameraUnsupportedError)
        }
        const sony = protocolSession(new Camera({ vendorId: 0x054c, transport: transport() }))
        expect(() => sony.getCanonNetworkState()).toThrow(CameraUnsupportedError)
        await expect(sony.keepDeviceOn()).rejects.toThrow(CameraUnsupportedError)
        expect(send).not.toHaveBeenCalled()
    })

})

/** Simulated Canon EOS body: OpenSession, DeviceInfo, remote/event modes and one initial event record. */
function canonBody(recordingDestination = 0) {
    const camera = new Camera({ vendorId: 0x04a9, transport: transport(), keepAlive: false, firstContact: false })
    const driver = protocolSession(camera).driver as CanonCamera
    const sent: string[] = []
    let eventReads = 0
    vi.spyOn(driver, 'send').mockImplementation((async (operation: OperationDefinition) => {
        sent.push(operation.name)
        if (operation.name === 'GetDeviceInfo')
            return { code: 0x2001, data: deviceInfo(driver, { operationsSupportedRaw: [0x1001, 0x1002, 0x1003, 0x9114, 0x9115, 0x9116] }) }
        if (operation.name !== 'CanonGetEventData') return { code: 0x2001 }
        // One CanonRecordStatus value record on the first read, then only the terminator.
        const destination = canonValue(driver.registry.properties.CanonRecordStatus.code, recordingDestination)
        return { code: 0x2001, data: canonEvents(driver.registry, eventReads++ === 0 ? [destination] : []) }
    }) as never)
    return { camera, driver, sent }
}

const openOperations = { 0x054c: 'SDIO_OpenSession', 0x04a9: 'OpenSession', 0x04b0: 'OpenSession', 0x1234: 'OpenSession' } as const

/** A simulated body of each vendor whose session opening is answered by `open`; everything else is OK. */
function bodyAnswering(vendorId: keyof typeof openOperations, open: () => Promise<{ code: number }>) {
    const camera = new Camera({ vendorId, transport: transport(), keepAlive: false, firstContact: false })
    const driver = protocolSession(camera).driver
    const send = vi.spyOn(driver, 'send').mockImplementation((async (operation: OperationDefinition) => {
        if (operation.name === openOperations[vendorId]) return open()
        if (operation.name === 'GetDeviceInfo') return { code: 0x2001, data: deviceInfo(driver) }
        return { code: 0x2001 }
    }) as never)
    return { camera, driver, send }
}

describe('connection failures', () => {
    const vendors = [
        [0x054c, 'Sony'],
        [0x04a9, 'Canon'],
        [0x04b0, 'Nikon'],
        [0x1234, 'generic'],
    ] as const

    it.each(vendors)('reports a refused session opening on 0x%s (%s) as CameraRefusedError, keeping the PTP error', async vendorId => {
        const { camera, driver, send } = bodyAnswering(vendorId, async () => ({ code: 0x2019 }))
        const failure = await camera.connect().catch(error => error)
        expect(failure).toBeInstanceOf(CameraRefusedError)
        expect(failure).toMatchObject({ operation: 'connect' })
        expect(failure.cause).toBeInstanceOf(PTPResponseError)
        expect(failure.cause.code).toBe(0x2019)
        expect(driver.sessionId).toBeNull()
        await camera.disconnect()
        expect(send.mock.calls.map(([operation]) => operation.name)).not.toContain('CloseSession')
    })

    it.each(vendors)('reports an unanswered session opening on 0x%s (%s) as CameraOutcomeUnknownError, sent once', async vendorId => {
        let opens = 0
        const { camera, driver, send } = bodyAnswering(vendorId, async () => {
            opens++
            throw new PTPTimeoutError('response', 2000, { operation: openOperations[vendorId] })
        })
        const failure = await camera.connect().catch(error => error)
        expect(failure).toBeInstanceOf(CameraOutcomeUnknownError)
        expect(failure).toMatchObject({ operation: 'connect' })
        expect(failure.cause).toBeInstanceOf(PTPTimeoutError)
        expect(opens).toBe(1)
        expect(driver.sessionId).toBeNull()
        await camera.disconnect()
        expect(send.mock.calls.map(([operation]) => operation.name)).not.toContain('CloseSession')
    })

    it('closes the owned Sony session when authentication fails after open', async () => {
        const { camera, driver } = sonyBody()
        const send = vi.mocked(driver.send)
        send.mockResolvedValueOnce({ code: 0x2001, data: deviceInfo(driver) } as never)
            .mockResolvedValueOnce({ code: 0x2001 }).mockResolvedValueOnce({ code: 0x200f })
        await expect(camera.connect({ observeOnly: true })).rejects.toThrow(CameraRefusedError)
        expect(driver.sessionId).not.toBeNull()
        await camera.disconnect()
        expect(send.mock.calls.map(([operation]) => operation.name)).toEqual(['GetDeviceInfo', 'SDIO_OpenSession', 'SDIO_Connect', 'CloseSession'])
        expect(driver.sessionId).toBeNull()
    })

    it.each([0x04b0, 0x1234] as const)('connects 0x%s after a refused attempt on the same Camera', async vendorId => {
        let refuse = true
        const { camera, driver } = bodyAnswering(vendorId, async () => ({ code: refuse ? 0x2019 : 0x2001 }))
        await expect(camera.connect()).rejects.toThrow(CameraRefusedError)
        refuse = false
        await camera.connect()
        expect(protocolSession(camera).driver).toBe(driver)
        expect(driver.sessionId).not.toBeNull()
        // A vendor without a driver of its own keeps the generic one across attempts.
        if (vendorId === 0x1234) expect(Object.getPrototypeOf(driver)).toBe(GenericCamera.prototype)
        await camera.disconnect()
    })

    it('reports a refused CloseSession on disconnect as CameraRefusedError and still releases the session', async () => {
        const camera = new Camera({ vendorId: 0x04b0, transport: transport(), firstContact: false })
        const driver = protocolSession(camera).driver
        vi.spyOn(driver, 'send').mockImplementation((async (operation: OperationDefinition) => ({
            code: operation.name === 'CloseSession' ? 0x2003 : 0x2001,
        })) as never)
        await camera.connect()
        const failure = await camera.disconnect().catch(error => error)
        expect(failure).toBeInstanceOf(CameraRefusedError)
        expect(failure).toMatchObject({ operation: 'disconnect' })
        expect(driver.sessionId).toBeNull()
    })

    it('refuses to recover a Canon body while it records to the card, sending no recovery command', async () => {
        const { camera, sent } = canonBody(0x4)
        await camera.connect()
        const before = sent.length
        const failure = await camera.recover().catch(error => error)
        expect(failure).toBeInstanceOf(CameraUnsupportedError)
        expect(failure).toMatchObject({ operation: 'recover', message: 'Stop the Canon recording before recovering its session' })
        expect(sent.slice(before).filter(name => name !== 'CanonGetEventData')).toEqual([])
        await camera.disconnect()
    })

    it('reports an explicitly requested vendor that differs from the opened USB body as CameraRefusedError', async () => {
        const released = vi.fn(async () => undefined)
        const usb: USBTransport = Object.assign(Object.create(USBTransport.prototype), {
            isLittleEndian: () => true,
            isConnected: () => true,
            on: () => undefined,
            getType: () => TransportType.USB,
            disconnect: released,
            getDeviceIdentity: () => ({ vendorId: 0x04b0, productId: 1 }),
        })
        const camera = new Camera({ vendorId: 0x054c, transport: usb, firstContact: false })
        vi.spyOn(protocolSession(camera).driver, 'connectTransport').mockResolvedValue(undefined)
        const vendorProtocol = vi.spyOn(protocolSession(camera).driver, 'connect')
        const failure = await camera.connect().catch(error => error)
        expect(failure).toBeInstanceOf(CameraRefusedError)
        expect(failure.message).toBe('Selected USB camera differs from the explicitly requested vendor')
        expect(vendorProtocol).not.toHaveBeenCalled()
        expect(released).toHaveBeenCalledOnce()
    })

})

describe('the macOS camera service', () => {
    const daemons = ['ptpcamerad', 'PTPCamera', 'mscamerad']
    const onMac = (mac = true) => Object.defineProperty(process, 'platform', { value: mac ? 'darwin' : 'linux' })

    /** A Sony body on the USB transport Camera makes itself, its USB device opened and closed in name only. */
    function ownUsbBody(options: { stopMacCameraDaemons?: boolean } = {}) {
        const camera = new Camera({ vendorId: 0x054c, firstContact: false, ...options })
        const driver = protocolSession(camera).driver as SonyCamera
        let open = false
        vi.spyOn(USBTransport.prototype, 'connect').mockImplementation(async () => void (open = true))
        vi.spyOn(USBTransport.prototype, 'disconnect').mockImplementation(async () => void (open = false))
        vi.spyOn(USBTransport.prototype, 'isConnected').mockImplementation(() => open)
        vi.spyOn(driver, 'send').mockImplementation((async (operation: OperationDefinition) =>
            operation.name === 'GetDeviceInfo' ? { code: 0x2001, data: deviceInfo(driver) } : { code: 0x2001 }) as never)
        vi.spyOn(driver, 'refreshPropertyStates').mockResolvedValue([])
        vi.spyOn(driver, 'set').mockResolvedValue(undefined)
        return { camera, unplug: () => void (open = false) }
    }

    it('is stopped before the camera is claimed, kept stopped while it is open, and left alone after disconnect', async () => {
        onMac()
        vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
        const { camera } = ownUsbBody()
        const claimed = vi.mocked(USBTransport.prototype.connect).mockImplementation(async () => {
            expect(killed).toEqual(daemons)
            vi.mocked(USBTransport.prototype.isConnected).mockReturnValue(true)
        })
        await camera.connect()
        expect(claimed).toHaveBeenCalledOnce()
        await vi.advanceTimersByTimeAsync(2_000)
        expect(killed).toEqual([...daemons, ...daemons, ...daemons])
        vi.mocked(USBTransport.prototype.isConnected).mockReturnValue(false)
        await camera.disconnect()
        await vi.advanceTimersByTimeAsync(3_000)
        expect(killed).toHaveLength(9)
    })

    it('stops being held once the camera is unplugged or the connection fails', async () => {
        onMac()
        vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
        const { camera, unplug } = ownUsbBody()
        await camera.connect()
        unplug()
        await vi.advanceTimersByTimeAsync(3_000)
        expect(killed).toEqual(daemons)
        expect(vi.getTimerCount()).toBe(0)

        killed.length = 0
        vi.mocked(USBTransport.prototype.connect).mockRejectedValue(new Error('No USB devices available'))
        await expect(camera.connect()).rejects.toThrow('No USB devices available')
        expect(killed).toEqual(daemons)
        expect(vi.getTimerCount()).toBe(0)
    })

    it.each([
        ['on another system', () => (onMac(false), ownUsbBody().camera)],
        ['when switched off', () => (onMac(), ownUsbBody({ stopMacCameraDaemons: false }).camera)],
        ["with the caller's own transport", () => (onMac(), sonyBody().camera)],
        ['over PTP/IP', () => (onMac(), new Camera({ transport: transport(TransportType.IP), firstContact: false }))],
    ])('is not touched %s', async (_case, make) => {
        vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
        const camera = make()
        const driver = protocolSession(camera).driver
        if (!vi.isMockFunction(driver.send)) vi.spyOn(driver, 'send').mockResolvedValue({ code: 0x2001 } as never)
        await camera.connect()
        await vi.advanceTimersByTimeAsync(2_000)
        expect(killed).toEqual([])
        expect(vi.getTimerCount()).toBe(0)
    })
})
