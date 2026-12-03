import { CameraRefusedError } from '@camera/errors'
import { frameRateName } from '@camera/settings/values'
import { getDatatypeByName } from '@ptp/definitions/datatype-definitions'
import { createEnumCodec, type CodecType } from '@ptp/types/codec'
import type { PropertyDefinition } from '@ptp/types/property'
import { canonDriveModes, type CanonSubjectToDetect } from '@vendors/canon/definitions/canon-property-definitions'
import {
    canonMovieRecordFrameRates,
    canonMovieRecordFrameSizes,
    type CanonMovieRecordValue,
} from '@vendors/canon/datasets/canon-movie-record-dataset'
import type { PropertyState } from '@vendors/generic/control-observation'

/*
 * Canon's "Subject to detect" (0xD229) is subject detection and its subject in one property: None is
 * detection off. It is offered as subjectDetection (On/Off) and detectionSubject, like Sony's two
 * properties and Nikon's views (`@vendors/nikon/control-views`). Turning detection on brings back the
 * subject this camera last had, else Auto, else the first one it offers.
 */

type Subject = CodecType<typeof CanonSubjectToDetect.codec>
const SOURCE = 'CanonSubjectToDetect'
const NONE = 'None' satisfies Subject
const subjects = ['People', 'Animals', 'Vehicles', 'Auto'] as const satisfies readonly Subject[]

/** A view as a property definition: its name, the code of the property it is a part of, and its labels. */
function view<const Name extends string, const Labels extends readonly string[]>(name: Name, code: number, description: string, labels: Labels) {
    return {
        name,
        code,
        description,
        datatype: getDatatypeByName('UINT32')!.code,
        access: 'GetSet',
        codec: registry =>
            createEnumCodec(
                registry,
                labels.map((label, index) => ({ value: index, name: label, description: label })) as {
                    value: number
                    name: Labels[number]
                    description: string
                }[],
                registry.codecs.uint32
            ),
    } as const satisfies PropertyDefinition
}

export const CanonSubjectDetection = view('CanonSubjectDetection', 0xd229, 'Subject detection on or off (from subject to detect)', ['Off', 'On'])
export const CanonDetectionSubject = view('CanonDetectionSubject', 0xd229, 'Subject to detect, when detection is on', subjects)

const lastSubject = new WeakMap<object, string>()

/** The two views of the camera's "Subject to detect" state; detectionSubject only while detection is on. */
export function canonSubjectViewStates(camera: object, states: readonly PropertyState[]): PropertyState[] {
    const source = states.find(state => state.name === SOURCE)
    if (!source || typeof source.value !== 'string' || source.unrecognized?.value !== undefined) return []
    const subject = source.value
    const offered = (source.allowedValues ?? []).map(String)
    const named = offered.filter(value => (subjects as readonly string[]).includes(value))
    if (subject !== NONE) lastSubject.set(camera, subject)
    const detection: PropertyState = {
        code: source.code,
        name: CanonSubjectDetection.name,
        value: subject === NONE ? 'Off' : 'On',
        allowedValues: [...(offered.includes(NONE) ? ['Off'] : []), ...(named.length ? ['On'] : [])],
        writable: source.writable,
    }
    if (subject === NONE) return [detection]
    return [detection, { code: source.code, name: CanonDetectionSubject.name, value: subject, allowedValues: named, writable: source.writable }]
}

/** Whether a state name is one of these views. */
export const isCanonSubjectView = (name: string) => name === CanonSubjectDetection.name || name === CanonDetectionSubject.name

/** The "Subject to detect" value a view write sends, from the camera's advertised choices. */
export function canonSubjectChoice(camera: object, view: string, requested: string, advertised: readonly string[]): Subject {
    const id = view === CanonSubjectDetection.name ? 'subjectDetection' : 'detectionSubject'
    const known = (value: string | undefined): value is Subject => value === NONE || (subjects as readonly string[]).includes(value ?? '')
    const wanted =
        view === CanonDetectionSubject.name
            ? [requested]
            : requested === 'Off'
              ? [NONE]
              : [lastSubject.get(camera), 'Auto', ...subjects]
    const choice = wanted.find(subject => known(subject) && advertised.includes(subject))
    if (!known(choice)) throw new CameraRefusedError(id, `Canon does not offer ${requested} as the subject to detect now`)
    return choice
}

