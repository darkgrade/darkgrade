import type { CameraControlId } from '@camera/controls'
import { CameraRefusedError, CameraUnsupportedError } from '@camera/errors'
import type { CanonCamera } from '@vendors/canon/canon-camera'
import { canonControlProperties, canonFocusModeStates, softwareDial } from '@vendors/canon/control-properties'
import { CANON_LENS_NAME, canonLens } from '@vendors/canon/lens'
import {
    propertyWithCode,
    scalar,
    writeObservedProperty,
    type ControlObservation,
    type ControlWrite,
} from '@vendors/generic/control-observation'
import { canonPhotoVideoModeState } from '@vendors/photo-video-mode'
import {
    isCanonDriveMode,
    canonLiveViewQualityState,
    isCanonLiveViewQualityView,
    canonDriveChoice,
    canonDriveViewStates,
    isCanonDriveView,
    canonDslrMovieFormatChoice,
    canonMovieRecordChoice,
    canonMovieRecordViewStates,
    canonStillFormatChoice,
    canonStillFormatViewStates,
    isCanonStillFormatView,
    canonSubjectChoice,
    canonSubjectViewStates,
    isCanonMovieRecordView,
    isCanonSubjectView,
} from '@vendors/canon/control-views'

/*
 * Canon's controls(): one EOS event inventory read in bulk; movie and photo formats are written as
 * the camera's own packed choices.
 */

function canonLabel(value: unknown): string | number | bigint | undefined {
    if (scalar(value)) return value
    if (value && typeof value === 'object' && 'label' in value && typeof value.label === 'string') return value.label
}

// EOS Utility editKelvin: addresses four independent values. Never fall back to slot 1.
function kelvinProperty(wb: unknown) {
    const slot = ['Color Temperature','Color Temperature 2','Color Temperature 3','Color Temperature 4'].indexOf(String(wb))
    return canonControlProperties.colorTemperature[slot]
}

export async function observeCanonControls(camera: CanonCamera, _requested?: CameraControlId): Promise<ControlObservation> {
    await camera.refreshEventProperties()
    const composed = { photoVideoMode: canonPhotoVideoModeState(camera) }
    const states = camera
        .listPropertyStates()
        .flatMap(state => {
            const value = canonLabel(state.value) ?? state.unrecognized?.value
            return value === undefined ? [] : [{ ...state, value }]
        })
        .map(state => ({
            code: state.code,
            name: state.name,
            value: state.value,
            allowedValues: state.allowedValues?.map(canonLabel).filter(scalar),
            // Canon event inventories do not carry a dynamic get/set flag.
            writable: state.access === 'GetSet' && Boolean(state.allowedValues?.length),
            ...(state.unrecognized && { unrecognized: state.unrecognized }),
        }))
    const videoMode = camera.listUnknownPropertyStates().some(state => state.name === 'FixedMovie' && state.rawValue === 1)
    const current = (name:string) => states.find(state => state.name === name)?.value
    const kelvin = kelvinProperty(current('CanonWhiteBalance'))
    const filterActive = current('CanonColorMode') === 'Color Filter'
    const micActive = videoMode && current('CanonMovieSoundRecording') === 'On'
    const manual = micActive && current('CanonBuiltInMicMode') === 'Manual'
    const raw = camera.listPropertyStates()
    const dial = camera.releasedSoftwareDial()
    const all = [
        ...(dial === undefined ? [] : [{code: softwareDial.code, name:softwareDial.name, value:dial, allowedValues:[2,3], writable:true}]),
        ...states.filter(({name}) => (videoMode && !filterActive || name !== 'CanonLogGamma') &&
            (filterActive || name !== 'CanonColorFilter') && (micActive || (name !== 'CanonBuiltInMicMode' && name !== 'CanonBuiltInWindFilter')))
            .map(state => state.name === 'CanonMovieRecVolumeIntMic' && manual && typeof state.value === 'number' &&
                Number.isInteger(state.value) && state.value >= 0 && state.value <= 63 && !state.allowedValues?.length
                ? {...state, writable:true, range:{minimum:0, maximum:63, step:1}} : state),
        ...canonSubjectViewStates(camera, states),
        ...canonMovieRecordViewStates(raw),
        ...canonStillFormatViewStates(raw),
        ...canonDriveViewStates(states),
        ...canonLiveViewQualityState(states),
    ]
    // The EOS R movie record is offered for writes in video mode only: in photo mode its choices are not
    // records, and writing one hung two bodies.
    if (!videoMode)
        for (const state of all) if (state.name === 'CanonMovieRecord' || isCanonMovieRecordView(state.name)) state.writable = false
    const lens = canonLens(camera.listUnknownPropertyStates().find(state => state.code === CANON_LENS_NAME)?.valueDataHex, camera.liveFocalLength)
    if (camera.lensOverrideReadOnly(lens?.name))
        for (const state of all) if (state.name === 'CanonLensIsSetting') state.writable = false
    return {
        states: canonFocusModeStates(all, videoMode),
        mappings: { ...canonControlProperties, colorTemperature: kelvin ? [kelvin] : [] },
        inventory: 'canon',
        composed,
        ...(lens ? { lens } : {}),
    }
}

