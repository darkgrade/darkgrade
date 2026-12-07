import type { CameraControlId } from '@camera/controls'
import { CameraRefusedError } from '@camera/errors'
import { frameRateNames, type MeasuredFrameRate } from '@camera/settings/values'
import type { DevicePropDesc } from '@ptp/datasets/device-prop-desc-dataset'
import { getDatatypeByName } from '@ptp/definitions/datatype-definitions'
import { createEnumCodec } from '@ptp/types/codec'
import type { PropertyDefinition } from '@ptp/types/property'
import type { PropertyState } from '@vendors/generic/control-observation'
import { nikonReleaseModes } from '@vendors/nikon/definitions/nikon-shooting-property-definitions'

/*
 * Settings Nikon packs into one property, offered as separate controls. The movie frame size and frame
 * rate share "Image size/frame rate" (0xD0A0); photo format and JPEG quality share "Image quality"
 * (0x5004); subject detection's Off and the subject to detect share one property per mode.
 *
 * A view offers only the camera's own choices that keep the other views' values, so changing the frame
 * rate never changes the frame size. A write sends the camera's complete advertised value; the shared
 * readback then confirms the view. A value whose parts Slate cannot name reads as unrecognized.
 */

type Parts = Readonly<Record<string, string | undefined>>

interface PackedSource {
    /** The property in Nikon's registry that carries the packed value. */
    property: string
    /** The views' labels for one raw wire value; undefined when Slate cannot name it. */
    parts(raw: number | bigint): Parts | undefined
}

/** Frame sizes in the Z-series references' "Image size/frame rate" tables (2.10 SDK), with slow motion. */
const frameSizes = [
    '1920x1080',
    '3840x2160',
    '3984x2240',
    '4032x2268',
    '4128x2322',
    '5376x3024',
    '5392x3032',
    '6048x3402',
    '7680x4320',
    '8256x4644',
    '1920x1080 4x slow motion',
    '1920x1080 5x slow motion',
] as const
/**
 * Frame rates by their actual frequency, in Sony's spellings: Nikon's menus say 24p, 30p, 60p, 120p and
 * 240p for 23.976, 29.97, 59.94, 119.88 and 239.76 fps (its user manuals' footnote; a Z6 III "24p" clip
 * probed 24000/1001, darkgrade02, 2026-12-02). 25p, 50p, 100p and 200p are exact.
 */
const nikonRates: Readonly<Record<number, MeasuredFrameRate>> = {
    24: frameRateNames[2398],
    25: frameRateNames[2500],
    30: frameRateNames[2997],
    50: frameRateNames[5000],
    60: frameRateNames[5994],
    100: frameRateNames[10000],
    120: frameRateNames[11988],
    200: frameRateNames[20000],
    240: frameRateNames[23976],
}
const frameRates = ['23.98p', '25p', '29.97p', '50p', '59.94p', '100p', '119.88p', '200p', '239.76p'] as const satisfies readonly MeasuredFrameRate[]
// With the photo tone mode at HLG the same JPEG values record HEIF (a Z5 II wrote DSC_0587.HIF, HEVC Main 10, 2026-12-02).
const photoFormats = ['JPEG', 'RAW', 'RAW+JPEG', 'HEIF', 'RAW+HEIF'] as const
const jpegQualities = ['Basic', 'Basic★', 'Normal', 'Normal★', 'Fine', 'Fine★'] as const
const detections = ['Off', 'On'] as const
const detectionSubjects = ['Auto', 'People', 'Animals', 'Vehicles', 'Planes'] as const

