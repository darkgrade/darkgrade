import { isNumericControl } from '@camera/controls'
import type { CameraControlId } from '@camera/controls'
import { CameraRefusedError, CameraUnsupportedError } from '@camera/errors'
import { parseExposureTime } from '@camera/exposure-time'
import { forgetCallResponse } from '@core/call-context'
import { PTPDecodeError, PTPResponseError } from '@core/ptp-errors'
import type { DeviceInfo } from '@ptp/datasets/device-info-dataset'
import type { DevicePropDesc } from '@ptp/datasets/device-prop-desc-dataset'
import { getDatatypeByCode } from '@ptp/definitions/datatype-definitions'
import type { PropertyDefinition } from '@ptp/types/property'
import type { ControlPropertyMap, ControlInventory } from '@vendors/control-properties'
import {
    canonicalRange,
    canonicalRangeWireValue,
    propertyWithCode,
    readControlDeviceInfo,
    wireRange,
    withWireRange,
    type ControlObservation,
    type ControlWrite,
    type PropertyState,
} from '@vendors/generic/control-observation'
import { standardControlProperties } from '@vendors/generic/control-properties'
import { standardPropertyState } from '@vendors/generic/generic-camera'
import { nikonLens } from '@vendors/nikon/lens'
import { nikonMovieControlProperties, nikonPhotoControlProperties } from '@vendors/nikon/control-properties'
import { nikonControlLabel } from '@vendors/nikon/control-values'
import type { NikonCamera } from '@vendors/nikon/nikon-camera'
import { readNikonRecordingStatus } from '@vendors/nikon/recording-status'
import { NikonShotControls } from '@vendors/nikon/shot-controls'
import { MovieShutterAngle } from '@vendors/nikon/video-properties'
import { TransportType } from '@transport/interfaces/transport-types'
import {
    NikonDriveBracket,
    nikonBracketingProperties,
    nikonBracketRestore,
    nikonControlView,
    nikonDriveBracketState,
    nikonDriveBracketWrites,
    nikonViewChoice,
    nikonViewState,
    rememberNikonView,
    type NikonBracketing,
    type NikonBracketWrite,
    type NikonViewContext,
} from '@vendors/nikon/control-views'
import { nikonMovieToneModeByFileType } from '@vendors/nikon/definitions/nikon-format-property-definitions'

/*
 * Nikon's controls(): photo and movie are two inventories, chosen by LiveViewSelector, and every
 * descriptor is its own transaction, so a targeted read refreshes only the control and its guards.
 */

/** The protocol surface NikonShotControls reads, from the driver itself. */
function nikonSession(driver: NikonCamera) {
    return {
        driver,
        send: driver.send.bind(driver),
        get: driver.get.bind(driver),
        getNikonVendorPropertyCodes: () => driver.getVendorPropertyCodes(),
    }
}

// Nikon exposes this switch as a numeric range. Only its exact two-value range
// admits both choices. Preserve the body's GET-only flag; recheck before writing.
export function electronicVRDescriptor(d: DevicePropDesc): DevicePropDesc | undefined {
    if (d.dataType !== 2 || (d.currentValueRaw !== 0 && d.currentValueRaw !== 1)) return undefined
    if (d.formFlag !== 1 || d.minimumValue !== 'Off' || d.maximumValue !== 'On' || d.stepSize !== 'On')
        return { ...d, getSet: 'GET', supportedValuesDecoded: [], supportedValuesRaw: [] }
    return { ...d, supportedValuesRaw: [0, 1], supportedValuesDecoded: ['Off', 'On'] }
}