export async function writeCanonControl(driver: CanonCamera, write: ControlWrite): Promise<void> {
    const { id, state, requested } = write
    const property = propertyWithCode(driver, state.source.code)
    if (!property) throw new CameraUnsupportedError(id, 'Camera control property disappeared')
    if (id === 'colorTemperature' && kelvinProperty(driver.listPropertyStates().find(p => p.name === 'CanonWhiteBalance')?.value)?.code !== state.source.code)
        throw new CameraRefusedError(id, 'White balance changed; the selected Kelvin preset is no longer active.')
    if (id === 'exposureMode' && state.source.name === softwareDial.name) {
        return driver.setSoftwareDial(Number(write.vendorChoice?.raw), state.value === 'Manual' ? 3 : 2)
    }
    if (isCanonSubjectView(state.source.name)) {
        const subject = driver.registry.properties.CanonSubjectToDetect
        const advertised = driver.getPropertyAllowedValues(subject)?.map(String) ?? []
        await driver.set(subject, canonSubjectChoice(driver, state.source.name, requested, advertised))
        return
    }
    if (isCanonLiveViewQualityView(state.source.name)) {
        if (requested !== 'High' && requested !== 'Low') throw new CameraRefusedError(id, `Canon live view is High or Low, not ${requested}`)
        await driver.setLiveViewQuality(requested)
        return
    }
    if (isCanonDriveView(state.source.name)) {
        const { CanonDriveMode, CanonAeb } = driver.registry.properties
        const observed = (code: number) => driver.listPropertyStates().find(property => property.code === code)
        const [drive, aeb] = [observed(CanonDriveMode.code), observed(CanonAeb.code)]
        if (!drive || !aeb) throw new CameraUnsupportedError(id, 'Canon drive mode or AEB disappeared')
        const choice = canonDriveChoice(requested, drive, aeb)
        // AEB goes off before the drive mode changes and on after it, so no drive mode brackets unasked.
        const writes = [
            ...(choice.aeb === 0 && aeb.value !== 0 ? [() => driver.set(CanonAeb, 0)] : []),
            ...(drive.value !== choice.drive ? [() => driver.set(CanonDriveMode, choice.drive)] : []),
            ...(choice.aeb !== 0 && aeb.value !== choice.aeb ? [() => driver.set(CanonAeb, choice.aeb)] : []),
        ]
        const restore = async () => {
            await driver.set(CanonAeb, 0).catch(() => undefined)
            if (isCanonDriveMode(drive.value)) await driver.set(CanonDriveMode, drive.value).catch(() => undefined)
            if (aeb.value !== 0) await driver.set(CanonAeb, Number(aeb.value)).catch(() => undefined)
        }
        await writeAllOrRestore(writes, restore)
        return
    }
    if (isCanonStillFormatView(state.source.name)) {
        const source = driver.listPropertyStates().find(property => property.code === state.source.code)
        await driver.setImageFormat(canonStillFormatChoice(state.source.name, requested, source?.value, source?.allowedValues ?? []))
        return
    }
    if (isCanonMovieRecordView(state.source.name) && state.source.code === driver.registry.properties.CanonMovieFormat.code) {
        const format = driver.registry.properties.CanonMovieFormat
        const current = driver.listPropertyStates().find(property => property.code === format.code)
        await driver.setMovieFormat(canonDslrMovieFormatChoice(state.source.name, requested, current?.value, current?.allowedValues ?? []))
        return
    }
    if (isCanonMovieRecordView(state.source.name) || state.source.name === 'CanonMovieRecord') {
        if (!driver.listUnknownPropertyStates().some(property => property.name === 'FixedMovie' && property.rawValue === 1))
            throw new CameraRefusedError(id, 'Canon movie settings change only in video mode')
        const record = driver.registry.properties.CanonMovieRecord
        const choices = driver.getPropertyAllowedValues(record) ?? []
        const current = driver.listPropertyStates().find(property => property.code === record.code)?.value
        const choice =
            state.source.name === 'CanonMovieRecord'
                ? choices.find(candidate => candidate.label === requested)
                : canonMovieRecordChoice(state.source.name, requested, current, choices)
        if (!choice) throw new CameraRefusedError(id, 'Canon movie record is no longer advertised')
        await driver.set(record, choice)
        return
    }
    if (id === 'videoFormat') {
        const choices = driver.getPropertyAllowedValues(driver.registry.properties.CanonMovieFormat)
        const choice = choices?.find(format => format.label === requested)
        if (!choice) throw new CameraRefusedError(id, 'Canon movie format is no longer advertised')
        await driver.setMovieFormat(choice.key)
        return
    }
    if (id === 'photoFormat') {
        const choices = driver.listPropertyStates().find(property => property.code === state.source.code)?.allowedValues
        const choice = choices?.find(value => value && typeof value === 'object' && 'label' in value && value.label === requested)
        if (!choice || typeof choice !== 'object' || !('packed' in choice) || typeof choice.packed !== 'number')
            throw new CameraRefusedError(id, 'Canon photo format is no longer advertised')
        await driver.setImageFormat(choice.packed)
        return
    }
    await writeObservedProperty(driver, write)
}

/** Sends the writes in order; a failure puts back what the camera had (best effort, AEB off first) and is rethrown. */
async function writeAllOrRestore(writes: readonly (() => Promise<unknown>)[], restore: () => Promise<void>): Promise<void> {
    try {
        for (const write of writes) await write()
    } catch (error) {
        await restore()
        throw error
    }
}

