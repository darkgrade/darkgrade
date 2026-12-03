import { Camera } from '@darkgrade/slate'
import { CameraService } from '@main/camera-service'
import { usb, type Device } from 'usb'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp', getPathForFile: () => '/tmp' } }))
vi.mock('@main/usb-experiments', () => ({ stopSwiftLiveView: () => {}, onUsbTransportChanged: () => {}, experimentalCameraOptions: () => ({}) }))
vi.mock('@main/macos-camera-daemon', () => ({ killMacCameraDaemons: async () => {} }))
vi.mock('usb', async () => {
    const { EventEmitter } = await import('node:events')
    return { usb: new EventEmitter() }
})

afterEach(() => vi.restoreAllMocks())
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