async function nikonStates(
    camera: NikonCamera,
    advertised: Set<number>,
    operations: readonly number[],
    requested?: CameraControlId
) {
    if (operations.includes(camera.registry.operations.GetVendorCodes.code))
        for (const code of await camera.getVendorPropertyCodes()) advertised.add(code)
    let movie: boolean | undefined
    if (advertised.has(camera.registry.properties.LiveViewSelector.code)) {
        const selector = await camera.get(camera.registry.properties.LiveViewSelector)
        if (selector !== 'PHOTO' && selector !== 'VIDEO') throw new PTPDecodeError('Unknown Nikon photo/movie selector')
        movie = selector === 'VIDEO'
    }
    // Unknown mode cannot safely select a movie or still extension.
    const mappings: { -readonly [Id in CameraControlId]?: ControlPropertyMap[Id] } =
        movie === true
            ? { ...nikonMovieControlProperties }
            : movie === false
              ? { ...nikonPhotoControlProperties }
              : { ...standardControlProperties }
    if (
        movie &&
        (requested === undefined || requested === 'shutterSpeed') &&
        advertised.has(camera.registry.properties.MovieShutterMode.code)
    ) {
        const mode = await camera.get(camera.registry.properties.MovieShutterMode)
        if (mode === 'SHUTTER_ANGLE') mappings.shutterSpeed = [MovieShutterAngle]
        else if (mode !== 'SHUTTER_SPEED') throw new PTPDecodeError('Unknown Nikon shutter control mode')
    }
    // Each 10-bit video file type has its own tone mode; 8-bit video has none (SDR only).
    if (movie && mappings.pictureProfile && (requested === undefined || requested === 'pictureProfile')) {
        const fileType = camera.registry.properties.NikonMovieFileType
        const raw = advertised.has(fileType.code)
            ? (await camera.propertyDescriptor(fileType).catch(() => undefined))?.currentValueRaw
            : undefined
        const tone = typeof raw === 'number' ? nikonMovieToneModeByFileType[raw] : undefined
        if (tone) mappings.pictureProfile = mappings.pictureProfile.filter(property => property.name === tone)
        else delete mappings.pictureProfile
    }
    const states: PropertyState[] = []
    const readISO = requested === undefined || requested === 'iso'
    const names = [
        ...new Set([
            ...(requested === undefined ? Object.values(mappings).flat() : (mappings[requested] ?? [])).map(
                property => property.name
            ),
            ...(readISO && movie === true
                ? ['NikonMovieAutoISO', 'ExposureProgramMode']
                : readISO && movie === false
                  ? ['NikonPhotoAutoISO']
                  : []),
        ]),
    ]
    // A view (frame rate, JPEG quality, ...) reads its packed source once, for every view of it.
    const viewed = new Map<string, string[]>()
    for (const name of names) {
        const view = nikonControlView(name)
        if (view) viewed.set(view.property, [...(viewed.get(view.property) ?? []), name])
    }
    const registry = camera.registry.properties as Record<string, PropertyDefinition>
    const context: NikonViewContext = viewed.has('CompressionSetting') ? { heif: await nikonRecordsHeif(camera, advertised) } : {}
    for (const name of [...names.filter(name => !nikonControlView(name)), ...viewed.keys()]) {
        const property = registry[name]
        if (!property || !advertised.has(property.code)) continue
        try {
            const read = await camera.propertyDescriptor(property)
            const descriptor = name === 'NikonElectronicVR' ? electronicVRDescriptor(read) : read
            if (!descriptor) continue
            if (name === 'NikonLiveViewZoomArea' && (descriptor.dataType !== 4 || descriptor.formFlag !== 2)) continue
            if (viewed.has(name)) {
                for (const view of viewed.get(name)!) {
                    rememberNikonView(camera, view, descriptor)
                    const state = nikonViewState(view, descriptor, context)
                    if (state) states.push(state)
                }
                if (!names.includes(name)) continue
            }
            states.push(withWireRange(standardPropertyState(descriptor)))
        } catch (error) {
            if (!(error instanceof PTPResponseError) || ![0x2005, 0x200a].includes(error.code)) throw error
            forgetCallResponse(error.code)
        }
    }
    if (names.includes(NikonDriveBracket.name)) {
        const release = states.find(state => state.name === 'StillCaptureMode')
        const bracketing = release && (await nikonBracketing(camera, advertised, release))
        const state = bracketing && nikonDriveBracketState(bracketing)
        if (state) states.push(state)
    }
    if (movie) {
        const iso = states.find(state => state.name === 'NikonMovieISO')
        const auto = states.find(state => state.name === 'NikonMovieAutoISO')
        const program = states.find(state => state.name === 'ExposureProgramMode')
        if (iso && (!auto || auto.value !== 0 || program?.value !== 'Manual')) {
            iso.value = 'Auto'
            iso.writable = false
        }
    }
    if (movie === false) {
        const iso = states.find(state => state.name === 'ExposureIndex')
        const auto = states.find(state => state.name === 'NikonPhotoAutoISO')
        if (iso && auto && auto.value !== 0) {
            if (auto.value === 1) iso.value = 'Auto'
            iso.writable = false
        }
    }
    // Right after power-on a Z5 II reported FNumber 0 with 0 as its one choice: no aperture yet, not f/0.
    // It reads as unrecognized, so it is never written.
    const noAperture = (value: unknown) => value === 0 || value === 'f/0'
    for (const state of states.filter(state => state.name === 'FNumber' || state.name === 'NikonMovieFNumber')) {
        state.allowedValues = state.allowedValues?.filter(value => !noAperture(value))
        if (noAperture(state.value)) state.unrecognized = { ...state.unrecognized, value: 'f/0' }
    }
    // A Z body takes LiveViewSelector only in remote mode (Z6 III MTP reference 2.5, 6.5.6.1): the
    // driver can hold it there over USB or on an identity-checked Wi-Fi connection.
    const selector = states.find(state => state.name === 'LiveViewSelector')
    if (
        selector && !selector.writable && selector.enabled !== false &&
        operations.includes(camera.registry.operations.ChangeCameraMode.code) &&
        (camera.transport.getType() === TransportType.USB || camera.transport.remoteSession?.expectedSerialNumber)
    ) {
        camera.selectorNeedsRemoteMode = true
        selector.writable = true
    }
    const inventory: ControlInventory = movie === true ? 'nikonMovie' : movie === false ? 'nikonPhoto' : 'standard'
    return { states, mappings, inventory }
}