/*
 * The EOS R movie record (0xD29E) carries the frame size and frame rate together, offered as
 * videoQuality and frameRate besides the whole record as videoFormat. A view offers only the camera's
 * records that keep the other view and the rest of the record (container, compression, option).
 */

export const CanonMovieFrameSize = view('CanonMovieFrameSize', 0xd29e, 'Movie frame size (from the movie record)', canonMovieRecordFrameSizes)
export const CanonMovieFrameRate = view('CanonMovieFrameRate', 0xd29e, 'Movie frame rate (from the movie record)', canonMovieRecordFrameRates)

const RECORD = 'CanonMovieRecord'
type MovieRecord = CanonMovieRecordValue

const isRecord = (value: unknown): value is MovieRecord =>
    typeof value === 'object' && value !== null && 'wireValues' in value && 'key' in value
/** The records made from an EOS DSLR movie format (see `dslrRecord`), whose fields are laid out differently. */
const dslrRecords = new WeakMap<MovieRecord, true>()

/**
 * The record's wire fields other than one view's: what a view's choice must keep, compared as numbers so
 * that two parts Slate cannot name (two unnamed sizes, two unknown compressions) are never taken as equal.
 * EOS R record: size is fields 2 and 6 (the option), rate 1 and 7. EOS DSLR format: size 2, rate 3.
 */
const viewFields = { frameSize: [2, 6], frameRate: [1, 7] } as const
const dslrViewFields = { frameSize: [2], frameRate: [3] } as const
const rest = (record: MovieRecord, part: 'frameSize' | 'frameRate') => {
    const fields: readonly number[] = dslrRecords.has(record) ? dslrViewFields[part] : viewFields[part]
    return record.wireValues.filter((_, index) => !fields.includes(index)).join(':')
}

function recordViews(record: MovieRecord, choices: readonly MovieRecord[], writable: boolean, code: number): PropertyState[] {
    const states: PropertyState[] = []
    for (const [name, part] of [
        [CanonMovieFrameSize.name, 'frameSize'],
        [CanonMovieFrameRate.name, 'frameRate'],
    ] as const) {
        const value = record[part]
        if (value === undefined) continue
        const allowedValues = [
            ...new Set(choices.filter(choice => choice[part] !== undefined && rest(choice, part) === rest(record, part)).map(choice => choice[part]!)),
        ]
        states.push({ code, name, value, allowedValues, writable: writable && allowedValues.length > 0 })
    }
    return states
}

/**
 * The EOS DSLR movie format (0xD1CD, the EOS 80D's) as a record: its resolution field uses EDSDK's movie size
 * codes too (0 1920x1080, 1 1280x720) and its frame rate field is fps x100, so the same views apply, keeping
 * its container and compression. Its 4K (code 5) is left unnamed: DSLRs record UHD or DCI behind it.
 */
const dslrSizes: Readonly<Record<number, string>> = { 0: '1920x1080', 1: '1280x720' }
const isDslrFormat = (value: unknown): value is { key: string; container: string; compression: string; wireValues: number[] } =>
    typeof value === 'object' && value !== null && 'wireValues' in value && 'key' in value && 'compression' in value && !('frameSize' in value)
function dslrRecord(format: { key: string; container: string; compression: string; wireValues: number[] }): MovieRecord {
    const frameSize = dslrSizes[format.wireValues[2]!]
    const frameRate = frameRateName(format.wireValues[3]!)
    const record: MovieRecord = {
        key: format.key,
        label: '',
        ...(frameSize && { frameSize }),
        ...(frameRate && { frameRate }),
        container: format.container as MovieRecord['container'],
        compression: format.compression as MovieRecord['compression'],
        wireValues: format.wireValues,
    }
    // Every field but size (2) and rate (3) stays with the record (see `rest`).
    dslrRecords.set(record, true)
    return record
}

