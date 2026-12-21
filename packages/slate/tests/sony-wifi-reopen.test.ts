import { Camera } from '@camera/index'
import { CameraRefusedError } from '@camera/errors'
import { DeviceInfoCodec } from '@ptp/datasets/device-info-dataset'
import { encodedDeviceInfo, sonyPropertyBytes } from '@tests/fixtures/camera-fixtures'
import { answeringTransport, ptpContainer } from '@tests/fixtures/ptp-wire'
import { TransportType } from '@transport/interfaces/transport-types'
import { createSonyRegistry } from '@vendors/registry'
import { SonyCamera } from '@vendors/sony/sony-camera'
import { vendorDriver } from '@tests/fixtures/vendor-driver'
import { expect, it, vi } from 'vitest'

async function playbackCamera(failure?: string) {
    const registry = createSonyRegistry(true)
    const identity = (serialNumber: string) => new DeviceInfoCodec(registry).encode(encodedDeviceInfo(registry, {
        manufacturer: 'Sony', model: 'ILME-FX2', serialNumber, eventsSupportedRaw: [0xc234],
    }))
    const data = new Map([
        [0x1001, identity('selected')],
        [0x9201, new Uint8Array(8)],
        [0x9202, Uint8Array.of(44, 1)],
        [0x9209, sonyPropertyBytes(registry, [
            { code: 0xd21d, datatype: 2, current: 0, writable: false },
            { code: 0xd0bc, datatype: 2, current: 2, writable: false },
        ])],
    ])
    let reopening = false
    let lost: (() => void) | undefined
    const { sent, transport } = answeringTransport(({ code, transactionId }) => {
        if (code === 0x1003) reopening = true
        if (reopening && failure === 'occupied' && code === 0x1002) return [ptpContainer(3, 0x201e, transactionId)]
        if (reopening && failure === 'inventory' && code === 0x9209) return [ptpContainer(3, 0x2019, transactionId)]
        if (reopening && failure === 'drop' && code === 0x9209) {
            void transport.disconnect()
            lost?.()
            throw new Error('Connection lost')
        }
        const payload = data.get(code)
        const ok = ptpContainer(3, 0x2001, transactionId)
        return payload ? [ptpContainer(2, code, transactionId, payload), ok] : [ok]
    })
    const wifi = {
        ...transport,
        getType: () => TransportType.IP,
        remoteSession: { expectedSerialNumber: 'selected' },
        onDisconnect(handler: () => void) { lost = handler },
    }
    const camera = new Camera({ vendorId: 0x054c, transport: wifi, firstContact: false })
    const disconnected = vi.fn()
    await camera.connect({ observeOnly: true })
    camera.on('disconnected', disconnected)
    if (failure === 'identity') data.set(0x1001, identity('different'))
    if (failure === 'handshake') vi.spyOn(wifi, 'connect').mockRejectedValue(new Error('Rejected command connection'))
    return { camera, transport, sent, disconnected }
}

it.each(['handshake', 'identity', 'occupied', 'inventory', 'drop'])(
    'ends the Sony Wi-Fi session once if playback recovery fails at %s before the shutter',
    async failure => {
        const { camera, transport, sent, disconnected } = await playbackCamera(failure)
        try {
            await expect(camera.takePhoto({ destination: 'card', download: false, autofocus: false })).rejects.toBeInstanceOf(CameraRefusedError)
            expect(transport.isConnected()).toBe(false)
            expect(disconnected).toHaveBeenCalledOnce()
            expect(sent.filter(request => request.code === 0x1003)).toHaveLength(failure === 'inventory' ? 2 : 1)
            expect(sent.some(request => request.code === 0x9207)).toBe(false)
            const commands = sent.length
            await expect(camera.getRecordingState()).rejects.toThrow(/not connected/)
            expect(sent).toHaveLength(commands)
        } finally {
            await camera.disconnect()
        }
        expect(disconnected).toHaveBeenCalledOnce()
    }
)

it('keeps subscribers through a successful Sony Wi-Fi playback reopen', async () => {
    const { camera, disconnected } = await playbackCamera()
    try {
        expect(await vendorDriver(camera, SonyCamera).returnToShooting()).toBe(true)
        expect(await camera.getRecordingState()).toBe('idle')
        expect(disconnected).not.toHaveBeenCalled()
    } finally {
        await camera.disconnect()
    }
    expect(disconnected).toHaveBeenCalledOnce()
})
