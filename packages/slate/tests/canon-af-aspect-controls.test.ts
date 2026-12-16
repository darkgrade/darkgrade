/**
 * Canon's aspect ratio (0xD194) and "Subject to detect" (0xD229, offered as subjectDetection and
 * detectionSubject) on a simulated EOS body whose events are encoded with the real codec. Values from
 * EDSDK 13.21.10 and an R6 Mark III probe (darkgrade02, 2026-12-02).
 */
import { CameraRefusedError, CameraUnsupportedError } from '@camera/errors'
import { Camera } from '@camera/index'
import { protocolSession } from '@camera/protocol-session'
import type { OperationDefinition } from '@ptp/types/operation'
import { deviceInfo, fakeTransport } from '@tests/fixtures/camera-fixtures'
import { canonAllowedValues, canonEvents, canonValue } from '@tests/fixtures/canon-events'
import type { CanonCamera } from '@vendors/canon/canon-camera'
import { CanonImageFormatCodec, canonImageFormatFromPacked } from '@vendors/canon/datasets/canon-image-format-dataset'
import { afterEach, describe, expect, it, vi } from 'vitest'

afterEach(() => vi.restoreAllMocks())

const ASPECT = 0xd194,
    SUBJECT = 0xd229,
    FIXED_MOVIE = 0xd1c2

function canonBody(properties: Record<number, { current: number; choices?: number[] }>, refusedWrites: ReadonlySet<number> = new Set()) {
    const camera = new Camera({ vendorId: 0x04a9, transport: fakeTransport(), keepAlive: false })
    const driver = protocolSession(camera).driver as CanonCamera
    Reflect.set(driver, 'supportedOperations', new Set([0x1001]))
    const initial: Record<number, { current: number; choices?: number[] }> = { [FIXED_MOVIE]: { current: 0 }, ...properties }
    const body = new Map(Object.entries(initial).map(([code, state]) => [Number(code), { ...state }]))
    const writes: { code: number; value: number }[] = []
    const send = async (operation: OperationDefinition, _parameters: unknown, data?: Uint8Array) => {
        if (operation.name === 'GetDeviceInfo') return { code: 0x2001, data: deviceInfo(camera, [], [0x1001, 0x9110, 0x9116]) }
        if (operation.name === 'CanonSetPropValue') {
            const view = new DataView(data!.buffer, data!.byteOffset, data!.byteLength)
            const code = view.getUint32(4, true),
                value = view.getUint32(8, true)
            writes.push({ code, value })
            if (refusedWrites.has(code)) return { code: 0x2005 }
            const property = body.get(code)
            if (property) property.current = value
            return { code: 0x2001 }
        }
        expect(operation.name).toBe('CanonGetEventData')
        const records = [...body].flatMap(([code, property]) => [
            canonValue(code, property.current),
            ...(property.choices ? [canonAllowedValues(code, property.choices)] : []),
        ])
        return { code: 0x2001, data: canonEvents(driver.registry, records) }
    }
    vi.spyOn(driver as unknown as { sendTransaction: typeof send }, 'sendTransaction').mockImplementation(send)
    return { camera, writes }
}

const r6 = () =>
    canonBody({
        [ASPECT]: { current: 0, choices: [0, 1, 2, 7, 13] },
        [SUBJECT]: { current: 1, choices: [0, 1, 2, 3, 4] },
    })

describe('Canon aspect ratio', () => {
    it('reads and writes the still aspect ratio by its name', async () => {
        const { camera, writes } = r6()
        const { controls } = await camera.getCapabilities()
        expect(controls.aspectRatio).toMatchObject({ value: '3:2', allowedValues: ['3:2', '1:1', '4:3', '16:9', '3:2 (APS-C crop)'] })
        expect(await camera.setAspectRatio('16:9')).toBe('16:9')
        expect(await camera.setAspectRatio('3:2 (APS-C crop)')).toBe('3:2 (APS-C crop)')
        expect(writes).toEqual([
            { code: ASPECT, value: 7 },
            { code: ASPECT, value: 13 },
        ])
    })
})

