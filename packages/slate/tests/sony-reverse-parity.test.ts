/**
 * Settings Canon or Nikon had and Sony did not, though Sony bodies have them (a6700 and FX2, 2026-12-02):
 * Pre-AF as continuousAutofocus, the RAW file type as rawCompression, and movie audio as audioRecording.
 * Then the settings none of the three had (FX2, 2026-12-03): SteadyShot, shutter type and the audio input level.
 */
import { CameraRefusedError } from '@camera/errors'
import { Camera } from '@camera/index'
import { protocolSession } from '@camera/protocol-session'
import type { OperationDefinition } from '@ptp/types/operation'
import { deviceInfo, fakeTransport, sonyPropertyInventory } from '@tests/fixtures/camera-fixtures'
import type { SonyCamera } from '@vendors/sony/sony-camera'
import { describe, expect, it, vi } from 'vitest'

const UINT8 = 2
const UINT16 = 4
const UINT32 = 6
const movieManual = 0x00078053
const photoManual = 0x00000001

function sonyBody(records: { code: number; current: number; choices?: number[]; range?: number[]; datatype?: number }[]) {
    const camera = new Camera({ vendorId: 0x054c, transport: fakeTransport() })
    const driver = protocolSession(camera).driver as SonyCamera
    const writes: { code: number; value: number }[] = []
    const properties = records.map(record => ({ datatype: UINT8, ...record }))
    const send = async (operation: OperationDefinition, parameters: Record<string, number>, data?: Uint8Array) => {
        if (operation.name === 'GetDeviceInfo') return { code: 0x2001, data: deviceInfo(camera, [], [0x1001, 0x9209]) }
        if (operation.name === 'SDIO_SetExtDevicePropValue') {
            const property = properties.find(record => record.code === parameters.DevicePropCode)!
            property.current = data!.length > 1 ? data![0]! | (data![1]! << 8) : data![0]!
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
        // Four captured FX2 ARWs established code 5 Uncompressed and codes 2/3/4 lossless L/M/S.
        // Plain Lossless (6, a6700) is still not one of this body's choices.
        const fx2 = sonyBody([{ code: 0xd288, current: 1, choices: [5, 2, 3, 4, 1] }])
        expect((await fx2.camera.getCapabilities()).controls.rawCompression?.allowedValues).toEqual(['Uncompressed','Lossless (L)','Lossless (M)','Lossless (S)','Compressed'])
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

describe('Sony stabilisation, shutter type and audio level', () => {
    const steadyShot = { code: 0xd0d9, current: 2, choices: [2, 1] }
    const movieSteadyShot = { code: 0xd0da, current: 3, choices: [4, 3, 2, 1] }
    const program = (mode: number) => ({ code: 0x500e, datatype: UINT32, current: mode, choices: [photoManual, movieManual] })

    it('reads photo SteadyShot in photo mode and the movie SteadyShot in video mode', async () => {
        const photo = sonyBody([program(photoManual), steadyShot, movieSteadyShot])
        expect((await photo.camera.getCapabilities()).controls.imageStabilization).toMatchObject({ value: 'On', allowedValues: ['On', 'Off'] })
        expect(await photo.camera.setImageStabilization('Off')).toBe('Off')
        expect(photo.writes).toEqual([{ code: 0xd0d9, value: 1 }])

        // FX2: 2 Standard is SteadyShot On; Active and Dynamic Active keep their names.
        const video = sonyBody([program(movieManual), steadyShot, movieSteadyShot])
        expect((await video.camera.getCapabilities()).controls.imageStabilization).toMatchObject({
            value: 'Active', allowedValues: ['Dynamic Active', 'Active', 'On', 'Off'],
        })
        expect(await video.camera.setImageStabilization('Dynamic Active')).toBe('Dynamic Active')
        expect(video.writes).toEqual([{ code: 0xd0da, value: 4 }])
    })

    it('offers the shutter type the camera advertises', async () => {
        const { camera, writes } = sonyBody([{ code: 0xd0df, current: 2, choices: [2, 3] }])
        expect((await camera.getCapabilities()).controls.shutterType).toMatchObject({ value: 'Mechanical', allowedValues: ['Mechanical', 'Electronic'] })
        expect(await camera.setShutterType('Electronic')).toBe('Electronic')
        expect(writes).toEqual([{ code: 0xd0df, value: 3 }])
    })

    it('offers the audio input level as a number within its range', async () => {
        // FX2: UINT16, range 0 to 31 step 1.
        const { camera, writes } = sonyBody([{ code: 0xe050, datatype: UINT16, current: 26, range: [0, 31, 1] }])
        expect((await camera.getCapabilities()).controls.audioLevel).toMatchObject({ value: '26', range: { minimum: 0, maximum: 31, step: 1 } })
        expect(await camera.getAudioLevel()).toBe(26)
        expect(await camera.setAudioLevel(31)).toBe(31)
        expect(writes).toEqual([{ code: 0xe050, value: 31 }])
    })
})
