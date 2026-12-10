import { describe, expect, it, vi } from 'vitest'
import { SonyCamera } from '@vendors/sony/sony-camera'
import { Camera } from '@camera/index'
import { protocolSession } from '@camera/protocol-session'
import { captureDriverImage } from '@vendors/generic/capture-driver-image'
import { sonyPropertyInventory } from '@tests/fixtures/camera-fixtures'

function fixture() {
    const facade = new Camera({ vendorId: 0x054c, transport: { isLittleEndian: () => true } as any })
    const camera = protocolSession(facade).driver as SonyCamera
    vi.spyOn(protocolSession(facade), 'getSonyPropertyStates').mockResolvedValue([])
    Object.assign(camera, { liveViewPostViewEnabled: true })
    camera.refreshPropertyStates = vi.fn(async () => {
        (camera as any).propertyCache.set(0x500a, { vendorExtensions: { enabled: true } })
        return []
    })
    const sent: string[] = []
    let destinationRaw = 0x0010
    camera.get = vi.fn(async property => property.name === 'FocusMode' ? 'AF-C' : 'CAMERA_DEVICE') as any
    camera.set = vi.fn(async (property, value) => {
        sent.push(`${property.name}:${value}`)
        if (property.name === 'StillImageSaveDestination') {
            const codec = camera.registry.properties.StillImageSaveDestination.codec(camera.registry)
            destinationRaw = new DataView(codec.encode(value as any).buffer).getUint16(0, true)
        }
        if (property.name === 'ShutterReleaseButton' && value === 'DOWN') {
            if (destinationRaw & 1)
                (camera as any).handleEvent({ code: 0xc201, parameters: [7], transactionId: 1 });
            (camera as any).handleEvent({ code: 0xc206, parameters: [], transactionId: 1 })
        }
    }) as any
    camera.send = vi.fn(async operation => operation.name === 'GetObjectInfo'
        ? { code: 0x2001, data: { objectCompressedSize: 4 } }
        : { code: 0x2001, data: Uint8Array.of(0xff, 0xd8, 0xff, 0xd9) }) as any
    return { camera, facade, sent }
}