describe('Canon subject detection', () => {
    it('offers detection on/off and the subject, from "Subject to detect"', async () => {
        const { camera } = r6()
        const { controls } = await camera.getCapabilities()
        expect(controls.subjectDetection).toMatchObject({ value: 'On', allowedValues: ['Off', 'On'], writable: true })
        expect(controls.detectionSubject).toMatchObject({ value: 'People', allowedValues: ['People', 'Animals', 'Vehicles', 'Auto'] })
        expect(await camera.getSubjectDetection()).toBe('On')
        expect(await camera.getDetectionSubject()).toBe('People')
    })

    it('turns detection off as None and back on with the subject it had', async () => {
        const { camera, writes } = r6()
        expect(await camera.setDetectionSubject('Animals')).toBe('Animals')
        expect(await camera.setSubjectDetection('Off')).toBe('Off')
        expect((await camera.getCapabilities()).controls.detectionSubject).toBeUndefined()
        expect(await camera.setSubjectDetection('On')).toBe('On')
        expect(writes).toEqual([
            { code: SUBJECT, value: 2 },
            { code: SUBJECT, value: 0 },
            { code: SUBJECT, value: 2 },
        ])
    })

    it('says a subject cannot be chosen while detection is off, for now, without a write', async () => {
        // An R6 III answered "not available on this camera" here (2026-12-02), as if it had no subjects at all.
        const { camera, writes } = r6()
        await camera.setSubjectDetection('Off')
        writes.length = 0
        const refusal = camera.setControl('detectionSubject', 'Animals')
        await expect(refusal).rejects.toBeInstanceOf(CameraUnsupportedError)
        await expect(refusal).rejects.toThrow('detectionSubject is not available on this camera in its current mode')
        expect(writes).toEqual([])
    })

    it('turns detection on with Auto when the camera was never seen with a subject', async () => {
        const { camera, writes } = canonBody({ [SUBJECT]: { current: 0, choices: [0, 1, 2, 3, 4] } })
        expect(await camera.setSubjectDetection('On')).toBe('On')
        expect(writes).toEqual([{ code: SUBJECT, value: 4 }])
    })

    it('refuses a subject the camera does not offer, without a write', async () => {
        const { camera, writes } = canonBody({ [SUBJECT]: { current: 1, choices: [0, 1, 2] } })
        await expect(camera.setDetectionSubject('Vehicles')).rejects.toBeInstanceOf(CameraRefusedError)
        expect(writes).toEqual([])
    })

    it('reads an unknown subject value as unrecognized and offers no views of it', async () => {
        const { camera } = canonBody({ [SUBJECT]: { current: 9, choices: [0, 1, 9] } })
        const { controls } = await camera.getCapabilities()
        expect(controls.subjectDetection).toBeUndefined()
        expect(controls.detectionSubject).toBeUndefined()
    })
})

// ---------------------------------------------------------------- EOS R movie record (0xD29E)

const RECORD = 0xd29e
const words = (...fields: number[]) => {
    const view = new DataView(new ArrayBuffer(fields.length * 4))
    fields.forEach((field, index) => view.setUint32(index * 4, field, true))
    return new Uint8Array(view.buffer)
}
const concat = (...parts: Uint8Array[]) => {
    const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
    let offset = 0
    for (const part of parts) out.set(part, (offset += part.length) - part.length)
    return out
}
/** A record as the R6 Mark III sends it: [32, nominal x100, size, 3, 1, 0, option, exact x100]. */
const record = (nominal: number, size: number, exact: number, option = 0) => [32, nominal, size, 3, 1, 0, option, exact]
const uhd2997 = record(3000, 5, 2997),
    uhd5994 = record(6000, 5, 5994),
    uhd2997Option = record(3000, 5, 2997, 16),
    dci2400 = record(2400, 7, 2400),
    fhd2997 = record(3000, 0, 2997),
    fhd17982 = record(18000, 0, 17982)

