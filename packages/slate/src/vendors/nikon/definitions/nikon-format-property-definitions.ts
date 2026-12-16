import * as standard from '@ptp/definitions/property-definitions'
import { createOpenEnumCodec } from '@ptp/types/codec'
import { getDatatypeByName } from '@ptp/definitions/datatype-definitions'
import type { PropertyDefinition } from '@ptp/types/property'
import { enumProperty, scalarProperty, uint64Property } from '@vendors/nikon/definitions/nikon-shooting-property-definitions'

/*
 * Movie format, subject detection, image area, Hi-Res Zoom and live-view size, from the Nikon Z6 III
 * USB/MTP command reference Rev.2.00 (Z6IIIUsbMtpE_02) and checked against the Z5 II (Z5_2UsbMtpE_01),
 * Z8, Z9, Zf, Z50II and ZR references of the same SDK (S-SDKZ-210BF). Section numbers are the Z6 III's.
 * Choices, writability and mode restrictions come from each body's own descriptor.
 */

/**
 * "Video file type" (§6.5.3.2): codec in bits 16–23, bit depth in 8–15, container in 0–7. These are
 * the UINT32 bodies' values (Z5 II, Z6 III, Z8, Z9, Zf, Z50II, ZR). The first Z bodies (Z 5, Z 6, Z 7
 * and their II models, Z 30, Z 50, Z fc) send a UINT8 MOV/MP4 here instead: it does not decode as
 * these and reads as unrecognized, so it is never written.
 */
export const NikonMovieFileType = {
    name: 'NikonMovieFileType',
    code: 0xd0af,
    description: 'Video file type: codec, bit depth and container',
    datatype: getDatatypeByName('UINT32')!.code,
    access: 'GetSet',
    codec: registry =>
        createOpenEnumCodec(
            registry,
            [
                { value: 0x00000801, name: 'H.264 8-bit (MP4)', description: 'H.264/AVC, 8-bit, MP4' },
                { value: 0x00010800, name: 'H.265 8-bit (MOV)', description: 'H.265/HEVC, 8-bit, MOV' },
                { value: 0x00010a00, name: 'H.265 10-bit (MOV)', description: 'H.265/HEVC, 10-bit, MOV' },
                { value: 0x00020c02, name: 'N-RAW 12-bit (NEV)', description: 'N-RAW, 12-bit, NEV' },
                { value: 0x00100a00, name: 'ProRes 422 HQ 10-bit (MOV)', description: 'ProRes 422 HQ, 10-bit, MOV' },
                { value: 0x00110c00, name: 'ProRes RAW HQ 12-bit (MOV)', description: 'ProRes RAW HQ, 12-bit, MOV' },
            ],
            registry.codecs.uint32
        ),
} as const satisfies PropertyDefinition

/**
 * "Image size/frame rate" (§6.5.3.7): one packed UINT64 per choice (width 48–63, height 32–47, frame
 * rate 16–23, scan 14–15, special shooting 8–13 with its supplement in 0–7). The choices change with
 * the file type. Read through `nikonMovieFrame`; its frame size and frame rate are offered separately.
 */
export const NikonMovieRecordScreenSize = uint64Property(
    'NikonMovieRecordScreenSize',
    0xd0a0,
    'Video frame size and frame rate, packed; choices depend on the video file type'
)

/**
 * Lens type bits (§6.5.10.2, from bit 0, a mount adapter): bit 4 VR, bit 5 DX, bit 7 distortion correction always on, bit 8 a power-zoom lens, bit 9 PZ2 stored-position support. The Z6 III bench lens reads 0x80.
 * Read-only (Z6 III USB/MTP command reference rev 2, 6.5.10.2).
 */
export const NikonLensTypeML = {
    ...uint64Property('NikonLensTypeML', 0xd0e7, 'Attached Z-mount lens type bits'),
    access: 'Get',
} as const

/**
 * "AF-area mode" for photos on Z bodies (Z6 III reference §6.5.2.65, Z5 II §6.5.2.64), which list it among their vendor
 * codes in place of the standard FocusMeteringMode (0x501C). Its dynamic-area names are the Z ones (S, M, L), not the
 * DSLR point counts. The choices follow the focus mode: 3D-tracking and dynamic-area need AF-C, pinpoint AF-S.
 */
