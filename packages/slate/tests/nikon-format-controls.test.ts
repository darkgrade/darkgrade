/**
 * Nikon's movie format, frame size and rate, AF area, subject detection, image quality, image area,
 * Hi-Res Zoom and live-view size on a simulated Z body whose descriptors are encoded with the real
 * codecs (Z6 III USB/MTP reference Rev.2.00 values). The packed properties are offered as separate
 * settings that keep each other's values; a write sends the camera's complete advertised value.
 */
import { CameraRefusedError, CameraUnsupportedError } from '@camera/errors'
import { runInCall, type CallScope } from '@core/call-context'
import { Camera } from '@camera/index'
import { protocolSession } from '@camera/protocol-session'
import type { OperationDefinition } from '@ptp/types/operation'
import { deviceInfo, fakeTransport, propertyDescriptor, vendorCodeList } from '@tests/fixtures/camera-fixtures'
import { nikonImageQuality, nikonMovieFrame, nikonSubjectDetection } from '@vendors/nikon/control-views'
import type { NikonCamera } from '@vendors/nikon/nikon-camera'
import { afterEach, describe, expect, it, vi } from 'vitest'

afterEach(() => vi.restoreAllMocks())

const UINT8 = 2,
    INT16 = 3,
    UINT16 = 4,
    UINT32 = 6,
    UINT64 = 8
const code = {
    selector: 0xd1a6,
    fileType: 0xd0af,
    screenSize: 0xd0a0,
    movieAfArea: 0xd1f8,
    subjectDetection: 0x0001d005,
    movieSubjectDetection: 0x0001d006,
    imageQuality: 0x5004,
    imageArea: 0xd030,
    hiResZoom: 0x0001d033,
    liveViewSize: 0xd1ac,
    h265Tone: 0x0001d001,
    nRawTone: 0x0001d028,
    photoTone: 0x0001d01c,
    movieMicrophone: 0xd0a2,
    movieExposureBias: 0xd1ab,
    movieMetering: 0xd1af,
    vibrationReduction: 0xd138,
    movieVibrationReduction: 0xd1f9,
    shutterType: 0xd20d,
    movieMicrophoneLevel: 0xd0a8,
    releaseMode: 0x5013,
    enableBracketing: 0xd0c0,
    bracketingType: 0xd078,
    aeBracketingStep: 0xd0c1,
    aeBracketingPattern: 0xd0c2,
    photoFocusMode: 0xd061,
    movieFocusMode: 0xd1fa,
}

/** "Image size/frame rate" as the Z6 III packs it: width, height, rate, then scan and special shooting. */
const frame = (width: number, height: number, rate: number, special = 0) =>
    (BigInt(width) << 48n) | (BigInt(height) << 32n) | (BigInt(rate) << 16n) | BigInt(special)
const uhd30 = frame(3840, 2160, 30),
    uhd60 = frame(3840, 2160, 60),
    uhd120 = frame(3840, 2160, 120),
    fhd30 = frame(1920, 1080, 30),
    fhd60 = frame(1920, 1080, 60),
    fhd240 = frame(1920, 1080, 240),
    fhd30Slow = frame(1920, 1080, 30, 0x0128)

interface Property {
    datatype: number
    current: number | bigint
    choices?: (number | bigint)[]
    range?: [number, number, number]
    writable?: boolean
    /** Advertised, but its descriptor read answers DevicePropNotSupported (0x200A), as Nikon bodies sometimes do. */
    unsupported?: boolean
}