function canonRecordBody(current: number[], choices: number[][], fixedMovie = 1) {
    const camera = new Camera({ vendorId: 0x04a9, transport: fakeTransport(), keepAlive: false })
    const driver = protocolSession(camera).driver as CanonCamera
    Reflect.set(driver, 'supportedOperations', new Set([0x1001]))
    let value = current
    const writes: number[][] = []
    const send = async (operation: OperationDefinition, _parameters: unknown, data?: Uint8Array) => {
        if (operation.name === 'GetDeviceInfo') return { code: 0x2001, data: deviceInfo(camera, [], [0x1001, 0x9110, 0x9116]) }
        if (operation.name === 'CanonSetPropValue') {
            const view = new DataView(data!.buffer, data!.byteOffset, data!.byteLength)
            expect(view.getUint32(4, true)).toBe(RECORD)
            value = Array.from({ length: 8 }, (_, index) => view.getUint32(8 + index * 4, true))
            writes.push(value)
            return { code: 0x2001 }
        }
        expect(operation.name).toBe('CanonGetEventData')
        const valueEvent = concat(words(12 + 32, 0xc189, RECORD), words(...value))
        const choicesEvent = concat(words(20 + choices.length * 32, 0xc18a, RECORD, 3, choices.length), ...choices.map(choice => words(...choice)))
        return { code: 0x2001, data: canonEvents(driver.registry, [canonValue(FIXED_MOVIE, fixedMovie), valueEvent, choicesEvent]) }
    }
    vi.spyOn(driver as unknown as { sendTransaction: typeof send }, 'sendTransaction').mockImplementation(send)
    return { camera, writes }
}

describe('Canon EOS R movie record', () => {
    const choices = [uhd5994, uhd2997, uhd2997Option, dci2400, fhd17982, fhd2997]

    it('names the record, its frame size and its exact frame rate', async () => {
        const { camera } = canonRecordBody(uhd2997, choices)
        const { controls } = await camera.getCapabilities()
        expect(controls.videoFormat).toMatchObject({ value: '3840x2160 29.97 fps · MP4 · IPB (Standard)', writable: true })
        expect(controls.videoFormat?.allowedValues).toContain('3840x2160 (option 16) 29.97 fps · MP4 · IPB (Standard)')
        expect(controls.videoFormat?.allowedValues).toContain('2048x1080 24 fps · MP4 · IPB (Standard)')
        expect(controls.videoQuality).toMatchObject({ value: '3840x2160', allowedValues: ['3840x2160', '3840x2160 (option 16)', '1920x1080'] })
        expect(controls.frameRate).toMatchObject({ value: '29.97p', allowedValues: ['59.94p', '29.97p'] })
        expect(await camera.getFrameRate()).toBe('29.97p')
        expect(await camera.getVideoQuality()).toBe('3840x2160')
    })

    it('changes the frame rate and keeps the frame size, and the frame size keeping the rate', async () => {
        const { camera, writes } = canonRecordBody(uhd2997, choices)
        expect(await camera.setFrameRate('59.94p')).toBe('59.94p')
        expect(writes.at(-1)).toEqual(uhd5994)
        expect(await camera.setFrameRate('29.97p')).toBe('29.97p')
        expect(await camera.setVideoQuality('1920x1080')).toBe('1920x1080')
        expect(writes.at(-1)).toEqual(fhd2997)
    })

    it('sets a whole record by its label', async () => {
        const { camera, writes } = canonRecordBody(uhd2997, choices)
        expect(await camera.setVideoFormat('2048x1080 24 fps · MP4 · IPB (Standard)')).toBe('2048x1080 24 fps · MP4 · IPB (Standard)')
        expect(writes).toEqual([dci2400])
    })

    it('refuses a frame rate the current frame size does not offer, without a write', async () => {
        const { camera, writes } = canonRecordBody(uhd2997, choices)
        await expect(camera.setFrameRate('179.82p')).rejects.toBeInstanceOf(CameraRefusedError)
        expect(writes).toEqual([])
    })

    it('never offers or writes a choice that is no record, as both R bodies sent in photo mode', async () => {
        // [32, 3000, 0, 3, 1, 0, 2997, 0]: an exact rate of 0. Written on 2026-12-02, it hung an R6 III and an R8 II.
        const { camera, writes } = canonRecordBody(uhd2997, [uhd2997, [32, 3000, 0, 3, 1, 0, 2997, 0]])
        const { controls } = await camera.getCapabilities()
        expect(controls.videoFormat?.allowedValues).toEqual(['3840x2160 29.97 fps · MP4 · IPB (Standard)'])
        expect(controls.videoFormat?.unrecognized?.choices).toHaveLength(1)
        await expect(camera.setVideoFormat('size 0 option 2997 0 fps · MP4 · IPB (Standard)' as never)).rejects.toThrow()
        expect(writes).toEqual([])
    })

    it('offers movie record writes in video mode only', async () => {
        const { camera, writes } = canonRecordBody(uhd2997, choices, 0)
        const { controls } = await camera.getCapabilities()
        expect(controls.videoFormat?.writable).toBe(false)
        expect(controls.frameRate?.writable).toBe(false)
        await expect(camera.setFrameRate('59.94p')).rejects.toThrow()
        expect(writes).toEqual([])
    })

    it('keeps the record\'s numbers for a size code Slate cannot name, and offers no frame size for it', async () => {
        const { camera } = canonRecordBody(record(3000, 4, 2997), [record(3000, 4, 2997), uhd2997])
        const { controls } = await camera.getCapabilities()
        expect(controls.videoFormat?.value).toBe('size 4 29.97 fps · MP4 · IPB (Standard)')
        expect(controls.videoQuality).toBeUndefined()
        expect(controls.frameRate?.value).toBe('29.97p')
    })
})

