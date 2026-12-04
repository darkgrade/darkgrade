import type { CameraCapabilities, CameraControlState, OperationAvailability } from '@darkgrade/slate'
import { CameraService } from '@main/camera-service'
import { rangeChoices, RANGE_CHOICES_MAX } from '@main/camera-service/shared'
import { exposureDialChoices, isoToNumber } from '@shared/exposure-stops'
import {
    CONTROLS_OUTSIDE_ROWS,
    controlChoices,
    controlUnavailable,
    EXPOSURE_DIALS,
    INSPECTOR_ROWS,
    inspectorRows,
    isOnOffControl,
    type InspectorGroup,
} from '@shared/inspector-rows'
import { CAMERA_CONTROL_NAMES, type CameraControlName, type CameraControls } from '@shared/ipc'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp', getPathForFile: () => '/tmp' } }))
vi.mock('@main/usb-experiments', () => ({ stopSwiftLiveView: () => {}, onUsbTransportChanged: () => {} }))
vi.mock('usb', async () => {
    const { EventEmitter } = await import('node:events')
    return { usb: new EventEmitter() }
})

const GROUPS = Object.keys(INSPECTOR_ROWS) as InspectorGroup[]

function control(id: CameraControlName, overrides: Partial<CameraControlState> = {}): CameraControlState {
    return {
        id,
        label: id,
        aliases: [],
        source: { name: id, code: 0, protocol: 'ptp' },
        value: 'One',
        allowedValues: ['One', 'Two'],
        writable: true,
        enabled: true,
        ...overrides,
    }
}

/** A stand-in camera that reports these settings and operations through Slate's getCapabilities. */
async function connected(
    controls: Partial<Record<CameraControlName, CameraControlState>>,
    operations?: Partial<Record<string, OperationAvailability>>
) {
    const capabilities: CameraCapabilities = {
        observedAt: Date.now(),
        advertisedOperations: [],
        controls,
        ...(operations && { operations }),
    }
    const service = new CameraService()
    Object.assign(service, { camera: { getCapabilities: async () => capabilities }, connected: true })
    await service.refreshSettings()
    return service
}

/** Every setting the sidebar shows for these controls: the dials, each group's rows and the two with controls of their own. */
function shown(controls: CameraControls | null): CameraControlName[] {
    const reported = (names: readonly CameraControlName[]) => names.filter(name => controls?.[name])
    return [
        ...reported(EXPOSURE_DIALS),
        ...GROUPS.flatMap(group => inspectorRows(group, controls).map(row => row.name)),
        ...reported(CONTROLS_OUTSIDE_ROWS),
    ]
}

/**
 * The settings each brand's driver maps today, read from Slate's `vendors/<brand>/control-properties.ts`
 * (Nikon: its photo and movie inventories together). A body reports a subset, by model and mode.
 */
const SHARED = [
    ...['shutterSpeed', 'iso', 'aperture', 'exposureMode', 'exposureCompensation', 'meteringMode', 'photoVideoMode'],
    ...['whiteBalance', 'colorTemperature', 'pictureStyle', 'focusMode', 'focusArea', 'subjectDetection'],
    ...['detectionSubject', 'photoFormat', 'photoSize', 'aspectRatio', 'jpegQuality', 'rawCompression'],
    ...['imageStabilization', 'shutterType', 'videoFormat', 'videoQuality', 'frameRate', 'audioRecording'],
    ...['audioLevel', 'digitalZoom', 'liveViewQuality', 'driveMode'],
] as CameraControlName[]
const BRANDS: Record<string, CameraControlName[]> = {
    Sony: [...SHARED, 'pictureProfile', 'eyeSelection', 'continuousAutofocus', 'flashMode'],
    Canon: [...SHARED, 'eyeSelection', 'continuousAutofocus'],
    Nikon: [...SHARED, 'pictureProfile', 'flashMode'],
}