function nikonBody(mode: 'photo' | 'video', overrides: Record<number, Property> = {}, refusedWrites: ReadonlySet<number> = new Set()) {
    const camera = new Camera({ vendorId: 0x04b0, transport: fakeTransport() })
    const driver = protocolSession(camera).driver as NikonCamera
    driver.sessionId = 1
    const properties = new Map<number, Property>(
        Object.entries({
            [code.selector]: { datatype: UINT8, current: mode === 'video' ? 1 : 0, choices: [0, 1] },
            [code.fileType]: { datatype: UINT32, current: 0x00010a00, choices: [0x00000801, 0x00010800, 0x00010a00, 0x00020c02] },
            [code.screenSize]: {
                datatype: UINT64,
                current: uhd30,
                choices: [uhd30, uhd60, uhd120, fhd30, fhd60, fhd240, fhd30Slow],
            },
            [code.movieAfArea]: { datatype: UINT16, current: 0x8010, choices: [0x8010, 0x8011, 0x8018, 0x8033] },
            [code.subjectDetection]: { datatype: UINT8, current: 2, choices: [0, 1, 2, 3, 4, 6] },
            [code.movieSubjectDetection]: { datatype: UINT8, current: 2, choices: [0, 1, 2, 3, 4, 6] },
            [code.imageQuality]: { datatype: UINT8, current: 12, choices: [0, 2, 4, 5, 7, 8, 10, 12, 13] },
            [code.imageArea]: { datatype: UINT8, current: 0, choices: [0, 2, 4, 5] },
            [code.hiResZoom]: { datatype: UINT8, current: 0, choices: [0, 1] },
            [code.liveViewSize]: { datatype: UINT8, current: 2, choices: [1, 2, 3] },
            [code.h265Tone]: { datatype: UINT8, current: 0, choices: [0, 1, 2] },
            [code.nRawTone]: { datatype: UINT8, current: 1, choices: [0, 1] },
            [code.photoTone]: { datatype: UINT8, current: 0, choices: [0, 2] },
            ...overrides,
        }).map(([key, value]) => [Number(key), value])
    )
    const writes: { code: number; value: number | bigint }[] = []
    const standard = [code.imageQuality, code.selector, ...(properties.has(code.releaseMode) ? [code.releaseMode] : [])]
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
            // Access_Denied, as §6.5.8 refuses a bracketing write.
            if (refusedWrites.has(key)) return { code: 0x200f }
            if (property) property.current = value
            return { code: 0x2001 }
        }
        if (!property || property.unsupported) return { code: 0x200a }
        return { code: 0x2001, data: propertyDescriptor(driver.registry, { ...property, code: key }, true) }
    }
    vi.spyOn(driver as unknown as { sendTransaction: typeof send }, 'sendTransaction').mockImplementation(send)
    return { camera, properties, writes }
}

describe('Nikon packed values', () => {
    it('reads the frame size and rate from "Image size/frame rate"', () => {
        expect(nikonMovieFrame(uhd30)).toEqual({ frameSize: '3840x2160', frameRate: '29.97p' })
        expect(nikonMovieFrame(frame(3840, 2160, 25))).toEqual({ frameSize: '3840x2160', frameRate: '25p' })
        expect(nikonMovieFrame(fhd30Slow)).toEqual({ frameSize: '1920x1080 4x slow motion', frameRate: '29.97p' })
        expect(nikonMovieFrame(frame(1234, 567, 30))).toBeUndefined()
        expect(nikonMovieFrame(uhd30 | (1n << 24n))).toBeUndefined()
    })

    it('reads the photo format and JPEG quality from "Image quality"', () => {
        expect(nikonImageQuality(4)).toEqual({ photoFormat: 'JPEG', jpegQuality: 'Fine' })
        expect(nikonImageQuality(7)).toEqual({ photoFormat: 'RAW' })
        expect(nikonImageQuality(13)).toEqual({ photoFormat: 'RAW+JPEG', jpegQuality: 'Fine★' })
        expect(nikonImageQuality(6)).toBeUndefined()
        expect(nikonImageQuality(14)).toBeUndefined()
    })

    it('reads subject detection as Off or the subject', () => {
        expect(nikonSubjectDetection(0)).toEqual({ subjectDetection: 'Off' })
        expect(nikonSubjectDetection(6)).toEqual({ subjectDetection: 'On', detectionSubject: 'Planes' })
        expect(nikonSubjectDetection(5)).toBeUndefined()
    })
})