/** The frame size and frame rate views of the camera's movie record (EOS R) or movie format (EOS DSLR). */
export function canonMovieRecordViewStates(raw: readonly { name: string; code: number; value: unknown; allowedValues?: unknown[]; access: string }[]): PropertyState[] {
    const source = raw.find(state => state.name === RECORD)
    if (source && isRecord(source.value)) {
        const choices = (source.allowedValues ?? []).filter(isRecord)
        return recordViews(source.value, choices, source.access === 'GetSet' && choices.length > 0, source.code)
    }
    const dslr = raw.find(state => state.name === 'CanonMovieFormat')
    if (!dslr || !isDslrFormat(dslr.value)) return []
    const choices = (dslr.allowedValues ?? []).filter(isDslrFormat).map(dslrRecord)
    return recordViews(dslrRecord(dslr.value), choices, dslr.access === 'GetSet' && choices.length > 0, dslr.code)
}

/** The EOS DSLR movie format a view write sends (its key, for setMovieFormat), keeping the rest of the record. */
export function canonDslrMovieFormatChoice(view: string, requested: string, current: unknown, choices: readonly unknown[]): string {
    if (!isDslrFormat(current)) throw new CameraRefusedError(view === CanonMovieFrameSize.name ? 'videoQuality' : 'frameRate', 'Canon movie format is not readable now')
    return canonMovieRecordChoice(view, requested, dslrRecord(current), choices.filter(isDslrFormat).map(dslrRecord)).key
}

export const isCanonMovieRecordView = (name: string) => name === CanonMovieFrameSize.name || name === CanonMovieFrameRate.name

/** The advertised movie record a view write sends: the requested part, with the rest of the current record. */
export function canonMovieRecordChoice(view: string, requested: string, current: unknown, choices: readonly unknown[]): MovieRecord {
    const part = view === CanonMovieFrameSize.name ? 'frameSize' : 'frameRate'
    const id = part === 'frameSize' ? 'videoQuality' : 'frameRate'
    if (!isRecord(current)) throw new CameraRefusedError(id, 'Canon movie record is not readable now')
    const choice = choices.filter(isRecord).find(candidate => candidate[part] === requested && rest(candidate, part) === rest(current, part))
    if (!choice) throw new CameraRefusedError(id, `Canon does not offer ${requested} with the current movie settings`)
    return choice
}

/*
 * Canon's still format names the RAW and the JPEG it records together (`RAW+L`, `cM`): the JPEG's
 * size (L, M, S, M1, M2, S1–S3) and quality (Fine; Normal is the `c` prefix, compression 2) are
 * offered as photoSize and jpegQuality besides the whole format. A view keeps the RAW part and the
 * other view; a RAW-only format has neither.
 */

const jpegSizes = {
    L: 'Large',
    M: 'Medium',
    S: 'Small',
    M1: 'Medium 1',
    M2: 'Medium 2',
    S1: 'Small 1',
    S2: 'Small 2',
    S3: 'Small 3',
} as const
const jpegQualities = { 3: 'Fine', 2: 'Normal' } as const

/**
 * Canon's RAW compression is the still format's RAW part as well: CR3 RAW is lossless-compressed and C-RAW
 * lossy-compressed, Sony's and Nikon's Lossless and Compressed. mRAW and sRAW are RAW sizes and are not named.
 */
const rawCompressions: Readonly<Record<number, 'Lossless' | 'Compressed'>> = { 0x0c: 'Lossless', 0x0b: 'Compressed' }
export const CanonRawCompression = view('CanonRawCompression', 0xd122, 'RAW compression (from the still format)', ['Lossless', 'Compressed'])

export const CanonPhotoSize = view('CanonPhotoSize', 0xd122, 'JPEG size (from the still format)', Object.values(jpegSizes) as [(typeof jpegSizes)[keyof typeof jpegSizes]])
export const CanonJpegQuality = view('CanonJpegQuality', 0xd122, 'JPEG quality (from the still format)', ['Fine', 'Normal'])