/** "Image size/frame rate": width 48–63, height 32–47, rate 16–23, scan 14–15, special 8–13, supplement 0–7. */
export function nikonMovieFrame(raw: number | bigint): { frameSize: string; frameRate: string } | undefined {
    const value = BigInt(raw)
    const field = (shift: number, bits: number) => Number((value >> BigInt(shift)) & ((1n << BigInt(bits)) - 1n))
    const width = field(48, 16),
        height = field(32, 16),
        rate = field(16, 8),
        scan = field(14, 2),
        special = field(8, 6),
        supplement = field(0, 8)
    if (scan > 1 || field(24, 8) !== 0) return undefined
    const slowMotion = special === 1 && supplement % 10 === 0 ? ` ${supplement / 10}x slow motion` : undefined
    if (special !== 0 && !slowMotion) return undefined
    if (special === 0 && supplement !== 0) return undefined
    const frameSize = `${width}x${height}${slowMotion ?? ''}`
    // No Z body offers an interlaced size; one would need its own field rate and is left unnamed.
    const frameRate = scan === 0 ? nikonRates[rate] : undefined
    if (frameRate === undefined) return undefined
    if (!(frameSizes as readonly string[]).includes(frameSize)) return undefined
    return { frameSize, frameRate }
}

/** "Image quality mode" (0x5004, §6.5.1.3): the camera's control value, RAW included. */
export function nikonImageQuality(raw: number | bigint): { photoFormat: string; jpegQuality?: string } | undefined {
    const value = Number(raw)
    if (value === 7) return { photoFormat: 'RAW' }
    const quality = value <= 5 ? value : value >= 8 && value <= 13 ? value - 8 : undefined
    if (quality === undefined || !Number.isInteger(quality)) return undefined
    return { photoFormat: value <= 5 ? 'JPEG' : 'RAW+JPEG', jpegQuality: jpegQualities[quality] }
}

/** Subject detection (§6.5.2.68 and §6.5.3.65): 0 is Off, the others name the subject. */
export function nikonSubjectDetection(raw: number | bigint): { subjectDetection: string; detectionSubject?: string } | undefined {
    const subject = { 1: 'Auto', 2: 'People', 3: 'Animals', 4: 'Vehicles', 6: 'Planes' }[Number(raw)]
    if (Number(raw) === 0) return { subjectDetection: 'Off' }
    return subject ? { subjectDetection: 'On', detectionSubject: subject } : undefined
}

/**
 * Eye AF on Z bodies (§6.5.2.68): they have no eye setting, and detect eyes whenever subject detection looks for
 * people (People, or Auto, which includes them). So eyeSelection is Auto there and Off otherwise; there is no
 * left/right choice over USB.
 */
export function nikonEyeDetection(raw: number | bigint): { eyeSelection: string; subjectDetection: string; detectionSubject?: string } | undefined {
    const detection = nikonSubjectDetection(raw)
    if (!detection) return undefined
    const people = detection.detectionSubject === 'People' || detection.detectionSubject === 'Auto'
    return { ...detection, eyeSelection: people ? 'Auto' : 'Off' }
}

/** Photo focus mode (§6.5.2.63): 0 AF-S, 1 AF-C, 4 MF, 5 AF-A. Continuous AF is AF-C. */
export function nikonPhotoContinuousAutofocus(raw: number | bigint): { continuousAutofocus: string; focusMode: string } | undefined {
    const focusMode = { 0: 'AF-S', 1: 'AF-C', 4: 'MF', 5: 'AF-A' }[Number(raw)]
    return focusMode ? { focusMode, continuousAutofocus: focusMode === 'AF-C' ? 'On' : 'Off' } : undefined
}

/** Movie focus mode (§6.5.3.60): 0 AF-S, 1 AF-C, 2 AF-F, 4 MF. Continuous AF is AF-C or full-time AF-F. */
export function nikonMovieContinuousAutofocus(raw: number | bigint): { continuousAutofocus: string; focusMode: string } | undefined {
    const focusMode = { 0: 'AF-S', 1: 'AF-C', 2: 'AF-F', 4: 'MF' }[Number(raw)]
    return focusMode ? { focusMode, continuousAutofocus: focusMode === 'AF-C' || focusMode === 'AF-F' ? 'On' : 'Off' } : undefined
}