describe('the sidebar lists what the camera reports, on every brand', () => {
    it('has one place for every setting Slate names', () => {
        const placed = [...EXPOSURE_DIALS, ...GROUPS.flatMap(group => INSPECTOR_ROWS[group].map(row => row.name)), ...CONTROLS_OUTSIDE_ROWS]
        expect([...placed].sort()).toEqual([...CAMERA_CONTROL_NAMES].sort())
    })

    it.each(Object.entries(BRANDS))('shows every setting a %s reports and none it does not', async (_brand, names) => {
        const service = await connected(Object.fromEntries(names.map(name => [name, control(name)])))
        const controls = service.getState().controls
        expect(shown(controls).sort()).toEqual([...names].sort())
        const missing = CAMERA_CONTROL_NAMES.filter(name => !names.includes(name))
        for (const name of missing) expect(controls?.[name]).toBeNull()
    })

    it('shows nothing for a setting the camera stops reporting', async () => {
        const service = await connected({ flashMode: control('flashMode') })
        expect(inspectorRows('photo', service.getState().controls).map(row => row.label)).toEqual(['Flash'])
        expect(inspectorRows('video', service.getState().controls)).toEqual([])
        expect(inspectorRows('colour', null)).toEqual([])
    })

    it('hides the subject and eye choices only while detection reads Off', async () => {
        const detection = (value: string) => ({
            subjectDetection: control('subjectDetection', { value, allowedValues: ['Off', 'On'] }),
            detectionSubject: control('detectionSubject'),
            eyeSelection: control('eyeSelection'),
        })
        const labels = async (controls: Parameters<typeof connected>[0]) =>
            inspectorRows('focus', (await connected(controls)).getState().controls).map(row => row.label)
        expect(await labels(detection('On'))).toEqual(['Eye tracking', 'Subject', 'Eye'])
        expect(await labels(detection('Off'))).toEqual(['Eye tracking'])
        // A body with an eye setting and no detection switch still shows it.
        expect(await labels({ eyeSelection: control('eyeSelection') })).toEqual(['Eye'])
    })

    it('draws a switch only for a plain On / Off choice', () => {
        expect(isOnOffControl({ value: 'On', options: ['Off', 'On'], enabled: true })).toBe(true)
        expect(isOnOffControl({ value: 'Off', options: [], enabled: false })).toBe(true)
        expect(isOnOffControl({ value: 'On', options: ['Off', 'On', 'Active'], enabled: true })).toBe(false)
        expect(isOnOffControl({ value: 'Unrecognized (7)', options: ['Off', 'On'], enabled: false })).toBe(false)
    })
})

describe('menus list the values the camera advertises, and no others', () => {
    it('lists exactly the allowed values, and the current value alone when there are none', async () => {
        const service = await connected({
            iso: control('iso', { value: 'ISO 400', allowedValues: ['ISO 100', 'ISO 400', 'ISO 1600'] }),
            // A range with no list: Slate has no spelling for an aperture the camera did not name.
            aperture: control('aperture', { value: 'f/4', allowedValues: undefined, range: { minimum: 2.8, maximum: 22, step: 0.1 } }),
            shutterSpeed: control('shutterSpeed', { value: '1/250', allowedValues: undefined }),
            meteringMode: control('meteringMode', { value: 'Spot', allowedValues: [] }),
        })
        const controls = service.getState().controls!
        expect(controls.iso?.options).toEqual(['ISO 100', 'ISO 400', 'ISO 1600'])
        expect(controls.aperture?.options).toEqual([])
        expect(controls.shutterSpeed?.options).toEqual([])
        expect(controlChoices(controls.meteringMode!)).toEqual(['Spot'])
        expect(controlUnavailable(controls.meteringMode!)).toBe(true)
        expect(controlUnavailable(controls.iso!)).toBe(false)
    })

    it('turns an exposure dial through the advertised values only, and not at all without them', async () => {
        const service = await connected({
            iso: control('iso', { value: 'ISO 400', allowedValues: ['ISO 1600', 'ISO 100', 'ISO 400'] }),
            aperture: control('aperture', { value: 'f/4', allowedValues: undefined, range: { minimum: 2.8, maximum: 22, step: 0.1 } }),
        })
        const { controls, settings } = service.getState()
        expect(exposureDialChoices(controls?.iso, settings.iso, isoToNumber)).toEqual({
            values: ['ISO 100', 'ISO 400', 'ISO 1600'],
            selected: 'ISO 400',
            adjustable: true,
        })
        expect(exposureDialChoices(controls?.aperture, settings.aperture, isoToNumber)).toEqual({ values: [], selected: null, adjustable: false })
        expect(exposureDialChoices(null, null, isoToNumber).adjustable).toBe(false)
        // A value the list does not hold is shown, never moved to a neighbour.
        expect(exposureDialChoices(controls?.iso, 'ISO 320', isoToNumber).selected).toBeNull()
        expect(exposureDialChoices({ ...controls!.iso!, enabled: false }, 'ISO 400', isoToNumber).adjustable).toBe(false)
    })

    it('builds a numeric menu from the camera’s own range and step', async () => {
        const service = await connected({
            colorTemperature: control('colorTemperature', { value: '5600', allowedValues: undefined, range: { minimum: 3000, maximum: 7000, step: 500 } }),
            audioLevel: control('audioLevel', { value: '12', allowedValues: undefined, range: { minimum: 0, maximum: 63, step: 1 } }),
        })
        const controls = service.getState().controls!
        // 5600 K is the current value, so it is listed though it sits between two steps.
        expect(controls.colorTemperature?.options).toEqual(['3000', '3500', '4000', '4500', '5000', '5500', '5600', '6000', '6500', '7000'])
        expect(controls.audioLevel?.options).toHaveLength(64)
        expect(controls.audioLevel?.options.at(0)).toBe('0')
        expect(controls.audioLevel?.options.at(-1)).toBe('63')
    })

    it('never lists a value outside a range, off its steps, or from a range with no step', () => {
        const wide = rangeChoices({ minimum: 1950, maximum: 15000, step: 50 }, undefined, 100).map(Number)
        expect(wide[0]).toBe(1950)
        expect(wide[1]).toBe(2000)
        expect(wide.at(-1)).toBe(15000)
        expect(wide.every(value => value >= 1950 && value <= 15000 && (value - 1950) % 50 === 0)).toBe(true)
        expect(wide.length).toBeLessThanOrEqual(RANGE_CHOICES_MAX)
        expect(rangeChoices({ minimum: 2500, maximum: 9900, step: 100 }, '12000', 100)).not.toContain('12000')
        expect(rangeChoices({ minimum: 2500, maximum: 9900, step: 0 }, '5600')).toEqual([])
        expect(rangeChoices({ minimum: 0, maximum: 100000, step: 1 }, undefined).length).toBeLessThanOrEqual(RANGE_CHOICES_MAX)
    })
})

