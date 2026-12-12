import type { CameraControlId, CameraControlState } from '@camera/controls'
import { CameraUnsupportedError } from '@camera/errors'
import { parseExposureTime } from '@camera/exposure-time'
import { formatExposureCompensation } from '@camera/settings/values'

type Observed = Pick<CameraControlState, 'value' | 'allowedValues' | 'range' | 'enabled' | 'writable'>
type Adjustment = { stops: number } | { kelvin: number }
const exposureOrder = ['exposureCompensation', 'iso', 'aperture', 'shutterSpeed'] as const
type Axis = (typeof exposureOrder)[number] | 'colorTemperature'

/** Comparable units for one axis only. Never switch ISO mode or convert shutter angles to seconds. */
function position(id: Axis, value: string, current: string): number {
    if (!value.trim()) return NaN
    if (id === 'iso') return Math.log2(Number(/^ISO (\d+)$/.exec(value)?.[1]))
    if (id === 'aperture') return -2 * Math.log2(Number(/^f\/(\d+(?:\.\d+)?)$/.exec(value)?.[1]))
    if (id !== 'shutterSpeed') return Number(value)
    try {
        const parsed = parseExposureTime(value), active = parseExposureTime(current)
        if (parsed.kind !== active.kind) return NaN
        if (parsed.kind === 'duration') return Math.log2(parsed.seconds)
        if (parsed.kind === 'angle') return Math.log2(parsed.degrees)
    } catch { /* Non-duration special or unrecognized label is not a candidate. */ }
    return NaN
}

/** Plan one relative move from fresh capabilities. No I/O; write the returned choice through setControl
 * and retain its confirmed readback for undo. Absolute setters still accept only exact values.
 */
export function planRelativeAdjustment(controls: Partial<Record<CameraControlId, Observed>>, request: Adjustment): {
    id: Axis; from: string; value: string
} {
    const kelvin = 'kelvin' in request, delta = kelvin ? request.kelvin : request.stops
    if (!Number.isFinite(delta) || delta === 0) throw new RangeError('Request a finite, nonzero relative change.')
    if (kelvin && controls.whiteBalance?.value !== 'Color Temperature')
        throw new CameraUnsupportedError('colorTemperature', 'Choose a manual Kelvin white balance before adjusting temperature.')
    const axes: readonly Axis[] = kelvin ? ['colorTemperature'] : exposureOrder
    for (const id of axes) {
        const control = controls[id]
        if (!control?.writable || !control.enabled || !control.value) continue
        const from = control.value, start = position(id, from, from), target = start + delta
        if (!Number.isFinite(target)) continue
        let choices = control.allowedValues ?? []
        if (!choices.length && control.range && (id === 'colorTemperature' || id === 'exposureCompensation')) {
            const { minimum, maximum, step } = control.range
            if (!(step > 0 && minimum <= maximum)) continue
            const ticks = Math.min(Math.floor((maximum - minimum) / step), Math.max(0, Math.round((target - minimum) / step)))
            const value = minimum + ticks * step
            choices = [id === 'exposureCompensation' ? formatExposureCompensation(value) : String(value)]
        }
        let best: string | undefined, distance = Infinity
        for (const value of choices) {
            const pos = position(id, value, from), error = Math.abs(pos - target)
            if ((pos - start) * delta > 0 && error < distance) { best = value; distance = error }
        }
        if (best !== undefined) return { id, from, value: best }
    }
    throw new CameraUnsupportedError(kelvin ? 'colorTemperature' : 'exposureCompensation',
        'No writable setting can move in that direction in the current camera mode.')
}