const sources = {
    NikonMovieRecordScreenSize: { property: 'NikonMovieRecordScreenSize', parts: nikonMovieFrame },
    CompressionSetting: { property: 'CompressionSetting', parts: nikonImageQuality },
    NikonAFSubjectDetection: { property: 'NikonAFSubjectDetection', parts: nikonSubjectDetection },
    NikonMovieAFSubjectDetection: { property: 'NikonMovieAFSubjectDetection', parts: nikonSubjectDetection },
    // Same properties, read for eye AF and continuous AF: their own sources, so the subject and focus mode they change
    // never constrain subjectDetection, detectionSubject or focusMode.
    NikonAFSubjectDetectionEyes: { property: 'NikonAFSubjectDetection', parts: nikonEyeDetection },
    NikonMovieAFSubjectDetectionEyes: { property: 'NikonMovieAFSubjectDetection', parts: nikonEyeDetection },
    NikonStillFocusModeContinuous: { property: 'NikonStillFocusMode', parts: nikonPhotoContinuousAutofocus },
    NikonMovieFocusModeContinuous: { property: 'NikonMovieFocusMode', parts: nikonMovieContinuousAutofocus },
} as const satisfies Record<string, PackedSource>

interface ViewSpec {
    /** The control the view is offered as. */
    id: CameraControlId
    source: keyof typeof sources
    part: string
    /** The photo/movie selector the view belongs to; a write is refused if it changed. */
    mode: 'PHOTO' | 'VIDEO'
    /**
     * When the current value has no part of another view (RAW has no JPEG quality; detection Off has no
     * subject), which of that view's values a write chooses, in order; else the first advertised. For a part in
     * `changes`, the order a write chooses that part in, whatever it is now.
     */
    preferred?: Readonly<Record<string, readonly string[]>>
    /**
     * Parts a write of this view may change: eye AF turns subject detection to People, continuous AF the focus mode
     * to AF-C. Every other part is kept, as for any view.
     */
    changes?: readonly string[]
}

/** A view as a property definition: a name for mappings and states, the source's code, and its labels. */
function view<const Name extends string, const Labels extends readonly string[]>(
    name: Name,
    code: number,
    description: string,
    labels: Labels
) {
    return {
        name,
        code,
        description,
        datatype: getDatatypeByName('UINT8')!.code,
        access: 'GetSet',
        codec: registry =>
            createEnumCodec(
                registry,
                labels.map((label, index) => ({ value: index, name: label, description: label })) as {
                    value: number
                    name: Labels[number]
                    description: string
                }[],
                registry.codecs.uint8
            ),
    } as const satisfies PropertyDefinition
}

export const NikonMovieFrameSize = view('NikonMovieFrameSize', 0xd0a0, 'Video frame size (from image size/frame rate)', frameSizes)
export const NikonMovieFrameRate = view('NikonMovieFrameRate', 0xd0a0, 'Video frame rate (from image size/frame rate)', frameRates)
export const NikonPhotoFileFormat = view('NikonPhotoFileFormat', 0x5004, 'Photo format (from image quality)', photoFormats)
export const NikonJpegQuality = view('NikonJpegQuality', 0x5004, 'JPEG quality (from image quality)', jpegQualities)
export const NikonSubjectDetection = view('NikonSubjectDetection', 0x0001d005, 'Photo subject detection on or off', detections)
export const NikonDetectionSubject = view(
    'NikonDetectionSubject',
    0x0001d005,
    'Photo subject to detect',
    detectionSubjects
)
export const NikonMovieSubjectDetection = view(
    'NikonMovieSubjectDetection',
    0x0001d006,
    'Video subject detection on or off',
    detections
)
export const NikonMovieDetectionSubject = view(
    'NikonMovieDetectionSubject',
    0x0001d006,
    'Video subject to detect',
    detectionSubjects
)
const eyes = ['Off', 'Auto'] as const
const continuous = ['Off', 'On'] as const
export const NikonEyeSelection = view('NikonEyeSelection', 0x0001d005, 'Photo eye AF: subject detection looking for people', eyes)
export const NikonMovieEyeSelection = view('NikonMovieEyeSelection', 0x0001d006, 'Video eye AF: subject detection looking for people', eyes)
export const NikonContinuousAutofocus = view('NikonContinuousAutofocus', 0xd061, 'Photo continuous AF: the AF-C focus mode', continuous)
export const NikonMovieContinuousAutofocus = view(
    'NikonMovieContinuousAutofocus',
    0xd1fa,
    'Video continuous AF: the AF-F (or AF-C) focus mode',
    continuous
)