/**
 * Whether photos record HEIF rather than JPEG: the photo tone mode (0x1D01C) at HLG. A body without
 * the property (older Z bodies) records JPEG.
 */
async function nikonRecordsHeif(camera: NikonCamera, advertised?: Set<number>): Promise<boolean> {
    const tone = camera.registry.properties.NikonToneMode
    if (advertised && !advertised.has(tone.code)) return false
    try {
        return (await camera.get(tone)) === 'HLG'
    } catch (error) {
        if (error instanceof PTPResponseError && [0x2005, 0x200a].includes(error.code)) return false
        throw error
    }
}

/** The bracketing descriptors beside a release mode state, or undefined on a body without them all. */
async function nikonBracketing(camera: NikonCamera, advertised: Set<number> | undefined, release: PropertyState): Promise<NikonBracketing | undefined> {
    const registry = camera.registry.properties as Record<string, PropertyDefinition>
    const descriptors: DevicePropDesc[] = []
    for (const name of nikonBracketingProperties) {
        const property = registry[name]
        if (!property || (advertised && !advertised.has(property.code))) return undefined
        try {
            descriptors.push(await camera.propertyDescriptor(property))
        } catch (error) {
            if (!(error instanceof PTPResponseError) || ![0x2005, 0x200a].includes(error.code)) throw error
            forgetCallResponse(error.code)
            return undefined
        }
    }
    const [enable, type, step, pattern] = descriptors as [DevicePropDesc, DevicePropDesc, DevicePropDesc, DevicePropDesc]
    return { release, enable, type, step, pattern }
}

/** One release-mode or bracketing property write, typed by its property. */
async function sendBracketWrite(driver: NikonCamera, write: NikonBracketWrite): Promise<void> {
    const properties = driver.registry.properties
    if (write.property === 'StillCaptureMode') await driver.set(properties.StillCaptureMode, write.value)
    else if (write.property === 'NikonBracketingType') await driver.set(properties.NikonBracketingType, write.value)
    else await driver.set(properties[write.property], write.value)
}

/** Nikon reads its DeviceInfo on every observation: the vendor codes and selector depend on it. */
export async function observeNikonControls(
    camera: NikonCamera,
    requested: CameraControlId | undefined,
    supplied: DeviceInfo | undefined
): Promise<ControlObservation> {
    const deviceInfo = supplied ?? (await readControlDeviceInfo(camera))
    const advertised = new Set(deviceInfo.devicePropertiesSupported)
    const { states, mappings, inventory } = await nikonStates(camera, advertised, deviceInfo.operationsSupportedRaw, requested)
    const lens = requested === undefined ? await nikonLens(camera, deviceInfo.devicePropertiesSupported) : undefined
    return {
        states,
        mappings,
        inventory,
        deviceInfo,
        ...(lens ? { lens } : {}),
        label: (name, value) => (value !== 'Auto' ? nikonControlLabel(name, value) : String(value)),
        exactExposure: ['NikonMovieShutterSpeed', 'NikonPhotoShutterSpeed', 'MovieShutterAngle'],
    }
}