describe('actions follow what the camera says it can do now', () => {
    it('switches an action off with the camera’s reason', async () => {
        const service = await connected({}, {
            startZoom: { supported: false, reason: 'The lens has no power zoom' },
            nudgeFocus: { supported: false, reason: 'Set the focus mode to MF or DMF first' },
            takePhoto: { supported: false, reason: 'The camera is in movie mode' },
            autofocus: { supported: true },
            setFocusPoint: { supported: true },
        })
        const state = service.getState()
        expect(state.lens?.zoom).toEqual({ supported: false, reason: 'The lens has no power zoom' })
        expect(state.actions?.nudgeFocus).toEqual({ supported: false, reason: 'Set the focus mode to MF or DMF first' })
        expect(state.actions?.takePhoto).toEqual({ supported: false, reason: 'The camera is in movie mode' })
        expect(state.actions?.autofocus).toEqual({ supported: true, reason: null })
        expect(state.clickToFocus).toBe(true)
    })

    it('gives a reason in words where Slate has only its placeholder or none', async () => {
        const service = await connected({}, {
            startZoom: { supported: false, reason: 'startZoom is not supported by this camera' },
            startRecording: { supported: false, reason: 'startRecording is not supported by this camera' },
            autofocus: { supported: false },
        })
        const state = service.getState()
        expect(state.lens?.zoom.reason).toBe('Zoom isn’t available on this camera')
        expect(state.actions?.startRecording.reason).toBe('Video recording isn’t available on this camera')
        expect(state.actions?.autofocus.reason).toBe('Autofocus isn’t available on this camera')
    })

    it('keeps the shutter, autofocus and record on, and optional hardware off, when the camera reports nothing', async () => {
        const state = (await connected({})).getState()
        for (const name of ['autofocus', 'takePhoto', 'startRecording'] as const)
            expect(state.actions?.[name]).toEqual({ supported: true, reason: null })
        for (const name of ['setFocusPoint', 'resetFocusPoint', 'nudgeFocus', 'zoomTo'] as const)
            expect(state.actions?.[name].supported).toBe(false)
        expect(state.lens?.zoom).toEqual({ supported: false, reason: 'Zoom isn’t available on this camera' })
        expect(state.clickToFocus).toBe(false)
    })

    it('reports a manual-focus step and passes on a refusal', async () => {
        const service = await connected({})
        const nudgeFocus = vi.fn(async () => ({ atLimit: true }))
        Object.assign(service.camera!, { nudgeFocus })
        await expect(service.nudgeFocus('near', 'small')).resolves.toEqual({ atLimit: true })
        expect(nudgeFocus).toHaveBeenCalledWith('near', 'small')
        const log = vi.spyOn(service, 'log')
        nudgeFocus.mockRejectedValueOnce(new Error('Set the focus mode to MF or DMF first'))
        await expect(service.nudgeFocus('far', 'large')).rejects.toThrow('MF or DMF')
        expect(log).toHaveBeenCalledWith('system', expect.stringContaining('MF or DMF'), 'error')
    })
})