const views: Readonly<Record<string, ViewSpec>> = {
    NikonMovieFrameSize: { id: 'videoQuality', source: 'NikonMovieRecordScreenSize', part: 'frameSize', mode: 'VIDEO' },
    NikonMovieFrameRate: { id: 'frameRate', source: 'NikonMovieRecordScreenSize', part: 'frameRate', mode: 'VIDEO' },
    NikonPhotoFileFormat: {
        id: 'photoFormat',
        source: 'CompressionSetting',
        part: 'photoFormat',
        mode: 'PHOTO',
        preferred: { jpegQuality: ['Fine', 'Fine★', 'Normal', 'Normal★', 'Basic', 'Basic★'] },
    },
    NikonJpegQuality: { id: 'jpegQuality', source: 'CompressionSetting', part: 'jpegQuality', mode: 'PHOTO' },
    NikonSubjectDetection: {
        id: 'subjectDetection',
        source: 'NikonAFSubjectDetection',
        part: 'subjectDetection',
        mode: 'PHOTO',
        preferred: { detectionSubject: ['Auto'] },
    },
    NikonDetectionSubject: { id: 'detectionSubject', source: 'NikonAFSubjectDetection', part: 'detectionSubject', mode: 'PHOTO' },
    NikonMovieSubjectDetection: {
        id: 'subjectDetection',
        source: 'NikonMovieAFSubjectDetection',
        part: 'subjectDetection',
        mode: 'VIDEO',
        preferred: { detectionSubject: ['Auto'] },
    },
    NikonMovieDetectionSubject: { id: 'detectionSubject', source: 'NikonMovieAFSubjectDetection', part: 'detectionSubject', mode: 'VIDEO' },
    // Auto looks for people (Auto stays Auto); Off turns subject detection off.
    NikonEyeSelection: {
        id: 'eyeSelection',
        source: 'NikonAFSubjectDetectionEyes',
        part: 'eyeSelection',
        mode: 'PHOTO',
        changes: ['subjectDetection', 'detectionSubject'],
        preferred: { subjectDetection: ['Off'], detectionSubject: ['People', 'Auto'] },
    },
    NikonMovieEyeSelection: {
        id: 'eyeSelection',
        source: 'NikonMovieAFSubjectDetectionEyes',
        part: 'eyeSelection',
        mode: 'VIDEO',
        changes: ['subjectDetection', 'detectionSubject'],
        preferred: { subjectDetection: ['Off'], detectionSubject: ['People', 'Auto'] },
    },
    // On is AF-C (video: full-time AF-F first); Off is AF-S.
    NikonContinuousAutofocus: {
        id: 'continuousAutofocus',
        source: 'NikonStillFocusModeContinuous',
        part: 'continuousAutofocus',
        mode: 'PHOTO',
        changes: ['focusMode'],
        preferred: { focusMode: ['AF-C', 'AF-S'] },
    },
    NikonMovieContinuousAutofocus: {
        id: 'continuousAutofocus',
        source: 'NikonMovieFocusModeContinuous',
        part: 'continuousAutofocus',
        mode: 'VIDEO',
        changes: ['focusMode'],
        preferred: { focusMode: ['AF-F', 'AF-C', 'AF-S'] },
    },
}

