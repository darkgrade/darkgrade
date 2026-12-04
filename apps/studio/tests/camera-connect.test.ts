import { Camera, CameraOutcomeUnknownError, type CameraInfo, type DiscoveredCamera } from '@darkgrade/slate'
import { CameraService } from '@main/camera-service'
import { cameraDisplayName, cameraId } from '@main/camera-service/connection'
import {
    ConnectionProblemError,
    connectionFailureNotice,
    recoveryFailedNotice,
} from '@main/camera-service/connection-notices'
import { preferences } from '@main/preferences'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { usb, type Device } from 'usb'
import { afterEach, describe, expect, it, vi } from 'vitest'

/** The device each Camera was made for, in order: which body Studio asked Slate to open. */
const opened = vi.hoisted(() => ({ devices: [] as unknown[] }))
vi.mock('@darkgrade/slate', async importOriginal => {
    const slate = await importOriginal<typeof import('@darkgrade/slate')>()
    class Camera extends slate.Camera {
        constructor(options?: ConstructorParameters<typeof slate.Camera>[0]) {
            super(options)
            opened.devices.push(options?.device)
        }
    }
    return { ...slate, Camera }
})

/** Studio's Application Support folder for this run: a chosen camera is saved to its preferences.json. */
const userData = vi.hoisted(() => ({ path: '' }))
userData.path = mkdtempSync(join(tmpdir(), 'studio-connect-'))
vi.mock('electron', () => ({ app: { getPath: () => userData.path, getPathForFile: () => '/tmp' } }))
vi.mock('@main/usb-experiments', () => ({ stopSwiftLiveView: () => {}, onUsbTransportChanged: () => {}, experimentalCameraOptions: () => ({}) }))
vi.mock('@main/macos-camera-daemon', () => ({ killMacCameraDaemons: async () => {} }))
vi.mock('usb', async () => {
    const { EventEmitter } = await import('node:events')
    return { usb: new EventEmitter() }
})

afterEach(() => {
    vi.restoreAllMocks()
    // A camera chosen in one test is not the next test's saved choice.
    preferences.set({ chosenCameraId: null })
})
/** A plugged-in device as node-usb announces it; only its ids are read. */
const attach = (idVendor: number, idProduct: number) => usb.emit('attach', { deviceDescriptor: { idVendor, idProduct } } as unknown as Device)

describe("Studio's connect with no camera found", () => {
    it('does not open a session when discovery lists no PTP camera of any make', async () => {
        vi.spyOn(Camera, 'discover').mockResolvedValue([])
        const connect = vi.spyOn(Camera.prototype, 'connect')
        await expect(new CameraService().connect()).rejects.toThrow('No camera is connected')
        expect(connect).not.toHaveBeenCalled()
    })

    it('opens any make discovery lists, not only Sony, Nikon and Canon', async () => {
        vi.spyOn(Camera, 'discover').mockResolvedValue([{ vendorId: 0x04cb, productId: 0x02e3, manufacturer: 'FUJIFILM', model: 'X-T5' }])
        const connect = vi.spyOn(Camera.prototype, 'connect').mockRejectedValue(new Error('stop here'))
        await expect(new CameraService().connect()).rejects.toThrow('stop here')
        expect(connect).toHaveBeenCalled()
    })

    it('still tries the generic connect when discovery itself failed', async () => {
        vi.spyOn(Camera, 'discover').mockRejectedValue(new Error('USB enumeration failed'))
        const connect = vi.spyOn(Camera.prototype, 'connect').mockRejectedValue(new Error('No PTP interface'))
        await expect(new CameraService().connect()).rejects.toThrow('No PTP interface')
        expect(connect).toHaveBeenCalled()
    })

    it('auto-connects a camera of any make when it is plugged in, and ignores other devices', async () => {
        vi.useFakeTimers()
        try {
            const service = new CameraService()
            const connect = vi.spyOn(service, 'connect').mockResolvedValue(service.getState())
            const discover = vi.spyOn(Camera, 'discover').mockResolvedValue([])
            service.startAutoDetect()
            await vi.dynamicImportSettled()
            attach(0x046d, 0xc52b)
            await vi.runAllTimersAsync()
            expect(connect).not.toHaveBeenCalled()
            discover.mockResolvedValue([{ vendorId: 0x04cb, productId: 0x02e3, manufacturer: 'FUJIFILM', model: 'X-T5' }])
            attach(0x04cb, 0x02e3)
            await vi.runAllTimersAsync()
            expect(connect).toHaveBeenCalledTimes(1)
        } finally {
            vi.useRealTimers()
        }
    })
})

