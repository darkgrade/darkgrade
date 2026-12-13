import type { CameraControlId, CameraControlState } from '@camera/controls'
import { CameraConfirmationError } from '@camera/confirmation'
import { CameraUnsupportedError } from '@camera/errors'
import { parseExposureTime } from '@camera/exposure-time'
import { formatExposureCompensation } from '@camera/settings/values'

type Observed = Pick<CameraControlState, 'value' | 'allowedValues' | 'range' | 'enabled' | 'writable'>
type Controls = Partial<Record<CameraControlId, Observed>>
const manualKelvin = 'Color Temperature'
const inKelvinMode = (s?:string) => /^Color Temperature(?: [234])?$/.test(s ?? '')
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

function validateDelta(delta: number) {
    if (!Number.isFinite(delta) || delta === 0) throw new RangeError('Request a finite, nonzero relative change.')
}

/** Plan one relative move from fresh capabilities. No I/O; write the returned choice through setControl
 * and retain its confirmed readback for undo. Absolute setters still accept only exact values.
 */
export function planRelativeAdjustment(controls: Controls, request: Adjustment): {
    id: Axis; from: string; value: string
} {
    const kelvin = 'kelvin' in request, delta = kelvin ? request.kelvin : request.stops
    validateDelta(delta)
    if (kelvin && !inKelvinMode(controls.whiteBalance?.value))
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
            const last = Math.floor((maximum - minimum) / step)
            const nearest = Math.min(last, Math.max(0, Math.round((target - minimum) / step)))
            // Rounding can land on the current value. Consider its directional neighbor
            // before abandoning this axis; an explicit allowedValues list does the same.
            choices = [nearest, nearest + Math.sign(delta)].filter(t => t >= 0 && t <= last)
                .map(t => minimum + t * step)
                .map(value => id === 'exposureCompensation' ? formatExposureCompensation(value) : String(value))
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

interface AdjustmentCamera {
    /** Always read current capabilities from the same camera. */
    controls(): Promise<Controls>
    /** Return the confirmed setControl observation, not the request. */
    set(id: CameraControlId, value: string): Promise<Pick<CameraControlState, 'value'>>
}

type Change = { id: CameraControlId; from: string; to: string }

async function write(camera: AdjustmentCamera, id: CameraControlId, value: string) {
    const observed = (await camera.set(id, value)).value
    if (observed !== value) throw new CameraConfirmationError(id, value, observed ?? null)
}

/** Apply a relative move. Only explicit workflows may enter manual Kelvin; setters never do. */
export async function applyRelativeAdjustment(camera: AdjustmentCamera, request: Adjustment, options: { allowModeChange?: boolean } = {}): Promise<Change[]> {
    let controls = await camera.controls()
    const balance = controls.whiteBalance, initialMode = balance?.value
    const changes: Change[] = []
    let switched = false
    try {
        if ('kelvin' in request) {
            validateDelta(request.kelvin)
            if (!inKelvinMode(initialMode)) {
                if (!options.allowModeChange || !balance?.enabled || !balance.writable || !initialMode ||
                    !balance.allowedValues?.includes(manualKelvin) || !balance.allowedValues.includes(initialMode))
                    throw new CameraUnsupportedError('colorTemperature', 'A writable, restorable manual Kelvin white balance is required.')
                switched = true
                await write(camera, 'whiteBalance', manualKelvin)
                controls = await camera.controls()
                if (controls.whiteBalance?.value !== manualKelvin) {
                    switched = false // Do not restore over a mode we no longer own.
                    throw new CameraConfirmationError('whiteBalance', manualKelvin, controls.whiteBalance?.value ?? null)
                }
            }
            // Even an already-manual balance is a precondition for undoing the Kelvin write.
            changes.push({ id: 'whiteBalance', from: initialMode!, to: switched ? manualKelvin : initialMode! })
        }
        const { id, from, value } = planRelativeAdjustment(controls, request)
        await write(camera, id, value)
        return [...changes, { id, from, to: value }]
    } catch (error) {
        if (switched && initialMode) {
            try {
                const current = (await camera.controls()).whiteBalance?.value
                if (current === manualKelvin) await write(camera, 'whiteBalance', initialMode)
                else if (current !== initialMode) throw new Error('White balance changed or is unknown; left untouched.')
            } catch (rollback) {
                throw new Error(`${error}; could not restore white balance: ${rollback}`, { cause: error })
            }
        }
        throw error
    }
}

/** Check every affected setting before each reverse write, including values already restored. */
export async function undoRelativeAdjustment(camera: AdjustmentCamera, changes: readonly Change[]) {
    const expected = changes.map(change => ({ ...change }))
    const restored: { setting: CameraControlId; to: string }[] = []
    for (const change of [...expected].reverse()) {
        if (change.from === change.to) continue
        const controls = await camera.controls()
        if (expected.some(({ id, to }) => controls[id]?.value !== to))
            throw new Error('A setting changed since the adjustment; leaving it untouched.')
        await write(camera, change.id, change.from)
        change.to = change.from
        restored.push({ setting: change.id, to: change.from })
    }
    return restored
}