/** The view a state or mapping name stands for, if it is one. */
export function nikonControlView(name: string): (ViewSpec & { property: string }) | undefined {
    const spec = views[name]
    return spec && { ...spec, property: sources[spec.source].property }
}

/** What else decides a view's names: the photo tone mode at HLG makes the JPEG part HEIF. */
export interface NikonViewContext {
    heif?: boolean
}

const parts = (spec: ViewSpec, raw: unknown, context?: NikonViewContext): Parts | undefined => {
    if (typeof raw !== 'number' && typeof raw !== 'bigint') return undefined
    const decoded = sources[spec.source].parts(raw)
    if (!decoded || !('photoFormat' in decoded) || !context?.heif) return decoded
    return { ...decoded, photoFormat: decoded.photoFormat.replace('JPEG', 'HEIF') }
}

/** Whether a choice keeps every other part where both the choice and the current value have one; `changes` may differ. */
function keepsOthers(part: string, choice: Parts, current: Parts, changes: readonly string[] = []): boolean {
    return Object.keys({ ...choice, ...current }).every(
        other =>
            other === part ||
            changes.includes(other) ||
            choice[other] === undefined ||
            current[other] === undefined ||
            choice[other] === current[other]
    )
}

/** The view's state from its source's descriptor; undefined when the current value has no such part. */
export function nikonViewState(name: string, descriptor: DevicePropDesc, context?: NikonViewContext): PropertyState | undefined {
    const spec = views[name]
    if (!spec) return undefined
    const current = parts(spec, descriptor.currentValueRaw, context)
    const base = { code: descriptor.devicePropertyCode, name }
    if (!current)
        return {
            ...base,
            value: String(descriptor.currentValueRaw),
            writable: false,
            unrecognized: { value: String(descriptor.currentValueRaw) },
        }
    const value = current[spec.part]
    if (value === undefined) return undefined
    const allowedValues: string[] = []
    for (const raw of descriptor.supportedValuesRaw ?? []) {
        const choice = parts(spec, raw, context)
        const label = choice?.[spec.part]
        if (choice && label !== undefined && keepsOthers(spec.part, choice, current, spec.changes) && !allowedValues.includes(label))
            allowedValues.push(label)
    }
    return {
        ...base,
        value,
        allowedValues,
        writable: descriptor.getSet === 'GET_SET' && descriptor.formFlag === 2 && allowedValues.length > 0,
    }
}

/**
 * The parts last seen on each source, per camera, so a view a value lost comes back as it was: JPEG
 * Normal, then RAW (no JPEG quality), then JPEG is Normal again, not the preferred Fine.
 */
const remembered = new WeakMap<object, Map<string, Record<string, string>>>()

/** Records the parts of a source's current value for `camera`; call on every read of the source. */
export function rememberNikonView(camera: object, name: string, descriptor: DevicePropDesc): void {
    const spec = views[name]
    const current = spec && parts(spec, descriptor.currentValueRaw)
    if (!spec || !current) return
    const sources = remembered.get(camera) ?? new Map<string, Record<string, string>>()
    remembered.set(camera, sources)
    const seen = sources.get(spec.source) ?? {}
    for (const [part, value] of Object.entries(current)) if (value !== undefined) seen[part] = value
    sources.set(spec.source, seen)
}

/**
 * The index of the advertised value a view write sends: it has the requested label, keeps the other
 * views, and, where the current value has no part of another view, takes the one this camera last had
 * (see `rememberNikonView`), else the preferred one.
 */