type StillFormat = { packed: number; label: string; entries: { type: 'jpeg' | 'raw'; compression: number; code: number; label: string }[] }
const isStillFormat = (value: unknown): value is StillFormat =>
    typeof value === 'object' && value !== null && 'packed' in value && 'entries' in value && Array.isArray(value.entries)

function stillParts(format: StillFormat): { photoSize: string; jpegQuality: string; raw: string } | undefined {
    const jpeg = format.entries.filter(entry => entry.type === 'jpeg')
    if (jpeg.length !== 1) return undefined
    const size = jpegSizes[jpeg[0]!.label.replace(/^c/, '') as keyof typeof jpegSizes]
    const quality = jpegQualities[jpeg[0]!.compression as keyof typeof jpegQualities]
    if (!size || !quality) return undefined
    const raw = format.entries.filter(entry => entry.type === 'raw').map(entry => entry.code).join()
    return { photoSize: size, jpegQuality: quality, raw }
}

/** The RAW compression of a format with one RAW part Slate names, and its JPEG part, exactly, to keep. */
function rawParts(format: StillFormat): { rawCompression: string; jpeg: string } | undefined {
    const raws = format.entries.filter(entry => entry.type === 'raw')
    const rawCompression = raws.length === 1 ? rawCompressions[raws[0]!.code] : undefined
    if (!rawCompression) return undefined
    return { rawCompression, jpeg: format.entries.filter(entry => entry.type === 'jpeg').map(entry => entry.code).join() }
}

const STILL_SOURCES = ['CanonImageFormatSd', 'CanonImageFormat']
const stillViews = [
    [CanonPhotoSize.name, 'photoSize', 'jpegQuality'],
    [CanonJpegQuality.name, 'jpegQuality', 'photoSize'],
] as const

/** The photo size and JPEG quality views of the camera's still format, from its raw (codec-decoded) state. */
export function canonStillFormatViewStates(raw: readonly { name: string; code: number; value: unknown; allowedValues?: unknown[]; access: string }[]): PropertyState[] {
    const source = STILL_SOURCES.map(name => raw.find(state => state.name === name)).find(state => state && isStillFormat(state.value))
    if (!source || !isStillFormat(source.value)) return []
    const choices = (source.allowedValues ?? []).filter(isStillFormat)
    const rawNow = rawParts(source.value)
    const rawState: PropertyState[] = []
    if (rawNow) {
        const allowedValues = [...new Set(choices.flatMap(choice => {
            const parts = rawParts(choice)
            return parts && parts.jpeg === rawNow.jpeg ? [parts.rawCompression] : []
        }))]
        rawState.push({ code: source.code, name: CanonRawCompression.name, value: rawNow.rawCompression, allowedValues, writable: source.access === 'GetSet' && allowedValues.length > 0 })
    }
    const current = stillParts(source.value)
    if (!current) return rawState
    return [...rawState, ...stillViews.map(([name, part, other]) => {
        const allowedValues = [
            ...new Set(
                choices.flatMap(choice => {
                    const parts = stillParts(choice)
                    return parts && parts.raw === current.raw && parts[other] === current[other] ? [parts[part]] : []
                })
            ),
        ]
        return { code: source.code, name, value: current[part], allowedValues, writable: source.access === 'GetSet' && allowedValues.length > 0 }
    })]
}

export const isCanonStillFormatView = (name: string) =>
    name === CanonPhotoSize.name || name === CanonJpegQuality.name || name === CanonRawCompression.name

