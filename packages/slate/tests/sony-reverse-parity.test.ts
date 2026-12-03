/**
 * Settings Canon or Nikon had and Sony did not, though Sony bodies have them (a6700 and FX2, 2026-12-02):
 * Pre-AF as continuousAutofocus, the RAW file type as rawCompression, and movie audio as audioRecording.
 */
import { CameraRefusedError } from '@camera/errors'
import { Camera } from '@camera/index'
import { protocolSession } from '@camera/protocol-session'
import type { OperationDefinition } from '@ptp/types/operation'
import { deviceInfo, fakeTransport, sonyPropertyInventory } from '@tests/fixtures/camera-fixtures'
import type { SonyCamera } from '@vendors/sony/sony-camera'
import { describe, expect, it, vi } from 'vitest'

const UINT8 = 2

function sonyBody(records: { code: number; current: number; choices: number[] }[]) {
    const camera = new Camera({ vendorId: 0x054c, transport: fakeTransport() })
    const driver = protocolSession(camera).driver as SonyCamera
    const writes: { code: number; value: number }[] = []
    const properties = records.map(record => ({ ...record, datatype: UINT8 }))
    const send = async (operation: OperationDefinition, parameters: Record<string, number>, data?: Uint8Array) => {
        if (operation.name === 'GetDeviceInfo') return { code: 0x2001, data: deviceInfo(camera, [], [0x1001, 0x9209]) }
        if (operation.name === 'SDIO_SetExtDevicePropValue') {
            const property = properties.find(record => record.code === parameters.DevicePropCode)!
            property.current = data![0]!
            writes.push({ code: property.code, value: property.current })
            return { code: 0x2001 }
        }
        expect(operation.name).toBe('SDIO_GetAllExtDevicePropInfo')
        return { code: 0x2001, data: sonyPropertyInventory(driver.registry, properties) }
    }
    vi.spyOn(driver, 'send').mockImplementation(send as never)
    return { camera, writes }
}

describe('Sony settings Canon and Nikon already had', () => {
    it('offers Pre-AF as continuous AF: 1 Off, 2 On', async () => {
        const { camera, writes } = sonyBody([{ code: 0xd1af, current: 1, choices: [2, 1] }])
        expect((await camera.getCapabilities()).controls.continuousAutofocus).toMatchObject({ value: 'Off', allowedValues: ['On', 'Off'], writable: true })
        expect(await camera.setContinuousAutofocus('On')).toBe('On')
        expect(writes).toEqual([{ code: 0xd1af, value: 2 }])
    })

    it('offers the RAW file type as RAW compression, naming only the values its ARW files showed', async () => {
        // a6700: PTP 1 wrote "Compressed RAW" and 6 "Lossless Compressed RAW" (ExifTool RAWFileType).
        const { camera, writes } = sonyBody([{ code: 0xd288, current: 1, choices: [6, 1] }])
        expect((await camera.getCapabilities()).controls.rawCompression).toMatchObject({ value: 'Compressed', allowedValues: ['Lossless', 'Compressed'] })
        expect(await camera.setRawCompression('Lossless')).toBe('Lossless')
        expect(writes).toEqual([{ code: 0xd288, value: 6 }])
        // The FX2's other values (2 to 5) have not been seen in a file: they are not offered or written.
        const fx2 = sonyBody([{ code: 0xd288, current: 1, choices: [5, 2, 3, 4, 1] }])
        expect((await fx2.camera.getCapabilities()).controls.rawCompression?.allowedValues).toEqual(['Compressed'])
        await expect(fx2.camera.setRawCompression('Lossless')).rejects.toBeInstanceOf(CameraRefusedError)
        expect(fx2.writes).toEqual([])
    })

    it('offers movie audio: 0 records digital silence, 1 the sound', async () => {
        // FX2 clips: raw 0 carried a PCM track of zeros (-91 dB), raw 1 the room (-43 dB mean).
        const { camera, writes } = sonyBody([{ code: 0xd0d2, current: 1, choices: [1, 0] }])
        expect((await camera.getCapabilities()).controls.audioRecording).toMatchObject({ value: 'On', allowedValues: ['On', 'Off'] })
        expect(await camera.setAudioRecording('Off')).toBe('Off')
        expect(writes).toEqual([{ code: 0xd0d2, value: 0 }])
    })
})