export const NIKON_STILL_AF_AREA_VALUES = [
    { value: 0x0002, name: 'Dynamic-area AF (S)', description: 'Dynamic-area AF, small' },
    { value: 0x8010, name: 'Single-point AF', description: 'Single-point AF' },
    { value: 0x8011, name: 'Auto-area AF', description: 'Auto-area AF: the camera chooses the focus point' },
    { value: 0x8012, name: '3D-tracking', description: '3D-tracking' },
    { value: 0x8013, name: 'Dynamic-area AF (M)', description: 'Dynamic-area AF, medium' },
    { value: 0x8014, name: 'Dynamic-area AF (L)', description: 'Dynamic-area AF, large' },
    { value: 0x8017, name: 'Pinpoint AF', description: 'Pinpoint AF' },
    { value: 0x8018, name: 'Wide-area AF (S)', description: 'Wide-area AF, small' },
    { value: 0x8019, name: 'Wide-area AF (L)', description: 'Wide-area AF, large' },
    { value: 0x801e, name: 'Wide-area AF (C1)', description: 'Wide-area AF, custom 1' },
    { value: 0x801f, name: 'Wide-area AF (C2)', description: 'Wide-area AF, custom 2' },
] as const
export const NikonStillFocusMeteringMode = enumProperty('NikonStillFocusMeteringMode', 0xd05d, 'uint16', 'Photo AF-area mode', NIKON_STILL_AF_AREA_VALUES)

/** "AF-area mode" in video recording (§6.5.3.62); MF forces single-point. Target tracking is video only. */
export const NIKON_MOVIE_AF_AREA_VALUES = [
    // The photo AF-area names (NIKON_AF_AREA_VALUES), for the values video offers, plus target tracking.
    { value: 0x8010, name: 'Single-point AF', description: 'Single-point AF' },
    { value: 0x8011, name: 'Auto-area AF', description: 'Auto-area AF: the camera chooses the focus point' },
    { value: 0x8018, name: 'Wide-area AF (S)', description: 'Wide-area AF, small' },
    { value: 0x8019, name: 'Wide-area AF (L)', description: 'Wide-area AF, large' },
    { value: 0x801e, name: 'Wide-area AF (C1)', description: 'Wide-area AF, custom 1' },
    { value: 0x801f, name: 'Wide-area AF (C2)', description: 'Wide-area AF, custom 2' },
    { value: 0x8033, name: 'Target tracking AF', description: 'Target tracking AF' },
] as const
export const NikonMovieFocusMeteringMode = enumProperty('NikonMovieFocusMeteringMode', 0xd1f8, 'uint16', 'Video AF-area mode', NIKON_MOVIE_AF_AREA_VALUES)

const subjectDetectionValues = [
    { value: 0, name: 'Off', description: 'Subject detection off' },
    { value: 1, name: 'Auto', description: 'Detects people, animals and vehicles' },
    { value: 2, name: 'People', description: 'People' },
    { value: 3, name: 'Animal', description: 'Animals' },
    { value: 4, name: 'Vehicle', description: 'Vehicles' },
    { value: 6, name: 'Airplanes', description: 'Airplanes' },
] as const

/** "Subject detection" for photos (§6.5.2.68): Off, or the subject the camera looks for. */
export const NikonAFSubjectDetection = enumProperty(
    'NikonAFSubjectDetection',
    0x0001d005,
    'uint8',
    'Photo subject detection: off or the subject to detect',
    subjectDetectionValues
)
/** "Subject detection" for video (§6.5.3.65), the same values. */
export const NikonMovieAFSubjectDetection = enumProperty(
    'NikonMovieAFSubjectDetection',
    0x0001d006,
    'uint8',
    'Video subject detection: off or the subject to detect',
    subjectDetectionValues
)

/**
 * "Image area" for photos (§6.5.2.4), named by aspect ratio: FX is 3:2, DX is a 3:2 crop of the
 * sensor, and 1:1 and 16:9 are the others. A DX lens or high-speed frame capture restricts the choices.
 */