describe("Studio's quit while a camera is still connecting", () => {
    it('waits for the opening session and closes it again, so no USB handle outlives the quit', async () => {
        vi.spyOn(Camera, 'discover').mockResolvedValue([{ vendorId: 0x04a9, productId: 0x3294, manufacturer: 'Canon Inc.', model: 'Canon EOS 80D' }])
        let opened!: () => void
        vi.spyOn(Camera.prototype, 'connect').mockImplementation(() => new Promise<void>(resolve => (opened = resolve)))
        const disconnect = vi.spyOn(Camera.prototype, 'disconnect').mockResolvedValue()
        const getInfo = vi.spyOn(Camera.prototype, 'getInfo')
        const service = new CameraService()
        const connecting = service.connect()
        await vi.waitFor(() => expect(opened).toBeTypeOf('function'))

        let disposed = false
        const disposing = service.dispose().then(() => (disposed = true))
        await new Promise(resolve => setTimeout(resolve, 10))
        expect(disposed).toBe(false)

        opened()
        await expect(connecting).rejects.toThrow('Studio is quitting')
        await disposing
        expect(disconnect).toHaveBeenCalledTimes(1)
        expect(getInfo).not.toHaveBeenCalled()
        expect(service.connected).toBe(false)
        await expect(service.connect()).rejects.toThrow('Studio is quitting')
    })
})

// -------------------------------------------------------------------------------------------------
// Which camera, what it is called, and what the window says when connecting goes wrong.

const SONY = 0x054c
const A7_IV = 0x0da7
const sony = (serialNumber?: string): DiscoveredCamera => ({
    vendorId: SONY,
    productId: A7_IV,
    manufacturer: 'Sony',
    model: 'ILCE-7M4',
    ...(serialNumber && { serialNumber }),
})
const sonyInfo: CameraInfo = { manufacturer: 'Sony', model: 'ILCE-7M4', firmware: '3.00', connection: 'usb' }
/** The USB filter of the body Studio last asked Slate to open. */
const lastOpened = () => (opened.devices.at(-1) as { usb: { filters: unknown[] } } | undefined)?.usb.filters[0]

/**
 * A service that connects to stand-in bodies: Slate lists `attached.cameras`, opening and closing one
 * succeeds, and the areas that would talk to it afterwards (settings, live view, battery, clock, card,
 * the recording watch) are left out.
 */
function connecting(cameras: DiscoveredCamera[] = []) {
    const attached = { cameras }
    vi.spyOn(Camera, 'discover').mockImplementation(async () => attached.cameras)
    const connect = vi.spyOn(Camera.prototype, 'connect').mockResolvedValue()
    const disconnect = vi.spyOn(Camera.prototype, 'disconnect').mockResolvedValue()
    vi.spyOn(Camera.prototype, 'getInfo').mockResolvedValue(sonyInfo)
    const service = new CameraService()
    for (const area of ['refreshSettings', 'startLiveView', 'stopLiveView'] as const)
        vi.spyOn(service, area).mockResolvedValue(undefined as never)
    for (const area of ['startBatteryPolling', 'startClockSync', 'scheduleFilesRefresh', 'subscribeToCameraEvents', 'startRecordingWatch'] as const)
        vi.spyOn(service, area).mockImplementation(() => {})
    opened.devices.length = 0
    return { service, attached, connect, disconnect }
}

