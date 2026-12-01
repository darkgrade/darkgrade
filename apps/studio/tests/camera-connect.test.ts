import { Camera } from '@darkgrade/slate'
import { CameraService } from '@main/camera-service'
import { afterEach, describe, expect, it, vi } from 'vitest'

const attached: { deviceDescriptor: { idVendor: number } }[] = []
vi.mock('electron', () => ({ app: { getPath: () => '/tmp', getPathForFile: () => '/tmp' } }))
vi.mock('@main/usb-experiments', () => ({ stopSwiftLiveView: () => {}, onUsbTransportChanged: () => {}, experimentalCameraOptions: () => ({}) }))
vi.mock('@main/macos-camera-daemon', () => ({ killMacCameraDaemons: async () => {} }))
vi.mock('usb', async () => {
    const { EventEmitter } = await import('node:events')
    return { usb: new EventEmitter(), getDeviceList: () => attached }
})

afterEach(() => {
    attached.length = 0
    vi.restoreAllMocks()
})

describe("Studio's connect with no camera found", () => {
    it('does not open a session when no Sony, Nikon or Canon device is on USB', async () => {
        vi.spyOn(Camera, 'discover').mockResolvedValue([])
        const connect = vi.spyOn(Camera.prototype, 'connect')
        await expect(new CameraService().connect()).rejects.toThrow('No camera is connected')
        expect(connect).not.toHaveBeenCalled()
    })

    it('still tries the generic connect for a known body discovery does not list (another USB mode)', async () => {
        attached.push({ deviceDescriptor: { idVendor: 0x04a9 } })
        vi.spyOn(Camera, 'discover').mockResolvedValue([])
        const connect = vi.spyOn(Camera.prototype, 'connect').mockRejectedValue(new Error('No PTP interface'))
        await expect(new CameraService().connect()).rejects.toThrow('No PTP interface')
        expect(connect).toHaveBeenCalled()
    })
})
