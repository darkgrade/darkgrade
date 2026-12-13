import { cameraControlDefinitions, isNumericControl, type CameraCapabilities, type CameraControlId, type CameraControlState } from '@camera/controls'
import { numberSettingInput } from '@camera/settings/values'
import type { CameraOperationName, FocusDirection, FocusStepSize } from '@camera/driver'

type ObservedControl = Pick<CameraControlState, 'id' | 'value' | 'allowedValues' | 'range' | 'writable' | 'enabled' | 'unrecognized'>

interface InspectorControl {
    kind: 'choice' | 'switch' | 'segments' | 'range'
    control: CameraControlId
    label: string
    subsection?: string
    displayValue?: string
    choices: { value: string | number; label: string }[]
    enabled: boolean
}

interface InspectorCommand {
    operation: CameraOperationName
    args: Record<string, string | number>
}

type InspectorAction = { title: string; label: string; symbol?: string } & (
    | (InspectorCommand & { release?: InspectorCommand })
    | { unavailable: true; reason?: string; operation?: never; args?: never; release?: never }
)

interface InspectorActions {
    kind: 'actions'
    label: string
    accessibilityLabel?: string
    actions: InspectorAction[]
}

export interface InspectorSection {
    id: string
    label: string
    rows: (InspectorControl | InspectorActions | { kind: 'readout'; label: string; detail?: string; actions: InspectorAction[] } | { kind: 'hint'; label: string })[]
}

type Entry = readonly [CameraControlId, string?]
const exposure: Entry[] = [['shutterSpeed', 'Shutter'], ['aperture'], ['isoControlMode'], ['iso'], ['exposureMode', 'Mode'], ['exposureCompensation', 'Exposure comp.'], ['meteringMode'], ['flashMode']]
const colour: Entry[] = [['whiteBalance'], ['colorTemperature', 'Temperature'], ['colorMode'], ['pictureStyle'], ['pictureProfile']]
const focus: Entry[] = [['focusMode', 'Mode'], ['focusArea', 'Area'], ['cameraFocusView'], ['continuousAutofocus'], ['subjectDetection', 'Eye tracking'], ['detectionSubject', 'Subject'], ['eyeSelection', 'Eye']]
const lens: Entry[] = [['digitalZoom'], ['imageStabilization']]
const photo: Entry[] = [['photoFormat', 'Format'], ['photoSize', 'Size'], ['aspectRatio', 'Aspect'], ['jpegQuality'], ['rawCompression'], ['driveMode'], ['silentShooting'], ['shutterType']]
const video: Entry[] = [['videoFormat', 'Format'], ['videoQuality', 'Quality'], ['frameRate'], ['audioRecording', 'Audio'], ['microphoneLevelMode'], ['audioLevel'], ['windFilter'], ['digitalStabilization']]