describe('Canon image stabilisation and shutter type', () => {
    it('reads the lens IS override as Normal or Off and the shutter mode by its kind (EDSDK §5.2.119, §5.2.110)', async () => {
        const { camera, writes } = canonBody({ 0xd295: { current: 0, choices: [1, 0] }, 0xd21a: { current: 2, choices: [0, 2, 3] } })
        const { controls } = await camera.getCapabilities()
        expect(controls.imageStabilization).toMatchObject({ value: 'Normal', allowedValues: ['Off', 'Normal'] })
        expect(controls.shutterType).toMatchObject({ value: 'Mechanical', allowedValues: ['Electronic front curtain', 'Mechanical', 'Electronic'] })
        expect(await camera.setImageStabilization('Off')).toBe('Off')
        expect(await camera.setShutterType('Electronic front curtain')).toBe('Electronic front curtain')
        expect(writes).toEqual([{ code: 0xd295, value: 1 }, { code: 0xd21a, value: 0 }])
    })
})

// ---------------------------------------------------------------- still format (0xD120)

const STILL = 0xd120
/** Packed Canon still formats: high byte the first entry, low byte the second (0xff none). */
const still = { RAW_L: 0x0c03, RAW_cL: 0x0c02, RAW_M: 0x0c13, RAW: 0x0cff, L: 0x03ff, cL: 0x02ff, M: 0x13ff, cM: 0x12ff }

function canonStillBody(current: number, choices: number[]) {
    const camera = new Camera({ vendorId: 0x04a9, transport: fakeTransport(), keepAlive: false })
    const driver = protocolSession(camera).driver as CanonCamera
    Reflect.set(driver, 'supportedOperations', new Set([0x1001]))
    const codec = new CanonImageFormatCodec(driver.registry)
    let value = current
    const writes: number[] = []
    const send = async (operation: OperationDefinition, _parameters: unknown, data?: Uint8Array) => {
        if (operation.name === 'GetDeviceInfo') return { code: 0x2001, data: deviceInfo(camera, [], [0x1001, 0x9110, 0x9116]) }
        if (operation.name === 'CanonSetPropValue') {
            const written = codec.decode(data!.slice(8)).value.packed
            writes.push(written)
            value = written
            return { code: 0x2001 }
        }
        expect(operation.name).toBe('CanonGetEventData')
        const encoded = codec.encode(canonImageFormatFromPacked(value))
        const valueEvent = concat(words(12 + encoded.length, 0xc189, STILL), encoded)
        const encodedChoices = choices.map(packed => codec.encode(canonImageFormatFromPacked(packed)))
        const choicesEvent = concat(
            words(20 + encodedChoices.reduce((sum, choice) => sum + choice.length, 0), 0xc18a, STILL, 3, choices.length),
            ...encodedChoices
        )
        return { code: 0x2001, data: canonEvents(driver.registry, [canonValue(FIXED_MOVIE, 0), valueEvent, choicesEvent]) }
    }
    vi.spyOn(driver as unknown as { sendTransaction: typeof send }, 'sendTransaction').mockImplementation(send)
    return { camera, writes }
}

