import { CameraRefusedError } from '@camera/errors'
import { getDatatypeByName } from '@ptp/definitions/datatype-definitions'
import { createEnumCodec, type CodecType } from '@ptp/types/codec'
import type { PropertyDefinition } from '@ptp/types/property'
import type { CanonSubjectToDetect } from '@vendors/canon/definitions/canon-property-definitions'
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

function view<const Name extends string, const Labels extends readonly string[]>(name: Name, description: string, labels: Labels) {
    return {
        name,
        code: 0xd229,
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

export const CanonSubjectDetection = view('CanonSubjectDetection', 'Subject detection on or off (from subject to detect)', ['Off', 'On'])
export const CanonDetectionSubject = view('CanonDetectionSubject', 'Subject to detect, when detection is on', subjects)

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

export const CanonMovieFrameSize = view('CanonMovieFrameSize', 'Movie frame size (from the movie record)', canonMovieRecordFrameSizes)
export const CanonMovieFrameRate = view('CanonMovieFrameRate', 'Movie frame rate (from the movie record)', canonMovieRecordFrameRates)

const RECORD = 'CanonMovieRecord'
type Record = CanonMovieRecordValue

const isRecord = (value: unknown): value is Record =>
    typeof value === 'object' && value !== null && 'wireValues' in value && 'key' in value
/** The record's fields other than one view's: what a view's choice must keep. */
const rest = (record: Record, part: 'frameSize' | 'frameRate') =>
    JSON.stringify([record.container, record.compression, part === 'frameSize' ? record.frameRate : record.frameSize, part === 'frameRate' ? record.wireValues[6] : undefined])

function recordViews(record: Record, choices: readonly Record[], writable: boolean, code: number): PropertyState[] {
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

/** The frame size and frame rate views of the camera's movie record, from its raw (codec-decoded) state. */
export function canonMovieRecordViewStates(raw: readonly { name: string; code: number; value: unknown; allowedValues?: unknown[]; access: string }[]): PropertyState[] {
    const source = raw.find(state => state.name === RECORD)
    if (!source || !isRecord(source.value)) return []
    const choices = (source.allowedValues ?? []).filter(isRecord)
    return recordViews(source.value, choices, source.access === 'GetSet' && choices.length > 0, source.code)
}

export const isCanonMovieRecordView = (name: string) => name === CanonMovieFrameSize.name || name === CanonMovieFrameRate.name

/** The advertised movie record a view write sends: the requested part, with the rest of the current record. */
export function canonMovieRecordChoice(view: string, requested: string, current: unknown, choices: readonly unknown[]): Record {
    const part = view === CanonMovieFrameSize.name ? 'frameSize' : 'frameRate'
    const id = part === 'frameSize' ? 'videoQuality' : 'frameRate'
    if (!isRecord(current)) throw new CameraRefusedError(id, 'Canon movie record is not readable now')
    const choice = choices.filter(isRecord).find(candidate => candidate[part] === requested && rest(candidate, part) === rest(current, part))
    if (!choice) throw new CameraRefusedError(id, `Canon does not offer ${requested} with the current movie settings`)
    return choice
}