describe("Studio's name for a camera", () => {
    it('is the model the body reports, led by its common name where Slate has one', () => {
        expect(cameraDisplayName(sony(), sonyInfo)).toBe('Sony Alpha-A7 IV (ILCE-7M4)')
        // Before a body is opened only its USB strings are known; they name it the same way.
        expect(cameraDisplayName(sony())).toBe('Sony Alpha-A7 IV (ILCE-7M4)')
        expect(cameraDisplayName({ vendorId: 0x04a9, productId: 0x3294 }, { manufacturer: 'Canon', model: 'Canon EOS 80D' })).toBe('Canon EOS 80D')
        // A USB id Slate's table does not know is still named by what the camera says.
        expect(cameraDisplayName({ vendorId: 0x04b0, productId: 0xffff }, { manufacturer: 'Nikon', model: 'Z6_3' })).toBe('Nikon Z6_3')
        expect(cameraDisplayName({ vendorId: 0x04cb, productId: 0x02e3, manufacturer: 'FUJIFILM', model: 'X-T5' })).toBe('FUJIFILM X-T5')
        expect(cameraDisplayName({ vendorId: SONY, productId: 0xffff })).toBe('Sony camera')
    })

    it('shows the opened body’s own model and serial, and opens a lone camera without naming a serial', async () => {
        const { service } = connecting([sony('00D1234')])
        const state = await service.connect()
        expect(state).toMatchObject({ connected: true, vendor: 'Sony', model: 'Sony Alpha-A7 IV (ILCE-7M4)', serial: '00D1234', notice: null })
        expect(state.cameras).toEqual([
            { id: '054c:0da7:00D1234', name: 'Sony Alpha-A7 IV (ILCE-7M4)', serial: '00D1234', connected: true, selectable: true },
        ])
        expect(lastOpened()).toEqual({ vendorId: SONY, productId: A7_IV })
    })
})

describe("Studio's choice between several cameras", () => {
    it('opens the chosen one of two same-model bodies by serial, releasing the first, and keeps to it across a replug', async () => {
        const [first, second] = [sony('A1'), sony('B2')]
        const { service, attached, connect, disconnect } = connecting([first, second])
        expect(await service.connect()).toMatchObject({ serial: 'A1' })
        expect(lastOpened()).toEqual({ vendorId: SONY, productId: A7_IV, serialNumber: 'A1' })
        expect(service.getState().cameras.map(camera => [camera.serial, camera.connected, camera.selectable])).toEqual([
            ['A1', true, true],
            ['B2', false, true],
        ])

        disconnect.mockImplementation(async () => expect(connect).toHaveBeenCalledTimes(1))
        expect(await service.selectCamera(cameraId(second))).toMatchObject({ connected: true, serial: 'B2' })
        expect(disconnect).toHaveBeenCalledTimes(1)
        expect(lastOpened()).toEqual({ vendorId: SONY, productId: A7_IV, serialNumber: 'B2' })

        // The other body of the model is unplugged: the one Studio holds stays connected.
        attached.cameras = [second]
        await service.cameraUnplugged(SONY, A7_IV)
        expect(service.getState()).toMatchObject({ connected: true, serial: 'B2', cameras: [{ serial: 'B2' }] })

        // The held body is unplugged: Studio lets go and says so.
        attached.cameras = []
        await service.cameraUnplugged(SONY, A7_IV)
        expect(service.getState()).toMatchObject({ connected: false, notice: { tone: 'info', title: 'The camera was unplugged' } })

        // Both come back, the other one listed first: Studio returns to the body it held.
        attached.cameras = [first, second]
        await service.cameraPluggedIn(SONY, A7_IV)
        expect(service.getState()).toMatchObject({ connected: true, serial: 'B2', notice: null })
        expect(lastOpened()).toEqual({ vendorId: SONY, productId: A7_IV, serialNumber: 'B2' })
        await service.disconnect()
    })

    it('returns at the next launch to the body chosen among several, and falls back as ever when it is not attached', async () => {
        const [first, second] = [sony('A1'), sony('B2')]
        const session = connecting([first, second])
        // Nothing chosen yet: the first body listed, and connecting to it on its own is not a choice.
        expect(await session.service.connect()).toMatchObject({ serial: 'A1' })
        expect(preferences.get().chosenCameraId).toBeNull()
        await session.service.selectCamera(cameraId(second))
        expect(preferences.get().chosenCameraId).toBe('054c:0da7:B2')
        await session.service.disconnect()

        // The next launch: a new service, the same two bodies in the same order.
        const relaunched = connecting([first, second])
        expect(await relaunched.service.connect()).toMatchObject({ connected: true, serial: 'B2' })
        expect(lastOpened()).toEqual({ vendorId: SONY, productId: A7_IV, serialNumber: 'B2' })
        await relaunched.service.disconnect()

        // A launch without the chosen body opens what is attached, and the choice is kept for when it returns.
        const without = connecting([first])
        expect(await without.service.connect()).toMatchObject({ connected: true, serial: 'A1', notice: null })
        expect(preferences.get().chosenCameraId).toBe('054c:0da7:B2')
        await without.service.disconnect()
        const returned = connecting([first, second])
        expect(await returned.service.connect()).toMatchObject({ serial: 'B2' })
        await returned.service.disconnect()
    })

    it('forgets what the last body could do when it lets go, so the next one’s buttons wait for its own answer', async () => {
        const { service } = connecting([sony('A1')])
        await service.connect()
        const refused = { supported: false, reason: 'Put the lever at Photo' }
        service.actions = { ...service.observedActions({ operations: {} } as never), takePhoto: refused }
        expect(service.getState().actions?.takePhoto).toEqual(refused)
        await service.disconnect()
        expect(service.actions).toBeNull()
        // Reconnected, before the first capabilities read (left out of this stand-in): nothing stale is shown.
        expect((await service.connect()).actions).toBeNull()
        await service.disconnect()
    })

    it('opens neither of two bodies it cannot tell apart, and says why', async () => {
        const { service, connect } = connecting([sony(), sony()])
        await expect(service.connect()).rejects.toThrow(/cannot tell them apart/)
        expect(connect).not.toHaveBeenCalled()
        expect(service.getState().cameras.map(camera => camera.selectable)).toEqual([false, false])
        expect(service.getState().notice).toMatchObject({
            tone: 'error',
            title: 'Studio can’t tell these two cameras apart',
            steps: ['Two Sony Alpha-A7 IV (ILCE-7M4) bodies are attached and neither reports a serial number.', 'Unplug one of them, then try again.'],
        })
    })

    it('never opens another body in place of the one chosen, or the one a recovery lost', async () => {
        vi.useFakeTimers()
        try {
            const [first, second] = [sony('A1'), sony('B2')]
            const { service, attached, connect } = connecting([first, second])
            await service.connect()
            attached.cameras = [first]
            const chosen = service.selectCamera(cameraId(second))
            chosen.catch(() => {})
            await vi.runAllTimersAsync()
            await expect(chosen).rejects.toThrow('Sony Alpha-A7 IV (ILCE-7M4) is no longer attached')
            expect(service.getState()).toMatchObject({ connected: false, notice: { title: 'Sony Alpha-A7 IV (ILCE-7M4) is no longer attached' } })
            expect(connect).toHaveBeenCalledTimes(1)

            // Back on the first body, its session is lost and only the second is still attached.
            await service.selectCamera(cameraId(first))
            expect(connect).toHaveBeenCalledTimes(2)
            attached.cameras = [second]
            service.scheduleRecovery(new Error('session lost'))
            expect(service.getState()).toMatchObject({ phase: 'recovering', notice: { tone: 'progress', title: 'Reconnecting to the camera…' } })
            await vi.runAllTimersAsync()
            expect(connect).toHaveBeenCalledTimes(2)
            expect(service.getState()).toMatchObject({ connected: false, phase: 'idle', notice: { tone: 'error', title: 'Sony Alpha-A7 IV (ILCE-7M4) is no longer attached' } })
        } finally {
            vi.useRealTimers()
        }
    })
})