describe('Canon photo size and JPEG quality', () => {
    const choices = Object.values(still)

    it('offers the JPEG size and quality of the still format, keeping its RAW part', async () => {
        const { camera } = canonStillBody(still.RAW_L, choices)
        const { controls } = await camera.getCapabilities()
        expect(controls.photoFormat?.value).toBe('RAW+L')
        expect(controls.photoSize).toMatchObject({ value: 'Large', allowedValues: ['Large', 'Medium'] })
        expect(controls.jpegQuality).toMatchObject({ value: 'Fine', allowedValues: ['Fine', 'Normal'] })
    })

    it('changes the size keeping the quality and RAW, and the quality keeping the size', async () => {
        const { camera, writes } = canonStillBody(still.RAW_L, choices)
        expect(await camera.setPhotoSize('Medium')).toBe('Medium')
        expect(await camera.setPhotoSize('Large')).toBe('Large')
        expect(await camera.setJpegQuality('Normal')).toBe('Normal')
        expect(writes).toEqual([still.RAW_M, still.RAW_L, still.RAW_cL])
    })

    it('offers RAW compression from the still format, keeping its JPEG part: RAW is Lossless, C-RAW Compressed', async () => {
        const formats = { RAW_L: 0x0c03, cRAW_L: 0x0b03, RAW: 0x0cff, cRAW: 0x0bff, L: 0x03ff }
        const { camera, writes } = canonStillBody(formats.RAW_L, Object.values(formats))
        expect((await camera.getCapabilities()).controls.rawCompression).toMatchObject({ value: 'Lossless', allowedValues: ['Lossless', 'Compressed'] })
        expect(await camera.setRawCompression('Compressed')).toBe('Compressed')
        expect(writes).toEqual([formats.cRAW_L])
        // A JPEG-only format has no RAW compression to change.
        const jpeg = canonStillBody(formats.L, Object.values(formats))
        expect((await jpeg.camera.getCapabilities()).controls.rawCompression).toBeUndefined()
    })

    it('has no JPEG size or quality for RAW alone', async () => {
        const { camera } = canonStillBody(still.RAW, choices)
        const { controls } = await camera.getCapabilities()
        expect(controls.photoSize).toBeUndefined()
        expect(controls.jpegQuality).toBeUndefined()
    })

    it('refuses a size the camera does not offer with this quality, without a write', async () => {
        const { camera, writes } = canonStillBody(still.cL, [still.cL, still.L, still.M])
        await expect(camera.setPhotoSize('Medium')).rejects.toBeInstanceOf(CameraRefusedError)
        expect(writes).toEqual([])
    })
})

describe('Canon digital zoom', () => {
    it('reads and writes the digital teleconverter (0xD243: 10 off, 20 2x, 40 4x)', async () => {
        // An R6 III photo at 20 and 40 kept
        // its size with half and a quarter of the field of view (2026-12-02).
        const { camera, writes } = canonBody({ 0xd243: { current: 10, choices: [10, 20, 40] } })
        const { controls } = await camera.getCapabilities()
        expect(controls.digitalZoom).toMatchObject({ value: 'Off', allowedValues: ['Off', 'Digital Zoom 2x', 'Digital Zoom 4x'] })
        expect(await camera.setDigitalZoom('Digital Zoom 2x')).toBe('Digital Zoom 2x')
        expect(await camera.getDigitalZoom()).toBe('Digital Zoom 2x')
        expect(writes).toEqual([{ code: 0xd243, value: 20 }])
    })
})