export const NikonCaptureAreaCrop = enumProperty('NikonCaptureAreaCrop', 0xd030, 'uint8', 'Photo image area', [
    { value: 0, name: '3:2', description: 'FX (36×24), 3:2' },
    { value: 2, name: '3:2 (APS-C crop)', description: 'DX (24×16) crop, 3:2: an APS-C crop, as Canon\'s 1.6x' },
    { value: 4, name: '1:1', description: '1:1 (24×24)' },
    { value: 5, name: '16:9', description: '16:9 (36×20)' },
])

/** "Hi-Res Zoom" for video (§6.5.3.81): applies only in FX with the frame sizes and file types it allows. */
export const NikonHiResZoom = enumProperty('NikonHiResZoom', 0x0001d033, 'uint8', 'Video Hi-Res Zoom', [
    { value: 0, name: 'OFF', description: 'Hi-Res Zoom off' },
    { value: 1, name: 'ON', description: 'Hi-Res Zoom on' },
])

/** The size of the GetLiveViewImage picture (§6.5.11.4). */
export const NikonLiveViewImageSize = enumProperty('NikonLiveViewImageSize', 0xd1ac, 'uint8', 'Live-view image size', [
    { value: 1, name: 'QVGA', description: 'Equivalent to QVGA (up to 320×240)' },
    { value: 2, name: 'VGA', description: 'Equivalent to VGA (up to 640×480)' },
    { value: 3, name: 'XGA', description: 'Equivalent to XGA (up to 1024×768)' },
])

/**
 * Tone mode (gamma): SDR, N-Log or HLG, a picture profile in Slate's words. Video keeps one per 10-bit file type
 * (§6.5.3.3–6.5.3.6), photos one of their own (§6.5.2.5, SDR or HLG); 8-bit video is SDR only.
 */
const toneValues = [
    { value: 0, name: 'SDR', description: 'Standard dynamic range' },
    { value: 1, name: 'N-Log', description: 'Nikon log' },
    { value: 2, name: 'HLG', description: 'Hybrid log-gamma' },
] as const
export const NikonToneMode = enumProperty('NikonToneMode', 0x0001d01c, 'uint8', 'Photo tone mode', toneValues)
export const NikonMovieH265ToneMode = enumProperty('NikonMovieH265ToneMode', 0x0001d001, 'uint8', 'H.265 10-bit video tone mode', toneValues)
export const NikonMovieProResToneMode = enumProperty('NikonMovieProResToneMode', 0x0001d000, 'uint8', 'ProRes 422 HQ video tone mode', toneValues)
export const NikonMovieNRawToneMode = enumProperty('NikonMovieNRawToneMode', 0x0001d028, 'uint8', 'N-RAW 12-bit video tone mode', toneValues)
export const NikonMovieProResRawToneMode = enumProperty('NikonMovieProResRawToneMode', 0x0001d029, 'uint8', 'ProRes RAW HQ video tone mode', toneValues)

/** The video tone mode property that applies to each 10-bit file type (MovieFileType raw value). */
export const nikonMovieToneModeByFileType: Readonly<Record<number, string>> = {
    0x00010a00: 'NikonMovieH265ToneMode',
    0x00100a00: 'NikonMovieProResToneMode',
    0x00020c02: 'NikonMovieNRawToneMode',
    0x00110c00: 'NikonMovieProResRawToneMode',
}

/**
 * Video mode's own exposure compensation (§6.5.12.4) and metering (§6.5.3.60): the standard encodings
 * (INT16 thousandths of a stop; metering 2 centre-weighted, 3 matrix, 0x8010 highlight-weighted).
 * The standard 0x5010 and 0x500B are settable in photo mode only on Z bodies.
 */
export const NikonMovieExposureBiasCompensation = {
    ...standard.ExposureBiasCompensation,
    code: 0xd1ab,
    name: 'NikonMovieExposureBiasCompensation',
    description: 'Video exposure compensation (thousandths of a stop)',
} as const
export const NikonMovieExposureMeteringMode = {
    ...standard.ExposureMeteringMode,
    code: 0xd1af,
    name: 'NikonMovieExposureMeteringMode',
    description: 'Video exposure metering mode',
} as const

