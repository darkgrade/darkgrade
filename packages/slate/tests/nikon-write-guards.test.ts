/**
 * Nikon write guards for the new format properties. Fixture copied from nikon-format-controls.test.ts,
 * plus a hook that changes the body between setControl's own fresh observation and its write (as a person on
 * the body, or another client, can).
 */
import { Camera } from '@camera/index'
import { protocolSession } from '@camera/protocol-session'
import type { OperationDefinition } from '@ptp/types/operation'
import { deviceInfo, fakeTransport, propertyDescriptor, vendorCodeList } from '@tests/fixtures/camera-fixtures'
import type { NikonCamera } from '@vendors/nikon/nikon-camera'
import { afterEach, describe, expect, it, vi } from 'vitest'

afterEach(() => vi.restoreAllMocks())

const UINT8 = 2,

    UINT32 = 6,
    UINT64 = 8
const code = {
    selector: 0xd1a6,
    fileType: 0xd0af,
    screenSize: 0xd0a0,
    imageQuality: 0x5004,
    imageArea: 0xd030,
    hiResZoom: 0x0001d033,
    liveViewSize: 0xd1ac,
    h265Tone: 0x0001d001,
    nRawTone: 0x0001d028,
    photoTone: 0x0001d01c,
}
const frame = (width: number, height: number, rate: number) => (BigInt(width) << 48n) | (BigInt(height) << 32n) | (BigInt(rate) << 16n)

interface Property {
    datatype: number
    current: number | bigint
    choices?: (number | bigint)[]
}

/** `afterRead(code, reads)` runs after each descriptor read of `code`, `reads` counting from 1. */
function nikonBody(mode: 'photo' | 'video', afterRead: (code: number, reads: number, properties: Map<number, Property>) => void) {
    const camera = new Camera({ vendorId: 0x04b0, transport: fakeTransport() })
    const driver = protocolSession(camera).driver as NikonCamera
    driver.sessionId = 1
    const properties = new Map<number, Property>(
        Object.entries({
            [code.selector]: { datatype: UINT8, current: mode === 'video' ? 1 : 0, choices: [0, 1] },
            [code.fileType]: { datatype: UINT32, current: 0x00010a00, choices: [0x00000801, 0x00010800, 0x00010a00, 0x00020c02] },
            [code.screenSize]: { datatype: UINT64, current: frame(3840, 2160, 30), choices: [frame(3840, 2160, 30), frame(3840, 2160, 60)] },
            [code.imageQuality]: { datatype: UINT8, current: 12, choices: [0, 2, 4, 7, 8, 10, 12] },
            [code.imageArea]: { datatype: UINT8, current: 0, choices: [0, 2, 4, 5] },
            [code.hiResZoom]: { datatype: UINT8, current: 0, choices: [0, 1] },
            [code.liveViewSize]: { datatype: UINT8, current: 2, choices: [1, 2, 3] },
            [code.h265Tone]: { datatype: UINT8, current: 0, choices: [0, 1, 2] },
            [code.nRawTone]: { datatype: UINT8, current: 1, choices: [0, 1] },
            [code.photoTone]: { datatype: UINT8, current: 0, choices: [0, 2] },
        }).map(([key, value]) => [Number(key), value])
    )
    const writes: { code: number; value: number | bigint }[] = []
    const reads = new Map<number, number>()
    const standard = [code.imageQuality, code.selector]
    const vendor = [...properties.keys()].filter(key => !standard.includes(key))
    const send = async (operation: OperationDefinition, parameters: Record<string, number>, data?: Uint8Array) => {
        if (operation.name === 'GetDeviceInfo') return { code: 0x2001, data: deviceInfo(camera, standard, [0x1001, 0x9439]) }
        if (operation.name === 'GetVendorCodes') return { code: 0x2001, data: vendorCodeList(driver.registry, vendor) }
        if (operation.name === 'DeviceReady') return { code: 0x2001 }
        const key = parameters.DevicePropCode!
        const property = properties.get(key)
        if (operation.name === 'SetDevicePropValueEx') {
            const view = new DataView(data!.buffer, data!.byteOffset, data!.byteLength)
            const value =
                data!.length === 8 ? view.getBigUint64(0, true) : data!.length === 4 ? view.getUint32(0, true) : data!.length === 2 ? view.getUint16(0, true) : view.getUint8(0)
            writes.push({ code: key, value })
            if (property) property.current = value
            return { code: 0x2001 }
        }
        if (!property) return { code: 0x200a }
        const reply = { code: 0x2001, data: propertyDescriptor(driver.registry, { ...property, code: key }, true) }
        const count = (reads.get(key) ?? 0) + 1
        reads.set(key, count)
        afterRead(key, count, properties)
        return reply
    }
    vi.spyOn(driver as unknown as { sendTransaction: typeof send }, 'sendTransaction').mockImplementation(send)
    return { camera, writes }
}

describe('Nikon mode guard on the new mode-specific properties', () => {
    it('refuses a video file type write when the body switched to photo after the observation (baseline: guarded)', async () => {
        const { camera, writes } = nikonBody('video', (key, _reads, properties) => {
            if (key === code.fileType) properties.get(code.selector)!.current = 0
        })
        await expect(camera.setControl('videoFormat', 'H.264 8-bit (MP4)')).rejects.toThrow()
        expect(writes).toEqual([])
    })

    it('refuses a video Hi-Res Zoom write when the body switched to photo after the observation', async () => {
        const { camera, writes } = nikonBody('video', (key, _reads, properties) => {
            if (key === code.hiResZoom) properties.get(code.selector)!.current = 0
        })
        await expect(camera.setControl('digitalZoom', 'Hi-Res Zoom')).rejects.toThrow()
        expect(writes).toEqual([])
    })

    it('refuses a photo image-area write when the body switched to video after the observation', async () => {
        const { camera, writes } = nikonBody('photo', (key, _reads, properties) => {
            if (key === code.imageArea) properties.get(code.selector)!.current = 1
        })
        await expect(camera.setControl('aspectRatio', '16:9')).rejects.toThrow()
        expect(writes).toEqual([])
    })

    it('refuses a photo tone-mode write when the body switched to video after the observation', async () => {
        const { camera, writes } = nikonBody('photo', (key, _reads, properties) => {
            if (key === code.photoTone) properties.get(code.selector)!.current = 1
        })
        await expect(camera.setControl('pictureProfile', 'HLG')).rejects.toThrow()
        expect(writes).toEqual([])
    })
})

describe('Nikon video picture profile follows the file type at write time', () => {
    it('does not write the H.265 tone mode after the file type changed to N-RAW', async () => {
        const { camera, writes } = nikonBody('video', (key, reads, properties) => {
            // The observation reads the file type once; it changes right after.
            if (key === code.fileType && reads === 1) properties.get(code.fileType)!.current = 0x00020c02
        })
        await expect(camera.setControl('pictureProfile', 'HLG')).rejects.toThrow()
        expect(writes.filter(write => write.code === code.h265Tone)).toEqual([])
    })
})