describe('Canon eye selection', () => {
    it('reads and writes eye detection by eye (0xD12C: 0 Off, 1 Auto, 2 Left, 3 Right)', async () => {
        // Photos an R6 III took at each value carried that EyeDetection in their maker notes (2026-12-02).
        const { camera, writes } = canonBody({ 0xd12c: { current: 1, choices: [0, 1, 2, 3] }, [SUBJECT]: { current: 1, choices: [0, 1, 2, 3, 4] } })
        const { controls } = await camera.getCapabilities()
        expect(controls.eyeSelection).toMatchObject({ value: 'Auto', allowedValues: ['Off', 'Auto', 'Left', 'Right'] })
        expect(await camera.setEyeSelection('Right')).toBe('Right')
        expect(await camera.setEyeSelection('Left')).toBe('Left')
        expect(writes).toEqual([
            { code: 0xd12c, value: 3 },
            { code: 0xd12c, value: 2 },
        ])
    })

    it('offers only Off while there is no subject to detect, as the camera does', async () => {
        const { camera, writes } = canonBody({ 0xd12c: { current: 0, choices: [0] }, [SUBJECT]: { current: 0, choices: [0, 1, 2, 3, 4] } })
        const { controls } = await camera.getCapabilities()
        expect(controls.eyeSelection).toMatchObject({ value: 'Off', allowedValues: ['Off'] })
        await expect(camera.setEyeSelection('Left')).rejects.toBeInstanceOf(CameraRefusedError)
        expect(writes).toEqual([])
    })
})

describe('Canon EOS DSLR movie format (0xD1CD)', () => {
    // [36, ?, resolution, fps x100, ..., container (6, 7), compression (8)], as the EOS 80D sends it.
    const fhd25 = [36, 0, 0, 2500, 12, 0, 3, 1, 0],
        fhd50 = [36, 0, 0, 5000, 12, 0, 3, 1, 0],
        hd50 = [36, 0, 1, 5000, 12, 0, 3, 1, 0],
        hd25 = [36, 0, 1, 2500, 12, 0, 3, 1, 0],
        fhd25Light = [36, 0, 0, 2500, 12, 0, 3, 1, 1]

    function dslrBody(current: number[], choices: number[][]) {
        const camera = new Camera({ vendorId: 0x04a9, transport: fakeTransport(), keepAlive: false })
        const driver = protocolSession(camera).driver as CanonCamera
        Reflect.set(driver, 'supportedOperations', new Set([0x1001]))
        let value = current
        const writes: number[][] = []
        const send = async (operation: OperationDefinition, _parameters: unknown, data?: Uint8Array) => {
            if (operation.name === 'GetDeviceInfo') return { code: 0x2001, data: deviceInfo(camera, [], [0x1001, 0x9110, 0x9116]) }
            if (operation.name === 'CanonSetPropValue') {
                const view = new DataView(data!.buffer, data!.byteOffset, data!.byteLength)
                value = Array.from({ length: 9 }, (_, index) => view.getUint32(8 + index * 4, true))
                writes.push(value)
                return { code: 0x2001 }
            }
            const valueEvent = concat(words(12 + 36, 0xc189, 0xd1cd), words(...value))
            const choicesEvent = concat(words(20 + choices.length * 36, 0xc18a, 0xd1cd, 3, choices.length), ...choices.map(choice => words(...choice)))
            return { code: 0x2001, data: canonEvents(driver.registry, [canonValue(FIXED_MOVIE, 1), valueEvent, choicesEvent]) }
        }
        vi.spyOn(driver as unknown as { sendTransaction: typeof send }, 'sendTransaction').mockImplementation(send)
        return { camera, writes }
    }

    it('offers its frame size and frame rate, each keeping the other and the compression', async () => {
        const { camera, writes } = dslrBody(fhd25, [fhd25, fhd50, hd50, hd25, fhd25Light])
        const { controls } = await camera.getCapabilities()
        expect(controls.videoQuality).toMatchObject({ value: '1920x1080', allowedValues: ['1920x1080', '1280x720'] })
        expect(controls.frameRate).toMatchObject({ value: '25p', allowedValues: ['25p', '50p'] })
        expect(await camera.setFrameRate('50p')).toBe('50p')
        expect(writes.at(-1)).toEqual(fhd50)
        expect(await camera.setVideoQuality('1280x720')).toBe('1280x720')
        expect(writes.at(-1)).toEqual(hd50)
    })
})