describe('Sony shutter and host transfer sequencing', () => {
    it.each([['HOST_DEVICE', 1], ['CAMERA_DEVICE', 16], ['BOTH_DEVICES', 17]] as const)(
        'encodes Sony destination %s as wire value %i', (destination, raw) => {
            const { camera } = fixture()
            const codec = camera.registry.properties.StillImageSaveDestination.codec(camera.registry)
            expect(codec.encode(destination)).toEqual(Uint8Array.of(raw, 0))
            expect(codec.decode(Uint8Array.of(raw, 0)).value).toBe(destination)
        })
    it('waits for fresh writable focus state before restoring autofocus after capture', async () => {
        const { camera } = fixture()
        let polls = 0
        camera.refreshPropertyStates = vi.fn(async () => {
            const enabled = ++polls > 2
            ;(camera as any).propertyCache.set(0x500a, { vendorExtensions: { enabled } })
            // The save destination is writable again once the body has finished with the shot.
            ;(camera as any).propertyCache.set(camera.registry.properties.StillImageSaveDestination.code, { vendorExtensions: { enabled } })
            return []
        })
        const original = (camera.set as any).getMockImplementation()
        camera.set = vi.fn(async (property, value) => {
            if (property.name === 'FocusMode' && value === 'AF-C') expect(polls).toBe(3)
            return original(property, value)
        }) as any
        await camera.captureImage({ autofocus: false })
        // Focus restores after the third read; the destination check then reads once more.
        expect(polls).toBe(4)
    })
    it('explicit memory capture enables host delivery and restores the original destination', async () => {
        const { facade, sent } = fixture()
        const result = await captureDriverImage(facade, { destination: 'memory', autofocus: false })
        expect(result.data).toEqual(Uint8Array.of(0xff, 0xd8, 0xff, 0xd9))
        expect(sent[0]).toBe('StillImageSaveDestination:HOST_DEVICE')
        expect(sent.at(-1)).toBe('StillImageSaveDestination:CAMERA_DEVICE')
    })
    it('rejects a truncated host image even when the caller omits returned metadata', async () => {
        const { camera, sent } = fixture()
        camera.send = vi.fn(async operation => operation.name === 'GetObjectInfo'
            ? { code: 0x2001, data: { objectCompressedSize: 5 } }
            : { code: 0x2001, data: Uint8Array.of(0xff, 0xd8, 0xff, 0xd9) }) as any
        await expect(camera.captureImage({ autofocus: false, includeInfo: false }))
            .rejects.toThrow('transfer length differs')
        expect(sent.at(-1)).toBe('StillImageSaveDestination:CAMERA_DEVICE')
    })
    it('rejects refused host-image metadata before starting a transfer', async () => {
        const { camera } = fixture()
        camera.send = vi.fn(async () => ({ code: 0x2009 })) as any
        await expect(camera.captureImage({ autofocus: false })).rejects.toThrow('captured-image information')
        expect(camera.send).toHaveBeenCalledTimes(1)
    })
    it('observes a host image event delivered during shutter release', async () => {
        const { camera, sent } = fixture()
        const result = await camera.captureImage({ autofocus: false })
        expect(result.data).toEqual(Uint8Array.of(0xff, 0xd8, 0xff, 0xd9))
        expect(sent).toEqual(['StillImageSaveDestination:BOTH_DEVICES', 'FocusMode:Manual', 'ShutterHalfReleaseButton:DOWN', 'ShutterReleaseButton:DOWN',
            'ShutterReleaseButton:UP', 'ShutterHalfReleaseButton:UP', 'FocusMode:AF-C', 'StillImageSaveDestination:CAMERA_DEVICE'])
    })
    it('fires without waiting for focus when the body is in manual focus, leaving the focus mode alone', async () => {
        // The bench FX2 in MF never reports focus: an autofocus capture timed out after 3 s with no photo.
        const { camera, sent } = fixture()
        camera.get = vi.fn(async property => property.name === 'FocusMode' ? 'Manual' : 'CAMERA_DEVICE') as any
        const waitForFocus = vi.spyOn(camera as any, 'waitForFocus')
        const result = await camera.captureImage({ autofocus: true })
        expect(result.data).toEqual(Uint8Array.of(0xff, 0xd8, 0xff, 0xd9))
        expect(waitForFocus).not.toHaveBeenCalled()
        expect(sent.filter(entry => entry.startsWith('FocusMode'))).toEqual([])
    })
    it('does not require a host image event for explicit card-only capture', async () => {
        const { camera } = fixture()
        Object.assign(camera, { liveViewPostViewEnabled: false })
        camera.set = vi.fn(async (property, value) => {
            if (property.name === 'ShutterReleaseButton' && value === 'DOWN')
                (camera as any).handleEvent({ code: 0xc206, parameters: [], transactionId: 1 })
        }) as any
        expect(await camera.captureImage({ autofocus: false, includeInfo: false, includeData: false })).toEqual({})
        expect(camera.send).not.toHaveBeenCalled()
        expect(camera.set).not.toHaveBeenCalledWith(camera.registry.properties.SetPostViewEnable, 'ENABLE')
    })
    it.each([
        ['the half-press', 'ShutterHalfReleaseButton:DOWN', 'StillImageSaveDestination:CAMERA_DEVICE', {}],
        ['the full-shutter release', 'ShutterReleaseButton:UP', 'FocusMode:AF-C', { includeInfo: false, includeData: false }],
    ] as const)('releases both stages and restores focus when %s fails', async (_stage, failing, last, options) => {
        const { camera, sent } = fixture()
        sent.length = 0
        camera.set = vi.fn(async (property, value) => {
            sent.push(`${property.name}:${value}`)
            if (`${property.name}:${value}` === failing) throw new Error('CameraBusy')
        }) as any
        await expect(camera.captureImage({ autofocus: false, ...options })).rejects.toThrow('CameraBusy')
        expect(sent).toEqual(expect.arrayContaining(['ShutterReleaseButton:UP', 'ShutterHalfReleaseButton:UP', 'FocusMode:AF-C']))
        expect(sent.at(-1)).toBe(last)
    })
    // darkgrade02's FX2, 2026-11-25 (Matrix CI 929eafe3): switched from Movie Flexible Exposure to
    // Program Auto in a dim room, the body chose 10" (DSC00245.JPG: ExposureTime 10/1, ISO 1250)
    // and announced the image only after the exposure and its noise-reduction dark frame.
    it.each([
        ['10"', 0x0064000a, true],
        ['1/250', 0x000100fa, false],
    ] as const)('waits for the image of a %s exposure the body reports under S1', async (_label, shutterRaw, arrives) => {
        vi.useFakeTimers()
        try {
            const { camera } = fixture()
            const { registry } = camera
            const inventory = sonyPropertyInventory(registry, [
                { code: registry.properties.ExposureProgramMode.code, datatype: 6, current: 0x00010002 },
                { code: registry.properties.ShutterSpeed.code, datatype: 6, current: shutterRaw, writable: false, enabled: 2 },
                { code: registry.properties.FocusMode.code, datatype: 4, current: 0x0001, choices: [0x0001, 0x8004] },
                { code: registry.properties.StillImageSaveDestination.code, datatype: 4, current: 0x0011, choices: [0x0010, 0x0011] },
            ])
            camera.refreshPropertyStates = vi.fn(async () => {
                const cache = (camera as any).propertyCache as Map<number, unknown>
                cache.clear()
                for (const descriptor of inventory.properties) cache.set(descriptor.devicePropertyCode, descriptor)
                return []
            })
            const original = (camera.set as any).getMockImplementation()
            camera.set = vi.fn(async (property, value) => {
                if (property.name !== 'ShutterReleaseButton' || value !== 'DOWN') return original(property, value)
                // Exposure, dark frame, then the host object: 21 s after S2.
                setTimeout(() => (camera as any).handleEvent({ code: 0xc201, parameters: [7], transactionId: 1 }), 21_000)
            }) as any
            const capture = camera.captureImage({ autofocus: false }).then(
                image => ({ image }),
                error => ({ error })
            )
            await vi.advanceTimersByTimeAsync(40_000)
            const outcome: any = await capture
            if (arrives) expect(outcome.image?.data).toEqual(Uint8Array.of(0xff, 0xd8, 0xff, 0xd9))
            else expect(String(outcome.error)).toContain('Timed out after 15.008 seconds waiting for Sony captured-image handle')
        } finally {
            vi.useRealTimers()
        }
    })
})