describe('Nikon video settings', () => {
    it('offers the file type, frame size and the frame rates of the current size', async () => {
        const { camera } = nikonBody('video')
        const { controls } = await camera.getCapabilities()
        expect(controls.videoFormat).toMatchObject({ value: 'H.265 10-bit (MOV)', writable: true })
        expect(controls.videoFormat?.allowedValues).toEqual(['H.264 8-bit (MP4)', 'H.265 8-bit (MOV)', 'H.265 10-bit (MOV)', 'N-RAW 12-bit (NEV)'])
        expect(controls.videoQuality).toMatchObject({ value: '3840x2160', allowedValues: ['3840x2160', '1920x1080', '1920x1080 4x slow motion'] })
        expect(controls.frameRate).toMatchObject({ value: '29.97p', allowedValues: ['29.97p', '59.94p', '119.88p'], writable: true })
        expect(controls.focusArea).toMatchObject({ value: 'Single Point', allowedValues: ['Single Point', 'Auto Area', 'Wide S', 'Tracking'] })
        expect(controls.subjectDetection).toMatchObject({ value: 'On', allowedValues: ['Off', 'On'] })
        expect(controls.detectionSubject).toMatchObject({ value: 'People', allowedValues: ['Auto', 'People', 'Animals', 'Vehicles', 'Planes'] })
        expect(controls.digitalZoom).toMatchObject({ value: 'Off', allowedValues: ['Off', 'Hi-Res Zoom'] })
        expect(controls.liveViewQuality).toMatchObject({ value: 'Medium', allowedValues: ['Low', 'Medium', 'High'] })
    })

    it('reads and writes every video view through its typed accessor', async () => {
        // A typed getter refuses a value its reader has no name for; on a Z6 III that left a written file
        // type unconfirmed (2026-12-02), so each accessor is checked against the view's own names.
        const { camera } = nikonBody('video')
        expect(await camera.getVideoFormat()).toBe('H.265 10-bit (MOV)')
        expect(await camera.setVideoFormat('H.264 8-bit (MP4)')).toBe('H.264 8-bit (MP4)')
        expect(await camera.getVideoQuality()).toBe('3840x2160')
        expect(await camera.getFrameRate()).toBe('29.97p')
        expect(await camera.setFrameRate('59.94p')).toBe('59.94p')
        expect(await camera.getFocusArea()).toBe('Single Point')
        expect(await camera.getSubjectDetection()).toBe('On')
        expect(await camera.getDetectionSubject()).toBe('People')
        expect(await camera.getDigitalZoom()).toBe('Off')
        expect(await camera.getLiveViewQuality()).toBe('Medium')
    })

    it('changes the frame rate and keeps the frame size', async () => {
        const { camera, writes } = nikonBody('video')
        expect((await camera.setControl('frameRate', '59.94p')).value).toBe('59.94p')
        expect(writes).toEqual([{ code: code.screenSize, value: uhd60 }])
        expect((await camera.getCapabilities()).controls.videoQuality?.value).toBe('3840x2160')
    })

    it('changes the frame size and keeps the frame rate', async () => {
        const { camera, writes } = nikonBody('video')
        expect((await camera.setControl('videoQuality', '1920x1080')).value).toBe('1920x1080')
        expect(writes).toEqual([{ code: code.screenSize, value: fhd30 }])
    })

    it('refuses a frame rate the current frame size does not offer, without a write', async () => {
        const { camera, writes } = nikonBody('video')
        await expect(camera.setControl('frameRate', '239.76p')).rejects.toBeInstanceOf(CameraRefusedError)
        expect(writes).toEqual([])
    })

    it('sets the file type, AF area, Hi-Res Zoom and live-view size as advertised values', async () => {
        const { camera, writes } = nikonBody('video')
        await camera.setControl('videoFormat', 'H.264 8-bit (MP4)')
        await camera.setControl('focusArea', 'Tracking')
        await camera.setControl('digitalZoom', 'Hi-Res Zoom')
        await camera.setControl('liveViewQuality', 'High')
        expect(writes).toEqual([
            { code: code.fileType, value: 0x00000801 },
            { code: code.movieAfArea, value: 0x8033 },
            { code: code.hiResZoom, value: 1 },
            { code: code.liveViewSize, value: 3 },
        ])
    })

    it('turns subject detection off and back on with the subject it had, or Auto', async () => {
        const { camera, writes } = nikonBody('video')
        await camera.setControl('subjectDetection', 'Off')
        expect((await camera.getCapabilities()).controls.detectionSubject).toBeUndefined()
        await camera.setControl('subjectDetection', 'On')
        // People, as before Off; a camera Slate never saw with a subject would get Auto.
        expect(writes).toEqual([
            { code: code.movieSubjectDetection, value: 0 },
            { code: code.movieSubjectDetection, value: 2 },
        ])
        await camera.setControl('detectionSubject', 'Animals')
        expect(writes.at(-1)).toEqual({ code: code.movieSubjectDetection, value: 3 })
    })

    it('offers eye AF as subject detection looking for people: Auto turns People on, Off turns detection off', async () => {
        const { camera, writes } = nikonBody('photo')
        expect((await camera.getCapabilities()).controls.eyeSelection).toMatchObject({
            value: 'Auto',
            allowedValues: ['Off', 'Auto'],
            writable: true,
            source: { name: 'NikonEyeSelection' },
        })
        await camera.setControl('eyeSelection', 'Off')
        expect(writes.at(-1)).toEqual({ code: code.subjectDetection, value: 0 })
        expect((await camera.getCapabilities()).controls).toMatchObject({ eyeSelection: { value: 'Off' }, subjectDetection: { value: 'Off' } })
        await camera.setControl('eyeSelection', 'Auto')
        expect(writes.at(-1)).toEqual({ code: code.subjectDetection, value: 2 })
        // Looking for animals: no eye AF; Auto switches to People. Auto (which includes people) already is eye AF.
        await camera.setControl('detectionSubject', 'Animals')
        expect((await camera.getCapabilities()).controls.eyeSelection?.value).toBe('Off')
        await camera.setControl('eyeSelection', 'Auto')
        expect(writes.at(-1)).toEqual({ code: code.subjectDetection, value: 2 })
        await camera.setControl('detectionSubject', 'Auto')
        expect((await camera.getCapabilities()).controls.eyeSelection?.value).toBe('Auto')
        const before = writes.length
        await camera.setControl('eyeSelection', 'Auto')
        expect(writes.slice(before).every(write => write.value === 1)).toBe(true)
        // Video mode has its own subject detection.
        const video = nikonBody('video', { [code.movieSubjectDetection]: { datatype: UINT8, current: 0, choices: [0, 1, 2, 3, 4, 6] } })
        await video.camera.setControl('eyeSelection', 'Auto')
        expect(video.writes).toEqual([{ code: code.movieSubjectDetection, value: 2 }])
    })

    it('offers continuous AF as the continuous focus modes: AF-C for photos, AF-F first for video, AF-S when off', async () => {
        const { camera, writes } = nikonBody('photo', { [code.photoFocusMode]: { datatype: UINT8, current: 0, choices: [0, 1, 4, 5] } })
        expect((await camera.getCapabilities()).controls.continuousAutofocus).toMatchObject({
            value: 'Off',
            allowedValues: ['Off', 'On'],
            source: { name: 'NikonContinuousAutofocus' },
        })
        await camera.setControl('continuousAutofocus', 'On')
        expect(writes.at(-1)).toEqual({ code: code.photoFocusMode, value: 1 })
        expect((await camera.getCapabilities()).controls).toMatchObject({ continuousAutofocus: { value: 'On' }, focusMode: { value: 'AF-C' } })
        await camera.setControl('continuousAutofocus', 'Off')
        expect(writes.at(-1)).toEqual({ code: code.photoFocusMode, value: 0 })

        const video = nikonBody('video', { [code.movieFocusMode]: { datatype: UINT8, current: 4, choices: [0, 1, 2, 4] } })
        expect((await video.camera.getCapabilities()).controls.continuousAutofocus?.value).toBe('Off')
        await video.camera.setControl('continuousAutofocus', 'On')
        expect(video.writes.at(-1)).toEqual({ code: code.movieFocusMode, value: 2 })
        await video.camera.setControl('continuousAutofocus', 'Off')
        expect(video.writes.at(-1)).toEqual({ code: code.movieFocusMode, value: 0 })
    })

    it("uses video mode's own exposure compensation, metering and audio input", async () => {
        // Z6 III §6.5.12.4, §6.5.3.60, §6.5.3.71: the standard 0x5010 and 0x500B are settable in photo mode only.
        const { camera, writes } = nikonBody('video', {
            [code.movieExposureBias]: { datatype: INT16, current: 333, choices: [-333, 0, 333, 666] },
            [code.movieMetering]: { datatype: UINT16, current: 3, choices: [2, 3, 0x8010] },
            [code.movieMicrophone]: { datatype: UINT8, current: 0, choices: [0, 1, 2] },
        })
        const { controls } = await camera.getCapabilities()
        expect(controls.exposureCompensation).toMatchObject({ value: '+0.3', source: { name: 'NikonMovieExposureBiasCompensation' } })
        expect(controls.meteringMode).toMatchObject({ value: 'Multi', allowedValues: ['Center-weighted', 'Multi', 'Highlight'] })
        expect(controls.audioRecording).toMatchObject({ value: 'On', allowedValues: ['On', 'On (manual level)', 'Off'] })
        await camera.setControl('exposureCompensation', '+0.7')
        await camera.setControl('meteringMode', 'Highlight')
        await camera.setAudioRecording('Off')
        expect(writes).toEqual([
            { code: code.movieExposureBias, value: 666 },
            { code: code.movieMetering, value: 0x8010 },
            { code: code.movieMicrophone, value: 2 },
        ])
    })

    it('offers video stabilisation and the manual audio level on the camera scale', async () => {
        const { camera, writes } = nikonBody('video', {
            [code.movieVibrationReduction]: { datatype: UINT8, current: 100, choices: [0, 1, 2, 100] },
            [code.movieMicrophoneLevel]: { datatype: UINT8, current: 15, range: [1, 20, 1] },
        })
        const { controls } = await camera.getCapabilities()
        expect(controls.imageStabilization).toMatchObject({ value: 'Same as photo', allowedValues: ['Off', 'On', 'Sports', 'Same as photo'] })
        expect(controls.audioLevel).toMatchObject({ value: '15', range: { minimum: 1, maximum: 20, step: 1 } })
        expect(await camera.setImageStabilization('Off')).toBe('Off')
        expect(await camera.setAudioLevel(18)).toBe(18)
        await expect(camera.setAudioLevel(25)).rejects.toBeInstanceOf(CameraRefusedError)
        expect(writes).toEqual([{ code: code.movieVibrationReduction, value: 0 }, { code: code.movieMicrophoneLevel, value: 18 }])
    })

    it('offers the tone mode of the current file type as the picture profile', async () => {
        const { camera, writes } = nikonBody('video')
        expect((await camera.getCapabilities()).controls.pictureProfile).toMatchObject({ value: 'SDR', allowedValues: ['SDR', 'N-Log', 'HLG'], writable: true })
        expect(await camera.setPictureProfile('N-Log')).toBe('N-Log')
        expect(writes).toEqual([{ code: code.h265Tone, value: 1 }])
        // N-RAW keeps its own tone mode (SDR or N-Log); 8-bit video has none.
        await camera.setControl('videoFormat', 'N-RAW 12-bit (NEV)')
        expect((await camera.getCapabilities()).controls.pictureProfile).toMatchObject({ value: 'N-Log', allowedValues: ['SDR', 'N-Log'] })
        await camera.setControl('videoFormat', 'H.264 8-bit (MP4)')
        expect((await camera.getCapabilities()).controls.pictureProfile).toBeUndefined()
        await expect(camera.setControl('pictureProfile', 'HLG')).rejects.toBeInstanceOf(CameraUnsupportedError)
        expect(writes.filter(write => write.code !== code.fileType)).toEqual([{ code: code.h265Tone, value: 1 }])
    })

    it('leaves a call no "not supported" from a descriptor read it tolerated, to name a refusal by', async () => {
        // Telemetry named 0x200A, from Nikon's capability read, as the camera's answer to a view refusal.
        const { camera, writes } = nikonBody('video', { [code.liveViewSize]: { datatype: UINT8, current: 2, unsupported: true } })
        const scope: CallScope = { id: 'set-frame-rate', active: true }
        await expect(runInCall(scope, () => camera.setControl('frameRate', '239.76p'))).rejects.toBeInstanceOf(CameraRefusedError)
        expect(writes).toEqual([])
        expect(scope.response).toBeUndefined()
    })

    it('reads a first-generation Z body\'s UINT8 file type as unrecognized and never writes it', async () => {
        const { camera, writes } = nikonBody('video', { [code.fileType]: { datatype: UINT8, current: 0, choices: [0, 1] } })
        const control = (await camera.getCapabilities()).controls.videoFormat
        expect(control).toMatchObject({ writable: false })
        expect(control?.value).toMatch(/^Unrecognized/)
        // No choice Slate can name: not writable, under the shared rule for a control without choices.
        await expect(camera.setControl('videoFormat', 'H.264 8-bit (MP4)')).rejects.toBeInstanceOf(CameraUnsupportedError)
        expect(writes).toEqual([])
    })
})