describe('Canon drive mode with auto exposure bracketing', () => {
    const DRIVE = 0xd106,
        AEB = 0xd1d9
    // R6 Mark III (2026-12-03): drive modes 0x00 Single, 0x12 high+, 0x04 high, 0x05 low, 0x10/0x11 self-timers, 0x07;
    // AEB 0 off and 3 to 24 in thirds of a stop (eighths: 8 is 1 EV).
    const body = (drive: number, aeb: number) =>
        canonBody({
            [DRIVE]: { current: drive, choices: [0x00, 0x12, 0x04, 0x05, 0x10, 0x11, 0x07] },
            [AEB]: { current: aeb, choices: [0, 3, 5, 8, 11, 13, 16, 19, 21, 24] },
        })

    it('names bracketing in Sony spellings, without a frame count, and offers it with single and continuous drive', async () => {
        const { camera } = body(0x00, 0)
        const state = (await camera.getCapabilities()).controls.driveMode
        expect(state).toMatchObject({ value: 'Single', writable: true })
        expect(state?.allowedValues).toEqual(expect.arrayContaining(['Single', 'Continuous high', 'Self-timer 10 s', 'Single bracket 0.3 EV', 'Single bracket 3.0 EV', 'Continuous bracket 1.0 EV']))
        expect(state?.allowedValues).not.toContain('Single bracket 0.5 EV')
        expect((await body(0x00, 8).camera.getCapabilities()).controls.driveMode?.value).toBe('Single bracket 1.0 EV')
        expect((await body(0x05, 5).camera.getCapabilities()).controls.driveMode?.value).toBe('Continuous bracket 0.7 EV')
    })

    it('writes AEB after the drive mode, keeps a matching continuous speed, and turns AEB off first', async () => {
        const single = body(0x00, 0)
        expect(await single.camera.setDriveMode('Single bracket 1.0 EV')).toBe('Single bracket 1.0 EV')
        expect(single.writes).toEqual([{ code: AEB, value: 8 }])
        const low = body(0x05, 0)
        expect(await low.camera.setDriveMode('Continuous bracket 2.0 EV')).toBe('Continuous bracket 2.0 EV')
        expect(low.writes).toEqual([{ code: AEB, value: 16 }])
        const fromSingle = body(0x00, 8)
        expect(await fromSingle.camera.setDriveMode('Continuous bracket 1.0 EV')).toBe('Continuous bracket 1.0 EV')
        expect(fromSingle.writes).toEqual([{ code: DRIVE, value: 0x04 }])
        const off = body(0x04, 8)
        expect(await off.camera.setDriveMode('Self-timer 2 s')).toBe('Self-timer 2 s')
        expect(off.writes).toEqual([{ code: AEB, value: 0 }, { code: DRIVE, value: 0x11 }])
    })

    it('refuses a step the camera does not offer, and shows a self-timer with AEB as unrecognized', async () => {
        const { camera, writes } = body(0x00, 0)
        await expect(camera.setDriveMode('Single bracket 0.5 EV' as never)).rejects.toBeInstanceOf(CameraRefusedError)
        await expect(camera.setDriveMode('Single bracket 1.0 EV 3 frames' as never)).rejects.toBeInstanceOf(CameraRefusedError)
        expect(writes).toEqual([])
        expect((await body(0x10, 8).camera.getCapabilities()).controls.driveMode).toMatchObject({ value: 'Unrecognized (Self-timer 10 s, AEB 8)', writable: false })
    })

    it('keeps the drive mode writable when AEB is not, offering no bracket then', async () => {
        const { camera, writes } = canonBody({ [DRIVE]: { current: 0x00, choices: [0x00, 0x04] }, [AEB]: { current: 0 } })
        expect((await camera.getCapabilities()).controls.driveMode).toMatchObject({ value: 'Single', allowedValues: ['Single', 'Continuous high'], writable: true })
        expect(await camera.setDriveMode('Continuous high')).toBe('Continuous high')
        expect(writes).toEqual([{ code: DRIVE, value: 0x04 }])
    })

    it('puts the drive mode and AEB back when a bracket write fails part way', async () => {
        const choices = { [DRIVE]: { current: 0x00, choices: [0x00, 0x04] }, [AEB]: { current: 8, choices: [0, 3, 8, 16] } }
        const { camera, writes } = canonBody(choices, new Set([DRIVE]))
        await expect(camera.setDriveMode('Continuous bracket 2.0 EV')).rejects.toThrow()
        // Its own AEB write was not needed (the step was 8, now 16 after the drive): the restore turns AEB off,
        // tries the drive mode back, then puts AEB 8 back.
        expect(writes.at(-1)).toEqual({ code: AEB, value: 8 })
        expect((await camera.getCapabilities()).controls.driveMode?.value).toBe('Single bracket 1.0 EV')
    })

    it('is the plain drive mode on a body that reports no AEB', async () => {
        const { camera } = canonBody({ [DRIVE]: { current: 0x00, choices: [0x00, 0x04] } })
        expect((await camera.getCapabilities()).controls.driveMode).toMatchObject({ value: 'Single', allowedValues: ['Single', 'Continuous high'] })
    })
})

