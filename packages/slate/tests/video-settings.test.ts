/**
 * The typed video settings (videoFormat, videoQuality, frameRate, audioRecording) on simulated
 * Sony, Canon and Nikon bodies whose replies are encoded with the real codecs: canonical names and
 * a confirmed write. The refused, unsupported and unknown outcomes are the matrix in typed-settings.test.ts.
 */
import type { CanonCamera } from '@vendors/canon/canon-camera'
import { CameraUnsupportedError } from '@camera/errors'
import { Camera } from '@camera/index'
import type { NikonCamera } from '@vendors/nikon/nikon-camera'
import type { SonyCamera } from '@vendors/sony/sony-camera'
import { DevicePropDescCodec } from '@ptp/datasets/device-prop-desc-dataset'
import type { PTPRegistry } from '@ptp/types/codec'
import type { OperationDefinition } from '@ptp/types/operation'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { protocolSession } from '@camera/protocol-session'
import { canonAllowedValues, canonEvents, canonValue } from '@tests/fixtures/canon-events'
import { concatenate, encodedDeviceInfo, fakeTransport as transport, sonyPropertyInventory } from '@tests/fixtures/camera-fixtures'

afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
})

const deviceInfo = (registry: PTPRegistry, properties: number[]) =>
    encodedDeviceInfo(registry, { devicePropertiesSupported: properties })

interface SonyRecord {
    type: 2 | 4
    value: number
    choices: number[]
    enabled: number
}

/** The a7 V's movie properties as it reported them on 2026-11-24 (codes, datatypes and raw choices). */
function sonyCamera() {
    const camera = new Camera({ vendorId: 0x054c, transport: transport() })
    const driver = protocolSession(camera).driver as SonyCamera
    const registry = driver.registry
    const records = new Map<number, SonyRecord>([
        [0xd241, { type: 2, value: 14, choices: [11, 8, 9, 14, 15], enabled: 1 }], // MovieFileFormat, XAVC S-I 4K
        [0xd242, { type: 4, value: 41, choices: [41], enabled: 1 }], // MovieRecordingSetting, 300M 4:2:2 10-bit
        [0xd286, { type: 2, value: 5, choices: [3, 5, 7], enabled: 1 }], // MovieRecordingFrameRate, 30p
        // AudioRecording, raw 1; its value meanings are undocumented, so Slate does not map it.
        [0xd0d2, { type: 2, value: 1, choices: [1, 0], enabled: 1 }],
    ])
    const writes: [number, number][] = []
    const send = async (operation: OperationDefinition, parameters: Record<string, number>, data?: Uint8Array) => {
        if (operation.name === 'GetDeviceInfo') return { code: 0x2001, data: deviceInfo(registry, []) }
        if (operation.name === 'SDIO_SetExtDevicePropValue') {
            const record = records.get(parameters.DevicePropCode!)!
            const value = record.type === 2 ? registry.codecs.uint8.decode(data!).value : registry.codecs.uint16.decode(data!).value
            writes.push([parameters.DevicePropCode!, value])
            record.value = value
            return { code: 0x2001 }
        }
        expect(operation.name).toBe('SDIO_GetAllExtDevicePropInfo')
        const inventory = [...records].map(([code, record]) => ({ code, datatype: record.type, ...record, current: record.value }))
        return { code: 0x2001, data: sonyPropertyInventory(registry, inventory) }
    }
    vi.spyOn(driver, 'send').mockImplementation(send as never)
    return { camera, records, writes }
}

describe('Sony typed video settings', () => {
    it('reads canonical values and confirms each write by its readback', async () => {
        const { camera, writes } = sonyCamera()
        expect(await camera.getVideoFormat()).toBe('XAVC S-I 4K')
        expect(await camera.getVideoQuality()).toBe('300M 4:2:2 10-bit')
        expect(await camera.getFrameRate()).toBe('30p')
        expect(await camera.setVideoFormat('XAVC HS 4K')).toBe('XAVC HS 4K')
        expect(await camera.setFrameRate('24p')).toBe('24p')
        expect(writes).toEqual([
            [0xd241, 11],
            [0xd286, 7],
        ])
        const capabilities = await camera.getCapabilities()
        expect(capabilities.controls.frameRate?.allowedValues).toEqual(['60p', '30p', '24p'])
    })

    it('offers audio recording: at raw 0 a Sony track is digital silence, so Off records no sound', async () => {
        // The a7 V's raw-0 take carried a track (2026-11-24); an FX2's raw-0 track measured -91 dB, all zeros,
        // and its raw-1 track the room at -43 dB mean (darkgrade02, 2026-12-02).
        const { camera, writes } = sonyCamera()
        expect((await camera.getCapabilities()).controls.audioRecording).toMatchObject({ value: 'On', allowedValues: ['On', 'Off'] })
        expect(await camera.setAudioRecording('Off')).toBe('Off')
        expect(writes.at(-1)).toEqual([0xd0d2, 0])
    })

    it('does not name a raw value no codec knows', async () => {
        const { camera, records } = sonyCamera()
        records.get(0xd286)!.value = 0xfe
        await expect(camera.getFrameRate()).rejects.toBeInstanceOf(CameraUnsupportedError)
    })
})