/** The packed still format a view write sends: the requested part, with the RAW part and the other view kept. */
export function canonStillFormatChoice(view: string, requested: string, current: unknown, choices: readonly unknown[]): number {
    if (view === CanonRawCompression.name) {
        const now = isStillFormat(current) ? rawParts(current) : undefined
        if (!now) throw new CameraRefusedError('rawCompression', 'Canon still format has no RAW or C-RAW to change now')
        const choice = choices.filter(isStillFormat).find(candidate => {
            const parts = rawParts(candidate)
            return parts && parts.rawCompression === requested && parts.jpeg === now.jpeg
        })
        if (!choice) throw new CameraRefusedError('rawCompression', `Canon does not offer ${requested} RAW with the current still format`)
        return choice.packed
    }
    const [, part, other] = stillViews.find(([name]) => name === view)!
    const id = part === 'photoSize' ? 'photoSize' : 'jpegQuality'
    const now = isStillFormat(current) ? stillParts(current) : undefined
    if (!now) throw new CameraRefusedError(id, 'Canon still format has no JPEG to change now')
    const choice = choices.filter(isStillFormat).find(candidate => {
        const parts = stillParts(candidate)
        return parts && parts[part] === requested && parts[other] === now[other] && parts.raw === now.raw
    })
    if (!choice) throw new CameraRefusedError(id, `Canon does not offer ${requested} with the current still format`)
    return choice.packed
}

/*
 * Canon's auto exposure bracketing (AEB, 0xD1D9) is a step beside the drive mode (0xD106). driveMode
 * offers the two together in Sony's spellings: `Single bracket 1.0 EV` brackets one frame per release,
 * `Continuous bracket 1.0 EV` a burst. AEB counts eighths of a stop (libgphoto2 canon_eos_aeb). An
 * R6 Mark III at Single and AEB 8 took frames at 0, -1, +1 and 0 EV (Canon AEBBracketValue, darkgrade02,
 * 2026-12-03). The number of frames is a menu setting the camera does not report, so a Canon bracket
 * name has no frame count. A drive mode Slate does not pair with a bracket (a self-timer) is shown as
 * unrecognized while AEB is on.
 */

const aebSteps = {
    3: '0.3', 4: '0.5', 5: '0.7', 8: '1.0', 11: '1.3', 12: '1.5', 13: '1.7', 16: '2.0', 19: '2.3', 20: '2.5', 21: '2.7', 24: '3.0',
} as const satisfies Readonly<Record<number, string>>
type AebStep = (typeof aebSteps)[keyof typeof aebSteps]
const aebStep = (value: number): AebStep | undefined => (aebSteps as Readonly<Record<number, AebStep>>)[value]
type DriveName = (typeof canonDriveModes)[number]['name']
type BracketName = `${'Single' | 'Continuous'} bracket ${AebStep} EV`
const driveNames = canonDriveModes.map(mode => mode.name) as DriveName[]
const singleDrives: readonly DriveName[] = ['Single', 'Single soft', 'Single silent']
const continuousDrives: readonly DriveName[] = [
    'Continuous high', 'Continuous', 'Continuous low', 'Continuous high+', 'Continuous soft', 'Continuous silent high', 'Continuous soft low',
]
const bracketName = (kind: 'Single' | 'Continuous', step: AebStep): BracketName => `${kind} bracket ${step} EV`
const bracketNames = (kind: 'Single' | 'Continuous') => (Object.values(aebSteps) as AebStep[]).map(step => bracketName(kind, step))

export const CanonDriveBracket = view('CanonDriveBracket', 0xd106, 'Drive mode with auto exposure bracketing (from the drive mode and AEB)', [
    ...driveNames, ...bracketNames('Single'), ...bracketNames('Continuous'),
])

const DRIVE_MODE_PROPERTY = 'CanonDriveMode'
const AUTO_EXPOSURE_BRACKETING_PROPERTY = 'CanonAeb'
const bracketKind = (drive: string) =>
    (singleDrives as readonly string[]).includes(drive) ? 'Single' : (continuousDrives as readonly string[]).includes(drive) ? 'Continuous' : undefined