describe('Canon movie Log gamma readback (not Picture Style)', () => {
    it('names only the gamma proven by a same-session original clip and refuses writes', async () => {
        const { camera, writes } = canonBody({ [FIXED_MOVIE]: {current:1}, 0xd176: {current:0,choices:[0,1]} })
        const profile=(await camera.getCapabilities()).controls.pictureProfile
        expect(profile).toMatchObject({value:'Canon Log off',writable:false,source:{code:0xd176}})
        expect(await camera.getPictureProfile()).toBe('Canon Log off')
        await expect(camera.setControl('pictureProfile','Other')).rejects.toThrow()
        expect(writes).toEqual([])
    })
    it('does not infer movie gamma from a missing event, a still-mode value, or Picture Style',async()=>{
        const unavailable: Record<number,{current:number}>[] = [{[FIXED_MOVIE]:{current:1},0xd110:{current:0}},{0xd176:{current:0}}]
        for (const properties of unavailable) {
            const {camera}=canonBody(properties)
            expect((await camera.getCapabilities()).controls.pictureProfile).toBeUndefined()
        }
        const {camera}=canonBody({[FIXED_MOVIE]:{current:1},0xd176:{current:3}})
        await expect(camera.getPictureProfile()).rejects.toThrow()
    })
})

// EDSDK §5.2.119 is a lens-policy control. Normal is not a read of the lens switch or Movie Digital IS.
describe('Canon lens IS policy',()=>{
    it('round-trips the documented override without telling the operator the lens is actively stabilizing',async()=>{
        const {camera,writes}=canonBody({[0xd295]:{current:0,choices:[0,1]}})
        expect(await camera.getImageStabilization()).toBe('Normal')
        expect((await camera.getCapabilities()).controls.imageStabilization).toMatchObject({source:{code:0xd295},value:'Normal',allowedValues:['Normal','Off'],writable:true})
        await expect(camera.setImageStabilization('On')).rejects.toThrow()
        expect(writes).toEqual([])
        expect(await camera.setImageStabilization('Off')).toBe('Off')
        expect(await camera.setImageStabilization('Normal')).toBe('Normal')
        expect(writes).toEqual([{code:0xd295,value:1},{code:0xd295,value:0}])
    })
    it('never infers the IS policy from movie cropping or a recorded clip',async()=>{
        const {camera,writes}=canonBody({[FIXED_MOVIE]:{current:1},[0xd219]:{current:1,choices:[0,1]}})
        expect((await camera.getCapabilities()).controls.imageStabilization).toBeUndefined()
        await expect(camera.getImageStabilization()).rejects.toThrow();await expect(camera.setImageStabilization('Normal')).rejects.toThrow()
        expect(writes).toEqual([])
    })
})
