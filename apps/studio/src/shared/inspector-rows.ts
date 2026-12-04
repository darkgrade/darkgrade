/**
 * Where each of Slate's settings sits in the sidebar. Every setting Slate names has one place here, on
 * every brand: a row appears when the connected camera reports the setting and is absent when it does not.
 */
import type { CameraControl, CameraControlName, CameraControls } from '@shared/ipc'

export type InspectorGroup = 'exposure' | 'colour' | 'focus' | 'lens' | 'photo' | 'video'

export interface InspectorRow {
    name: CameraControlName
    /** Short, since the section's title already says what it belongs to ("Mode" under Focus). */
    label: string
    /** Drawn as a switch while the camera's choices are On and Off; as a menu otherwise. */
    toggle?: boolean
    /** Hidden while this other setting reads Off (the subject to detect, while detection is off). */
    hiddenWhileOff?: CameraControlName
}

export const INSPECTOR_ROWS: Record<InspectorGroup, readonly InspectorRow[]> = {
    exposure: [
        { name: 'exposureMode', label: 'Mode' },
        { name: 'exposureCompensation', label: 'Exposure comp.' },
        { name: 'meteringMode', label: 'Metering' },
    ],
    colour: [
        { name: 'whiteBalance', label: 'White balance' },
        { name: 'colorTemperature', label: 'Temperature' },
        { name: 'pictureStyle', label: 'Look' },
        { name: 'pictureProfile', label: 'Picture profile' },
    ],
    focus: [
        { name: 'focusMode', label: 'Mode' },
        { name: 'focusArea', label: 'Area' },
        { name: 'continuousAutofocus', label: 'Continuous AF', toggle: true },
        { name: 'subjectDetection', label: 'Eye tracking', toggle: true },
        { name: 'detectionSubject', label: 'Subject', hiddenWhileOff: 'subjectDetection' },
        { name: 'eyeSelection', label: 'Eye', hiddenWhileOff: 'subjectDetection' },
    ],
    lens: [
        { name: 'digitalZoom', label: 'Digital zoom' },
        { name: 'imageStabilization', label: 'Stabilisation' },
    ],
    photo: [
        { name: 'photoFormat', label: 'Format' },
        { name: 'photoSize', label: 'Size' },
        { name: 'aspectRatio', label: 'Aspect' },
        { name: 'jpegQuality', label: 'JPEG quality' },
        { name: 'rawCompression', label: 'RAW compression' },
        { name: 'driveMode', label: 'Drive mode' },
        { name: 'shutterType', label: 'Shutter type' },
        { name: 'flashMode', label: 'Flash' },
    ],
    video: [
        { name: 'videoFormat', label: 'Format' },
        { name: 'videoQuality', label: 'Quality' },
        { name: 'frameRate', label: 'Frame rate' },
        { name: 'audioRecording', label: 'Audio' },
        { name: 'audioLevel', label: 'Audio level' },
    ],
}

/** Settings with a control of their own: the Photo / Movie switch in Recording, the preview quality in the toolbar. */
export const CONTROLS_OUTSIDE_ROWS: readonly CameraControlName[] = ['photoVideoMode', 'liveViewQuality']

/** The three exposure dials above the Exposure rows, always listed: they show a dash when the camera reports no value. */
export const EXPOSURE_DIALS: readonly CameraControlName[] = ['shutterSpeed', 'aperture', 'iso']

/** A group's rows for this camera, in order: the settings it reports, less those another setting hides. */
export function inspectorRows(group: InspectorGroup, controls: CameraControls | null): InspectorRow[] {
    if (!controls) return []
    return INSPECTOR_ROWS[group].filter(row => {
        if (!controls[row.name]) return false
        return !row.hiddenWhileOff || controls[row.hiddenWhileOff]?.value !== 'Off'
    })
}

/** Whether a setting is a plain On / Off choice right now, so a switch says all of it. */
export function isOnOffControl(control: CameraControl): boolean {
    const values = control.options.length ? control.options : control.value ? [control.value] : []
    return (
        (control.value === 'On' || control.value === 'Off') &&
        values.length > 0 &&
        values.every(value => value === 'On' || value === 'Off')
    )
}

/** The choices a menu lists: exactly the camera's, or its current value alone when it lists none. */
export function controlChoices(control: CameraControl): string[] {
    if (control.options.length > 0) return control.options
    return control.value ? [control.value] : []
}

/** A menu with nothing else to pick, or one the camera has switched off, shows its value and stays shut. */
export function controlUnavailable(control: CameraControl): boolean {
    return !control.enabled || !controlChoices(control).some(choice => choice !== control.value)
}

/** Slate spells compensation in stops ("+0.7", "0.0"); read it as EV with a real minus sign. */
function formatCompensation(value: string): string {
    return value === '0.0' ? '±0 EV' : `${value.replace(/^-/, '−')} EV`
}

/** How a setting's value reads to a person; the raw value is what's sent. */
export function formatControlValue(name: CameraControlName, value: string): string {
    if (name === 'exposureCompensation') return formatCompensation(value)
    if (name === 'colorTemperature') return /^\d+(\.\d+)?$/.test(value) ? `${value} K` : value
    return value
}
