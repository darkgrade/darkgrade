import type { PreparedLiveView } from '@camera/native-live-view'
import type { PhotoVideoMode } from '@camera/settings/values'
import type { CameraCapabilities, CameraControlId, CameraRecordingState, OperationAvailability } from '@camera/controls'
import { unrecognizedValueLabel, type UnrecognizedValues } from '@camera/controls'
import type {
    CameraEventHandler,
    CameraEventName,
    CameraOperationName,
    Clip,
    ConfirmedPhotoFile,
    FocusDirection,
    FocusNudge,
    FocusPointOptions,
    FocusResult,
    FocusStepSize,
    ZoomDirection,
    ZoomOptions,
    LiveViewFrame,
    Overheating,
    PhotoRequest,
} from '@camera/driver'
import { CameraOutcomeUnknownError, CameraRefusedError, CameraUnsupportedError } from '@camera/errors'
import type { StatePhase } from '@contribute/protocol'
import { Logger } from '@core/logger'
import { PTPDecodeError, PTPResponseError } from '@core/ptp-errors'
import type { DeviceInfo } from '@ptp/datasets/device-info-dataset'
import { ObjectInfo } from '@ptp/datasets/object-info-dataset'
import { DeviceBusy, OK, OperationNotSupported } from '@ptp/definitions/response-definitions'
import { VendorIDs } from '@ptp/definitions/vendor-ids'
import type { CodecType } from '@ptp/types/codec'
import type { PropertyDefinition } from '@ptp/types/property'
import { DeviceDescriptor } from '@transport/interfaces/device.interface'
import { TransportInterface } from '@transport/interfaces/transport.interface'
import { discoverCanonWifiCameras } from '@vendors/canon/wifi-discovery'
import { canonVendor } from '@vendors/canon/vendor'
import { assertCanonCaptureResult } from '@vendors/canon/capture-result'
import type { CanonAddedObject, CanonEventRecord } from '@vendors/canon/datasets/canon-event-data-dataset'
import type { CanonExtendedDeviceInfo } from '@vendors/canon/datasets/canon-extended-device-info-dataset'
import { canonImageFormatFromPacked } from '@vendors/canon/datasets/canon-image-format-dataset'
import { canonAudioMeters, canonSegments, canonFocusFrames, canonLiveViewPosition, type CanonLiveViewFrame, type CanonLiveViewPosition } from '@vendors/canon/datasets/canon-live-view-dataset'
import { CANON_PROPERTY_NAMES } from '@vendors/canon/definitions/canon-property-names'
import { CANON_LENS_NAME, viewfinderFocalLength } from '@vendors/canon/lens'
import { canonControlProperties } from '@vendors/canon/control-properties'
import { FocusPointChanges, holdModes, restoreAll, type BodyMode } from '@vendors/generic/body-mode'
import { standardClockUnavailable } from '@vendors/generic/standard-clock'
import { GenericCamera, type CameraRecoveryOptions, type CameraRecoveryReport } from '@vendors/generic/generic-camera'
import { normalizeCameraPower, readStandardPower } from '@vendors/power-reading'
import { HeldZoom, requireZoom } from '@vendors/generic/held-zoom'
import { observeCanonControls, writeCanonControl } from '@vendors/canon/controls'
import type { ControlWrite } from '@vendors/generic/control-observation'
import {
    cardObjectFile,
    cardSteps,
    classified,
    clipFinalizationMilliseconds,
    operationsAdvertised,
    overlayUnsupported,
    requireImage,
    requireNudge,
    requirePoint,
    supported,
    unsupported,
    wait,
} from '@vendors/generic/generic-operations'
import { encodeMediaId, mediaKind, objectMediaReference } from '@vendors/generic/media-id'
import { recordingCapability, type VendorRecording } from '@vendors/generic/recording-lifecycle'
import { afterShutterRelease, shutterOutcomeUnknown, shutterRefused } from '@vendors/generic/shutter-outcome'
import { readCameraStorages } from '@vendors/generic/storage'
import { CanonRegistry, createCanonRegistry } from '@vendors/registry'

const MAXIMUM_INITIAL_EVENT_ROUNDS = 64
/** EDSDK shutter result for a half-press whose autofocus failed (EDSDKErrors.h TAKE_PICTURE_AF_NG). */
const CANON_RELEASE_RESULT_FOCUS_FAILED = 1
const canonClockUnpublished = 'This camera does not publish its clock (EOS UTCTime) over USB'
const CANON_FOCUS_DURATION_MILLISECONDS = 800
/** PowerZoomPosition (libgphoto2 PTP_DPC_CANON_EOS_PowerZoomPosition): valued only with a power-zoom lens or adapter. */
const CANON_POWER_ZOOM_POSITION = 0xd055
/** DriveLens step sizes: Near1/Far1 is the smallest the camera offers, 3 the largest. */
const CANON_FOCUS_STEPS: Record<FocusStepSize, number> = { small: 1, medium: 2, large: 3 }
/** The drive is asynchronous; steps 400 ms apart all moved the lens. */
const CANON_FOCUS_SETTLE_MILLISECONDS = 400
/** FixedMovie: 1 while the body is in movie mode (libgphoto2 PTP_DPC_CANON_EOS_FixedMovie). */
const FIXED_MOVIE = 0xd1c2
/**
 * TempStatus (libgphoto2 PTP_DPC_CANON_EOS_TempStatus), the value EDSDK passes through as kEdsPropID_TempStatus:
 * Normal, Warning, then live view and finally capture turned off to cool down. Built from EDSDK 13.19 and FC.SDK's
 * PTP map, not yet seen hot on a body.
 */
const CANON_TEMP_STATUS = 0xd1ab
const CANON_OVERHEATING_LEVELS: Readonly<Record<number, Overheating['level']>> = { 0: 'normal', 1: 'warm', 2: 'hot', 3: 'hot' }
const MODE_SETTLE_MILLISECONDS = 700
const MANUAL_EXPOSURE_MODE = 3
const CANON_STILL_FILE = /\.(jpe?g|heif|heic|cr2|cr3)$/i
/** The manual settings a movie-select transition can reset. */
const exposureProperties = ['CanonIso', 'CanonAperture', 'CanonShutterSpeed', 'CanonWhiteBalance'] as const
type ExposureProperty = (typeof exposureProperties)[number]
type ExposureSnapshot = { mode: number; values: Map<ExposureProperty, string> }
type PropertyValue = CodecType<PropertyDefinition['codec']>
export interface CanonPropertyState {
    code: number
    name: string
    description: string
    access: PropertyDefinition['access']
    /** Undefined while the current value is unrecognized. */
    value: unknown
    allowedValues?: unknown[]
    unrecognized?: UnrecognizedValues
}

export interface CanonUnknownPropertyState {
    code: number
    codeHex: string
    /** Diagnostic name only; the raw value and access remain unverified. */
    name?: string
    rawValue?: number
    valueDataHex?: string
    allowedValues?: number[]
    allowedValueDataHex?: string[]
}

export interface CanonNetworkState {
    communicationMode?: number
    communicationModeChoices?: number[]
    serverRegion?: number
    wftStatus?: number
}

/** `objectHandle` is the new card object's handle, when info or data was requested. */
type CanonCapture = { info?: ObjectInfo; data?: Uint8Array; objectHandle?: number }
/** An announced card object, named by its ObjectInfo. */
type AddedFile = { handle: number; info: ObjectInfo }

/** EOS live-view AF areas whose frame the host positions: one point, spot or an expanded point. */
const CANON_POSITIONED_AF_AREAS: readonly string[] = [
    'live',
    'one-point-without-tracking',
    'spot',
    'spot-without-tracking',
    'expand-cross',
    'expand-around',
    'expand-cross-without-tracking',
    'expand-around-without-tracking',
]
/** The point a focus point switches a self-placing area (Wide, Zone, Face, Tracking) to, in preference order. */
const CANON_FOCUS_POINT_AREAS = ['live', 'one-point-without-tracking', 'spot', 'spot-without-tracking'] as const
/** The properties behind Slate's controls, plus FixedMovie for photo/video mode: their changes are `settingsChanged`. */
const CANON_SETTING_CODES = new Set([
    ...Object.values(canonControlProperties).flatMap(properties => properties.map(property => property.code)),
    FIXED_MOVIE,
])

export interface CanonRawEvent {
    code: number
    /** Owned copy of the complete EOS GetEvent record body, excluding its size/code header. */
    data: Uint8Array
}

/** A refused focus-frame write took nothing; any other failure leaves its outcome unknown. */
function focusFailure(operation: 'setFocusPoint' | 'resetFocusPoint', error: unknown): never {
    if (error instanceof PTPResponseError) throw new CameraRefusedError(operation, error.message)
    throw new CameraOutcomeUnknownError(operation, error instanceof Error ? error.message : String(error))
}