describe('Nikon photo settings', () => {
    it('offers the photo format, its JPEG quality and the image area by aspect ratio', async () => {
        const { camera } = nikonBody('photo')
        const { controls } = await camera.getCapabilities()
        expect(controls.photoFormat).toMatchObject({ value: 'RAW+JPEG', allowedValues: ['JPEG', 'RAW', 'RAW+JPEG'] })
        expect(controls.jpegQuality).toMatchObject({ value: 'Fine', allowedValues: ['Basic', 'Normal', 'Fine', 'Fine★'] })
        expect(controls.aspectRatio).toMatchObject({ value: '3:2', allowedValues: ['3:2', '3:2 (APS-C crop)', '1:1', '16:9'] })
        expect(controls.subjectDetection?.value).toBe('On')
    })

    it('keeps the JPEG quality when the format changes, and chooses Fine coming from RAW', async () => {
        const { camera, writes } = nikonBody('photo')
        await camera.setControl('photoFormat', 'JPEG')
        expect(writes).toEqual([{ code: code.imageQuality, value: 4 }])
        await camera.setControl('photoFormat', 'RAW')
        expect((await camera.getCapabilities()).controls.jpegQuality).toBeUndefined()
        await camera.setControl('photoFormat', 'RAW+JPEG')
        expect(writes.slice(1)).toEqual([
            { code: code.imageQuality, value: 7 },
            { code: code.imageQuality, value: 12 },
        ])
    })

    it('reads and writes every photo view through its typed accessor', async () => {
        const { camera } = nikonBody('photo')
        expect(await camera.getPhotoFormat()).toBe('RAW+JPEG')
        expect(await camera.getJpegQuality()).toBe('Fine')
        expect(await camera.setJpegQuality('Fine★')).toBe('Fine★')
        expect(await camera.getAspectRatio()).toBe('3:2')
        expect(await camera.setAspectRatio('1:1')).toBe('1:1')
    })

    it('turns subject detection on with Auto when it has never seen a subject', async () => {
        const { camera, writes } = nikonBody('video', {
            [code.movieSubjectDetection]: { datatype: UINT8, current: 0, choices: [0, 1, 2, 3, 4, 6] },
        })
        await camera.setControl('subjectDetection', 'On')
        expect(writes).toEqual([{ code: code.movieSubjectDetection, value: 1 }])
    })

    it('brings back the JPEG quality the camera had before RAW', async () => {
        // A Z5 II went JPEG Normal -> RAW -> JPEG Fine before this (darkgrade01, 2026-12-02).
        const { camera, properties, writes } = nikonBody('photo')
        properties.get(code.imageQuality)!.current = 2
        expect((await camera.getCapabilities()).controls.jpegQuality?.value).toBe('Normal')
        await camera.setControl('photoFormat', 'RAW')
        await camera.setControl('photoFormat', 'JPEG')
        expect(writes).toEqual([
            { code: code.imageQuality, value: 7 },
            { code: code.imageQuality, value: 2 },
        ])
    })

    it('changes the JPEG quality and keeps RAW+JPEG', async () => {
        const { camera, writes } = nikonBody('photo')
        await camera.setControl('jpegQuality', 'Normal')
        expect(writes).toEqual([{ code: code.imageQuality, value: 10 }])
    })

    it('offers photo stabilisation and the shutter type', async () => {
        const { camera, writes } = nikonBody('photo', {
            [code.vibrationReduction]: { datatype: UINT8, current: 1, choices: [0, 1, 2] },
            [code.shutterType]: { datatype: UINT8, current: 2, choices: [0, 1, 2, 3] },
        })
        const { controls } = await camera.getCapabilities()
        expect(controls.imageStabilization).toMatchObject({ value: 'On', allowedValues: ['Off', 'On', 'Sports'] })
        expect(controls.shutterType).toMatchObject({ value: 'Auto', allowedValues: ['Mechanical', 'Electronic front curtain', 'Auto', 'Electronic'] })
        expect(await camera.setShutterType('Electronic')).toBe('Electronic')
        expect(await camera.setImageStabilization('Sports')).toBe('Sports')
        expect(writes).toEqual([{ code: code.shutterType, value: 3 }, { code: code.vibrationReduction, value: 2 }])
    })

    it('offers the photo tone mode (SDR or HLG) as the picture profile', async () => {
        const { camera, writes } = nikonBody('photo')
        expect((await camera.getCapabilities()).controls.pictureProfile).toMatchObject({ value: 'SDR', allowedValues: ['SDR', 'HLG'] })
        await camera.setControl('pictureProfile', 'HLG')
        expect(writes).toEqual([{ code: code.photoTone, value: 2 }])
    })

    it('names the photo format HEIF while the photo tone mode is HLG, as the camera records it', async () => {
        // At HLG a Z5 II recorded DSC_0587.HIF (HEVC Main 10) with image quality still JPEG (NORMAL), 2026-12-02.
        const { camera, writes } = nikonBody('photo', { [code.photoTone]: { datatype: UINT8, current: 2, choices: [0, 2] } })
        const { controls } = await camera.getCapabilities()
        expect(controls.photoFormat).toMatchObject({ value: 'RAW+HEIF', allowedValues: ['HEIF', 'RAW', 'RAW+HEIF'] })
        expect(controls.jpegQuality?.value).toBe('Fine')
        await expect(camera.setControl('photoFormat', 'RAW+JPEG')).rejects.toBeInstanceOf(CameraRefusedError)
        expect(await camera.setPhotoFormat('HEIF')).toBe('HEIF')
        expect(writes).toEqual([{ code: code.imageQuality, value: 4 }])
        await camera.setControl('pictureProfile', 'SDR')
        expect((await camera.getCapabilities()).controls.photoFormat?.value).toBe('JPEG')
    })

    it('sets the image area by its aspect ratio', async () => {
        const { camera, writes } = nikonBody('photo')
        await camera.setControl('aspectRatio', '16:9')
        expect(writes).toEqual([{ code: code.imageArea, value: 5 }])
    })

    it('refuses a photo view write when the camera switched to video', async () => {
        const { camera, properties, writes } = nikonBody('photo')
        const { controls } = await camera.getCapabilities()
        expect(controls.photoFormat?.writable).toBe(true)
        properties.get(code.selector)!.current = 1
        await expect(camera.setControl('photoFormat', 'JPEG')).rejects.toThrow()
        expect(writes).toEqual([])
    })
})