/** The drive mode and AEB as one driveMode state, or nothing when the camera reports no AEB. */
export function canonDriveViewStates(states: readonly PropertyState[]): PropertyState[] {
    const drive = states.find(state => state.name === DRIVE_MODE_PROPERTY)
    const aeb = states.find(state => state.name === AUTO_EXPOSURE_BRACKETING_PROPERTY)
    if (!drive || !aeb || typeof drive.value !== 'string' || drive.unrecognized?.value !== undefined || typeof aeb.value !== 'number') return []
    const drives = (drive.allowedValues ?? []).map(String)
    const steps = (aeb.allowedValues ?? []).map(Number).filter(value => aebStep(value) !== undefined)
    // Bracket choices need a writable AEB; the drive modes themselves never depend on it.
    const kinds = aeb.writable ? (['Single', 'Continuous'] as const).filter(kind => drives.some(name => bracketKind(name) === kind)) : []
    const allowedValues = [...drives, ...kinds.flatMap(kind => steps.map(step => bracketName(kind, aebStep(step)!)))]
    const state = { code: drive.code, name: CanonDriveBracket.name, allowedValues, writable: drive.writable }
    if (aeb.value === 0) return [{ ...state, value: drive.value }]
    const kind = bracketKind(drive.value)
    const step = aebStep(aeb.value)
    if (!kind || !step) return [{ ...state, value: drive.value, writable: false, unrecognized: { value: `${drive.value}, AEB ${aeb.value}` } }]
    return [{ ...state, value: bracketName(kind, step) }]
}

/** The drive mode and AEB step a driveMode write sends: a bracket keeps a matching current drive mode. */
export function canonDriveChoice(
    requested: string,
    drive: { value: unknown; allowedValues?: readonly unknown[] },
    aeb: { allowedValues?: readonly unknown[] }
): { drive: DriveName; aeb: number } {
    const current = String(drive.value)
    const drives = (drive.allowedValues ?? []).map(String)
    const match = /^(Single|Continuous) bracket (\d\.\d) EV$/.exec(requested)
    if (!match) {
        if (!drives.includes(requested)) throw new CameraRefusedError('driveMode', `Canon does not offer ${requested} now`)
        return { drive: requested as DriveName, aeb: 0 }
    }
    const kind = match[1] as 'Single' | 'Continuous'
    const step = (aeb.allowedValues ?? []).map(Number).find(value => aebStep(value) === match[2])
    const family = kind === 'Single' ? singleDrives : continuousDrives
    const chosen = bracketKind(current) === kind ? current : family.find(name => drives.includes(name))
    if (step === undefined || !chosen) throw new CameraRefusedError('driveMode', `Canon does not offer ${requested} now`)
    return { drive: chosen as DriveName, aeb: step }
}

export const isCanonDriveView = (name: string) => name === CanonDriveBracket.name

/** Whether a value is one of Canon's drive mode names (what CanonDriveMode reads and writes). */
export const isCanonDriveMode = (value: unknown): value is DriveName => (driveNames as readonly unknown[]).includes(value)

/*
 * The computer's live-view picture size is part of the live-view output (0xD1B0, see CanonLiveViewMode), which
 * also switches the computer's live view on and off. liveViewQuality reads it back while that live view runs: High
 * (960x640 on an R6 Mark III) or Low (480x320). With it off the camera reports no size, so there is no setting; the
 * driver turns live view on at the size last chosen.
 */
export const CanonLiveViewQuality = view('CanonLiveViewQuality', 0xd1b0, 'Live-view picture size (from the live-view output)', ['Low', 'High'])

const liveViewSizes: Readonly<Record<string, 'High' | 'Low'>> = {
    HOST: 'High', CAMERA_AND_HOST: 'High', HOST_MEDIUM: 'Low', CAMERA_AND_HOST_MEDIUM: 'Low', HOST_SMALL: 'Low', CAMERA_AND_HOST_SMALL: 'Low',
}

/** The live-view quality the camera's output reports, while the computer's live view is on. */
export function canonLiveViewQualityState(states: readonly PropertyState[]): PropertyState[] {
    const output = states.find(state => state.name === 'CanonLiveViewMode')
    const quality = output && liveViewSizes[String(output.value)]
    // The camera advertises no choices for its output; both sizes were written and read back on an R6 Mark III.
    return quality ? [{ code: output.code, name: CanonLiveViewQuality.name, value: quality, allowedValues: ['Low', 'High'], writable: true }] : []
}

export const isCanonLiveViewQualityView = (name: string) => name === CanonLiveViewQuality.name