export function nikonViewChoice(
    name: string,
    descriptor: DevicePropDesc,
    requested: string,
    camera?: object,
    context?: NikonViewContext
): number {
    const spec = views[name]
    if (!spec) throw new Error(`${name} is not a Nikon control view`)
    const current = parts(spec, descriptor.currentValueRaw, context)
    if (!current) throw new CameraRefusedError(spec.id, `Nikon ${spec.source} reads a value Slate cannot name`)
    const candidates = (descriptor.supportedValuesRaw ?? []).flatMap((raw, index) => {
        const choice = parts(spec, raw, context)
        return choice && choice[spec.part] === requested && keepsOthers(spec.part, choice, current, spec.changes) ? [{ index, choice }] : []
    })
    // A view already at the requested value keeps the camera's value: eye AF Auto with detection at Auto stays Auto.
    const kept = (descriptor.supportedValuesRaw ?? []).findIndex(raw => raw === descriptor.currentValueRaw)
    if (spec.changes && current[spec.part] === requested && kept >= 0) return kept
    const lastSeen = camera ? remembered.get(camera)?.get(spec.source) : undefined
    const rank = ({ choice }: { choice: Parts }) =>
        Object.entries({ ...spec.preferred }).reduce((sum, [other, preferred]) => {
            const changed = spec.changes?.includes(other) === true
            if (current[other] !== undefined && !changed) return sum
            const order = changed ? preferred : [...(lastSeen?.[other] !== undefined ? [lastSeen[other]] : []), ...preferred]
            const at = choice[other] === undefined ? -1 : order.indexOf(choice[other]!)
            return sum * 100 + (at < 0 ? 99 : at)
        }, 0)
    const best = candidates.sort((left, right) => rank(left) - rank(right))[0]
    if (!best) throw new CameraRefusedError(spec.id, `Nikon does not offer ${requested} with the current ${spec.source} settings`)
    return best.index
}

/*
 * Auto bracketing (§6.5.8) is four properties beside the release mode (0x5013): on/off (0xD0C0), the
 * set (0xD078), the AE step in sixths of a stop (0xD0C1) and the frame count (0xD0C2's low byte).
 * driveMode offers exposure bracketing with the release mode in Sony's spellings: `Single bracket 1.0 EV
 * 3 frames` brackets one frame per release, `Continuous bracket 1.0 EV 3 frames` a burst. 7 and 9 frames
 * are refused at 2.0 EV and above (§6.5.8.3), so they are not offered there. White balance, Active
 * D-Lighting or flash-only bracketing, and bracketing with a self-timer, are shown as unrecognized.
 */

const nikonAeSteps = {
    2: '0.3', 3: '0.5', 4: '0.7', 6: '1.0', 8: '1.3', 9: '1.5', 10: '1.7', 12: '2.0', 14: '2.3', 15: '2.5', 16: '2.7', 18: '3.0',
} as const satisfies Readonly<Record<number, string>>
type NikonAeStep = (typeof nikonAeSteps)[keyof typeof nikonAeSteps]
const nikonAeStep = (raw: number): NikonAeStep | undefined => (nikonAeSteps as Readonly<Record<number, NikonAeStep>>)[raw]
const nikonFrameCounts = { 0x0403: 3, 0x0405: 5, 0x0407: 7, 0x0409: 9 } as const satisfies Readonly<Record<number, number>>
type NikonFrames = (typeof nikonFrameCounts)[keyof typeof nikonFrameCounts]
const nikonFrames = (raw: number): NikonFrames | undefined => (nikonFrameCounts as Readonly<Record<number, NikonFrames>>)[raw]
type ReleaseName = (typeof nikonReleaseModes)[number]['name']
/** 7 and 9 frames only below 2.0 EV (§6.5.8.3), so no name exists that the camera would refuse. */
type NikonWideStep = Extract<NikonAeStep, '2.0' | '2.3' | '2.5' | '2.7' | '3.0'>
type NikonBracketName =
    | `${'Single' | 'Continuous'} bracket ${Exclude<NikonAeStep, NikonWideStep>} EV ${NikonFrames} frames`
    | `${'Single' | 'Continuous'} bracket ${NikonWideStep} EV ${Extract<NikonFrames, 3 | 5>} frames`
const nikonBracketName = (kind: 'Single' | 'Continuous', step: NikonAeStep, frames: NikonFrames) =>
    `${kind} bracket ${step} EV ${frames} frames` as NikonBracketName