function display(id: CameraControlId, value: string, observedJpegQuality?: string): string {
    if (id === 'exposureCompensation' && /^(?:0\.0|[+-]\d+\.\d)$/.test(value))
        return `${value === '0.0' ? '±0' : value.replace(/\.0$/, '')} EV`
    if (id === 'colorTemperature' && /^[1-9]\d*$/.test(value)) return `${value} K`
    if (id === 'videoQuality') return value.replace(/^(\d+)x(\d+)$/, '$1 × $2')
    if (id === 'photoFormat' && /^(?:L|M|S)[1-3]?$/.test(value) && (observedJpegQuality === 'Fine' || observedJpegQuality === 'Normal'))
        return `${value} ${observedJpegQuality.toLowerCase()}`
    if (id === 'iso') return value.replace(/^ISO (?=\d)/, '')
    if (id === 'aperture') return value.replace(/^f\//, 'ƒ/')
    if (id === 'photoVideoMode') return value === 'photo' ? 'Photo' : value === 'video' ? 'Movie' : value
    return value
}

/** The switch is a presentation of two specific choices, never an inference from the current value alone. */
function controlRow(state: ObservedControl, label: string = cameraControlDefinitions[state.id].label, observedJpegQuality?: string): InspectorControl {
    const { id, value, allowedValues = [], range } = state
    const numeric = isNumericControl(id)
    const choices = allowedValues.flatMap(raw => {
        const value = numeric ? numberSettingInput(raw) : raw
        // A numeric write must reproduce the exact spelling in the advertised choices.
        return value !== undefined && String(value) === raw ? [{ label: display(id, raw, raw === state.value ? observedJpegQuality : undefined), value }] : []
    })
    const onOff = (id === 'subjectDetection' || id === 'continuousAutofocus' || id === 'silentShooting' || id === 'windFilter' || id === 'digitalStabilization') && !state.unrecognized?.choices?.length &&
        (value === 'On' || value === 'Off') && choices.length === 2 && allowedValues.includes('On') && allowedValues.includes('Off')
    if (onOff && choices[0].value === 'On') choices.reverse()
    const ranged = numeric && !allowedValues.length && range !== undefined && Number.isFinite(range.minimum) && Number.isFinite(range.maximum) &&
        range.minimum < range.maximum && Number.isFinite(range.step) && range.step > 0
    const segments = id === 'photoVideoMode' && allowedValues.length > 0 && allowedValues.every(mode => mode === 'photo' || mode === 'video')
    return {
        kind: onOff ? 'switch' : segments ? 'segments' : ranged ? 'range' : 'choice',
        control: id, label, ...(value === undefined ? {} : { displayValue: display(id, value, observedJpegQuality) }), choices,
        enabled: state.enabled && state.writable && (choices.length > 0 || ranged),
    }
}

function focusSteps(): InspectorActions {
    const steps = (direction: FocusDirection, sizes: FocusStepSize[]) => sizes.map(size => ({
        label: `Focus ${direction === 'near' ? 'nearer' : 'farther'}, ${size} step`,
        title: (direction === 'near' ? '‹' : '›').repeat({ small: 1, medium: 2, large: 3 }[size]),
        operation: 'nudgeFocus' as const, args: { direction, size },
    }))
    return { kind: 'actions', label: 'Manual focus', accessibilityLabel: 'Manual focus steps', actions: [...steps('near', ['large', 'medium', 'small']), ...steps('far', ['small', 'medium', 'large'])] }
}

function zoomActions(operations: CameraCapabilities['operations']): InspectorAction[] {
    const start = operations?.startZoom, stop = operations?.stopZoom
    const blocked = [start, stop].find(report => report?.supported === false)
    if (!blocked && !(start?.supported && stop?.supported)) return []
    return ['out', 'in'].map(direction => {
        const face = { label: `Zoom ${direction} (hold)`, title: direction === 'out' ? '−' : '+', symbol: direction === 'out' ? 'minus.magnifyingglass' : 'plus.magnifyingglass' }
        if (blocked) return { ...face, unavailable: true, ...(blocked.reason && { reason: blocked.reason }) }
        return { ...face, operation: 'startZoom', args: { direction, speed: 'medium' }, release: { operation: 'stopZoom', args: {} } }
    })
}

/** Pure presentation of one capabilities observation. No additional camera reads, inferred support or writes. */
export function inspectorSections(controls: Partial<Record<CameraControlId, ObservedControl>>, operations?: CameraCapabilities['operations'], attachedLens?: CameraCapabilities['lens']): InspectorSection[] {
    const rows = (entries: Entry[], subsection?: string) => entries.flatMap(([id, label]) => {
        const state = controls[id]
        return state?.id === id ? [{ ...controlRow(state, label, controls.jpegQuality?.value), ...(subsection && { subsection }) }] : []
    })
    const focusRows: InspectorSection['rows'] = rows(focus)
    if (operations?.nudgeFocus?.supported) focusRows.push(focusSteps())
    if (operations?.resetFocusPoint?.supported) focusRows.push({ kind: 'actions', label: '', actions: [{ label: 'Reset to centre', title: 'Reset to centre', operation: 'resetFocusPoint', args: {} }] })
    if (operations?.setFocusPoint?.supported) {
        const restore = operations.resetFocusPoint?.supported && focusRows.some(row => 'control' in row && row.control === 'focusArea' && row.enabled && row.choices.length > 1)
        focusRows.push({ kind: 'hint', label: 'Click the picture to focus there.' + (restore ? ' An area with no single point switches to a spot until you choose another Area or reset the focus point.' : '') })
    }
    const lensRows: InspectorSection['rows'] = [], actions = zoomActions(operations)
    const mm = attachedLens?.focalLengthMillimetres
    const focal = typeof mm === 'number' && Number.isFinite(mm) && mm > 0 ? `${mm} mm` : undefined
    const reading = attachedLens?.name || focal
    if (reading) lensRows.push({ kind: 'readout', label: reading, ...(attachedLens?.name && { detail: focal ?? 'Focal length not reported' }), actions })
    else if (actions.length) lensRows.push({ kind: 'actions', label: 'Zoom', actions })
    return [
        { id: 'exposure', label: 'Exposure', rows: rows(exposure) },
        { id: 'colour', label: 'Colour', rows: rows(colour) },
        { id: 'focus', label: 'Focus', rows: focusRows },
        { id: 'lens', label: 'Lens', rows: [...lensRows, ...rows(lens)] },
        { id: 'recording', label: 'Recording', rows: [...rows([['photoVideoMode', 'Photo or video']]), ...rows(photo, 'Photo'), ...rows(video, 'Video')] },
    ].filter(section => section.rows.length > 0)
}

/** Derived anew on each read, including when native preview changes the available controls. */
export function inspectorPresentation({ controls, operations, lens }: Pick<CameraCapabilities, 'controls' | 'operations' | 'lens'>) {
    const quality = controls.liveViewQuality
    const readings = [quality?.value, ...(quality?.allowedValues ?? [])]
    const previewLabels = Object.fromEntries(readings.flatMap(value =>
        value === 'High' || value === 'Low' ? [[value, value === 'High' ? 'HQ' : 'LQ']] : []))
    return {
        ...(Object.keys(previewLabels).length ? { shortcutLabels: { previewQuality: previewLabels } } : {}),
        inspector: inspectorSections(controls, operations, lens),
        shortcuts: controls.liveViewQuality ? { previewQuality: 'liveViewQuality' as const } : {},
    }
}
