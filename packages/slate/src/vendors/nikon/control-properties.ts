import type { ExposureMode, MeteringMode } from '@camera/settings/values'
import type { CodecType } from '@ptp/types/codec'
import * as standard from '@ptp/definitions/property-definitions'
import type { ControlPropertyMap, ControlValueNameTable, ControlValueTable } from '@vendors/control-properties'
import {
    lookup,
    standardControlValues,
    standardExposureModes,
    standardFocusModes,
    standardMeteringModes,
} from '@vendors/generic/control-properties'
import type { NikonFocusModeLabel } from '@vendors/nikon/control-values'
import * as nikonCamera from '@vendors/nikon/definitions/nikon-property-definitions'
import * as nikon from '@vendors/nikon/definitions/nikon-shooting-property-definitions'
import * as nikonFormat from '@vendors/nikon/definitions/nikon-format-property-definitions'
import * as nikonView from '@vendors/nikon/control-views'
import { liveViewValueNames, videoValueNames } from '@camera/settings/values'

/**
 * Nikon's properties in photo mode (LiveViewSelector PHOTO): for each canonical id, the properties
 * that carry it in preference order. Typed definitions, so each setting's value type is derived
 * from the codecs (see `CodecValue`). photoVideoMode is the one LiveViewSelector property.
 */
export const nikonPhotoControlProperties = {
    shutterSpeed: [nikon.NikonPhotoShutterSpeed, standard.ExposureTime],
    iso: [standard.ExposureIndex],
    aperture: [standard.FNumber],
    exposureMode: [standard.ExposureProgramMode],
    exposureCompensation: [standard.ExposureBiasCompensation],
    meteringMode: [standard.ExposureMeteringMode],
    photoVideoMode: [nikonCamera.LiveViewSelector],
    driveMode: [nikonView.NikonDriveBracket, nikon.NikonStillCaptureMode],
    whiteBalance: [nikon.NikonWhiteBalance],
    colorTemperature: [nikon.NikonWhiteBalanceKelvin],
    pictureStyle: [nikon.NikonPictureControl],
    focusMode: [nikon.NikonStillFocusMode, nikonCamera.FocusMode],
    // Z bodies list their photo AF-area mode among the vendor codes; other bodies use the standard property.
    focusArea: [nikonFormat.NikonStillFocusMeteringMode, nikonCamera.FocusMeteringMode],
    photoSize: [standard.ImageSize],
    flashMode: [standard.FlashMode],
    rawCompression: [nikon.NikonRawCompression],
    // Image quality (0x5004) is the photo format and its JPEG quality together, settable in photo mode only.
    photoFormat: [nikonView.NikonPhotoFileFormat],
    jpegQuality: [nikonView.NikonJpegQuality],
    aspectRatio: [nikonFormat.NikonCaptureAreaCrop],
    subjectDetection: [nikonView.NikonSubjectDetection],
    detectionSubject: [nikonView.NikonDetectionSubject],
    // Z bodies have no eye or pre-AF setting: eye AF is subject detection looking for people, continuous AF is AF-C.
    eyeSelection: [nikonView.NikonEyeSelection],
    continuousAutofocus: [nikonView.NikonContinuousAutofocus],
    cameraFocusView: [nikonFormat.NikonLiveViewZoomArea],
    liveViewQuality: [nikonFormat.NikonLiveViewImageSize],
    pictureProfile: [nikonFormat.NikonToneMode],
    imageStabilization: [nikonFormat.NikonVibrationReduction],
    shutterType: [nikonFormat.NikonShutterType],
} as const satisfies ControlPropertyMap

/**
 * Nikon's properties in movie mode (LiveViewSelector VIDEO). The frame size (videoQuality) and frame
 * rate are the two halves of "Image size/frame rate" (see `@vendors/nikon/control-views`).
 */