const releaseKind = (name: string) => (name === 'Single' ? 'Single' : name === 'Continuous high' || name === 'Continuous low' ? 'Continuous' : undefined)
/** 7 and 9 frames are refused from 2.0 EV up (§6.5.8.3). */
const nikonBracketAllowed = (stepRaw: number, frames: number) => frames < 7 || stepRaw < 12

/** Every bracket name for these kinds, steps (raw sixths) and frame-count patterns that the camera accepts together. */
function nikonBracketChoices(kinds: readonly ('Single' | 'Continuous')[], stepValues: readonly number[], patternValues: readonly number[]): NikonBracketName[] {
    const pairs = stepValues.flatMap(stepRaw => patternValues.map(patternRaw => ({ step: nikonAeStep(stepRaw), frames: nikonFrames(patternRaw), stepRaw })))
    const accepted = pairs.filter(pair => pair.step && pair.frames && nikonBracketAllowed(pair.stepRaw, pair.frames))
    return kinds.flatMap(kind => accepted.map(pair => nikonBracketName(kind, pair.step!, pair.frames!)))
}

export const NikonDriveBracket = view('NikonDriveBracket', 0x5013, 'Release mode with auto exposure bracketing', [
    ...(nikonReleaseModes.map(mode => mode.name) as ReleaseName[]),
    ...nikonBracketChoices(['Single', 'Continuous'], Object.keys(nikonAeSteps).map(Number), Object.keys(nikonFrameCounts).map(Number)),
])

/** The bracketing properties a driveMode read and write use, by registry name. */
export const nikonBracketingProperties = ['NikonEnableBracketing', 'NikonBracketingType', 'NikonAEBracketingStep', 'NikonAEBracketingPattern'] as const

export interface NikonBracketing {
    release: PropertyState
    enable: DevicePropDesc
    type: DevicePropDesc
    step: DevicePropDesc
    pattern: DevicePropDesc
}

const descriptorValues = (descriptor: DevicePropDesc) => (descriptor.supportedValuesRaw ?? []).map(Number)
const writableDescriptor = (descriptor: DevicePropDesc) => descriptor.getSet === 'GET_SET'

/** The release mode and exposure bracketing as one driveMode state. */
export function nikonDriveBracketState({ release, enable, type, step, pattern }: NikonBracketing): PropertyState | undefined {
    if (typeof release.value !== 'string' || release.unrecognized?.value !== undefined) return undefined
    const releases = (release.allowedValues ?? []).map(String)
    // Bracket choices need every bracketing property writable; the release modes themselves never depend on them.
    const exposureType = [enable, type, step, pattern].every(writableDescriptor) && descriptorValues(type).some(raw => raw === 0 || raw === 1)
    const kinds = (['Single', 'Continuous'] as const).filter(kind => releases.some(name => releaseKind(name) === kind))
    const brackets = exposureType ? nikonBracketChoices(kinds, descriptorValues(step), descriptorValues(pattern)) : []
    const state = { code: release.code, name: NikonDriveBracket.name, allowedValues: [...releases, ...brackets], writable: release.writable }
    if (Number(enable.currentValueRaw) === 0) return { ...state, value: release.value }
    const kind = releaseKind(release.value)
    const stepName = nikonAeStep(Number(step.currentValueRaw))
    const frames = nikonFrames(Number(pattern.currentValueRaw))
    const typeRaw = Number(type.currentValueRaw)
    if (!kind || !stepName || !frames || (typeRaw !== 0 && typeRaw !== 1))
        return { ...state, value: release.value, writable: false, unrecognized: { value: `${release.value}, bracketing set ${typeRaw}` } }
    return { ...state, value: nikonBracketName(kind, stepName, frames) }
}

/** The bracketing sets by their raw value (§6.5.8.2), as NikonBracketingType names them. */
type BracketingSet = 'AE & flash' | 'AE only' | 'Flash only' | 'WB bracketing' | 'ADL bracketing'
const bracketingSets: readonly BracketingSet[] = ['AE & flash', 'AE only', 'Flash only', 'WB bracketing', 'ADL bracketing']