function bytesToHex(value: Uint8Array): string {
    return [...value].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

/** Single-word values read as their number; longer structured records as their wire bytes. */
function canonRawLabel(encoded: Uint8Array): string {
    return encoded.length === 4
        ? unrecognizedValueLabel(new DataView(encoded.buffer, encoded.byteOffset, 4).getUint32(0, true))
        : bytesToHex(encoded)
}

/** A shutter time, aperture or ISO as a number: `1/50`, `0.4"`, `f/2.8`, `400`. NaN for anything else. */
function exposureNumber(value: unknown): number {
    const text = String(value)
    let match: RegExpExecArray | null
    if ((match = /^(\d+(?:\.\d+)?)\/(\d+(?:\.\d+)?)$/.exec(text))) return Number(match[1]) / Number(match[2])
    if ((match = /^f\/(\d+(?:\.\d+)?)$/i.exec(text))) return Number(match[1])
    if ((match = /^(\d+(?:\.\d+)?)"?$/.exec(text))) return Number(match[1])
    return NaN
}

/** The advertised value nearest to `value` in stops; undefined when `value` is not an exposure number. */
export function nearestAdvertised(allowed: readonly unknown[] | undefined, value: string): string | undefined {
    const target = exposureNumber(value)
    if (!(target > 0) || !Array.isArray(allowed)) return undefined
    let best: string | undefined
    let distance = Infinity
    for (const candidate of allowed.map(String)) {
        const number = exposureNumber(candidate)
        if (!(number > 0)) continue
        const stops = Math.abs(Math.log(number / target))
        if (stops < distance) {
            distance = stops
            best = candidate
        }
    }
    return best
}


/**
 * Canon publishes its PTP implementation only under NDA. Thanks to Julian Schroden's reverse engineering:
 * https://julianschroden.com/post/2023-04-23-analyzing-the-ptp-ip-protocol-with-wireshark/
 * https://julianschroden.com/post/2023-05-10-pairing-and-initializing-a-ptp-ip-connection-with-a-canon-eos-camera/
 * https://julianschroden.com/post/2023-05-28-controlling-properties-using-ptp-ip-on-canon-eos-cameras/
 * https://julianschroden.com/post/2023-06-15-capturing-images-using-ptp-ip-on-canon-eos-cameras/
 * https://julianschroden.com/post/2023-08-19-remote-live-view-using-ptp-ip-on-canon-eos-cameras/
 */
export class CanonCamera extends GenericCamera {
    private async withoutPolling<T>(fn: () => Promise<T>): Promise<T> {
        if (this.pollingSuspensions++ === 0) {
            this.resumePolling = this.polling
            this.polling = false
            this.pollingPause = this.pollingLoop
        }
        try {
            await this.pollingPause
            return await fn()
        } finally {
            if (--this.pollingSuspensions === 0) {
                this.pollingPause = undefined
                const resume = this.resumePolling
                this.resumePolling = false
                if (resume) this.startPolling()
            }
        }
    }
    private pollingSuspensions = 0
    private resumePolling = false
    private pollingPause?: Promise<void>
    private polling = false
    private keepAliveEnabled = true
    private lastKeepAliveAttempt?: number
    private keepAliveUnavailable = false
    private rawEventListeners = new Set<(event: CanonRawEvent) => void>()
    private settingsListeners = new Set<CameraEventHandler>()
    /** The last value and choices bytes of each setting property, so only a real change is `settingsChanged`. */
    private settingSignatures = new Map<string, string>()
    /** What setFocusPoint changed on this body, so resetFocusPoint and disconnect can put it back. */
    private readonly focusChanges = new FocusPointChanges()
    private addedObjectWatchers = new Set<(object: CanonAddedObject) => void>()
    private pollingLoop?: Promise<void>
    private liveViewEnabled = false
    private nativeView?: symbol
    private lensFocalMM: number | null = null
    get liveFocalLength(): number | null { return this.lensFocalMM }
    private noteLensFrame(segments: CanonLiveViewFrame['segments']): void {
        const mm = viewfinderFocalLength(segments)
        if (mm === this.lensFocalMM) return
        this.lensFocalMM = mm
        for (const listener of this.settingsListeners) listener()
    }
    /** Power zoom by DrivePowerZoom: slow is the lens's slow speed, medium and fast its fast one. */
    #powerZoom = new HeldZoom(async drive => {
        const value = drive === 'stop' ? 0 : (drive.direction === 'in' ? 0x2 : 0x1) | (drive.speed === 'slow' ? 0x10 : 0)
        const response = await this.send(this.registry.operations.CanonDrivePowerZoom, { Drive: value })
        if (response.code !== OK.code) throw new PTPResponseError(response.code, `Canon DrivePowerZoom returned ${this.responseDescription(response.code)}`)
    })
    /** The computer's live-view picture size Slate turns on (liveViewQuality): High 960x640, Low 480x320 on an R6 Mark III. */
    #liveViewQuality: 'High' | 'Low' = 'High'
    private liveViewOriginalOutput?: CodecType<CanonRegistry['properties']['CanonLiveViewMode']['codec']>
    private supportedOperations?: Set<number>
    private eventModeOnly = false
    private unconfirmedLensOverride = false
    private waitForAdvertisement = false
    private advertisedPropertyData = new Map<PropertyDefinition, Uint8Array[]>()
    private propertyCache = new Map<
        PropertyDefinition,
        { current?: PropertyValue; allowed?: PropertyValue[]; unrecognized?: UnrecognizedValues }
    >()
    private unknownPropertyCache = new Map<number, Omit<CanonUnknownPropertyState, 'code' | 'codeHex' | 'name'>>()
    vendorId = VendorIDs.CANON
    declare public registry: CanonRegistry

    constructor(transport: TransportInterface, logger: Logger) {
        super(transport, logger)
        this.registry = createCanonRegistry(transport.isLittleEndian())
    }

    /** Observe initial and later polled events, including opaque vendor records, for capture/replay. */
    onRawEvent(listener: (event: CanonRawEvent) => void): void {
        this.rawEventListeners.add(listener)
    }

    offRawEvent(listener: (event: CanonRawEvent) => void): void {
        this.rawEventListeners.delete(listener)
    }

    /** Refresh a benchmark's event evidence while preserving the session's property cache and events. */
    async refreshEventProperties(): Promise<void> {
        const response = await this.getEvents()
        if (response.code !== OK.code || !Array.isArray(response.data)) throw new Error('No Canon event inventory')
        this.processEvents(response.data)
    }

    override async connectTransport(device?: DeviceDescriptor): Promise<void> {
        // Closing a session can take EOS Utility off the network for about 30 seconds.
        // Wait for the selected host before opening either socket. Never replay a PTP command.
        const ip = device?.ip
        if (this.waitForAdvertisement && !this.transport.isConnected() && ip?.localAddress) {
            // A final announcement can arrive just after CloseSession while the listener is shutting down.
            await wait(2500)
            for (let attempt = 0; attempt < 24; attempt++) {
                const peers = await discoverCanonWifiCameras({ localAddress: ip.localAddress, timeoutMilliseconds: 1750 })
                if (peers.some(peer => peer.host === ip.host)) {
                    this.waitForAdvertisement = false
                    break
                }
            }
            if (this.waitForAdvertisement)
                throw new CameraRefusedError('connect', 'Reopen the EOS Utility profile on the selected camera')
        }
        await super.connectTransport(device)
    }

    async connect(device?: DeviceDescriptor): Promise<void> {
        await this.stopPolling()
        this.clearCachedState()
        await this.connectTransport({ ...device, ...(this.vendorId && { vendorId: this.vendorId }) })

        await this.openFreshSession()
        const deviceInfo = await this.send(this.registry.operations.GetDeviceInfo, {})
        if (deviceInfo.code !== OK.code) throw new PTPResponseError(deviceInfo.code, 'Canon GetDeviceInfo failed')
        if (!deviceInfo.data) throw new PTPDecodeError('Canon GetDeviceInfo failed: no DeviceInfo dataset')
        this.prepareSession(deviceInfo.data)
        await this.setSessionMode('remote', true)
        await this.setSessionMode('event', true)
        await this.flushInitialEvents()
        this.startPolling()
    }

    async disconnect(): Promise<void> {
        await this.stopPolling()
        if (!this.transport.isConnected() || (this.transport.remoteSession && !this.supportedOperations)) {
            this.clearCachedState()
            return super.disconnect()
        }
        let failure: unknown
        for (const cleanup of [
            () => restoreAll('disconnect', this.focusRestoreSteps()),
            () => this.disableLiveView(),
            () => this.setSessionMode('remote', false),
            () => this.setSessionMode('event', false),
            () => super.disconnect(),
        ]) {
            try {
                await cleanup()
            } catch (error) {
                failure ??= error
            }
        }
        this.clearCachedState()
        if (failure) throw failure
    }

    /** EOS control sessions use the same id during connect and recovery. */
    protected override createSessionId(): number {
        return 1
    }

    override async recover(
        device?: DeviceDescriptor,
        options: CameraRecoveryOptions = {}
    ): Promise<CameraRecoveryReport> {
        if (this.propertyCache.get(this.registry.properties.CanonRecordStatus)?.current === 'CARD')
            throw new CameraUnsupportedError('recover', 'Stop the Canon recording before recovering its session')
        await this.stopPolling()
        await this.disconnect().catch(() => {})
        try {
            return await super.recover(device, options)
        } finally {
            this.clearCachedState()
        }
    }

    private prepareSession(info: DeviceInfo) {
        this.verifyRemotePeer(info)
        this.supportedOperations = new Set(info.operationsSupportedRaw)
        // The R8 Mark II advertises SetRemoteMode over PTP/IP but refuses both enable and
        // disable. Event mode alone provides controls, live view and capture on this transport.
        const r8MarkII = info.model.trim() === 'Canon EOS R8 Mark II'
        this.eventModeOnly = !!this.transport.remoteSession && r8MarkII
        this.unconfirmedLensOverride = r8MarkII && info.deviceVersion.trim() === '3-1.0.0'
        this.waitForAdvertisement = this.eventModeOnly
    }

    // This combination advertises both choices but never confirms Force Off over USB or PTP/IP.
    lensOverrideReadOnly(lensName?: string | null) {
        return this.unconfirmedLensOverride && lensName === 'RF24-50mm F4.5-6.3 IS STM'
    }

    private verifyRemotePeer(info: DeviceInfo) {
        const remote = this.transport.remoteSession
        if (!remote) return
        if (!canonVendor.manufacturer?.test(info.manufacturer))
            throw new CameraRefusedError('connect', 'The network endpoint did not identify as a Canon camera')
        if (remote.expectedSerialNumber !== undefined && info.serialNumber.trim() !== remote.expectedSerialNumber)
            throw new CameraRefusedError('connect', 'The Canon serial number differs from the selected camera')
    }

    protected override async verifyRecoveryState(information: DeviceInfo): Promise<void> {
        this.prepareSession(information)
        // GetDeviceInfo can answer while EOS controls still report SessionNotOpen.
        try {
            await this.setSessionMode('remote', true)
            await this.setSessionMode('event', true)
            await this.refreshEventProperties()
        } finally {
            await this.setSessionMode('remote', false)
            await this.setSessionMode('event', false)
        }
    }

    private clearCachedState(): void {
        this.nativeView = undefined
        this.lensFocalMM = null
        this.propertyCache.clear()
        this.unknownPropertyCache.clear()
        this.advertisedPropertyData.clear()
        this.supportedOperations = undefined
        this.eventModeOnly = false
        this.unconfirmedLensOverride = false
        this.liveViewEnabled = false
        this.liveViewOriginalOutput = undefined
        this.lastKeepAliveAttempt = undefined
        this.keepAliveUnavailable = false
        this.settingSignatures.clear()
    }

    async get<P extends PropertyDefinition>(property: P): Promise<CodecType<P['codec']>> {
        if (!property.access.includes('Get')) throw new Error(`Property ${property.name} is not readable`)
        const current = () => this.propertyCache.get(property)?.current
        if (current() === undefined && this.transport.isConnected?.()) {
            await this.withoutPolling(async () => {
                for (let attempt = 0; attempt < 10 && current() === undefined; attempt++) {
                    if (attempt > 0) await wait(50)
                    await this.refreshEventProperties()
                }
            })
        }
        const value = current()
        if (value === undefined)
            throw new Error(
                `Property ${property.name} (0x${property.code.toString(16)}) not found in cache. The camera may not support this property or event mode is not enabled.`
            )
        return value as CodecType<P['codec']>
    }

    async set<P extends PropertyDefinition>(property: P, value: CodecType<P['codec']>): Promise<void> {
        return this.withoutPolling(async () => {
            if (!property.access.includes('Set')) throw new Error(`Property ${property.name} is not writable`)
            const codec = this.resolveCodec(property.codec)
            const requestedValue = codec.encode(value)
            const isRequested = (encoded?: Uint8Array) =>
                encoded?.length === requestedValue.length &&
                encoded.every((byte, index) => byte === requestedValue[index])
            const encodedValue =
                this.advertisedPropertyData.get(property)?.find(encoded => {
                    try {
                        return isRequested(codec.encode(codec.decode(encoded).value))
                    } catch {
                        return false
                    }
                }) ?? requestedValue
            // Record is a command/state property: stop (0) may report standby (3).
            const verifyReadback =
                this.propertyCache.get(property)?.current !== undefined &&
                property.code !== this.registry.properties.CanonRecordStatus.code
            await this.sendPropertyValue(property, encodedValue)
            await wait(100)

            const deadline = Date.now() + 2000
            do {
                const events = await this.readEvents('property event readback')
                const current = this.propertyCache.get(property)?.current
                if (isRequested(current === undefined ? undefined : codec.encode(current))) return
                if (!verifyReadback && !events.length) return
                await wait(50)
            } while (Date.now() < deadline)
            // Acknowledged but never observed: report it unconfirmed, never resend it.
            throw new CameraOutcomeUnknownError(
                property.name,
                `Canon ${property.name} did not publish the requested value within 2 seconds`
            )
        })
    }

    /** One CanonSetPropValue; DeviceBusy means nothing was applied, so only that is sent again, briefly. */
    private async sendPropertyValue(property: PropertyDefinition, encodedValue: Uint8Array): Promise<void> {
        const data = new Uint8Array(Math.max(12, 8 + encodedValue.length))
        data.set(this.registry.codecs.uint32.encode(data.length), 0)
        data.set(this.registry.codecs.uint32.encode(property.code), 4)
        data.set(encodedValue, 8)
        for (let attempt = 1; ; attempt++) {
            try {
                const response = await this.send(this.registry.operations.CanonSetDevicePropValue, {}, data)
                this.assertResponseOk(response.code, `${property.name} write`)
                return
            } catch (error) {
                if ((error as { code?: number }).code !== DeviceBusy.code || attempt >= 5) throw error
                await wait(100)
            }
        }
    }

    /**
     * The standard DateTime where the body advertises it; otherwise EOS UTCTime (0xD17C, seconds since
     * 1970, UTC), which libgphoto2 writes for
     * "datetimeutc" (camlibs/ptp2/config.c `_put_UINT32_as_time`, 6d5c61ef). Only a body that publishes
     * UTCTime is tried; the write is sent once and confirmed from the clock it publishes next, which keeps
     * ticking. Not yet run on hardware (the R8 Mark II publishes 0xD113, 0xD17C and 0xD17D): a bench
     * safe-probe of UTCTime must confirm it before Canon clock support is claimed.
     */
    override async setClock(moment: Date): Promise<void> {
        if (!(await standardClockUnavailable(this))) return super.setClock(moment)
        const property = this.registry.properties.CanonUtcTime
        await this.withoutPolling(() => this.refreshEventProperties())
        if (this.propertyCache.get(property)?.current === undefined)
            throw new CameraUnsupportedError('setClock', canonClockUnpublished)
        const seconds = Math.floor(moment.getTime() / 1000)
        if (!Number.isSafeInteger(seconds) || seconds < 0 || seconds > 0xffffffff)
            throw new CameraRefusedError('setClock', 'Canon keeps its clock in seconds from 1970 to 2106')
        await this.withoutPolling(async () => {
            const startedAt = Date.now()
            try {
                await this.sendPropertyValue(property, this.registry.codecs.uint32.encode(seconds))
            } catch (error) {
                throw new CameraRefusedError('setClock', `The camera refused the new date and time: ${error instanceof Error ? error.message : String(error)}`)
            }
            const deadline = Date.now() + 2000
            do {
                await this.readEvents('clock readback')
                const shown = Number(this.propertyCache.get(property)?.current)
                const elapsedSeconds = (Date.now() - startedAt) / 1000
                if (shown >= seconds - 1 && shown <= seconds + 2 + elapsedSeconds) return
                await wait(50)
            } while (Date.now() < deadline)
            throw new CameraOutcomeUnknownError('setClock', 'The camera accepted the date and time but did not publish its new clock')
        })
    }

    /** Writes a named enum value; the codec rejects a name it does not define. */
    private setNamed<P extends PropertyDefinition>(property: P, value: string): Promise<void> {
        return this.set(property, value as CodecType<P['codec']>)
    }

    async setImageFormat(packed: number): Promise<void> {
        const { CanonImageFormatSd, CanonImageFormat } = this.registry.properties
        const property = [CanonImageFormatSd, CanonImageFormat].find(
            candidate => this.propertyCache.get(candidate)?.current !== undefined
        )
        if (!property) throw new Error('The attached Canon camera did not report a writable still-image format property')
        await this.set(property, canonImageFormatFromPacked(packed))
    }

    async setMovieFormat(key: string): Promise<void> {
        const property = this.registry.properties.CanonMovieFormat
        const advertised = this.getPropertyAllowedValues(property)?.find(candidate => candidate.key === key)
        if (!advertised) throw new Error(`Canon movie format ${key} was not advertised by the attached camera`)
        await this.set(property, advertised)
    }

    getNetworkState(): CanonNetworkState {
        const communicationMode = this.registry.properties.CanonNetworkCommunicationMode
        return {
            communicationMode: this.cachedOptionalNumber(communicationMode),
            communicationModeChoices: this.getPropertyAllowedValues(communicationMode),
            serverRegion: this.cachedOptionalNumber(this.registry.properties.CanonNetworkServerRegion),
            wftStatus: this.cachedOptionalNumber(this.registry.properties.CanonWftStatus),
        }
    }

    /** Request the saved EOS Utility connection. Discovery and identity checks follow USB removal. */
    async requestWifi(expectedSerialNumber: string): Promise<void> {
        const generation = this.sessionGeneration
        const info = await this.getInfo()
        const serial = expectedSerialNumber.trim()
        if (info.connection !== 'usb' || !serial || info.serialNumber?.trim() !== serial)
            throw new CameraRefusedError('requestCanonWifi', 'Connect the selected Canon camera over USB')
        if (info.model !== 'Canon EOS R8 Mark II' || info.firmware !== '3-1.0.0')
            throw new CameraUnsupportedError('requestCanonWifi', 'Start the EOS Utility profile on the camera')
        if ((await this.getRecordingState()) !== 'idle' || generation !== this.sessionGeneration)
            throw new CameraRefusedError('requestCanonWifi', 'An idle USB session is required')
        if (this.getNetworkState().communicationMode !== 0 || !this.hasSavedComputerProfile())
            throw new CameraRefusedError('requestCanonWifi', 'Select the saved EOS Utility connection on the camera')

        // This firmware lists only 0 over USB but confirms 1 in a property event before the handoff.
        await this.setNetworkCommunicationMode(1, true)
    }

    private hasSavedComputerProfile(): boolean {
        // The tested layout has a version 1 header with a selected profile and reconnect enabled.
        const header = this.unknownPropertyCache.get(0xd211)?.valueDataHex
        if (header !== '00000000010000000100000001000000') return false

        // Version 1 tables use 40-byte entries. Read only the valid flag and mode, never the name.
        const singleEntry = (code: number, slots: number, mode: number) => {
            const hex = this.unknownPropertyCache.get(code)?.valueDataHex
            if (hex?.length !== (8 + slots * 40) * 2) return false
            const data = new DataView(Uint8Array.from(hex.match(/../g) ?? [], pair => parseInt(pair, 16)).buffer)
            if (data.getUint32(0, true) !== slots || data.getUint32(4, true) !== 1) return false
            let found = false
            for (let offset = 8; offset < data.byteLength; offset += 40) {
                if (!data.getUint32(offset, true)) continue
                if (found || data.getUint32(offset + 36, true) !== mode) return false
                found = true
            }
            return found
        }
        return singleEntry(0xd212, 10, 1) && singleEntry(0xd213, 20, 2)
    }

    async setNetworkCommunicationMode(value: number, allowUnadvertised = false): Promise<void> {
        if (!Number.isInteger(value) || value < 0 || value > 0xffffffff)
            throw new Error(`Canon network communication mode must be a uint32, received ${value}`)
        const property = this.registry.properties.CanonNetworkCommunicationMode
        const advertised = this.getPropertyAllowedValues(property)
        if (!allowUnadvertised && advertised && !advertised.includes(value))
            throw new Error(`Canon network communication mode ${value} was not advertised by the attached camera`)
        await this.set(property, value)
    }

    /** Only the verified R6 III still-photo pair. Discovery never takes ownership of a physical dial. */
    releasedSoftwareDial(): number | undefined {
        const p = this.registry.properties, dial = this.propertyCache.get(p.CanonAeModeDial)
        return this.advertisesOperation(this.registry.operations.CanonSetModeDialDisable.code) &&
            this.propertyCache.get(p.CanonModelId)?.current === 0x80000518 &&
            this.listUnknownPropertyStates().some(s=>s.name==='FixedMovie' && s.rawValue===0) &&
            (dial?.current===2 || dial?.current===3) && dial.allowed?.length===1 && dial.allowed[0]===dial.current &&
            this.propertyCache.get(p.CanonAutoExposureMode)?.current===dial.current ? dial.current : undefined
    }

    async setSoftwareDial(target:number, original:number):Promise<void> {
        return this.withoutPolling(async()=>{
            const generation=this.sessionGeneration, live=()=>{
                if(this.sessionGeneration!==generation || this.sessionId===null) throw new CameraOutcomeUnknownError('exposureMode','Camera session changed during mode dial selection')
            }
            live();await this.refreshEventProperties();live()
            if((target!==2 && target!==3) || this.releasedSoftwareDial()!==original) throw new CameraRefusedError('exposureMode','Camera mode dial is no longer available')
            if(target===original)return
            const p=this.registry.properties, op=this.registry.operations.CanonSetModeDialDisable
            const toggle=async (Disabled:number)=>{live();const response=await this.send(op,{Disabled});this.assertResponseOk(response.code,op.name)}
            const observe=async(test:()=>boolean, message:string)=>{
                for(let i=0;i<16;i++){live();await this.refreshEventProperties();live();if(test())return;await wait(80)}
                throw new CameraOutcomeUnknownError('exposureMode',message)
            }
            try {
                await toggle(1)
                await observe(()=>this.getPropertyAllowedValues(p.CanonAeModeDial)?.includes(target)===true,'The camera did not offer the requested exposure mode')
                if(this.propertyCache.get(p.CanonAeModeDial)?.current!==original || this.propertyCache.get(p.CanonAutoExposureMode)?.current!==original)throw new CameraRefusedError('exposureMode','Exposure mode changed before selection')
                await this.sendPropertyValue(p.CanonAeModeDial,this.registry.codecs.uint16.encode(target))
                await observe(()=>this.propertyCache.get(p.CanonAeModeDial)?.current===target && this.propertyCache.get(p.CanonAutoExposureMode)?.current===target,'The camera did not confirm the new exposure mode')
            } finally {
                try {await toggle(0)}catch(e){throw new CameraOutcomeUnknownError('exposureMode',`Could not confirm release of the physical mode dial: ${e}`)}
            }
            await observe(()=>this.releasedSoftwareDial()===target,'Could not confirm exposure mode after releasing the physical dial')
        })
    }

    /** Enable manual exposure using the EOS remote AE property and verify its event readback. */
    async setManualExposureMode(): Promise<void> {
        const property = this.registry.properties.CanonAutoExposureMode
        if ((await this.get(property)) === MANUAL_EXPOSURE_MODE) return
        await this.set(property, MANUAL_EXPOSURE_MODE)
        if ((await this.get(property)) !== MANUAL_EXPOSURE_MODE) throw new Error('Canon did not confirm Manual exposure mode')
    }

    /** @internal Whether this session's DeviceInfo advertised an operation; unknown before connect. */
    advertisesOperation(code: number): boolean {
        return this.supportedOperations?.has(code) === true
    }

    override async observeControlStates(requested?: CameraControlId) {
        return observeCanonControls(this, requested)
    }

    override async writeControlValue(write: ControlWrite): Promise<void> {
        return writeCanonControl(this, write)
    }

    override async sendPhotoVideoMode(requested: PhotoVideoMode): Promise<void> {
        return requested === 'video' ? this.enterMovieMode() : this.leaveMovieMode()
    }

    async enterMovieMode(): Promise<void> {
        await this.selectMovieMode(this.registry.operations.CanonMovieSelectSwitchOn, 'movie-mode switch')
    }

    async leaveMovieMode(): Promise<void> {
        await this.selectMovieMode(this.registry.operations.CanonMovieSelectSwitchOff, 'movie-mode release')
    }

    /** Live-view/AF shutdown can briefly occupy the body; only this idempotent mode request is retried. */
    private async selectMovieMode(
        operation: CanonRegistry['operations']['CanonMovieSelectSwitchOn' | 'CanonMovieSelectSwitchOff'],
        action: string
    ): Promise<void> {
        if (this.supportedOperations) this.assertOperationSupported(operation.code)
        await this.withoutPolling(async () => {
            for (let attempt = 0; attempt < 4; attempt++) {
                const response = await this.send(operation, {})
                if (response.code === OK.code) return
                if (response.code !== DeviceBusy.code || attempt === 3) this.assertResponseOk(response.code, action)
                await wait(500)
            }
        })
    }

    /**
     * In photo mode a remote half-press answers whether the camera focused: 0 is `acquired`, 1 is
     * `not-acquired` (an EOS R8 Mark II, darkgrade01, 2026-12-08: sharp on the scene, defocused on a
     * blank wall, in AF-S and AF-C). In movie mode it answers 0 either way, and a timed DoAf hold
     * answers nothing, so those, and a body whose mode is not known, report `unknown`.
     */
    async performAutofocus(durationMilliseconds = 800): Promise<FocusResult> {
        return this.withoutPolling(async (): Promise<FocusResult> => {
            const timedHold = async () => {
                const response = await this.send(this.registry.operations.CanonDoAutofocus, {})
                if (response.code !== OK.code) return response.code
                try {
                    await wait(durationMilliseconds)
                } finally {
                    await this.send(this.registry.operations.CanonCancelAutofocus, {})
                }
                return 'unknown' as const
            }
            const photo = this.fixedMovie() === 0 && this.advertises(this.registry.operations.CanonRemoteReleaseOn)
            const held = photo ? undefined : await timedHold()
            if (held === 'unknown') return held
            // EOS DSLRs such as the 80D accept DoAf only in live view; a remote half-press is the AF-ON equivalent.
            const halfPress = await this.send(this.registry.operations.CanonRemoteReleaseOn, { ReleaseMode: 'FOCUS', AFMode: 'AF' })
            if (halfPress.code !== OK.code) {
                // In photo mode a body that refuses the half-press still gets the timed hold.
                const refused = photo ? await timedHold() : held
                if (refused === 'unknown') return refused
                throw new CameraRefusedError(
                    'autofocus',
                    `Canon autofocus returned 0x${refused?.toString(16)} and half-press returned 0x${halfPress.code.toString(16)}`
                )
            }
            try {
                if (halfPress.parameters?.[0] === CANON_RELEASE_RESULT_FOCUS_FAILED) return 'not-acquired'
                try {
                    assertCanonCaptureResult(halfPress.parameters, 'autofocus half press')
                } catch (error) {
                    throw new CameraRefusedError('autofocus', error instanceof Error ? error.message : String(error))
                }
                await wait(durationMilliseconds)
                return photo ? 'acquired' : 'unknown'
            } finally {
                await this.send(this.registry.operations.CanonRemoteReleaseOff, { ReleaseMode: 'FOCUS' })
            }
        })
    }

    async keepDeviceOn(): Promise<void> {
        this.assertOperationSupported(this.registry.operations.CanonKeepDeviceOn.code)
        await this.withoutPolling(async () => {
            const response = await this.send(this.registry.operations.CanonKeepDeviceOn, {})
            this.assertResponseOk(response.code, 'keep device on')
            this.lastKeepAliveAttempt = performance.now()
        })
    }

    /** Controls the session heartbeat without changing the body's saved power settings. */
    setKeepAliveEnabled(enabled: boolean): void {
        this.keepAliveEnabled = enabled
    }

    private async maintainKeepAlive(): Promise<void> {
        if (!this.keepAliveEnabled || this.keepAliveUnavailable || !this.advertises(this.registry.operations.CanonKeepDeviceOn))
            return
        const now = performance.now()
        // libgphoto2 config.c camera_keep_device_on: the EOS R8 needs KeepDeviceOn about every 10 s besides GetEvent.
        if (this.lastKeepAliveAttempt !== undefined && now - this.lastKeepAliveAttempt < 10_000) return
        this.lastKeepAliveAttempt = now
        const response = await this.send(this.registry.operations.CanonKeepDeviceOn, {})
        if (response.code === OperationNotSupported.code) this.keepAliveUnavailable = true
        this.assertResponseOk(response.code, 'automatic keep device on')
    }

    /** Explicit capability audit; some bodies require model-specific initialization before 0x9108. */
    async getExtendedDeviceInfo(): Promise<CanonExtendedDeviceInfo> {
        this.assertOperationSupported(this.registry.operations.CanonGetExtendedDeviceInfo.code)
        return this.withoutPolling(async () => {
            const response = await this.send(this.registry.operations.CanonGetExtendedDeviceInfo, {})
            this.assertResponseOk(response.code, 'extended device information')
            if (!response.data) throw new Error('Canon extended device information contains no dataset')
            return response.data
        })
    }

    async captureImage({
        autofocus = true,
        includeInfo = true,
        includeData = true,
    }: { includeInfo?: boolean; includeData?: boolean; autofocus?: boolean } = {}): Promise<CanonCapture> {
        if (typeof autofocus !== 'boolean') throw new Error('Canon capture autofocus must be true or false')
        let shutterSent = false
        let shutterRefusal: unknown
        const release = async (afMode: 'AF' | 'MF') => {
            const pressed = { FOCUS: false, SHUTTER: false }
            const attempted = { FOCUS: false, SHUTTER: false }
            let failure: unknown
            try {
                attempted.FOCUS = true
                const operation = this.registry.operations.CanonRemoteReleaseOn
                const focus = await this.send(operation, { ReleaseMode: 'FOCUS', AFMode: afMode })
                this.assertResponseOk(focus.code, `${afMode} focus press`)
                pressed.FOCUS = true
                assertCanonCaptureResult(focus.parameters, `${afMode} focus press`)
                await wait(afMode === 'AF' ? 1000 : 250)

                attempted.SHUTTER = shutterSent = true
                const shutter = await this.send(operation, { ReleaseMode: 'SHUTTER', AFMode: afMode })
                if (shutter.code !== OK.code) {
                    const answer = `Canon ${afMode} shutter press returned 0x${shutter.code.toString(16)}`
                    // DeviceBusy at an AF full press generally means the body could not lock focus.
                    shutterRefusal =
                        afMode === 'AF' && shutter.code === DeviceBusy.code
                            ? shutterRefused(
                                  new PTPResponseError(
                                      shutter.code,
                                      `The camera could not lock focus, so nothing was taken (${answer}); ` +
                                          'take the photo with autofocus false to release without focusing'
                                  )
                              )
                            : new PTPResponseError(shutter.code, answer)
                    throw shutterRefusal
                }
                pressed.SHUTTER = true
                try {
                    assertCanonCaptureResult(shutter.parameters, `${afMode} shutter press`)
                } catch (error) {
                    shutterRefusal = error
                    throw error
                }
            } catch (error) {
                failure = error
                throw error
            } finally {
                const cleanupErrors: unknown[] = []
                for (const ReleaseMode of ['SHUTTER', 'FOCUS'] as const) {
                    if (!pressed[ReleaseMode] && !(afMode === 'MF' && attempted[ReleaseMode])) continue
                    try {
                        const response = await this.send(this.registry.operations.CanonRemoteReleaseOff, { ReleaseMode })
                        this.assertResponseOk(response.code, `${ReleaseMode.toLowerCase()} release`)
                    } catch (error) {
                        cleanupErrors.push(error)
                    }
                }
                if (cleanupErrors.length)
                    throw new AggregateError(
                        failure ? [failure, ...cleanupErrors] : cleanupErrors,
                        `Canon shutter cleanup failed: ${[failure, ...cleanupErrors].filter(Boolean).map(String).join('; ')}`
                    )
            }
        }
        const capture = () => this.withoutPolling(() => release(autofocus ? 'AF' : 'MF'))
        const pressShutter = async () => {
            try {
                await capture()
            } catch (error) {
                const refused =
                    !shutterSent ||
                    (shutterRefusal !== undefined &&
                        (error === shutterRefusal ||
                            (error instanceof AggregateError && error.errors.includes(shutterRefusal))))
                throw refused ? shutterRefused(error) : shutterOutcomeUnknown(error)
            }
        }
        if (!includeInfo && !includeData) {
            await pressShutter()
            return {}
        }
        await this.withoutPolling(() => this.refreshEventProperties())
        const watch = this.watchAddedObjects(name => CANON_STILL_FILE.test(name))
        try {
            await pressShutter()
            // The shutter was accepted: an unconfirmed or untransferred still is an unknown outcome, never a retry.
            return await afterShutterRelease(async () => {
                const added = await watch.next(8000, 'still image')
                const image = added.find(file => /\.jpe?g$/i.test(file.info.filename)) ?? added[0]!
                const info = image.info
                const size = info.objectCompressedSize
                if (!Number.isSafeInteger(size) || size <= 0 || size > 100 * 1024 * 1024)
                    throw new Error('Canon captured-image size is invalid or exceeds the 100 MiB transfer bound')
                const data = includeData ? await this.getObject(image.handle, size) : undefined
                if (data && data.length !== size)
                    throw new Error('Canon captured-image transfer length does not match its metadata')
                return { ...(includeInfo && { info }), ...(data && { data }), objectHandle: image.handle }
            })
        } finally {
            watch.stop()
        }
    }

    async sendStartRecording(): Promise<void> {
        await this.enableLiveView()
        await this.set(this.registry.properties.CanonRecordStatus, 'CARD')
    }

    /**
     * EDSDK 13.20.21 MultiCamCui CameraModel::RecStart prepares SaveTo_Camera.
     * PTP card IDs are body-specific (libgphoto2 camera_canon_eos_update_capture_target).
     * Only replace host routing with an advertised card value, and restore after recording.
     */
    async prepareRecordingDestination(): Promise<() => Promise<void>> {
        const property = this.registry.properties.CanonCaptureDestination
        const original = this.propertyCache.get(property)?.current
        if (original !== 4) return async () => {}
        const choices = this.getPropertyAllowedValues(property)
        // Prefer the card value physically verified on the R8/R6; otherwise libgphoto2's advertised-choice fallback.
        const card = choices?.includes(2) ? 2 : choices?.find(value => value > 0 && value !== 4)
        if (card === undefined)
            throw new Error('Canon is routing captures to host memory and did not advertise a card destination')
        let restored = false
        const restore = async () => {
            if (restored) return
            await this.set(property, original)
            restored = true
        }
        try {
            await this.set(property, card)
        } catch (error) {
            try {
                await restore()
            } catch (cleanup) {
                throw new AggregateError([error, cleanup], 'Canon card preparation failed and its destination could not be restored')
            }
            throw error
        }
        return restore
    }

    /** Enables host EVF output, preserving the body's existing output for stop/disconnect. */
    async startLiveView(): Promise<void> {
        this.assertOperationSupported(this.registry.operations.CanonGetViewfinderData.code)
        await this.withoutPolling(() => this.enableLiveView())
    }

    async stopLiveView(): Promise<void> {
        await this.withoutPolling(() => this.disableLiveView())
    }

    async prepareNativeLiveView(): Promise<PreparedLiveView> {
        await this.startLiveView()
        const view = this.nativeView = Symbol()
        return {
            recipe: { operation: this.registry.operations.CanonGetViewfinderData.code, parameters: [0x200000, 0, 0], maxDataLength: 0x200000,
                busyCodes: [DeviceBusy.code, this.registry.responses.ObjectNotReady.code], layout: { kind: 'segments', littleEndian: true,
                    headerBytes: 8, lengthAt: 0, typeAt: 4, imageTypes: [1, 9, 11], metadataTypes: [4, 8, 19, 30, 33] } },
            audioMeters: bytes => this.nativeView === view ? canonAudioMeters({ segments: canonSegments(bytes) }) : undefined,
            focusFrames: bytes => {
                const segments = canonSegments(bytes)
                if (this.nativeView === view) this.noteLensFrame(segments)
                return canonFocusFrames({ segments })
            },
            stop: async () => { if (this.nativeView === view) await this.stopLiveView() },
        }
    }

    async captureViewfinderFrame(): Promise<CanonLiveViewFrame> {
        this.assertOperationSupported(this.registry.operations.CanonGetViewfinderData.code)
        return this.withoutPolling(async () => {
            await this.enableLiveView()
            for (let attempt = 0; attempt < 30; attempt++) {
                const response = await this.send(
                    this.registry.operations.CanonGetViewfinderData,
                    { Size: 0x00200000, Reserved1: 0, Reserved2: 0 },
                    undefined,
                    0x00200000
                )
                if (response.code === OK.code && response.data?.image) {
                    this.noteLensFrame(response.data.segments)
                    return response.data
                }
                if (response.code !== DeviceBusy.code && response.code !== this.registry.responses.ObjectNotReady.code)
                    this.assertResponseOk(response.code, 'viewfinder read')
                await wait(100)
            }
            throw new Error('Canon live-view frame was not ready after 30 attempts')
        })
    }

    async captureLiveView({ includeData = true } = {}): Promise<{ info?: ObjectInfo; data?: Uint8Array }> {
        if (!includeData) return {}
        return { data: (await this.captureViewfinderFrame()).image }
    }

    /** Preview magnification only; accepted magnifications depend on the attached body. */
    async setLiveViewZoom(magnification: 1 | 5 | 6 | 10 | 15): Promise<void> {
        if (![1, 5, 6, 10, 15].includes(magnification)) throw new Error('Invalid Canon live-view magnification')
        this.assertOperationSupported(this.registry.operations.CanonViewfinderZoom.code)
        await this.withoutPolling(async () => {
            await this.enableLiveView()
            const response = await this.send(this.registry.operations.CanonViewfinderZoom, { Magnification: magnification })
            this.assertResponseOk(response.code, 'live-view zoom')
            for (let attempt = 0; attempt < 10; attempt++) {
                const zoomState = (await this.captureViewfinderFrame()).segments.find(segment => segment.type === 4)?.data
                const view = zoomState?.length === 4 && new DataView(zoomState.buffer, zoomState.byteOffset, 4)
                if (view && view.getUint32(0, true) === magnification) return
                await wait(100)
            }
            throw new Error(`Canon did not apply live-view zoom ${magnification}`)
        })
    }

    async getLiveViewPosition(): Promise<CanonLiveViewPosition> {
        const position = canonLiveViewPosition(await this.captureViewfinderFrame())
        if (!position) throw new Error('Canon live-view position metadata is unavailable')
        return position
    }

    /** Position the live-view crop and return its observed origin, including camera rounding. */
    async setLiveViewPosition(x: number, y: number): Promise<CanonLiveViewPosition> {
        if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0)
            throw new Error('Canon live-view coordinates must be nonnegative integers')
        this.assertOperationSupported(this.registry.operations.CanonViewfinderPosition.code)
        return this.withoutPolling(async () => {
            const before = await this.getLiveViewPosition()
            if (x < before.minimumX || y < before.minimumY || x > before.maximumX || y > before.maximumY)
                throw new Error('Canon live-view position is outside the measured crop bounds')
            // DeviceBusy applies nothing (as for a property write), so only it is sent again, briefly: an R8 II and an
            // R6 III answered it once each during resetFocusPoint (darkgrade01/02, 2026-12-02).
            let result = await this.send(this.registry.operations.CanonViewfinderPosition, { X: x, Y: y })
            for (let attempt = 0; result.code === DeviceBusy.code && attempt < 5; attempt++) {
                await wait(100)
                result = await this.send(this.registry.operations.CanonViewfinderPosition, { X: x, Y: y })
            }
            this.assertResponseOk(result.code, 'live-view position')
            // Bodies round the origin to their own grid: the R6 III by a few units (2786 -> 2788), the 80D (3-1.0.3) to
            // about 32 (2204, 1171 -> 2208, 1150, Mac 2026-12-01). A sixteenth of the box covers both; a stale frame or an
            // ignored 200-unit pan is still farther than that from the request.
            const toleranceX = Math.max(4, Math.ceil(before.width / 16))
            const toleranceY = Math.max(4, Math.ceil(before.height / 16))
            for (let attempt = 0; attempt < 15; attempt++) {
                const position = await this.getLiveViewPosition()
                if (Math.abs(position.x - x) <= toleranceX && Math.abs(position.y - y) <= toleranceY) return position
                await wait(100)
            }
            throw new Error(`Canon did not apply live-view position (${x}, ${y})`)
        })
    }

    async panLiveView(direction: 'up' | 'down' | 'left' | 'right', step = 200): Promise<CanonLiveViewPosition> {
        if (!['up', 'down', 'left', 'right'].includes(direction) || !Number.isInteger(step) || step < 1 || step > 1000)
            throw new Error('Invalid Canon live-view pan direction or step')
        return this.withoutPolling(async () => {
            const position = await this.getLiveViewPosition()
            if (position.magnification === 1) throw new Error('Magnify Canon live view before panning')
            const x = position.x + (direction === 'left' ? -step : direction === 'right' ? step : 0)
            const y = position.y + (direction === 'up' ? -step : direction === 'down' ? step : 0)
            return this.setLiveViewPosition(
                Math.max(position.minimumX, Math.min(position.maximumX, x)),
                Math.max(position.minimumY, Math.min(position.maximumY, y))
            )
        })
    }

    /** Whether this session's DeviceInfo advertised the operation. */
    advertises(operation: { code: number }): boolean {
        return this.supportedOperations?.has(operation.code) ?? false
    }

    private assertOperationSupported(code: number): void {
        if (!this.supportedOperations?.has(code))
            throw new Error(`Canon operation 0x${code.toString(16)} was not advertised by the attached camera`)
    }

    private getEvents() {
        return this.send(this.registry.operations.CanonGetEventData, {}, undefined, 50000)
    }

    private async readEvents(action: string): Promise<CanonEventRecord[]> {
        const response = await this.getEvents()
        this.assertResponseOk(response.code, action)
        const events = Array.isArray(response.data) ? response.data : []
        this.processEvents(events)
        return events
    }

    private assertResponseOk(code: number, action: string): void {
        if (code !== OK.code) throw new PTPResponseError(code, `Canon ${action} returned 0x${code.toString(16)}`)
    }

    async sendStopRecording(): Promise<void> {
        const property = this.registry.properties.CanonRecordStatus
        const deadline = Date.now() + 5000
        let stopRequested = false
        for (;;) {
            // Reconnecting can find an already finalized movie; a missing property is never idle proof.
            await this.readEvents('recording state readback')
            const current = this.propertyCache.get(property)?.current
            // EOS reports 3 (legacy label SDRAM) in movie standby after reconnect; only NONE/standby prove Record ended.
            if (current === 'NONE' || current === 'SDRAM') return
            if (Date.now() >= deadline) throw new Error('Canon did not confirm recording stopped within 5 seconds')
            if (!stopRequested) {
                try {
                    await this.set(property, 'NONE')
                    stopRequested = true
                } catch (error) {
                    if ((error as { code?: number }).code !== DeviceBusy.code) throw error
                }
            }
            await wait(250)
        }
    }

    getPropertyAllowedValues<P extends PropertyDefinition>(property: P): CodecType<P['codec']>[] | undefined {
        return this.propertyCache.get(property)?.allowed as CodecType<P['codec']>[] | undefined
    }

    /** EOS bodies report a level (0xd111) where the standard BatteryLevel gives no percentage. */
    override async readPower() {
        const standard = await readStandardPower(this)
        if (standard?.percent !== undefined) return standard
        return normalizeCameraPower('canon', [...this.listPropertyStates(), ...this.listUnknownPropertyStates()])
    }

    listPropertyStates(): CanonPropertyState[] {
        return [...this.propertyCache.entries()]
            .filter(([, state]) => state.current !== undefined || state.unrecognized?.value !== undefined)
            .map(([{ code, name, description, access }, state]) => ({
                code,
                name,
                description,
                access,
                value: state.current,
                ...(state.allowed ? { allowedValues: [...state.allowed] } : {}),
                ...(state.unrecognized && { unrecognized: { ...state.unrecognized } }),
            }))
            .sort((left, right) => left.code - right.code)
    }

    listUnknownPropertyStates(): CanonUnknownPropertyState[] {
        return [...this.unknownPropertyCache.entries()]
            .map(([code, state]) => {
                const codeHex = `0x${code.toString(16).padStart(4, '0')}`
                return { code, codeHex, name: CANON_PROPERTY_NAMES[code], ...state }
            })
            .sort((left, right) => left.code - right.code)
    }

    private cachedOptionalNumber(property: PropertyDefinition): number | undefined {
        const value = this.propertyCache.get(property)?.current
        return typeof value === 'number' ? value : undefined
    }

    /** Enabling checks the answer; disabling is best effort. */
    private async setSessionMode(mode: 'remote' | 'event', enabled: boolean): Promise<void> {
        if (mode === 'remote' && this.eventModeOnly) return
        const value = enabled ? 'ENABLE' : 'DISABLE'
        const response =
            mode === 'remote'
                ? await this.send(this.registry.operations.CanonSetRemoteMode, { RemoteMode: value })
                : await this.send(this.registry.operations.CanonSetEventMode, { EventMode: value })
        if (enabled) this.assertResponseOk(response.code, `${mode}-mode initialization`)
    }

    /** Shares a value Slate could not name with its raw number; never fails event processing. */
    private recordUnrecognizedValue(property: number, raw: number, choice: boolean): void {
        this.recordProtocol({ type: 'unrecognized-value', vendorId: VendorIDs.CANON, property, dataType: 6, raw, choice })
    }

    private processEvents(events: CanonEventRecord[], emitGenericEvents = true): void {
        const lensName = () => this.unknownPropertyCache.get(CANON_LENS_NAME)?.valueDataHex
        const previousLens = lensName(), previouslyPositioned = this.hasPowerZoomPosition()
        let settingsChanged = false
        for (const event of events) {
            if (event.object && emitGenericEvents) this.emitter.emit('eos:cardChanged', undefined)
            if (event.object) for (const watcher of this.addedObjectWatchers) watcher(event.object)
            if (event.rawData)
                for (const listener of this.rawEventListeners) listener({ code: event.code, data: event.rawData.slice() })
            const parameters = event.parameters.map(Number)
            if (emitGenericEvents) this.handleEvent({ code: event.code, parameters, transactionId: 0 })
            const [propertyCode, rawValue] = parameters
            if (event.code === 0xc189 && propertyCode !== undefined) {
                const prior = propertyCode === CANON_LENS_NAME ? lensName() : undefined
                this.recordValue(event, propertyCode, rawValue)
                // Do not let the previous lens authorize a drive. Only a subsequent position restores eligibility.
                if (propertyCode === CANON_LENS_NAME && prior !== lensName()) {
                    this.lensFocalMM = null
                    if (prior !== undefined) this.unknownPropertyCache.delete(CANON_POWER_ZOOM_POSITION)
                }
            }
            const announcesChoices = event.allowedValueData !== undefined || event.allowedValues !== undefined
            if (event.code === 0xc18a && propertyCode !== undefined && announcesChoices)
                this.recordChoices(event, propertyCode)
            if (propertyCode === undefined) continue
            const { CanonRecordStatus, CanonAvailableShots } = this.registry.properties
            const status = propertyCode === CanonRecordStatus.code ? 'recordingChanged' : propertyCode === CanonAvailableShots.code ? 'cardChanged' : propertyCode === 0xd111 ? 'batteryChanged' : undefined
            if (!status && !CANON_SETTING_CODES.has(propertyCode)) continue
            if (!this.settingRecordChanged(event, propertyCode)) continue
            if (!status) settingsChanged = true
            else if (emitGenericEvents) this.emitter.emit(`eos:${status}`, undefined)
        }
        // The inspector consumes the settled batch. A motor moving between valid positions does not change its controls.
        if (emitGenericEvents && (settingsChanged || previousLens !== lensName() || previouslyPositioned !== this.hasPowerZoomPosition()))
            for (const listener of this.settingsListeners) listener()
    }

    /**
     * EOS repeats value and choice records it has already sent, so a setting counts as changed only
     * when its bytes differ from the last ones seen. The first observation after connect is a baseline.
     */
    private settingRecordChanged(event: CanonEventRecord, code: number): boolean {
        if (event.code !== 0xc189 && event.code !== 0xc18a) return false
        const bytes =
            event.code === 0xc189
                ? event.valueData && bytesToHex(event.valueData)
                : (event.allowedValueData?.map(bytesToHex) ?? event.allowedValues?.map(String))?.join(',')
        if (bytes === undefined) return false
        const key = `${event.code}:${code}`
        const previous = this.settingSignatures.get(key)
        this.settingSignatures.set(key, bytes)
        return previous !== undefined && previous !== bytes
    }

    private findProperty(code: number): PropertyDefinition | undefined {
        return Object.values(this.registry.properties).find(property => property.code === code)
    }

    private recordValue(event: CanonEventRecord, code: number, rawValue: number | undefined): void {
        const property = this.findProperty(code)
        const rememberRaw = (encoded?: Uint8Array) =>
            this.unknownPropertyCache.set(code, {
                ...this.unknownPropertyCache.get(code),
                rawValue,
                valueDataHex: encoded && bytesToHex(encoded),
            })
        if (!property) return void rememberRaw(event.valueData)
        const codec = this.resolveCodec(property.codec)
        const encoded = event.valueData ?? (rawValue === undefined ? undefined : this.registry.codecs.uint32.encode(rawValue))
        if (!encoded) return
        const existing = this.propertyCache.get(property)
        const choices = existing?.unrecognized?.choices
        let current: PropertyValue
        try {
            current = codec.decode(encoded).value
        } catch {
            // A value outside an older enum table stays visible with its raw value, read-only, without a decoded current.
            const unrecognized = { ...(choices && { choices }), value: canonRawLabel(encoded) }
            this.propertyCache.set(property, { allowed: existing?.allowed, unrecognized })
            rememberRaw(encoded)
            if (encoded.length === 4) this.recordUnrecognizedValue(code, this.registry.codecs.uint32.decode(encoded).value, false)
            return
        }
        // A newer decoded observation supersedes the raw fallback for this property only.
        this.unknownPropertyCache.delete(code)
        this.propertyCache.set(property, { current, allowed: existing?.allowed, ...(choices && { unrecognized: { choices } }) })
    }

    private recordChoices(event: CanonEventRecord, code: number): void {
        const property = this.findProperty(code)
        if (!property) {
            this.unknownPropertyCache.set(code, {
                ...this.unknownPropertyCache.get(code),
                allowedValues: event.allowedValues ? [...event.allowedValues] : undefined,
                allowedValueDataHex: event.allowedValueData?.map(bytesToHex),
            })
            return
        }
        const codec = this.resolveCodec(property.codec)
        const uint32 = this.registry.codecs.uint32
        const encodedAllowed = event.allowedValueData ?? event.allowedValues!.map(raw => uint32.encode(raw))
        this.advertisedPropertyData.set(property, encodedAllowed.map(encoded => encoded.slice()))
        const rejected: string[] = []
        const allowed = encodedAllowed.flatMap(encoded => {
            try {
                return [codec.decode(encoded).value]
            } catch {
                rejected.push(canonRawLabel(encoded))
                if (encoded.length === 4) this.recordUnrecognizedValue(code, uint32.decode(encoded).value, true)
                return []
            }
        })
        const existing = this.propertyCache.get(property)
        const value = existing?.unrecognized?.value
        const unrecognized = { ...(value !== undefined && { value }), ...(rejected.length > 0 && { choices: rejected }) }
        const hasUnrecognized = Object.keys(unrecognized).length > 0
        this.propertyCache.set(property, { current: existing?.current, allowed, ...(hasUnrecognized && { unrecognized }) })
    }

    /**
     * Each poll is scheduled only after the previous one finishes: setInterval does not wait for an async
     * callback, so slow polls would stack up faster than the bus drains them and starve other operations.
     */
    private startPolling(intervalMilliseconds = 200): void {
        if (this.pollingSuspensions) {
            this.resumePolling = true
            return
        }
        if (this.polling) return
        this.polling = true
        this.pollingLoop = this.runPollingLoop(intervalMilliseconds)
    }

    private async runPollingLoop(intervalMilliseconds: number): Promise<void> {
        while (this.polling) {
            try {
                await this.maintainKeepAlive()
                if (!this.polling) return
                // GetEvent is destructive: a response already read is always processed, even when a
                // pause or stopPolling began during it (both wait for this loop, so it precedes them).
                const response = await this.getEvents()
                if (Array.isArray(response.data) && response.data.length > 0) this.processEvents(response.data)
            } catch {}
            if (!this.polling) return
            await wait(intervalMilliseconds)
        }
    }

    private async stopPolling(): Promise<void> {
        this.resumePolling = false
        this.polling = false
        await this.pollingLoop
        this.pollingLoop = undefined
    }

    /** The initial dump takes a few rounds; a camera that never drains its queue must not stall connect(). */
    private async flushInitialEvents(): Promise<void> {
        let emptyRounds = 0
        for (let round = 0; round < MAXIMUM_INITIAL_EVENT_ROUNDS; round++) {
            const response = await this.getEvents()
            this.assertResponseOk(response.code, 'initial event readback')
            if (Array.isArray(response.data) && response.data.length > 0) {
                this.processEvents(response.data, false)
                continue
            }
            if (this.propertyCache.size > 0 || ++emptyRounds >= 6) break
            await wait(100)
        }
    }

    private async enableLiveView(): Promise<void> {
        if (this.liveViewEnabled) return
        const original = await this.get(this.registry.properties.CanonLiveViewMode)
        if (original === 'NONE' || original === 'CAMERA') {
            this.liveViewOriginalOutput = original
            await this.set(this.registry.properties.CanonLiveViewMode, this.#liveViewQuality === 'Low' ? 'CAMERA_AND_HOST_MEDIUM' : 'CAMERA_AND_HOST')
        }
        this.liveViewEnabled = true
    }

    /** Chooses the computer's live-view picture size, for a live view that is on (its camera screen kept) and the next one. */
    async setLiveViewQuality(quality: 'High' | 'Low'): Promise<void> {
        this.#liveViewQuality = quality
        await this.withoutPolling(async () => {
            const output = await this.get(this.registry.properties.CanonLiveViewMode)
            if (output === 'NONE' || output === 'CAMERA') return
            const screen = output.startsWith('CAMERA_AND_')
            const wanted = quality === 'High' ? (screen ? 'CAMERA_AND_HOST' : 'HOST') : screen ? 'CAMERA_AND_HOST_MEDIUM' : 'HOST_MEDIUM'
            if (output !== wanted) await this.set(this.registry.properties.CanonLiveViewMode, wanted)
        })
    }

    private async disableLiveView(): Promise<void> {
        this.nativeView = undefined
        this.noteLensFrame([])
        if (this.liveViewOriginalOutput !== undefined)
            await this.set(this.registry.properties.CanonLiveViewMode, this.liveViewOriginalOutput)
        this.liveViewOriginalOutput = undefined
        this.liveViewEnabled = false
    }

    #video?: ReturnType<typeof recordingCapability>

    /** EOS GetEvent records: a setting's value or choices changed, or a new file reached the card. */
    override subscribe(event: CameraEventName, handler: CameraEventHandler): () => void {
        if (event !== 'settingsChanged' && event !== 'mediaAdded') {
            const stop = super.subscribe(event, handler)
            if (event === 'disconnected') return stop
            this.emitter.on(`eos:${event}`, handler)
            return () => { this.emitter.off(`eos:${event}`, handler); stop() }
        }
        const listeners = event === 'settingsChanged' ? this.settingsListeners : this.addedObjectWatchers
        const listener = () => handler()
        listeners.add(listener)
        return () => listeners.delete(listener)
    }

    /**
     * Collects the files the camera announces from now on (ObjectAddedEx/Ex64/Ex64LFN), so a capture
     * or a clip is confirmed by the camera's own event rather than by diffing the card. Each
     * announced handle is named by its ObjectInfo, since the record layouts differ between bodies.
     */
    private watchAddedObjects(accept: (filename: string) => boolean) {
        const announced: CanonAddedObject[] = []
        const watcher = (object: CanonAddedObject) => announced.push(object)
        const recordsSeen = new Set<number>()
        const recordWatcher = (event: CanonRawEvent) => {
            if (event.code !== 0xc189 && event.code !== 0xc18a) recordsSeen.add(event.code)
        }
        this.addedObjectWatchers.add(watcher)
        this.onRawEvent(recordWatcher)
        const stop = () => {
            this.addedObjectWatchers.delete(watcher)
            this.offRawEvent(recordWatcher)
        }
        const matched: AddedFile[] = []
        const unreadable: string[] = []
        const named = new Set<number>()
        const nameAnnounced = async () => {
            for (const object of announced) {
                if (named.has(object.handle)) continue
                named.add(object.handle)
                try {
                    const info = await this.addedObjectInfo(object)
                    if (accept(info.filename)) matched.push({ handle: object.handle, info })
                } catch (error) {
                    unreadable.push(`0x${object.handle.toString(16)}: ${error instanceof Error ? error.message : String(error)}`)
                }
            }
        }
        const evidence = () => {
            const records = [...recordsSeen].map(code => `0x${code.toString(16)}`).join(', ') || 'none'
            return `other event records seen: ${records}${unreadable.length ? `; unreadable objects ${unreadable.join('; ')}` : ''}`
        }
        /** Polls GetEvent (reads only) until a matching file is announced; never repeats a command. */
        const next = async (timeoutMilliseconds: number, description: string): Promise<AddedFile[]> => {
            const deadline = Date.now() + timeoutMilliseconds
            for (;;) {
                await nameAnnounced()
                if (matched.length) return [...matched]
                if (Date.now() >= deadline)
                    throw new Error(
                        `The camera announced no new ${description} within ${timeoutMilliseconds / 1000} seconds (${evidence()})`
                    )
                await this.withoutPolling(() => this.refreshEventProperties())
                await nameAnnounced()
                if (!matched.length) await wait(Math.min(250, Math.max(0, deadline - Date.now())))
            }
        }
        return { stop, next }
    }

    /** One ObjectInfo lookup for an announced file: its card id, name and size. */
    private async addedObjectInfo(object: CanonAddedObject): Promise<ObjectInfo> {
        const response = await this.send(this.registry.operations.GetObjectInfo, { ObjectHandle: object.handle })
        this.assertResponseOk(response.code, 'new object information')
        if (!response.data) throw new Error('Canon new object metadata is missing')
        return response.data
    }

    async autofocus(): Promise<FocusResult> {
        return this.performAutofocus(CANON_FOCUS_DURATION_MILLISECONDS)
    }

    private hasPowerZoomPosition(): boolean {
        // EDSDK Evf_PowerZoom_CurPosition is one UInt32. A choice list or an opaque dataset is not a position.
        return this.unknownPropertyCache.get(CANON_POWER_ZOOM_POSITION)?.valueDataHex?.length === 8
    }

    /**
     * Why power zoom cannot be driven now, or undefined. A power-zoom lens or adapter gives the power-zoom position
     * (0xD055, EDSDK Evf_PowerZoom_CurPosition) a value; an R6 Mark III with an RF24-105 F4 L reported it with none
     * (2026-12-03). Built from EDSDK 13.21.10 and libgphoto2, not yet run on a power-zoom lens.
     */
    private powerZoomUnavailable(): string | undefined {
        if (!this.supportedOperations?.has(this.registry.operations.CanonDrivePowerZoom.code)) return 'The camera does not advertise DrivePowerZoom'
        if (!this.hasPowerZoomPosition())
            return 'Power zoom needs a power-zoom lens or adapter; the attached lens reports no power-zoom position'
    }

    /** Starts power zoom (in is tele) and returns; it stops after ZOOM_SAFETY_STOP_MILLISECONDS by itself. */
    async startZoom(direction: ZoomDirection, options: ZoomOptions): Promise<void> {
        const stopsAtStart = this.#powerZoom.stops
        requireZoom(direction, options?.speed)
        await this.refreshEventProperties()
        const unavailable = this.powerZoomUnavailable()
        if (unavailable) throw new CameraUnsupportedError('startZoom', unavailable)
        await this.withoutPolling(() => this.#powerZoom.start('startZoom', direction, options.speed, stopsAtStart))
    }

    /** Sent whenever a zoom this session started may be moving, or a power-zoom lens is attached; unsupported otherwise. */
    async stopZoom(): Promise<void> {
        await this.#powerZoom.stop(async () => {
            await this.refreshEventProperties()
            const unavailable = this.powerZoomUnavailable()
            if (unavailable) throw new CameraUnsupportedError('stopZoom', unavailable)
        })
    }

    /**
     * One DriveLens step (EDSDK DriveLensEvf) with host live view on, which the drive needs. On the
     * R6 Mark III's RF24-105 in AF-S, Far3 x8 defocused a mid-distance subject and Near3 x8 then
     * sharpened the foreground (2026-12-03 live-view frames). EOS reports no focus position, so the
     * end of the lens's travel is never claimed.
     */
    async nudgeFocus(direction: FocusDirection, size: FocusStepSize): Promise<FocusNudge> {
        requireNudge(direction, size)
        const operation = this.registry.operations.CanonDriveLens
        for (const needed of [operation, this.registry.operations.CanonGetViewfinderData])
            if (!this.supportedOperations?.has(needed.code))
                throw new CameraUnsupportedError('nudgeFocus', `The camera does not advertise ${needed.name}, which a focus step needs`)
        const step = CANON_FOCUS_STEPS[size] | (direction === 'far' ? 0x8000 : 0)
        const response = await this.withoutPolling(async () => {
            await this.enableLiveView()
            return this.sendRetryingWhileBusy(operation, { Step: step }).catch(error => {
                throw new CameraOutcomeUnknownError('nudgeFocus', `The focus step was not confirmed: ${error instanceof Error ? error.message : String(error)}`)
            })
        })
        if (response.code !== OK.code) throw new CameraRefusedError('nudgeFocus', `The camera refused the focus step: ${this.responseDescription(response.code)}`)
        await wait(CANON_FOCUS_SETTLE_MILLISECONDS)
        return { atLimit: false }
    }

    /**
     * EOS has one rectangle for the AF point and the magnify frame (EDSDK Evf_ZoomPosition, "the
     * focus and zoom border"). At 1x live view, moving it moves the AF point; the camera reads it back.
     */
    async setFocusPoint(x: number, y: number, options: FocusPointOptions): Promise<void> {
        requirePoint(x, y)
        await this.usePositionedFocusArea()
        await this.placeFocusFrame('setFocusPoint', x, y)
        if (options.autofocus) await this.performAutofocus(CANON_FOCUS_DURATION_MILLISECONDS)
    }

    /**
     * Wide, Zone, Face and Tracking areas place their own frame and ignore a host position, so a
     * focus point first switches to an advertised single point (or spot) and remembers the area.
     */
    private async usePositionedFocusArea(): Promise<void> {
        const property = this.registry.properties.CanonLiveViewAutofocusMode
        if (!this.propertyCache.has(property)) return
        const area = String(await this.get(property))
        if (CANON_POSITIONED_AF_AREAS.includes(area)) return
        const offered = (this.getPropertyAllowedValues(property) ?? []).map(String)
        const point = CANON_FOCUS_POINT_AREAS.find(candidate => offered.includes(candidate))
        if (!point) throw new CameraUnsupportedError('setFocusPoint', `The camera offers no single-point focus area from ${area}`)
        const changes = await this.focusPointChanges()
        await this.set(property, point).catch(error => focusFailure('setFocusPoint', error))
        changes.changed(property.name, area, point)
    }

    /** Recentres a host-positioned frame (also right while magnified), then puts back the area a focus point replaced. */
    async resetFocusPoint(): Promise<void> {
        const property = this.registry.properties.CanonLiveViewAutofocusMode
        await this.focusPointChanges()
        await restoreAll('resetFocusPoint', [
            async () => {
                const area = this.propertyCache.has(property) ? String(await this.get(property)) : undefined
                if (area === undefined || CANON_POSITIONED_AF_AREAS.includes(area))
                    await this.placeFocusFrame('resetFocusPoint', 0.5, 0.5)
            },
            ...this.focusRestoreSteps(),
        ])
    }

    /** The AF area a focus point replaced, put back where the body still shows the one it chose. */
    private focusRestoreSteps(): (() => Promise<void>)[] {
        const property = this.registry.properties.CanonLiveViewAutofocusMode
        return this.focusChanges.restoreSteps(
            async () => String(await this.get(property)),
            (_name, value) => this.setNamed(property, value)
        )
    }

    /** This body's focus-point record, joined by its serial number once the body has been identified. */
    private async focusPointChanges(): Promise<FocusPointChanges> {
        const info = await this.getInfo().catch(() => undefined)
        if (info) this.focusChanges.identify(info)
        return this.focusChanges
    }

    settingWritten(id: CameraControlId): void {
        if (id === 'focusArea') this.focusChanges.forget(this.registry.properties.CanonLiveViewAutofocusMode.name)
    }

    private async placeFocusFrame(operation: 'setFocusPoint' | 'resetFocusPoint', x: number, y: number) {
        const { CanonGetViewfinderData, CanonViewfinderPosition } = this.registry.operations
        const missing = [CanonGetViewfinderData, CanonViewfinderPosition].filter(definition => !this.advertises(definition))
        if (missing.length)
            throw new CameraUnsupportedError(
                operation,
                `The camera does not advertise ${missing.map(definition => definition.name).join(', ')}`
            )
        const position = await this.getLiveViewPosition()
        if (operation === 'setFocusPoint' && position.magnification !== 1)
            throw new CameraUnsupportedError(operation, 'Canon places a focus point only in unmagnified live view')
        const visibleWidth = position.maximumX - position.minimumX + position.width
        const visibleHeight = position.maximumY - position.minimumY + position.height
        const clamp = (value: number, minimum: number, maximum: number) => Math.max(minimum, Math.min(maximum, value))
        const originX = clamp(Math.round(position.minimumX + x * visibleWidth - position.width / 2), position.minimumX, position.maximumX)
        const originY = clamp(Math.round(position.minimumY + y * visibleHeight - position.height / 2), position.minimumY, position.maximumY)
        await this.setLiveViewPosition(originX, originY).catch(error => focusFailure(operation, error))
    }

    /** Still mode for a body in movie mode, then a release confirmed by the camera's object-added event. */
    async takePhoto(request: PhotoRequest): Promise<ConfirmedPhotoFile> {
        return classified(async confirmed => {
            this.refuseUnsupportedPhotoOptions(request)
            // ObjectAddedEx names a card photo, so `download: false` changes nothing here.
            const wantsData = request.destination === 'computer'
            const capture = await this.withMode('still', async () => {
                const captured = await this.captureImage({ autofocus: request.autofocus, includeInfo: true, includeData: wantsData })
                confirmed()
                return captured
            })
            return cardObjectFile(capture, wantsData, request.includeInfo)
        })
    }

    /** The picture and the AF frames the camera draws on it (`canonFocusFrames`); EOS sends no on-screen overlay. */
    async getLiveViewFrame({ overlay }: { overlay: boolean }): Promise<LiveViewFrame> {
        if (overlay) throw new CameraUnsupportedError('getLiveViewFrame', overlayUnsupported)
        const frame = await this.captureViewfinderFrame()
        return { jpeg: requireImage(frame.image), focusFrames: canonFocusFrames(frame) }
    }

    private video() {
        return (this.#video ??= recordingCapability(this.recordingSteps()))
    }

    async getRecordingState(): Promise<CameraRecordingState> {
        return this.video().getRecordingState()
    }

    /** TempStatus from a fresh event read; a body that never reports it does not say. */
    async getOverheating(): Promise<Overheating> {
        await this.refreshEventProperties()
        const raw = this.unknownPropertyCache.get(CANON_TEMP_STATUS)?.rawValue
        const level = raw === undefined ? undefined : CANON_OVERHEATING_LEVELS[raw]
        if (!level) throw new CameraUnsupportedError('getOverheating', 'This camera does not report whether it is overheating')
        return { level }
    }

    async startRecording(): Promise<void> {
        return this.video().startRecording()
    }

    async stopRecording(): Promise<Clip> {
        return this.video().stopRecording()
    }

    private recordingSteps(): VendorRecording {
        let clipWatch: ReturnType<CanonCamera['watchAddedObjects']> | undefined
        return {
            ...cardSteps(this, this.requireOwner()),
            readState: async () => {
                await this.refreshEventProperties()
                const state = this.listPropertyStates().find(state => state.name === 'CanonRecordStatus')?.value
                return state === 'CARD' ? 'recording' : state === 'NONE' || state === 'SDRAM' ? 'idle' : 'unknown'
            },
            checkCard: async () => {
                const cards = await readCameraStorages(this)
                if (!cards.some(card => card.writable && card.freeBytes > 0))
                    throw new CameraRefusedError('startRecording', 'Insert a writable memory card with free space before recording')
            },
            prepare: async () => {
                const restore = await this.openMovieMode()
                return async () => {
                    clipWatch?.stop()
                    clipWatch = undefined
                    await restore()
                }
            },
            listHandles: async () => new Set<number>(),
            findClip: async () => {
                const watch = clipWatch
                if (!watch) throw new Error('No Canon recording was watched for its clip')
                try {
                    const [movie] = await watch.next(clipFinalizationMilliseconds, 'movie')
                    const info = movie!.info
                    const reference = objectMediaReference(movie!.handle, info)
                    const { sizeBytes } = reference
                    return {
                        mediaId: encodeMediaId(reference),
                        name: info.filename,
                        ...(sizeBytes !== undefined && { sizeBytes }),
                    }
                } finally {
                    watch.stop()
                    if (clipWatch === watch) clipWatch = undefined
                }
            },
            sendStart: () => {
                clipWatch = this.watchAddedObjects(name => mediaKind(name) === 'clip')
                return this.sendStartRecording()
            },
            sendStop: () => this.sendStopRecording(),
        }
    }

    private fixedMovie(): number | undefined {
        const value = this.unknownPropertyCache.get(FIXED_MOVIE)?.rawValue
        return value === 0 || value === 1 ? value : undefined
    }

    private exposureSnapshot(): ExposureSnapshot {
        const states = this.listPropertyStates()
        const read = (name: string) => states.find(state => state.name === name)?.value
        const values = new Map<ExposureProperty, string>()
        for (const name of exposureProperties) if (read(name) !== undefined) values.set(name, String(read(name)))
        return { mode: Number(read('CanonAutoExposureMode')), values }
    }

    /** Movie-select On/Off can reset manual exposure to the dial; put back each advertised value and verify it. */
    private async restoreExposure(before: ExposureSnapshot): Promise<void> {
        if (before.mode !== MANUAL_EXPOSURE_MODE) return
        await this.setManualExposureMode()
        for (const [name, value] of before.values) {
            const find = () => this.listPropertyStates().find(state => state.name === name)
            const state = find()
            if (String(state?.value) === value) continue
            // Studio launch: a mode that does not offer the other mode's exposure value takes the nearest one it
            // does offer (a 1/5 s photo shutter records at movie mode's slowest) instead of refusing Record. A value
            // that is not a number (white balance) has no nearest: the camera's own choice stands.
            let target = value
            if (!state?.allowedValues?.map(String).includes(value)) {
                const nearest = nearestAdvertised(state?.allowedValues, value)
                if (nearest === undefined || String(state?.value) === nearest) continue
                target = nearest
            }
            await this.setNamed(this.registry.properties[name], target)
            if (String(find()?.value) !== target) throw new Error(`Canon ${name} readback changed during the movie-mode transition`)
        }
    }

    /**
     * Mode selection can be acknowledged before it takes effect. When the body reports FixedMovie,
     * its fresh event readback is polled until it shows the mode, before a release, Record or
     * restoration proceeds; a body without it waits the settle time for movie mode only.
     *
     * FixedMovie reading back is not readiness: the R6 III's autofocus photo straight after it failed
     * 3 of 3 (shutter result 0x1, resetFocusPoint 0x2019) when the settle was dropped (bench,
     * 2026-11-26), and EOS reports no other readiness signal. So a readback never returns before
     * MODE_SETTLE_MILLISECONDS from the selection.
     */
    private async settleMovieMode(expected: 0 | 1, requiresReadback: boolean): Promise<void> {
        if (!requiresReadback) {
            if (expected === 1) await wait(MODE_SETTLE_MILLISECONDS)
            return
        }
        const settled = Date.now() + MODE_SETTLE_MILLISECONDS
        // As patient as the fixed settle and the readback it was followed by together.
        const deadline = settled + 2000
        do {
            await this.withoutPolling(() => this.refreshEventProperties())
            if (this.fixedMovie() === expected) {
                const remaining = settled - Date.now()
                if (remaining > 0) await wait(remaining)
                return
            }
            await wait(100)
        } while (Date.now() < deadline)
        throw new Error(`Canon did not confirm ${expected === 1 ? 'Movie' : 'Photo'} mode after selection`)
    }

    override readonly captureOptions = { memory: false, withoutAutofocus: true, rawCompression: false }

    /**
     * Holds still mode across one capture and its transfer, then puts the operator's movie mode and
     * manual exposure back. A body whose physical selector holds movie mode cannot take a photo: that
     * is reported as unsupported before any shutter command is sent. @internal
     */
    override async withMode<Result>(_required: BodyMode, action: () => Promise<Result>): Promise<Result> {
        if (this.fixedMovie() !== 1) return action()
        const before = this.exposureSnapshot()
        const stillMode = {
            apply: async () => {
                await this.leaveMovieMode()
                await this.settleMovieMode(0, true).catch(() => {
                    throw new CameraUnsupportedError(
                        'takePhoto',
                        'Set the Canon body’s physical still/movie selector to Photo; it retained movie mode after the remote Photo command'
                    )
                })
            },
            restore: async () => {
                if (this.fixedMovie() !== 1) {
                    await this.enterMovieMode()
                    await this.settleMovieMode(1, true)
                }
                await this.restoreExposure(before)
            },
        }
        return holdModes([stillMode], action, 'movie mode')
    }

    /**
     * Holds movie mode across operator-controlled start and stop: card destination first, then movie
     * select with the photo's manual exposure copied across. Resolves to the restore, which runs
     * only after a confirmed idle. Movie sound stays as the operator or setAudioRecording left it.
     */
    private async openMovieMode(): Promise<() => Promise<void>> {
        const snapshot = (phase: StatePhase) => this.recordStateSnapshot('recording', phase)
        snapshot('before-prepare')
        const before = this.exposureSnapshot()
        const observed = this.fixedMovie()
        const requiresReadback = observed !== undefined
        let entered = false
        let restoreDestination: (() => Promise<void>) | undefined
        const restore = async () => {
            try {
                if (entered) {
                    await this.leaveMovieMode()
                    await this.settleMovieMode(0, requiresReadback)
                    await this.restoreExposure(before)
                    entered = false
                }
                await restoreDestination?.()
            } catch (error) {
                snapshot('failure')
                throw error
            } finally {
                snapshot('after-cleanup')
            }
        }
        try {
            restoreDestination = await this.prepareRecordingDestination()
            if (observed !== 1) {
                await this.enterMovieMode()
                entered = true
                await this.settleMovieMode(1, requiresReadback)
            }
            await this.restoreExposure(before)
            snapshot('after-prepare')
        } catch (error) {
            snapshot('failure')
            try {
                await restore()
            } catch (cleanup) {
                throw new AggregateError([error, cleanup], 'Canon recording preparation and restoration failed')
            }
            throw error
        }
        return restore
    }

    override async availability(
        operation: CameraOperationName,
        capabilities: CameraCapabilities
    ): Promise<OperationAvailability | undefined> {
        const operations = this.registry.operations
        if (operation === 'setClock' && this.propertyCache.get(this.registry.properties.CanonUtcTime)?.current !== undefined)
            return supported
        if (operation === 'setFocusPoint' || operation === 'resetFocusPoint')
            return operationsAdvertised(capabilities, [operations.CanonGetViewfinderData, operations.CanonViewfinderPosition])
        if (operation === 'autofocus') {
            const advertised = capabilities.advertisedOperations
            const focusOperations = [operations.CanonDoAutofocus.code, operations.CanonRemoteReleaseOn.code]
            return !advertised || focusOperations.some(code => advertised.includes(code))
                ? supported
                : unsupported('The camera advertises neither DoAf nor a remote half-press')
        }
        if (operation === 'getLiveViewFrame')
            return { supported: true, options: { overlay: { supported: false, reason: overlayUnsupported } } }
        if (operation === 'nudgeFocus')
            return operationsAdvertised(capabilities, [operations.CanonGetViewfinderData, operations.CanonDriveLens])
        if (operation === 'startZoom' || operation === 'stopZoom') {
            const unavailable = this.powerZoomUnavailable()
            return unavailable ? unsupported(unavailable) : supported
        }
        return super.availability(operation, capabilities)
    }
}