describe('Nikon drive mode with auto exposure bracketing (§6.5.8)', () => {
    // Z6 III (2026-12-03): release modes 1 Single, 2 high, 0x8010 low, 0x8011 self-timer; bracketing off, AE & flash,
    // 1.0 EV (6, in sixths), 3 frames (0x0403); steps in thirds and 3 to 9 frames.
    const bracketing = (enabled: number, release = 0x0001, type = 0, step = 6, pattern = 0x0403) => ({
        [code.releaseMode]: { datatype: UINT16, current: release, choices: [0x0001, 0x0002, 0x8010, 0x8011] },
        [code.enableBracketing]: { datatype: UINT8, current: enabled, range: [0, 1, 1] as [number, number, number] },
        [code.bracketingType]: { datatype: UINT8, current: type, choices: [0, 1, 2, 3, 4] },
        [code.aeBracketingStep]: { datatype: UINT8, current: step, choices: [2, 4, 6, 8, 10, 12, 14, 16, 18] },
        [code.aeBracketingPattern]: { datatype: UINT16, current: pattern, choices: [0x0403, 0x0405, 0x0407, 0x0409] },
    })

    it("names exposure bracketing in Sony's spelling, frame count included, and leaves out 7 and 9 frames from 2.0 EV", async () => {
        const { camera } = nikonBody('photo', bracketing(0))
        const state = (await camera.getCapabilities()).controls.driveMode
        expect(state).toMatchObject({ value: 'Single', writable: true })
        expect(state?.allowedValues).toEqual(expect.arrayContaining(['Single', 'Self-timer', 'Single bracket 0.3 EV 3 frames', 'Single bracket 1.7 EV 9 frames', 'Continuous bracket 3.0 EV 5 frames']))
        expect(state?.allowedValues).not.toContain('Single bracket 2.0 EV 7 frames')
        expect(state?.allowedValues).not.toContain('Single bracket 0.5 EV 3 frames')
        expect((await nikonBody('photo', bracketing(1, 0x8010, 1, 4, 0x0405)).camera.getCapabilities()).controls.driveMode?.value).toBe('Continuous bracket 0.7 EV 5 frames')
    })

    it('writes the release mode, step and frames before turning bracketing on, and turns it off first', async () => {
        const on = nikonBody('photo', bracketing(0))
        expect(await on.camera.setDriveMode('Continuous bracket 2.0 EV 5 frames')).toBe('Continuous bracket 2.0 EV 5 frames')
        expect(on.writes).toEqual([
            { code: code.releaseMode, value: 0x0002 },
            { code: code.aeBracketingStep, value: 12 },
            { code: code.aeBracketingPattern, value: 0x0405 },
            { code: code.enableBracketing, value: 1 },
        ])
        const off = nikonBody('photo', bracketing(1))
        expect(await off.camera.setDriveMode('Self-timer')).toBe('Self-timer')
        expect(off.writes).toEqual([{ code: code.enableBracketing, value: 0 }, { code: code.releaseMode, value: 0x8011 }])
        // White balance bracketing set: exposure bracketing switches the set to AE only.
        const wb = nikonBody('photo', bracketing(0, 0x0001, 3))
        expect(await wb.camera.setDriveMode('Single bracket 1.0 EV 3 frames')).toBe('Single bracket 1.0 EV 3 frames')
        expect(wb.writes).toEqual([{ code: code.bracketingType, value: 1 }, { code: code.enableBracketing, value: 1 }])
    })

    it('keeps the release mode writable when the bracketing properties are not, offering no bracket then', async () => {
        const readOnly = { ...bracketing(0), [code.enableBracketing]: { datatype: UINT8, current: 0, range: [0, 1, 1] as [number, number, number], writable: false } }
        const { camera, writes } = nikonBody('photo', readOnly)
        const state = (await camera.getCapabilities()).controls.driveMode
        expect(state).toMatchObject({ value: 'Single', allowedValues: ['Single', 'Continuous high', 'Continuous low', 'Self-timer'], writable: true })
        expect(await camera.setDriveMode('Continuous low')).toBe('Continuous low')
        expect(writes).toEqual([{ code: code.releaseMode, value: 0x8010 }])
    })

    it('puts the release mode and bracketing back when a bracket write fails part way', async () => {
        const { camera, properties } = nikonBody('photo', bracketing(0), new Set([code.aeBracketingPattern]))
        await expect(camera.setDriveMode('Continuous bracket 2.0 EV 5 frames')).rejects.toThrow()
        expect(properties.get(code.releaseMode)?.current).toBe(0x0001)
        expect(properties.get(code.aeBracketingStep)?.current).toBe(6)
        expect(properties.get(code.enableBracketing)?.current).toBe(0)
        expect((await camera.getCapabilities()).controls.driveMode?.value).toBe('Single')
    })

    it('shows other bracketing as unrecognized, refuses what it does not offer, and has none in video mode', async () => {
        expect((await nikonBody('photo', bracketing(1, 0x0001, 3)).camera.getCapabilities()).controls.driveMode).toMatchObject({ value: 'Unrecognized (Single, bracketing set 3)', writable: false })
        const { camera, writes } = nikonBody('photo', bracketing(0))
        await expect(camera.setDriveMode('Single bracket 2.0 EV 9 frames' as never)).rejects.toBeInstanceOf(CameraRefusedError)
        await expect(camera.setDriveMode('Single bracket 1.0 EV' as never)).rejects.toBeInstanceOf(CameraRefusedError)
        expect(writes).toEqual([])
        expect((await nikonBody('video', bracketing(0)).camera.getCapabilities()).controls.driveMode).toBeUndefined()
    })
})