/** Whether a value is one of Nikon's release mode names (what StillCaptureMode reads and writes). */
export const isNikonReleaseMode = (value: unknown): value is ReleaseName => nikonReleaseModes.some(mode => mode.name === value)

/** The writes that put the release mode and bracketing back as they were read, bracketing off first. */
export function nikonBracketRestore({ release, enable, type, step, pattern }: NikonBracketing): NikonBracketWrite[] {
    const raw = (descriptor: DevicePropDesc) => Number(descriptor.currentValueRaw)
    return [
        { property: 'NikonEnableBracketing', value: 0 },
        ...(isNikonReleaseMode(release.value) ? [{ property: 'StillCaptureMode', value: release.value } as const] : []),
        { property: 'NikonAEBracketingStep', value: raw(step) },
        { property: 'NikonAEBracketingPattern', value: raw(pattern) },
        ...(bracketingSets[raw(type)] ? [{ property: 'NikonBracketingType', value: bracketingSets[raw(type)]! } as const] : []),
        ...(raw(enable) ? [{ property: 'NikonEnableBracketing', value: raw(enable) } as const] : []),
    ]
}

export type NikonBracketWrite =
    | { property: 'StillCaptureMode'; value: ReleaseName }
    | { property: 'NikonBracketingType'; value: BracketingSet }
    | { property: 'NikonEnableBracketing' | 'NikonAEBracketingStep' | 'NikonAEBracketingPattern'; value: number }

/** The property values a driveMode write sends, in order; unchanged ones are left out. */
export function nikonDriveBracketWrites(requested: string, { release, enable, type, step, pattern }: NikonBracketing): NikonBracketWrite[] {
    const releases = (release.allowedValues ?? []).map(String)
    const enabled = Number(enable.currentValueRaw) !== 0
    const match = /^(Single|Continuous) bracket (\d\.\d) EV (\d) frames$/.exec(requested)
    if (!match) {
        if (!releases.includes(requested)) throw new CameraRefusedError('driveMode', `Nikon does not offer ${requested} now`)
        return [
            ...(enabled ? [{ property: 'NikonEnableBracketing', value: 0 } as const] : []),
            ...(release.value !== requested ? [{ property: 'StillCaptureMode', value: requested as ReleaseName } as const] : []),
        ]
    }
    const kind = match[1] as 'Single' | 'Continuous'
    const stepRaw = descriptorValues(step).find(raw => nikonAeStep(raw) === match[2])
    const patternRaw = descriptorValues(pattern).find(raw => nikonFrames(raw) === Number(match[3]))
    const current = String(release.value)
    const chosen: ReleaseName | undefined =
        releaseKind(current) === kind ? (current as ReleaseName) : kind === 'Single' ? 'Single' : (['Continuous high', 'Continuous low'] as const).find(name => releases.includes(name))
    if (stepRaw === undefined || patternRaw === undefined || !chosen || !releases.includes(chosen) || !nikonBracketAllowed(stepRaw, Number(match[3])))
        throw new CameraRefusedError('driveMode', `Nikon does not offer ${requested} now`)
    const typeRaw = Number(type.currentValueRaw)
    return [
        ...(chosen !== current ? [{ property: 'StillCaptureMode', value: chosen } as const] : []),
        ...(typeRaw !== 0 && typeRaw !== 1 ? [{ property: 'NikonBracketingType', value: 'AE only' } as const] : []),
        ...(Number(step.currentValueRaw) !== stepRaw ? [{ property: 'NikonAEBracketingStep', value: stepRaw } as const] : []),
        ...(Number(pattern.currentValueRaw) !== patternRaw ? [{ property: 'NikonAEBracketingPattern', value: patternRaw } as const] : []),
        ...(!enabled ? [{ property: 'NikonEnableBracketing', value: 1 } as const] : []),
    ]
}