/** "Audio input sensitivity" (§6.5.3.71), in Canon's names for movie sound: Auto and Manual record, 2 is off. */
export const NikonMovieMicrophoneLevel = enumProperty('NikonMovieMicrophoneLevel', 0xd0a2, 'uint8', 'Video audio input sensitivity', [
    { value: 0, name: 'On', description: 'Auto sensitivity' },
    { value: 1, name: 'On (manual level)', description: 'Manual sensitivity' },
    { value: 2, name: 'Off', description: 'Recording off' },
] as const)

/**
 * Vibration reduction (§6.5.2.70 photo, §6.5.3.68 video): 0 Off, 1 Normal (On with a lens that has no
 * Sports mode), 2 Sports; video adds 100, the photo setting.
 */
export const NikonVibrationReduction = enumProperty('NikonVibrationReduction', 0xd138, 'uint8', 'Photo vibration reduction', [
    { value: 0, name: 'Off', description: 'Off' },
    { value: 1, name: 'Normal', description: 'Normal (On with a lens without Sports)' },
    { value: 2, name: 'Sports', description: 'Sports' },
] as const)
/** Z6 III USB/MTP §6.5.3.69. Electronic VR crops movie output independently of optical VR. */
export const NikonElectronicVR = enumProperty('NikonElectronicVR', 0xd314, 'uint8', 'Movie electronic vibration reduction', [
    { value: 0, name: 'Off', description: 'Off' }, { value: 1, name: 'On', description: 'On' },
] as const)
export const NikonMovieVibrationReduction = enumProperty('NikonMovieVibrationReduction', 0xd1f9, 'uint8', 'Video vibration reduction', [
    { value: 0, name: 'Off', description: 'Off' },
    { value: 1, name: 'Normal', description: 'Normal (On with a lens without Sports)' },
    { value: 2, name: 'Sports', description: 'Sports' },
    { value: 100, name: 'Same as photo settings', description: 'Same as the photo setting' },
] as const)

/** "Audio input sensitivity - Manual sensitivity" (§6.5.3.72): 1 to 20, settable only at Manual sensitivity. */
export const NikonMovieMicrophoneLevelValue = scalarProperty('NikonMovieMicrophoneLevelValue', 0xd0a8, 'uint8', 'Video manual audio input sensitivity, 1 to 20')

/** Shutter type (§6.5.4.20): 0 mechanical, 1 electronic front curtain, 2 auto, 3 electronic. */
export const NikonShutterType = enumProperty('NikonShutterType', 0xd20d, 'uint8', 'Shutter type', [
    { value: 0, name: 'Mechanical shutter', description: 'Mechanical shutter' },
    { value: 1, name: 'Electronic front-curtain shutter', description: 'Electronic front-curtain shutter' },
    { value: 2, name: 'Auto', description: 'Auto' },
    { value: 3, name: 'Electronic shutter', description: 'Electronic shutter' },
] as const)

/** Z6 III §6.5.11.6: 0=entire display, other offered values are the focus-check area width in pixels.
 * These are not focal lengths, recorded digital zoom ratios, or a guarantee of USB movie magnification. */
export const NikonLiveViewZoomArea = scalarProperty('NikonLiveViewZoomArea', 0xd1bd, 'uint16', 'Camera focus-check area width')

export const nikonFormatPropertyRegistry = {
    NikonLiveViewZoomArea,
    NikonLensTypeML,
    NikonVibrationReduction,
    NikonMovieVibrationReduction,
    NikonElectronicVR,
    NikonShutterType,
    NikonMovieMicrophoneLevelValue,
    NikonMovieExposureBiasCompensation,
    NikonMovieExposureMeteringMode,
    NikonMovieMicrophoneLevel,
    NikonMovieFileType,
    NikonMovieRecordScreenSize,
    NikonStillFocusMeteringMode,
    NikonMovieFocusMeteringMode,
    NikonAFSubjectDetection,
    NikonMovieAFSubjectDetection,
    NikonCaptureAreaCrop,
    NikonHiResZoom,
    NikonLiveViewImageSize,
    NikonToneMode,
    NikonMovieH265ToneMode,
    NikonMovieProResToneMode,
    NikonMovieNRawToneMode,
    NikonMovieProResRawToneMode,
} as const