describe("Studio's connection notices", () => {
    const named = (name: string, message: string) => Object.assign(new Error(message), { name })

    it.each([
        ['another app holds the camera', new Error('LIBUSB_ERROR_ACCESS'), {}, 'Another app is using the camera', 'EOS Utility, NX Tether, Imaging Edge, Photos or Image Capture'],
        ['a session left open by another program', new Error('OpenSession failed: SessionAlreadyOpen (0x201e)'), {}, 'Another app is using the camera', 'unplug the camera and plug it back in'],
        ['a Sony in the wrong USB mode', new Error('PTP interface not found'), { make: 'Sony' }, 'The camera is in the wrong USB mode', 'set USB Connection Mode to PC Remote'],
        ['a Nikon in the wrong USB mode', new Error('PTP interface not found'), { make: 'Nikon' }, 'The camera is in the wrong USB mode', 'MTP/PTP'],
        ['a Sony attached as a disk', new ConnectionProblemError('none-found', 'No camera is connected'), { asked: true, disks: ['Sony'] }, 'A Sony is attached as a disk, not as a camera', 'PC Remote'],
        ['nothing plugged in when Connect is pressed', new ConnectionProblemError('none-found', 'No camera is connected'), { asked: true }, 'No camera found', 'a USB cable that carries data, not a charge-only one'],
        ['a camera that is asleep or off', named('PTPTimeoutError', 'GetDeviceInfo timed out after 12000 ms'), { make: 'Canon', supportedMake: true }, 'The camera isn’t answering', 'switched on and awake'],
        ['a cable pulled while opening, under Slate’s own error', new CameraOutcomeUnknownError('connect', 'The camera did not answer', { cause: new Error('LIBUSB_TRANSFER_NO_DEVICE') }), {}, 'The camera was unplugged', 'the cable carries data, not only power'],
        ['a make Studio has no driver for', new Error('GetDeviceInfo refused'), { make: 'FUJIFILM', supportedMake: false }, 'Studio can’t control this FUJIFILM yet', 'Sony, Canon and Nikon'],
        ['a Sony that refuses the remote-control handshake', new Error('Sony authentication phase 1 returned 0xa101'), { make: 'Sony' }, 'The camera refused remote control', 'Ctrl w/ Smartphone is Off'],
        ['switching cameras during a take', new ConnectionProblemError('recording', 'Stop the recording before switching cameras'), {}, 'Stop the recording first', 'not recording'],
    ] as const)('explain %s', (_case, error, context, title, step) => {
        const notice = connectionFailureNotice(error, context)
        expect(notice).toMatchObject({ tone: title === 'The camera was unplugged' ? 'info' : 'error', title })
        expect(notice?.steps.join(' ')).toContain(step)
        expect(notice?.detail).toBeUndefined()
    })

    it('say nothing when Studio looked on its own and nothing is plugged in, and keep an unknown error’s own words', () => {
        expect(connectionFailureNotice(new ConnectionProblemError('none-found', 'No camera is connected'))).toBeNull()
        expect(connectionFailureNotice(new Error('Studio is quitting'))).toBeNull()
        expect(connectionFailureNotice(new Error('Unexpected container type 7'))).toEqual({
            tone: 'error',
            title: 'Couldn’t connect to the camera',
            steps: ['Unplug the camera and plug it back in.', 'If it still won’t connect, switch the camera off and on.'],
            detail: 'Unexpected container type 7',
        })
    })

    it('say how a recovery ended: the cause when it is known, and that a take may still be running', () => {
        expect(recoveryFailedNotice(new Error('LIBUSB_ERROR_BUSY'))).toMatchObject({ tone: 'error', title: 'Another app is using the camera' })
        const unknown = recoveryFailedNotice(new Error('Unexpected container type 7'), { wasRecording: true })
        expect(unknown).toMatchObject({ tone: 'error', title: 'Couldn’t reconnect to the camera', detail: 'Unexpected container type 7' })
        expect(unknown.steps.at(-1)).toBe('It was recording when the connection dropped. Check the camera: the recording may still be running.')
    })

    it('are shown for a failed connection, replaced by the next attempt, and put away when dismissed', async () => {
        const { service, connect } = connecting([sony('A1')])
        connect.mockRejectedValue(new Error('LIBUSB_ERROR_BUSY'))
        await expect(service.connect()).rejects.toThrow('LIBUSB_ERROR_BUSY')
        const { notice } = service.getState()
        expect(notice).toMatchObject({ tone: 'error', title: 'Another app is using the camera' })
        expect(service.dismissNotice(notice!.id + 1).notice).not.toBeNull()
        expect(service.dismissNotice(notice!.id).notice).toBeNull()

        connect.mockRejectedValue(new Error('LIBUSB_ERROR_BUSY'))
        await expect(service.connect()).rejects.toThrow()
        connect.mockResolvedValue()
        expect(await service.connect({ asked: true })).toMatchObject({ connected: true, notice: null })
        await service.disconnect()
    })

    it('follow a recovery from trying to recovered', async () => {
        vi.useFakeTimers()
        try {
            const { service, connect, disconnect } = connecting([sony('A1')])
            await service.connect()
            service.scheduleRecovery(new Error('session lost'))
            expect(service.getState().notice).toMatchObject({ tone: 'progress', title: 'Reconnecting to the camera…' })
            await vi.runAllTimersAsync()
            expect([connect.mock.calls.length, disconnect.mock.calls.length]).toEqual([2, 1])
            expect(service.getState()).toMatchObject({
                connected: true,
                phase: 'connected',
                notice: { tone: 'success', title: 'Camera reconnected', steps: ['Sony Alpha-A7 IV (ILCE-7M4) is answering again.'] },
            })
            await service.disconnect()
        } finally {
            vi.useRealTimers()
        }
    })
})