export const nikonMovieControlProperties = {
    shutterSpeed: [nikon.NikonMovieShutterSpeed, standard.ExposureTime],
    iso: [nikon.NikonMovieISO],
    aperture: [nikon.NikonMovieFNumber],
    exposureMode: [standard.ExposureProgramMode],
    // Video mode's own compensation and metering first; the standard ones are settable in photo mode only.
    exposureCompensation: [nikonFormat.NikonMovieExposureBiasCompensation, standard.ExposureBiasCompensation],
    meteringMode: [nikonFormat.NikonMovieExposureMeteringMode, standard.ExposureMeteringMode],
    photoVideoMode: [nikonCamera.LiveViewSelector],
    whiteBalance: [nikon.NikonMovieWhiteBalance],
    colorTemperature: [nikon.NikonMovieWhiteBalanceKelvin],
    pictureStyle: [nikon.NikonMoviePictureControl],
    focusMode: [nikon.NikonMovieFocusMode],
    focusArea: [nikonFormat.NikonMovieFocusMeteringMode],
    subjectDetection: [nikonView.NikonMovieSubjectDetection],
    detectionSubject: [nikonView.NikonMovieDetectionSubject],
    eyeSelection: [nikonView.NikonMovieEyeSelection],
    continuousAutofocus: [nikonView.NikonMovieContinuousAutofocus],
    photoSize: [standard.ImageSize],
    videoFormat: [nikonFormat.NikonMovieFileType],
    videoQuality: [nikonView.NikonMovieFrameSize],
    frameRate: [nikonView.NikonMovieFrameRate],
    digitalZoom: [nikonFormat.NikonHiResZoom],
    cameraFocusView: [nikonFormat.NikonLiveViewZoomArea],
    liveViewQuality: [nikonFormat.NikonLiveViewImageSize],
    audioRecording: [nikonFormat.NikonMovieMicrophoneLevel],
    imageStabilization: [nikonFormat.NikonMovieVibrationReduction],
    digitalStabilization: [nikonFormat.NikonElectronicVR],
    audioLevel: [nikonFormat.NikonMovieMicrophoneLevelValue],
    // The tone mode of the current 10-bit file type; `nikonStates` keeps only that one (none for 8-bit).
    pictureProfile: [
        nikonFormat.NikonMovieH265ToneMode,
        nikonFormat.NikonMovieProResToneMode,
        nikonFormat.NikonMovieNRawToneMode,
        nikonFormat.NikonMovieProResRawToneMode,
    ],
} as const satisfies ControlPropertyMap

/**
 * Nikon's words for the exposure settings, in photo and movie mode: the standard ones, plus its
 * automatic mode and highlight-weighted metering, which it reports as vendor values 0x8010.
 */
export const nikonControlValues = {
    ...standardControlValues,
    exposureMode: { canonical: lookup<ExposureMode>({ ...standardExposureModes, 'Mode 0x8010': 'Auto' }) },
    meteringMode: { canonical: lookup<MeteringMode>({ ...standardMeteringModes, '32784': 'Highlight' }) },
} as const satisfies ControlValueTable

type Names<Value extends string> = Readonly<Record<Value, string>>

const nikonFocusModes = {
    'AF-S': 'AF-S',
    'AF-C': 'AF-C',
    'AF-F': 'AF-F',
    'AF-A': 'AF-A',
    Manual: 'MF',
} as const satisfies Names<NikonFocusModeLabel>

/** Nikon's vendor values of the standard FocusMode (0x8010–0x8013), next to the standard ones. */
const nikonStandardFocusModes = {
    ...standardFocusModes,
    'AF-S': 'AF-S',
    'AF-C': 'AF-C',
    'AF-A': 'AF-A',
    'AF-F': 'AF-F',
} as const satisfies Names<CodecType<typeof nikonCamera.FocusMode.codec>>

/** Nikon's AF-area modes; Single Point is Canon's word too. Auto Area is the one without a host position. */
const nikonFocusAreas = {
    'Dynamic-area AF (25 points)': 'Dynamic 25',
    'Single-point AF': 'Single Point',
    'Auto-area AF': 'Auto Area',
    '3D-tracking': '3D Tracking',
    'Dynamic-area AF (72 points)': 'Dynamic 72',
    'Dynamic-area AF (153 points)': 'Dynamic 153',
    'Group-area AF': 'Group',
    'Dynamic-area AF (9 points)': 'Dynamic 9',
    'Pinpoint AF': 'Pinpoint',
    'Wide-area AF (S)': 'Wide S',
    'Wide-area AF (L)': 'Wide L',
    'Wide-area AF (C1)': 'Wide C1',
    'Wide-area AF (C2)': 'Wide C2',
} as const satisfies Names<CodecType<typeof nikonCamera.FocusMeteringMode.codec>>