/** The tone mode properties that each belong to one video file type. */
const toneModeFileTypes = Object.fromEntries(Object.values(nikonMovieToneModeByFileType).map(name => [name, true]))

/**
 * The photo/movie selector a property belongs to: the one inventory that lists it (Hi-Res Zoom is video
 * only, image area and the photo tone mode photo only), the movie-named properties, or neither.
 */
function nikonModeOf(name: string): { mode: 'PHOTO' | 'VIDEO'; inferred: boolean } | undefined {
    if (name.startsWith('NikonMovie') || name === 'MovieShutterAngle') return { mode: 'VIDEO', inferred: false }
    if (name === 'NikonPhotoShutterSpeed' || name === 'NikonStillFocusMode') return { mode: 'PHOTO', inferred: false }
    const listed = (map: ControlPropertyMap) => Object.values(map).some(properties => properties.some(property => property.name === name))
    const photo = listed(nikonPhotoControlProperties),
        movie = listed(nikonMovieControlProperties)
    if (movie && !photo) return { mode: 'VIDEO', inferred: true }
    if (photo && !movie) return { mode: 'PHOTO', inferred: true }
    return undefined
}

/** One admitted Nikon write: the mode and shutter guards, then the advertised encoding, sent once. */
export async function writeNikonControl(driver: NikonCamera, { id, state, requested, vendorLabel }: ControlWrite): Promise<void> {
    if (state.source.name === NikonDriveBracket.name) {
        if ((await driver.get(driver.registry.properties.LiveViewSelector)) !== 'PHOTO')
            throw new CameraRefusedError(id, 'Nikon brackets only in photo mode')
        const release = standardPropertyState(await driver.propertyDescriptor(driver.registry.properties.StillCaptureMode))
        const bracketing = await nikonBracketing(driver, undefined, release)
        if (!bracketing) throw new CameraUnsupportedError(id, 'Nikon bracketing properties disappeared')
        // Bracketing goes off before the release mode changes and on after its step and frames: confirmed by the shared
        // readback. A failure part way puts back what was read (best effort) before it is rethrown.
        const writes = nikonDriveBracketWrites(requested, bracketing)
        try {
            for (const write of writes) await sendBracketWrite(driver, write)
        } catch (error) {
            for (const write of nikonBracketRestore(bracketing)) await sendBracketWrite(driver, write).catch(() => undefined)
            throw error
        }
        return
    }
    const view = nikonControlView(state.source.name)
    if (view) {
        if ((await driver.get(driver.registry.properties.LiveViewSelector)) !== view.mode)
            throw new CameraRefusedError(id, 'Nikon photo/movie mode changed before the control write')
        const property = (driver.registry.properties as Record<string, PropertyDefinition>)[view.property]
        if (!property) throw new CameraUnsupportedError(id, 'Camera control property disappeared')
        const descriptor = await driver.propertyDescriptor(property)
        if (descriptor.getSet !== 'GET_SET' || descriptor.formFlag !== 2)
            throw new CameraRefusedError(id, 'Nikon control is no longer writable or advertised')
        rememberNikonView(driver, state.source.name, descriptor)
        const context = view.property === 'CompressionSetting' ? { heif: await nikonRecordsHeif(driver) } : {}
        const index = nikonViewChoice(state.source.name, descriptor, vendorLabel, driver, context)
        // The complete advertised value, as the source's codec decodes it; confirmed by the shared readback.
        await driver.set(property, descriptor.supportedValuesDecoded![index])
        return
    }
    const expectedMode = nikonModeOf(state.source.name)
    if (expectedMode) {
        const selector = await driver.get(driver.registry.properties.LiveViewSelector).catch(error => {
            // A body without the selector (no photo/movie switch) has only the mode its inventory was read in.
            if (expectedMode.inferred && error instanceof PTPResponseError && [0x2005, 0x200a].includes(error.code)) return undefined
            throw error
        })
        if (selector !== undefined && selector !== expectedMode.mode)
            throw new CameraRefusedError(id, 'Nikon photo/movie mode changed before the control write')
    }
    // Each 10-bit file type has its own tone mode: one chosen for an earlier file type is not written.
    if (state.source.name in toneModeFileTypes) {
        const fileType = await driver.propertyDescriptor(driver.registry.properties.NikonMovieFileType)
        const raw = fileType.currentValueRaw
        if (typeof raw !== 'number' || nikonMovieToneModeByFileType[raw] !== state.source.name)
            throw new CameraRefusedError(id, 'Nikon video file type changed before the tone mode write')
    }
    if (state.source.name === 'MovieShutterAngle') {
        if ((await driver.get(driver.registry.properties.MovieShutterMode)) !== 'SHUTTER_ANGLE')
            throw new CameraRefusedError(id, 'Nikon shutter mode changed before the control write')
        const status = await readNikonRecordingStatus(driver)
        if (!status || status.recording || status.bufferedImages)
            throw new CameraRefusedError(id, 'Nikon must confirm idle before changing shutter angle')
    }
    const movieActions = { iso: 'set-iso', aperture: 'set-aperture', whiteBalance: 'set-white-balance', focusMode: 'set-focus-mode' } as const
    if (state.source.name.startsWith('NikonMovie') && id in movieActions) {
        await new NikonShotControls(nikonSession(driver)).apply(movieActions[id as keyof typeof movieActions], vendorLabel)
        return
    }
    if (state.source.name === 'NikonPhotoShutterSpeed' || state.source.name === 'NikonMovieShutterSpeed') {
        await driver.setShutterSpeed(vendorLabel)
        return
    }
    const property = propertyWithCode(driver, state.source.code)
    if (!property) throw new CameraUnsupportedError(id, 'Camera control property disappeared')
    const read = await driver.propertyDescriptor(property)
    const descriptor = property.name === 'NikonElectronicVR' ? electronicVRDescriptor(read) : read
    if (!descriptor) throw new CameraRefusedError(id, 'Nikon descriptor changed before the write')
    const index =
        descriptor.supportedValuesDecoded?.findIndex(
            decoded => nikonControlLabel(property.name, decoded) === vendorLabel
        ) ?? -1
    let target = index >= 0 ? descriptor.supportedValuesRaw?.[index] : undefined
    let decoded = index >= 0 ? descriptor.supportedValuesDecoded?.[index] : undefined
    if (
        target === undefined &&
        descriptor.formFlag === 1 &&
        state.range &&
        (isNumericControl(id) || id === 'shutterSpeed' || canonicalRange(id, property.name))
    ) {
        const numeric = property.name === 'MovieShutterAngle' ? parseExposureTime(requested) : undefined
        const canonicalWire = canonicalRangeWireValue(id, property.name, requested)
        const raw = canonicalRange(id, property.name)
            ? (canonicalWire ?? NaN)
            : property.name === 'MovieShutterAngle' && numeric?.kind === 'angle'
              ? numeric.degrees * 100
              : property.name === 'ExposureTime'
                ? Number(requested) * 10000
                : Number(requested)
        const limits = wireRange(property.name, [descriptor.minimumValue, descriptor.maximumValue, descriptor.stepSize])
        if (
            limits &&
            Number.isSafeInteger(raw) &&
            raw >= limits.minimum &&
            raw <= limits.maximum &&
            (limits.step === 0 || (raw - limits.minimum) % limits.step === 0)
        ) {
            target = raw
            // String codecs (ExposureTime, ExposureIndex, FNumber) take the spelling; scalars the number.
            decoded =
                property.name === 'ExposureTime' || property.name === 'ExposureIndex' || property.name === 'FNumber'
                    ? requested
                    : raw
        }
    }
    if (descriptor.getSet !== 'GET_SET' || target === undefined)
        throw new CameraRefusedError(id, 'Nikon control is no longer writable or advertised')
    const definition = getDatatypeByCode(descriptor.dataType)?.codec
    if (!definition) throw new CameraUnsupportedError(id, 'Nikon control datatype is unknown')
    const encoded = driver.resolveCodec<unknown>(property.codec).encode(decoded)
    const expected = driver.resolveCodec<unknown>(definition).encode(target)
    if (encoded.length !== expected.length || encoded.some((byte, index) => byte !== expected[index]))
        throw new CameraRefusedError(id, 'Nikon control cannot be encoded without truncation')
    // Confirmed below by the shared polled readback of this descriptor, like every other write.
    await driver.set(property, decoded as never)
    return
}