/** Canon movie sound as CanonGetEventData records; writes through CanonSetPropValue. */
function canonCamera(initial: { value: number; choices: number[] } = { value: 2, choices: [1, 2, 3] }) {
    const camera = new Camera({ vendorId: 0x04a9, transport: transport(), keepAlive: false })
    const driver = protocolSession(camera).driver as CanonCamera
    const sound = driver.registry.properties.CanonMovieSoundRecording.code
    const body = { ...initial }
    const writes: number[] = []
    const send = async (operation: OperationDefinition, _parameters: unknown, data?: Uint8Array) => {
        if (operation.name === 'GetDeviceInfo') return { code: 0x2001, data: deviceInfo(driver.registry, []) }
        if (operation.name === 'CanonSetPropValue') {
            const view = new DataView(data!.buffer, data!.byteOffset, data!.byteLength)
            expect(view.getUint32(4, true)).toBe(sound)
            writes.push(view.getUint32(8, true))
            body.value = view.getUint32(8, true)
            return { code: 0x2001 }
        }
        expect(operation.name).toBe('CanonGetEventData')
        const records = [canonValue(sound, body.value), canonAllowedValues(sound, body.choices)]
        return { code: 0x2001, data: canonEvents(driver.registry, records) }
    }
    vi.spyOn(driver, 'send').mockImplementation(send as never)
    return { camera, writes }
}

describe('Canon typed audio recording', () => {
    it('names movie sound On, Off and On (manual level), and confirms a write', async () => {
        const { camera, writes } = canonCamera()
        expect(await camera.getAudioRecording()).toBe('On')
        expect((await camera.getCapabilities()).controls.audioRecording?.allowedValues).toEqual([
            'Off',
            'On',
            'On (manual level)',
        ])
        expect(await camera.setAudioRecording('Off')).toBe('Off')
        expect(writes).toEqual([1])
    })

    it('names movie sound 0 On, as the R6 Mark III records sound there, and restores it', async () => {
        // The R6 Mark III offers 0 and 1; a clip it recorded at 0 carried an audio track.
        const { camera, writes } = canonCamera({ value: 0, choices: [0, 1] })
        expect((await camera.getCapabilities()).controls.audioRecording).toMatchObject({ value: 'On', allowedValues: ['On', 'Off'], writable: true })
        expect(await camera.getAudioRecording()).toBe('On')
        expect(await camera.setAudioRecording('Off')).toBe('Off')
        expect(await camera.setAudioRecording('On')).toBe('On')
        expect(writes).toEqual([1, 0])
    })

    it('has no frame rate or quality of its own: they are part of the video format record', async () => {
        const { camera } = canonCamera()
        await expect(camera.getFrameRate()).rejects.toBeInstanceOf(CameraUnsupportedError)
        await expect(camera.getVideoQuality()).rejects.toBeInstanceOf(CameraUnsupportedError)
    })
})

describe('Nikon typed video settings', () => {
    it('are unsupported until Nikon movie format properties are decoded', async () => {
        const camera = new Camera({ vendorId: 0x04b0, transport: transport() })
        const driver = protocolSession(camera).driver as NikonCamera
        driver.sessionId = 1
        const selector = driver.registry.properties.LiveViewSelector.code
        vi.spyOn(driver, 'send').mockImplementation((async (operation: OperationDefinition, parameters: Record<string, number>) => {
            if (operation.name === 'GetDeviceInfo') return { code: 0x2001, data: deviceInfo(driver.registry, [selector]) }
            if (operation.name.startsWith('GetDevicePropDesc') && parameters.DevicePropCode === selector) {
                const codecs = driver.registry.codecs
                const wire = concatenate([
                    codecs.uint32.encode(selector),
                    codecs.uint16.encode(2),
                    Uint8Array.of(1),
                    codecs.uint8.encode(1),
                    codecs.uint8.encode(1),
                    Uint8Array.of(0),
                ])
                return { code: 0x2001, data: new DevicePropDescCodec(driver.registry, true).decode(wire).value }
            }
            return { code: 0x200a }
        }) as never)
        for (const read of [() => camera.getVideoFormat(), () => camera.getFrameRate(), () => camera.getAudioRecording()])
            await expect(read()).rejects.toBeInstanceOf(CameraUnsupportedError)
    })
})