/** A Z body's photo AF-area modes: its dynamic-area sizes are S, M and L, not the DSLR point counts. */
const nikonStillFocusAreas = {
    'Dynamic-area AF (S)': 'Dynamic S',
    'Single-point AF': 'Single Point',
    'Auto-area AF': 'Auto Area',
    '3D-tracking': '3D Tracking',
    'Dynamic-area AF (M)': 'Dynamic M',
    'Dynamic-area AF (L)': 'Dynamic L',
    'Pinpoint AF': 'Pinpoint',
    'Wide-area AF (S)': 'Wide S',
    'Wide-area AF (L)': 'Wide L',
    'Wide-area AF (C1)': 'Wide C1',
    'Wide-area AF (C2)': 'Wide C2',
} as const satisfies Names<CodecType<typeof nikonFormat.NikonStillFocusMeteringMode.codec>>

/** Video's AF-area modes: the photo names Nikon video offers, and target tracking. */
const nikonMovieFocusAreas = {
    'Single-point AF': 'Single Point',
    'Auto-area AF': 'Auto Area',
    'Wide-area AF (S)': 'Wide S',
    'Wide-area AF (L)': 'Wide L',
    'Wide-area AF (C1)': 'Wide C1',
    'Wide-area AF (C2)': 'Wide C2',
    'Target tracking AF': 'Tracking',
} as const satisfies Names<CodecType<typeof nikonFormat.NikonMovieFocusMeteringMode.codec>>

/** The views already speak canonical names (see `@vendors/nikon/control-views`). */
const onOff = { Off: 'Off', On: 'On' } as const satisfies Names<CodecType<typeof nikonView.NikonSubjectDetection.codec>>
const nikonEyes = { Off: 'Off', Auto: 'Auto' } as const satisfies Names<CodecType<typeof nikonView.NikonEyeSelection.codec>>
const nikonDetectionSubjects = {
    Auto: 'Auto',
    People: 'People',
    Animals: 'Animals',
    Vehicles: 'Vehicles',
    Planes: 'Planes',
} as const satisfies Names<CodecType<typeof nikonView.NikonDetectionSubject.codec>>

const nikonStabilization = { Off: 'Off', Normal: 'On', Sports: 'Sports' } as const satisfies Names<CodecType<typeof nikonFormat.NikonVibrationReduction.codec>>
const nikonMovieStabilization = { ...nikonStabilization, 'Same as photo settings': 'Same as photo' } as const satisfies Names<
    CodecType<typeof nikonFormat.NikonMovieVibrationReduction.codec>
>
const nikonShutterTypes = {
    'Mechanical shutter': 'Mechanical',
    'Electronic front-curtain shutter': 'Electronic front curtain',
    Auto: 'Auto',
    'Electronic shutter': 'Electronic',
} as const satisfies Names<CodecType<typeof nikonFormat.NikonShutterType.codec>>

/** The canonical name of each Nikon value, per setting and property (see `sonyControlValueNames`). */
export const nikonPhotoControlValueNames = {
    focusMode: { NikonStillFocusMode: nikonFocusModes, FocusMode: nikonStandardFocusModes },
    focusArea: { NikonStillFocusMeteringMode: nikonStillFocusAreas, FocusMeteringMode: nikonFocusAreas },
    subjectDetection: { NikonSubjectDetection: onOff },
    detectionSubject: { NikonDetectionSubject: nikonDetectionSubjects },
    eyeSelection: { NikonEyeSelection: nikonEyes },
    continuousAutofocus: { NikonContinuousAutofocus: onOff },
    liveViewQuality: liveViewValueNames,
    imageStabilization: { NikonVibrationReduction: nikonStabilization },
    shutterType: { NikonShutterType: nikonShutterTypes },
} as const satisfies ControlValueNameTable

export const nikonMovieControlValueNames = {
    focusMode: { NikonMovieFocusMode: nikonFocusModes },
    focusArea: { NikonMovieFocusMeteringMode: nikonMovieFocusAreas },
    subjectDetection: { NikonMovieSubjectDetection: onOff },
    detectionSubject: { NikonMovieDetectionSubject: nikonDetectionSubjects },
    eyeSelection: { NikonMovieEyeSelection: nikonEyes },
    continuousAutofocus: { NikonMovieContinuousAutofocus: onOff },
    digitalZoom: videoValueNames,
    liveViewQuality: liveViewValueNames,
    imageStabilization: { NikonMovieVibrationReduction: nikonMovieStabilization },
} as const satisfies ControlValueNameTable
