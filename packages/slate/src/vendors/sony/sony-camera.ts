import type { PreparedLiveView } from '@camera/native-live-view'
import type { PhotoVideoMode } from '@camera/settings/values'
import { CameraConfirmationError } from '@camera/confirmation'
import type {
    CameraCapabilities,
    CameraControlId,
    CameraControlInputs,
    CameraControlState,
    CameraRecordingState,
    OperationAvailability,
    UnrecognizedValues,
} from '@camera/controls'
import {
    ZOOM_SAFETY_STOP_MILLISECONDS,
    type CameraEventHandler,
    type CameraEventName,
    type Clip,
    type ConnectOptions,
    type ConfirmedPhotoFile,
    type FocusFrame,
    type FocusPointOptions,
    type FocusResult,
    type LiveViewFrame,
    type MediaChunkHandler,
    type MediaItem,
    type PhotoRequest,
    type FocusDirection,
    type FocusNudge,
    type FocusStepSize,
    type ZoomDirection,
    type ZoomOptions,
    type ZoomSpeed,
    type CameraOperationName,
    type Overheating,
} from '@camera/driver'
import { CameraClipNotFoundError, CameraOutcomeUnknownError, CameraRefusedError, CameraUnsupportedError } from '@camera/errors'
import type { ExposureContext } from '@camera/exposure-time'
import { Logger } from '@core/logger'
import {
    PTPDecodeError,
    PTPDisconnectedError,
    PTPProtocolError,
    PTPRecoveryRequiredError,
    PTPResponseError,
    PTPTimeoutError,
} from '@core/ptp-errors'
import { recognizedDescriptorValues } from '@ptp/datasets/device-prop-desc-dataset'
import { ObjectInfo } from '@ptp/datasets/object-info-dataset'
import { getDatatypeByCode } from '@ptp/definitions/datatype-definitions'
import { DeviceBusy, OK, SessionAlreadyOpen } from '@ptp/definitions/response-definitions'
import { VendorIDs } from '@ptp/definitions/vendor-ids'
import type { CodecType } from '@ptp/types/codec'
import type { PropertyDefinition } from '@ptp/types/property'
import type { EventDefinition } from '@ptp/types/event'
import type { EventParams, OperationParams, OperationResponse } from '@ptp/types/type-helpers'
import type { OperationDefinition } from '@ptp/types/operation'
import { DeviceDescriptor } from '@transport/interfaces/device.interface'
import { TransportInterface } from '@transport/interfaces/transport.interface'
import { controlValueNames } from '@vendors/control-properties'
import type { MediaCapability, VideoCapability } from '@vendors/generic/capability-groups'
import { FocusPointChanges, holdModes, restoreAll, type BodyMode, type ModeChange } from '@vendors/generic/body-mode'
import { GenericCamera, type PhotoOption } from '@vendors/generic/generic-camera'
import { reportingRefusals } from '@vendors/generic/ptp-object-index'
import { normalizeCameraPower } from '@vendors/power-reading'
import {
    cardSteps,
    classified,
    clipFinalizationMilliseconds,
    describedFile,
    operationsAdvertised,
    overlayUnsupported,
    requireImage,
    requireNudge,
    requirePoint,
    supported,
    unsupported,
} from '@vendors/generic/generic-operations'
import { recordingCapability, type VendorRecording } from '@vendors/generic/recording-lifecycle'
import { afterPossibleRelease, afterShutterRelease, computerOnlyFile, shutterOutcomeUnknown, shutterRefused } from '@vendors/generic/shutter-outcome'
import { createSonyRegistry, type SonyRegistry } from '@vendors/registry'
import { parseSonyContentInfoList, SonyContentListError, type SonyContentInfoList } from '@vendors/sony/content-info-list'
import type { SonyExtendedDeviceInfo } from '@vendors/sony/datasets/sdi-ext-device-info-dataset'
import { sonyDescriptorCodec, type SonyDevicePropDesc } from '@vendors/sony/datasets/sdi-ext-device-prop-info-dataset'
import { sonyVendor } from '@vendors/sony/vendor'
import { parseLiveViewDataset } from '@vendors/sony/datasets/sony-live-view-dataset'
import { completePreview } from '@vendors/generic/jpeg-end'
import { parseOsdImageDataset, parseOsdMetaInfo, type OsdImageMetaInfo } from '@vendors/sony/datasets/sony-osd-image-dataset'
import { sonyAdvertisedCounterpart, sonyExposureProgramKind, sonyPhotoProgramBeforeFlexible } from '@vendors/sony/exposure-program'
import { parseSonyFocalFrameInfo, type SonyFocalFrame } from '@vendors/sony/focal-frame-info'
import { sonyFocalLengthMillimetres, sonyLens } from '@vendors/sony/lens'
import { sonyControlProperties, sonyMovieControlProperties, sonyShutterMapping } from '@vendors/sony/control-properties'
import { sonyPhotoVideoModeState } from '@vendors/photo-video-mode'
import { propertyWithCode, writeObservedProperty, type ControlObservation, type ControlWrite } from '@vendors/generic/control-observation'
import { minimumZoomTravel, SONY_ZOOM_MOTION, ZoomMovement, type ZoomMotion } from '@vendors/sony/zoom-motion'
import { HeldZoom, requireZoom } from '@vendors/generic/held-zoom'
import { findSonyCardItem, sonyMediaCapability, type SonyMediaCapability, type SonyNewestContent } from '@vendors/sony/media'
import { openSonyRecordingMode, sonyStillMode } from '@vendors/sony/photo-mode'
import { readSonyPtpRecordingState } from '@vendors/sony/ptp-video-recording'
import { sonyStorageCanRecord } from '@vendors/sony/card-storage'

/** Card-index event type for a new file (bench, α7 V, 2026-11-24); other types are not mapped. */
const SONY_CONTENT_ADDED_EVENT_TYPE = 1
/** How long Sony's card index may take to list a photo its camera already announced. */
const SONY_CARD_INDEX_TIMEOUT_MS = 10_000
/** How long autofocus and a photo wait for focus: an ILCE-7M3 showed it 697 to 1487 ms after the half-press (2027-01-01). */
const SONY_FOCUS_TIMEOUT_MILLISECONDS = 3_000
/** How long autofocus holds the half-press in a movie program or in manual focus, where the body reports no focus. */
const SONY_UNREPORTED_FOCUS_HOLD_MILLISECONDS = 800
/**
 * How long after a half-press a focused status can still be the one from before it. An ILCE-7M3 kept the old status
 * for up to 807 ms after a new press. A body can also never clear it: after this time the status is current.
 */
const SONY_EARLIER_FOCUS_LIMIT_MILLISECONDS = 1_500
/** PC Save Image Size (0xD268) at the original: the computer's copy of a photo saved to both is the card's file. */
const SONY_PC_SAVE_ORIGINAL = 0x01
/**
 * A host's memory of a setting this driver changes on a body for a session and writes back at disconnect (PC Save
 * Image Size), kept where it outlives the process: Studio keeps it in its preferences, by camera, and sets
 * `globalThis.__darkgradeHeldSettings` for the camera it is about to open. The driver writes the person's value there
 * before it changes the setting and clears it once the value is back on the body. A session that ended without a
 * disconnect (the cable pulled, the process killed) leaves it there, and the next connect puts the body back. Unset,
 * nothing is remembered and such a session leaves the body as it was changed.
 */
export interface HeldSettings {
    read(code: number): string | number | undefined
    write(code: number, value: string | number | undefined): void
}
/** A host whose memory fails is a host without one: never a reason for a photo or a connect to fail. */
const heldSettings = {
    read(code: number): string | number | undefined {
        try {
            return (globalThis as { __darkgradeHeldSettings?: HeldSettings }).__darkgradeHeldSettings?.read(code)
        } catch {
            return undefined
        }
    },
    write(code: number, value: string | number | undefined): void {
        try {
            ;(globalThis as { __darkgradeHeldSettings?: HeldSettings }).__darkgradeHeldSettings?.write(code, value)
        } catch {
            // Not remembered: as on a host with no memory.
        }
    },
}
/**
 * The two-stage release's timing, the same over native PTP and the Remote SDK: S1 is held this long
 * before S2 when autofocus is skipped, and S2 this long before release. Until the body offers a
 * readiness read for either, they stay fixed (bench timings, libgphoto2's camera_sony_capture).
 */
export const SONY_HALF_PRESS_DWELL_MILLISECONDS = 500
export const SONY_FULL_PRESS_HOLD_MILLISECONDS = 35
const SONY_DEFAULT_SPOT = 'Flexible Spot M'
/** Lock-on AF areas on current bodies (0x02xx), Tracking Flexible Spot on older ones (0x03xx); Slate's canonical names say Tracking too. */
const SONY_TRACKING_PREFIXES = ['Lock on AF ', 'Tracking '] as const
/** After this long without an overlay request, the next frame switches the camera's overlay output off. */
const OVERLAY_IDLE_MILLISECONDS = 2_000
/**
 * A landing within this distance of the requested focal length counts as arrived: ZoomDistance
 * reports whole millimetres (the a6700's descriptor says 100 µm steps; its values never have them).
 */
const ZOOM_ARRIVAL_TOLERANCE_MILLIMETRES = 1
/** Between focal-length reads while the lens moves (each read itself takes about 80 ms on the a6700). */
const ZOOM_POLL_MILLISECONDS = 20
/** No focal-length change for this long means the lens reached the end of its range. */
const ZOOM_STALL_MILLISECONDS = 800
/** How long a movement against the last one waits for the lens to start: it may first take up gear backlash. */
const ZOOM_REVERSAL_MILLISECONDS = 2500
/**
 * After stopping, the reading must hold still for this long, longer than the 160–250 ms between
 * new ZoomDistance values (a repeated report can be stale)...
 */
const ZOOM_STILL_MILLISECONDS = 400
/** ...within this long; for this long after a stop, a focal-length reading not seen to hold still is not trusted. */
const ZOOM_SETTLE_MILLISECONDS = 2500
/** Movements in one zoomTo: a medium one, then slow ones that land or reposition. */
const ZOOM_PASSES = 6
/** A movement the bench's lens would take this far or farther says how fast this lens goes at its speed. */
const ZOOM_RATE_JUDGED_MILLIMETRES = 3
/** The lens starts moving about this long after the camera accepts the zoom command (as in zoom-motion.ts). */
const ZOOM_MOTOR_START_MILLISECONDS = 50
/**
 * Slower than this share of the bench rate, zoomTo moves up a speed: the FX2 with the FE PZ 16-35mm F4 G drives
 * about 0.8 mm/s at speed 1, 3.9 at speed 4 and 13–15 at speed 8 (bench, 2026-12-09), against the a6700's 13
 * at speed 1, and at speed 1 every movement stopped after half a millimetre.
 */
const ZOOM_SLOW_LENS_FRACTION = 0.4
/** Beyond this distance a medium movement first brings the lens close; nearer, every movement is slow. */
const ZOOM_MEDIUM_SPEED_DISTANCE_MILLIMETRES = 25
/** The medium movement aims this far short of the target (its coast varies by several millimetres). */
const ZOOM_MEDIUM_SHORT_MILLIMETRES = 6
/** Past the target, the lens backs off to this far short of it and approaches again the same way. */
const ZOOM_REPOSITION_MILLIMETRES = 3
const zoomUnavailableReason = 'The camera reports remote zoom unavailable with this lens and mode'
const focusAreaLockedReason = 'The camera reports its focus area unavailable in its current mode, so no focus point can be placed'
const noAreaPositionReason = 'This camera does not list the AF-area position control (0xd2dc), so Slate cannot place a focus point'
const focusModeLockedReason = 'The camera locks its focus mode now. For a photo without autofocus, set the camera or the lens to manual focus'
const noSaveDestinationReason = 'This camera does not report its save destination (0xd222), which Slate sets for each photo'
const noFocalLengthReason = 'The lens does not report its focal length, so zoomTo cannot confirm where it lands'
const SONY_LIVE_VIEW_OBJECT_HANDLE = 0xffffc002
/** Zoom Position (0xD214): an incremental property, so its state reports it writable. */
const SONY_ZOOM_CONTROL_CODE = 0xd214
/** Properties whose state carries the descriptor's numeric range (Zoom Speed Range bounds the zoom speed; the audio level is a range). */
const rangedPropertyNames: ReadonlySet<string> = new Set(['ColorTemperature', 'ZoomSpeed', 'AudioInputMasterLevel'])
const SONY_DATE_TIME_RESULT_TIMEOUT_MS = 5_000
const SONY_CONTENT_LIST_LIMIT = 1000
/** Each further card-index page starts this far before the newest creation time already read. */
const SONY_CONTENT_LIST_OVERLAP_MS = 2_000
const SONY_CONTENT_LIST_MAX_PAGES = 64
const SONY_CONTENT_LIST_MAX_BYTES = 64 * 1024 * 1024
const SONY_CONTENT_PREVIEW_MAX_BYTES = 8 * 1024 * 1024
/** Sony's CameraStatusError, and how long a card-index read waits before asking once more. */
const SONY_CAMERA_STATUS_ERROR = 0xa106
const SONY_CAMERA_STATUS_SETTLE_MS = 500
const SONY_DATE_TIME_RESULTS: Record<number, string> = {
    0: 'invalid',
    2: 'parameter error',
    3: 'exclusion error (the camera is busy)',
    4: 'system error',
}

/** "20261111T001530.0-0700": local wall time with tenths of a second and the UTC offset. */
export function sonyDateTimeString(moment: Date): string {
    const pad = (value: number, width = 2): string => String(value).padStart(width, '0')
    const offsetMinutes = -moment.getTimezoneOffset()
    const sign = offsetMinutes >= 0 ? '+' : '-'
    const absolute = Math.abs(offsetMinutes)
    return (
        `${moment.getFullYear()}${pad(moment.getMonth() + 1)}${pad(moment.getDate())}` +
        `T${pad(moment.getHours())}${pad(moment.getMinutes())}${pad(moment.getSeconds())}` +
        `.${Math.floor(moment.getMilliseconds() / 100)}` +
        `${sign}${pad(Math.floor(absolute / 60))}${pad(absolute % 60)}`
    )
}
// SDIO_ControlDevice (0x9207) codes captured from the Camera Remote SDK on the ILCE-6700 (bench).
/** Zoom Operation: int8 signed speed, positive tele, negative wide, 0 stops. */
const SONY_ZOOM_OPERATION_CODE = 0xd2dd
/**
 * Near/Far (SDK CrControlCode_NearFar): an int16 step, -7 to 7, positive far. Three +7 steps on an a6700
 * focused at 1.43 m and three -7 at 0.42 m (EXIF FocusDistance2); an FX2 took +1, +3, +7 as moves of about
 * 370, 2400 and the rest of its travel (darkgrade01/02, 2026-12-02). Moves only in MF or DMF.
 */
const SONY_NEAR_FAR_CODE = 0xd2d1
const SONY_FOCUS_STEPS: Record<FocusStepSize, number> = { small: 1, medium: 3, large: 7 }
const SONY_FOCUS_SETTLE_MS = 600
const nudgeNeedsManualFocus = 'Sony moves focus by a step only in MF or DMF: set Focus Mode to MF or DMF first'
/** AF area position: uint32 (x << 16 | y) on a 640x480 grid. */
const SONY_AF_AREA_POSITION_CODE = 0xd2dc
const SONY_AF_AREA_X_MAX = 639
const SONY_AF_AREA_Y_MAX = 479
/** CameraButtonFunction: uint32 (button << 16 | action), press 2 and release 1; the body rejects RemoteKey codes. */
const SONY_CAMERA_BUTTON_FUNCTION_CODE = 0xd309
const SONY_CAMERA_BUTTON_PRESS = 0x0002
const SONY_CAMERA_BUTTON_RELEASE = 0x0001
/** Upper 16 bits of the CameraButtonFunction payload (Camera Remote SDK CrCameraButtonFunction). */
export const SONY_CAMERA_BUTTONS = {
    up: 0x01,
    down: 0x02,
    left: 0x03,
    right: 0x04,
    enter: 0x05,
    menu: 0x06,
    multiSelectorUp: 0x07,
    multiSelectorDown: 0x08,
    multiSelectorLeft: 0x09,
    multiSelectorRight: 0x0a,
    multiSelectorEnter: 0x0b,
    fn: 0x10,
    playback: 0x11,
    delete: 0x12,
    mode: 0x13,
    c1: 0x14,
    c2: 0x15,
    c3: 0x16,
    c4: 0x17,
    c5: 0x18,
    c6: 0x19,
    movie: 0x1a,
    ael: 0x1b,
    afOn: 0x1c,
    home: 0x1d,
    display: 0x20,
    c7: 0x21,
    back: 0x22,
    thumbnail: 0x23,
} as const
export type SonyCameraButton = keyof typeof SONY_CAMERA_BUTTONS
/** The first OSD frame after enabling OsdImageMode (0xd207) arrives within ~0.4 s. */
const SONY_OSD_ENABLE_SETTLE_MS = 500
/** Access Denied: for live view, "no new frame yet, ask again". */
const SONY_ACCESS_DENIED = 0x200f
/** Live view runs at up to 30 fps: wait up to a few frame times for the next before giving up. */
const SONY_LIVE_VIEW_NEXT_FRAME_TIMEOUT_MS = 150
/** Ask for the next frame this long before it's due, so a frame never waits for us. */
const SONY_LIVE_VIEW_EARLY_MS = 1.5
/** Between "not ready" answers; keeps a camera that refuses instantly from being asked in a tight loop. */
const SONY_LIVE_VIEW_RETRY_MS = 2
const SONY_LIVE_VIEW_MAX_RETRY_MS = 8
/** Frame intervals averaged to predict the next frame (about a third of a second at 30 fps). */
const SONY_LIVE_VIEW_INTERVAL_SAMPLES = 9
/** Intervals outside this range (pauses, focus moves) say nothing about the camera's frame rate. */
const SONY_LIVE_VIEW_INTERVAL_MIN_MS = 15
const SONY_LIVE_VIEW_INTERVAL_MAX_MS = 70
const SONY_CONTROL_SETTLE_TIMEOUT_MS = 3_000
/** How long a released shutter may take to announce its image, beyond the exposure itself. */
const SONY_CAPTURE_TIMEOUT_MS = 15_000
/** The longest timed exposure Sony's shutter-speed property names is 30"; anything above is not trusted. */
const SONY_LONGEST_TIMED_EXPOSURE_MS = 60_000

/**
 * A ShutterSpeed (0xD20D) raw value as milliseconds of exposure: numerator in the high 16 bits,
 * denominator in the low (10" is 100/10, 1/250 is 1/250). Bulb (0) and the "no value" pattern
 * (0xFFFFFFFF) are 0, so callers keep their plain wait.
 */
export function sonyExposureMs(raw: unknown): number {
    if (typeof raw !== 'number' || !Number.isInteger(raw) || raw <= 0 || raw >= 0xffffffff) return 0
    const numerator = Math.floor(raw / 0x10000)
    const denominator = raw % 0x10000
    if (numerator === 0 || denominator === 0) return 0
    const ms = (numerator / denominator) * 1000
    return ms <= SONY_LONGEST_TIMED_EXPOSURE_MS ? ms : 0
}

/**
 * The wait for a released shutter's image: the plain wait, plus the exposure and, for long
 * exposure noise reduction, a dark frame as long again (Sony takes one after exposures of 1" and
 * longer when it is on, and the setting is not in every body's inventory).
 */
export function sonyCaptureTimeoutMs(exposureMs: number): number {
    return SONY_CAPTURE_TIMEOUT_MS + 2 * Math.ceil(exposureMs)
}
/** How long an exposure mode waits for the settings it hands over (see awaitExposureHandover). */
const SONY_EXPOSURE_HANDOVER_MS = 1_500
/**
 * A photo/video switch waits longer, and for the settings to stay writable this long: the bench a6700,
 * back from Movie Manual to Manual, showed shutter speed and aperture writable, then read-only again
 * within about 100 ms, then writable.
 */
const SONY_PHOTO_VIDEO_HANDOVER_MS = 3_000
const SONY_PHOTO_VIDEO_HOLD_MS = 400
/** The settings each exposure mode leaves to the photographer. */
const EXPOSURE_HANDOVER: Partial<Record<string, readonly ('shutterSpeed' | 'aperture')[]>> = {
    Manual: ['shutterSpeed', 'aperture'],
    'Aperture priority': ['aperture'],
    'Shutter priority': ['shutterSpeed'],
}
const SONY_TRANSFER_MODE_MAXIMUM_ATTEMPTS = 20
/** The α6700 can acknowledge but ignore a movie-button transition sooner than this after the last. */
const SONY_MOVIE_BUTTON_INTERVAL_MS = 1_500
const SONY_MOMENTARY_CONTROLS =
    /ShutterReleaseButton|ShutterHalfReleaseButton|S1S2Button|SetLiveViewEnable|SetPostViewEnable|MovieRecButton/i
/** Initiator versions announced in SDIO_GetExtDeviceInfo, newest first; 2.00 is the ILCE-7M2 generation. */
const SONY_INITIATOR_VERSIONS = ['3.00', '2.00'] as const
type SonyInitiatorVersion = (typeof SONY_INITIATOR_VERSIONS)[number]

export interface SonyPropertyState {
    code: number
    codeHex: string
    name: string
    description: string
    value: number | bigint | string
    rawValue: number | bigint | string
    allowedValues?: Array<number | bigint | string>
    allowedRawValues?: Array<number | bigint | string>
    writable: boolean
    enabled: boolean
    sonyEnabledFlag: number
    sonyGetSetFlag: number
    range?: { minimum: number; maximum: number; step: number }
    unrecognized?: UnrecognizedValues
}

type RawValue = number | bigint | string

interface SonyImage {
    info?: ObjectInfo
    data?: Uint8Array
}

interface SonyLiveViewImage extends SonyImage {
    /** The frames the camera draws over this picture: its focus area, faces and tracked subjects. */
    sonyFocalFrames?: SonyFocalFrame[]
}

export interface SonyOsdImage {
    /** RGBA PNG of the camera's on-screen display (640x480 on the ILCE-6700). */
    image: Uint8Array
    metaInfo: OsdImageMetaInfo | null
}

const sonyNamesByCopy = 'This camera names a new photo only in the copy it sends the computer, so it cannot take one without that download'
const sonyDescribesByCopy = 'Sony sends a photo\'s ObjectInfo only with the copy it sends the computer, so includeInfo needs the download'

/** DeviceOverheatingState, mapped from the Camera Remote SDK's code table and confirmed on an ILCE-6700. */
const SONY_OVERHEATING_STATE = 0xd251
const SONY_OVERHEATING_LEVELS: Readonly<Record<number, Overheating['level']>> = { 0: 'normal', 1: 'warm', 2: 'hot' }

export class SonyCamera extends GenericCamera {
    private liveViewPostViewEnabled = false
    private contentTransferModeEnabled = false
    /** Set by Slate's own media downloads, which leave the body in Playback; the next live-view frame returns it. */
    private mediaReadSinceShooting = false
    /** Set after a shot or a stopped recording, which can leave review up; the next live-view frame re-arms shooting. */
    private shootingResumeNeeded = false
    /**
     * Set when a caller reads object handles to compare against later (a recording or capture
     * baseline). Sony numbers handles per session, so this session is never reopened until the
     * next connect: a reopen would renumber them and the comparison could report an old file as new.
     */
    private objectHandleBaselineHeld = false
    /** When the full property inventory was last read (performance.now()), for reusing a fresh snapshot. */
    private propertyStatesReadAtMs?: number
    private sessionDevice?: DeviceDescriptor
    private sessionOptions: { mode?: 'remote' | 'menus'; configure?: boolean; expectedIdentity?: ConnectOptions['expectedIdentity'] } = {}
    private osdImageModeEnabled = false
    private propertyCache = new Map<number, SonyDevicePropDesc>()
    private manualIsoChoices?: SonyPropertyState['allowedValues']
    private isoProgram?: SonyPropertyState['rawValue']
    private movieButtonAttemptedAt?: number
    /** This session's SDIO_GetExtDeviceInfo reply; undefined when it was not read or is unreadable. */
    private extendedDeviceInfo?: SonyExtendedDeviceInfo
    vendorId = VendorIDs.SONY
    declare public registry: SonyRegistry

    constructor(transport: TransportInterface, logger: Logger) {
        super(transport, logger)
        this.registry = createSonyRegistry(transport.isLittleEndian())
        // A 10 MiB response can outlast the PTP/IP transaction timeout on a slow camera link.
        if (transport.remoteSession) this.defaultChunkSize = 1024 * 1024
    }

    /**
     * The SDIO protocol version the camera returned from SDIO_GetExtDeviceInfo in hundredths
     * (300 is 3.00), or undefined before authentication, after disconnect or when unreadable.
     */
    get sdioProtocolVersion(): number | undefined {
        return this.extendedDeviceInfo?.protocolVersion
    }

    async connect(
        device?: DeviceDescriptor,
        options: { mode?: 'remote' | 'menus'; configure?: boolean; expectedIdentity?: ConnectOptions['expectedIdentity'] } = {}
    ): Promise<void> {
        this.#rocker = undefined
        this.#flexibleReturn = undefined
        this.manualIsoChoices = undefined
        this.extendedDeviceInfo = undefined
        this.sessionDevice = device
        // After a dropped connection the previous session never ran its disconnect steps.
        this.liveViewPostViewEnabled = false
        this.contentTransferModeEnabled = false
        this.osdImageModeEnabled = false
        this.#overlayOutput = false
        this.mediaReadSinceShooting = false
        this.shootingResumeNeeded = false
        this.objectHandleBaselineHeld = false
        this.propertyStatesReadAtMs = undefined
        await this.connectTransport({ ...device, ...(this.vendorId && { vendorId: this.vendorId }) })

        if (this.transport.remoteSession) await this.openFreshSession()
        else await this.openSdioSession(options.mode)
        this.sessionOptions = options
        if (options.expectedIdentity) await this.verifySessionIdentity(options.expectedIdentity)
        await this.refreshPropertyStates()

        if (options.mode === 'menus' || options.configure === false) return

        await this.configureSessionSetting(this.registry.properties.PositionKeySetting, 'HOST_PRIORITY')
        await this.configureSessionSetting(this.registry.properties.StillImageSaveDestination, 'CAMERA_DEVICE')
        await this.refreshPropertyStates()
        await this.restoreLeftCopySize()
    }

    private async openSdioSession(mode?: 'remote' | 'menus'): Promise<void> {
        const standard = await this.opensStandardSession()
        if (standard && mode === 'menus')
            throw new CameraUnsupportedError('connect', 'This camera has no menu session: it does not list SDIO_OpenSession (0x9210)')
        if (standard) await this.openFreshSession()
        else await this.openFunctionModeSession(mode)
        await this.authenticate()
        await this.readIdentityForDiagnostics()
    }

    /**
     * True when the body's DeviceInfo does not list SDIO_OpenSession, as on older bodies. An ILCE-7M3 stalls the pipe or
     * stays silent when it gets that command, so DeviceInfo decides before it is sent. A refused or unreadable DeviceInfo,
     * or one without a list, decides nothing.
     */
    private async opensStandardSession(): Promise<boolean> {
        const { GetDeviceInfo, SDIO_OpenSession } = this.registry.operations
        try {
            return listedOperations(await this.send(GetDeviceInfo, {}))?.includes(SDIO_OpenSession.code) === false
        } catch (error) {
            if (!(error instanceof PTPDecodeError)) throw error
            this.logWarning(`Sony device information unreadable before the session: ${error.message}`)
            return false
        }
    }

    private async openFunctionModeSession(mode?: 'remote' | 'menus'): Promise<void> {
        const sessionId = this.createSessionId()
        const functionMode = mode === 'menus' ? 'CONTENT_TRANSFER' : 'REMOTE_AND_CONTENT_TRANSFER'
        const open = () =>
            this.send(this.registry.operations.SDIO_OpenSession, { SessionId: sessionId, FunctionMode: functionMode })
        let openResult = await open()
        if (openResult.code === SessionAlreadyOpen.code) {
            this.assertOk((await this.send(this.registry.operations.CloseSession, {})).code, 'Sony CloseSession')
            openResult = await open()
        }
        this.assertOk(openResult.code, 'Sony OpenSession')
        this.sessionId = sessionId
    }

    /**
     * A session that ended without a disconnect left the body's PC Save Image Size on the original (see
     * sendFullSizeCopy). The host remembered the person's value: it is written back now, at connect, when the body
     * still reads the original, and forgotten once it is back (or when the body no longer reads the original: the
     * person has set it since). A write the body refuses stays remembered for the next connect.
     */
    private async restoreLeftCopySize(): Promise<void> {
        const size = this.registry.properties.PcSaveImageSize
        const theirs = heldSettings.read(size.code)
        // Mid-session (the session reopened after a card read) the setting is this driver's own to put back.
        if (theirs === undefined || this.#restoreCopySize) return
        try {
            const listed = this.propertyCache.get(size.code)
            const offered = listed?.vendorExtensions.enumValuesGetSet?.decoded ?? listed?.vendorExtensions.enumValuesSet?.decoded
            if (listed?.currentValueRaw === SONY_PC_SAVE_ORIGINAL && theirs !== 'ORIGINAL' && offered?.includes(theirs)) {
                if (!listed.vendorExtensions.enabled || listed.sonyGetSetFlag !== 1) return
                await this.set(size, theirs as CodecType<typeof size.codec>)
            }
            heldSettings.write(size.code, undefined)
        } catch {
            // Still remembered: the next connect tries again.
        }
    }

    /** Identify the peer before opening a remote session or writing session preferences. */
    protected override async openFreshSession(): Promise<void> {
        const remote = this.transport.remoteSession
        if (!remote) return super.openFreshSession()
        const { expectedSerialNumber } = remote
        const reply = await this.send(this.registry.operations.GetDeviceInfo, {})
        this.assertOk(reply.code, 'Sony network identity')
        if (!reply.data || !sonyVendor.manufacturer?.test(reply.data.manufacturer))
            throw new CameraRefusedError('connect', 'The network endpoint did not identify as a Sony camera')
        if (expectedSerialNumber && reply.data.serialNumber.trim() !== expectedSerialNumber)
            throw new CameraRefusedError('connect', 'The Sony camera serial number differs from the selected camera')
        await super.openFreshSession(1)
        await this.authenticate()
        this.noteCardIndexEvent(reply)
        this.rememberInfo(reply.data)
    }

    protected override async verifyRecoveryState(): Promise<void> {
        if (this.transport.remoteSession) await this.refreshPropertyStates({ preserveTransferMode: true })
    }

    /** A body that refuses a host-preference write is still usable; transport failures still end connect. */
    private async configureSessionSetting<P extends PropertyDefinition>(
        property: P,
        value: CodecType<P['codec']>
    ): Promise<void> {
        try {
            await this.set(property, value)
        } catch (error) {
            if (isTransportFailure(error)) throw error
            this.logWarning(`Sony ${property.name} not set during connect: ${errorText(error)}`)
        }
    }

    async disconnect(): Promise<void> {
        this.#rocker = undefined
        this.#flexibleReturn = undefined
        this.manualIsoChoices = undefined
        this.extendedDeviceInfo = undefined
        if (!this.transport.isConnected()) return super.disconnect()
        let cleanupError: unknown
        const steps = [
            () => restoreAll('disconnect', this.focusRestoreSteps(this.#focusChanges)),
            () => this.disableContentTransferMode(),
            () => this.stopLiveView(),
            async () => this.osdImageModeEnabled && (await this.setOsdImageMode(false)),
            // Last, out of content-transfer mode, and only when the body answered the steps above: a body that has
            // gone is not asked again, and a failed write-back is never why a disconnect fails.
            async () => {
                if (cleanupError === undefined) await this.restoreCopySize(true).catch(() => undefined)
            },
        ]
        for (const step of steps) {
            try {
                await step()
            } catch (error) {
                cleanupError ??= error
            }
        }
        await super.disconnect()
        if (cleanupError) throw cleanupError
    }

    async get<P extends PropertyDefinition>(property: P): Promise<CodecType<P['codec']>> {
        if (!property.access.includes('Get')) throw new Error(`Property ${property.name} is not readable`)
        // Alpha protocol 3 bodies expose fresh values through 0x9209. Sending the
        // unadvertised 0x9251 variant stalled FX2 media setup and profile capture.
        return (await this.readDescriptor(property.code)).currentValueDecoded as CodecType<P['codec']>
    }

    async set<P extends PropertyDefinition>(property: P, value: CodecType<P['codec']>): Promise<void> {
        // ContentTransferEnable is written while leaving transfer mode itself.
        if (property.code !== this.registry.properties.ContentTransferEnable.code) await this.disableContentTransferMode()
        if (!property.access.includes('Set')) throw new Error(`Property ${property.name} is not writable`)

        if (SONY_MOMENTARY_CONTROLS.test(property.name)) {
            const encodedValue = this.resolveCodec(property.codec).encode(value)
            return this.controlDevice(property.code, encodedValue, `Sony control ${property.name}`)
        }
        const descriptor = this.propertyCache.get(property.code) ?? (await this.readDescriptor(property.code))
        this.assertPropertyEnabled(property, descriptor)
        const encodedValue = sonyDescriptorCodec(this.registry, property, descriptor.dataType).encode(value)
        const targetRaw = this.decodeRawPropertyValue(descriptor, encodedValue)
        this.assertAdvertisedValue(property, descriptor, targetRaw)
        if (descriptor.sonyGetSetFlag === 0) return this.setIncrementalProperty(property, targetRaw)

        const response = await this.send(
            this.registry.operations.SDIO_SetExtDevicePropValue,
            { DevicePropCode: property.code, flagOfDevicePropertyOption: 'ENABLE' },
            encodedValue
        )
        this.assertOk(response.code, `Sony property ${property.name}`)
        await this.waitForPropertyValue(property.code, targetRaw, property.code === 0x500e ? String(value) : undefined)
    }

    /** One SDIO_ControlDevice command: a momentary button, an incremental step or a vendor control code. */
    private async controlDevice(code: number, payload: Uint8Array, action: string): Promise<void> {
        const response = await this.send(
            this.registry.operations.SDIO_ControlDevice,
            { sdiControlCode: code, flagOfDevicePropertyOption: 'ENABLE' },
            payload
        )
        this.assertOk(response.code, action)
    }

    async refreshPropertyStates(options: { preserveTransferMode?: boolean } = {}): Promise<SonyPropertyState[]> {
        if (!options.preserveTransferMode) await this.disableContentTransferMode()
        const response = await this.send(
            this.registry.operations.SDIO_GetAllExtDevicePropInfo,
            { flagOfGetOnlyDifferenceData: 0, flagOfDevicePropertyOption: 'ENABLE' },
            undefined,
            4 * 1024 * 1024
        )
        this.assertOk(response.code, 'Sony property inventory')
        if (!response.data) throw new Error('Sony property inventory returned no data')
        this.propertyCache.clear()
        for (const descriptor of response.data.properties) {
            this.propertyCache.set(descriptor.devicePropertyCode, descriptor)
        }
        this.propertyStatesReadAtMs = performance.now()
        // The inventory is authoritative. Probing absent legacy properties can
        // stall newer bodies (FX2 hangs on unadvertised CompressionSetting).
        const states = this.listPropertyStates()
        // Manual sensitivities cached in Photo do not describe Movie Flexible Exposure (or vice versa).
        const program = states.find(state => state.name === 'ExposureProgramMode')?.rawValue
        if (this.isoProgram !== program) this.manualIsoChoices = undefined
        this.isoProgram = program
        const iso = states.find(state => state.name === 'Iso')
        const gain = states.find(state => state.name === 'GainControlSetting')
        if (iso?.writable && iso.enabled && gain?.value !== 'Auto')
            this.manualIsoChoices = iso.allowedValues ? [...iso.allowedValues] : undefined
        return states
    }

    /**
     * The property snapshot read within the last `maximumAgeMs`, or a fresh one. For read-only
     * reports (card space) that follow a full refresh in the same operation; never for admitting a write.
     */
    async recentPropertyStates(maximumAgeMs: number): Promise<SonyPropertyState[]> {
        const readAtMs = this.propertyStatesReadAtMs
        if (readAtMs !== undefined && performance.now() - readAtMs <= maximumAgeMs && !this.contentTransferModeEnabled)
            return this.listPropertyStates()
        return this.refreshPropertyStates()
    }

    /** Application ISO includes the advertised gain-mode switch. Raw descriptors stay unchanged.
     * At Auto the camera lists no sensitivities. It still reports the manual one it returns to (an FX2 at Auto in
     * Flexible priority: Iso disabled, ISO 1250), so a session that first sees Auto offers that one; a session that saw
     * the manual list keeps it. Retained choices belong to this session only; setIso revalidates after switching mode.
     */
    isoControlState(states: SonyPropertyState[]): SonyPropertyState | undefined {
        const iso = states.find(state => state.name === 'Iso')
        if (!iso) return undefined
        const gain = states.find(state => state.name === 'GainControlSetting')
        const automatic = gain?.enabled && gain.value === 'Auto'
        const returnsTo = typeof iso.value === 'string' && /^ISO \d+$/.test(iso.value) ? [iso.value] : undefined
        const choices = iso.allowedValues?.length ? iso.allowedValues : automatic ? (this.manualIsoChoices ?? returnsTo) : undefined
        const switchable =
            gain?.enabled &&
            gain.writable &&
            gain.allowedValues?.includes('Manual') &&
            gain.allowedValues.includes('Auto')
        if (!switchable || !choices?.length || (!automatic && (!iso.enabled || !iso.writable)))
            return automatic ? { ...iso, value: 'ISO AUTO' } : iso
        return {
            ...iso,
            value: automatic ? 'ISO AUTO' : iso.value,
            enabled: true,
            writable: true,
            allowedValues: choices.includes('ISO AUTO') ? [...choices] : ['ISO AUTO', ...choices],
        }
    }

    /** Sony reports its battery among its own properties, read fresh. */
    override async readPower() {
        await this.refreshPropertyStates()
        return normalizeCameraPower('sony', this.listPropertyStates())
    }

    /** Sony's DeviceOverheatingState (0xD251), read fresh: not overheating, pre-overheating, overheating. */
    async getOverheating(): Promise<Overheating> {
        return reportingRefusals('getOverheating', async () => {
            await this.refreshPropertyStates()
            const raw = this.propertyCache.get(SONY_OVERHEATING_STATE)?.currentValueRaw
            const level = typeof raw === 'number' || typeof raw === 'bigint' ? SONY_OVERHEATING_LEVELS[Number(raw)] : undefined
            if (!level) throw new CameraUnsupportedError('getOverheating', 'This camera does not report whether it is overheating')
            return { level }
        })
    }

    listPropertyStates(): SonyPropertyState[] {
        return [...this.propertyCache.values()]
            .map(descriptor => ({ descriptor, ...recognizedDescriptorValues(descriptor) }))
            .map(({ descriptor, allowedValues, allowedRawValues, unrecognized }) => ({
                code: descriptor.devicePropertyCode,
                codeHex: `0x${descriptor.devicePropertyCode.toString(16).padStart(4, '0')}`,
                name: descriptor.devicePropertyName,
                description: descriptor.devicePropertyDescription,
                value: descriptor.currentValueDecoded,
                rawValue: descriptor.currentValueRaw,
                ...(allowedValues?.length ? { allowedValues } : {}),
                ...(allowedRawValues?.length ? { allowedRawValues } : {}),
                ...(unrecognized && { unrecognized }),
                writable:
                    descriptor.vendorExtensions.enabled &&
                    (descriptor.getSet === 'GET_SET' || this.isIncrementalProperty(descriptor.devicePropertyCode)),
                enabled: descriptor.vendorExtensions.enabled,
                sonyEnabledFlag: descriptor.sonyEnabledFlag,
                sonyGetSetFlag: descriptor.sonyGetSetFlag,
                ...(rangedPropertyNames.has(descriptor.devicePropertyName) &&
                    typeof descriptor.minimumValue === 'number' &&
                    typeof descriptor.maximumValue === 'number' &&
                    typeof descriptor.stepSize === 'number' && {
                        range: { minimum: descriptor.minimumValue, maximum: descriptor.maximumValue, step: descriptor.stepSize },
                    }),
            }))
            .sort((left, right) => left.code - right.code)
    }

    async setIso(value: string): Promise<void> {
        await this.refreshPropertyStates()
        const modeProperty = this.registry.properties.GainControlSetting
        const mode = this.propertyCache.get(modeProperty.code)
        if (!mode?.vendorExtensions.enabled) return this.set(this.registry.properties.Iso, value)

        const automatic = /^(?:iso\s*)?auto$/i.test(value.trim())
        const targetMode = automatic ? 1 : 2
        const originalMode = mode.currentValueRaw
        if (![1, 2].includes(Number(originalMode))) throw new Error('Sony reported an unknown ISO control mode')
        if (!automatic && !/^(?:iso\s*)?\d+(?:\s+\((?:extended|extension 0x[0-9a-f])\))?$/i.test(value.trim()))
            throw new Error('Choose Auto or a camera-advertised ISO sensitivity')
        if (originalMode !== targetMode) await this.set(modeProperty, automatic ? 'Auto' : 'Manual')
        if (automatic) return
        try {
            await this.set(this.registry.properties.Iso, value)
        } catch (error) {
            if (originalMode !== targetMode) {
                try {
                    await this.set(modeProperty, originalMode === 1 ? 'Auto' : 'Manual')
                } catch (restorationError) {
                    throw new AggregateError([error, restorationError], 'Sony ISO write and mode restoration failed')
                }
            }
            throw error
        }
    }

    /**
     * Half-presses until the body reports focus, for at most `durationMilliseconds`, and reports what the body said:
     * acquired, not-acquired (it reported it could not focus), or unknown (no focus status, as in movie mode).
     * Without a duration, the limit is 3 s, or 800 ms where the body reports no focus.
     */
    async performAutofocus(durationMilliseconds?: number): Promise<FocusResult> {
        if (
            durationMilliseconds !== undefined &&
            (!Number.isFinite(durationMilliseconds) || durationMilliseconds < 100 || durationMilliseconds > 5_000)
        )
            throw new Error('Sony autofocus duration must be between 100 and 5000 milliseconds')
        await this.startLiveView()
        const statesBeforePress = await this.refreshPropertyStates()
        // An ILCE-7M3 always disables its focus mode. Only a focus mode that is enabled now shows later that the body settled.
        const focusMode = statesBeforePress.find(state => state.name === 'FocusMode')
        const reportsFocus = sonyPhotoVideoModeState(statesBeforePress)?.value !== 'video' && !isManualFocus(focusMode?.value)
        const timeoutMilliseconds =
            durationMilliseconds ?? (reportsFocus ? SONY_FOCUS_TIMEOUT_MILLISECONDS : SONY_UNREPORTED_FOCUS_HOLD_MILLISECONDS)
        try {
            await this.set(this.registry.properties.ShutterHalfReleaseButton, 'DOWN')
        } catch (error) {
            if (error instanceof PTPResponseError)
                throw new CameraRefusedError('autofocus', `Sony refused the half-press: ${errorText(error)}`)
            throw error
        }
        let result: FocusResult
        try {
            // A half-press is still useful when a scene cannot lock focus. Report what the camera
            // said rather than failing; full capture keeps requiring positive focus confirmation.
            result = await this.waitForFocus(timeoutMilliseconds, false, statesBeforePress)
        } finally {
            await this.set(this.registry.properties.ShutterHalfReleaseButton, 'UP')
        }
        if (focusMode?.enabled && !(await this.waitForPropertyEnabled(focusMode.code))) {
            throw new CameraOutcomeUnknownError(
                'autofocus',
                `Sony released autofocus but remote controls did not become writable within ${SONY_CONTROL_SETTLE_TIMEOUT_MS} ms`
            )
        }
        return result
    }

    /**
     * Moves the autofocus area to a point on the frame. Coordinates use the Sony
     * 640x480 AF grid: x in [0, 639] (left→right) and y in [0, 479] (top→bottom).
     * The body must be in a Flexible Spot focus area for the point to be honoured;
     * `setFocusPoint` sets that up.
     */
    async setAfAreaPosition(x: number, y: number): Promise<void> {
        if (!Number.isInteger(x) || x < 0 || x > SONY_AF_AREA_X_MAX)
            throw new Error(`Sony AF-area X must be an integer between 0 and ${SONY_AF_AREA_X_MAX}`)
        if (!Number.isInteger(y) || y < 0 || y > SONY_AF_AREA_Y_MAX)
            throw new Error(`Sony AF-area Y must be an integer between 0 and ${SONY_AF_AREA_Y_MAX}`)
        const packed = ((x << 16) | y) >>> 0
        const response = await this.send(
            this.registry.operations.SDIO_ControlDevice,
            { sdiControlCode: SONY_AF_AREA_POSITION_CODE, flagOfDevicePropertyOption: 'ENABLE' },
            this.registry.codecs.uint32.encode(packed)
        )
        if (response.code !== OK.code)
            throw new CameraRefusedError(
                'setFocusPoint',
                `Sony refused the AF-area position (0x${response.code.toString(16)})`
            )
    }

    /**
     * Presses one of the camera body's own buttons, exactly as a finger would: the
     * camera reacts to MENU, the control wheel (up/down/left/right/enter), Fn,
     * playback and so on. `click` sends press, waits `holdMilliseconds`, then release.
     */
    async pressButton(
        button: SonyCameraButton,
        options: { action?: 'click' | 'press' | 'release'; holdMilliseconds?: number } = {}
    ): Promise<void> {
        const buttonCode = SONY_CAMERA_BUTTONS[button]
        if (buttonCode === undefined) throw new Error(`Unknown Sony camera button: ${String(button)}`)
        const action = options.action ?? 'click'
        const send = (state: number) =>
            this.controlDevice(
                SONY_CAMERA_BUTTON_FUNCTION_CODE,
                this.registry.codecs.uint32.encode(((buttonCode << 16) | state) >>> 0),
                'Sony camera button'
            )
        if (action === 'click' || action === 'press') await send(SONY_CAMERA_BUTTON_PRESS)
        if (action === 'click') await this.waitMs(options.holdMilliseconds ?? 150)
        if (action === 'click' || action === 'release') await send(SONY_CAMERA_BUTTON_RELEASE)
    }

    async setOsdImageMode(enabled: boolean): Promise<void> {
        await this.set(this.registry.properties.OsdImageMode, enabled ? 'ON' : 'OFF')
        this.osdImageModeEnabled = enabled
    }

    private async configureOsdOutput(enabled: boolean): Promise<void> {
        if (this.osdImageModeEnabled === enabled) return
        await this.setOsdImageMode(enabled)
        if (enabled) await new Promise(resolve => setTimeout(resolve, SONY_OSD_ENABLE_SETTLE_MS))
    }

    /**
     * Reads the camera's current on-screen display (menus, dialogs, shooting info) as an
     * RGBA PNG, so a host can show what the body's monitor shows without HDMI. Enables
     * OsdImageMode on first use; it is switched off again on disconnect.
     */
    async captureOsdImage(): Promise<SonyOsdImage> {
        await this.configureOsdOutput(true)
        const response = await this.send(this.registry.operations.SDIO_GetOsdImage, {})
        this.assertOk(response.code, 'Sony OSD image')
        if (!response.data?.length) throw new Error('Sony OSD image returned no data')
        const dataset = parseOsdImageDataset(response.data, this.registry)
        if (!dataset.image.length) throw new Error('Sony OSD image dataset did not contain an image')
        return { image: dataset.image, metaInfo: dataset.metaInfo }
    }

    /**
     * The card's contents as the camera indexes them (Remote Control with Transfer Mode). This
     * leaves content-transfer mode rather than entering it, so live view keeps running.
     */
    /**
     * The card index from `sinceUtcMs` on. The camera answers oldest first, at most `limit` contents
     * a query (1000 by default), so while a page comes back full the next query starts 2 seconds
     * before the newest creation time seen and contents are merged by id: an a6700 with over 1000
     * contents otherwise never showed its newest file (darkgrade01, 2026-11-25).
     */
    async listContents(
        options: { slot?: 1 | 2; limit?: number; sinceUtcMs?: number; retryStatusError?: boolean } = {}
    ): Promise<SonyContentInfoList> {
        const limit = options.limit ?? SONY_CONTENT_LIST_LIMIT
        const contents = new Map<number, SonyContentInfoList['contents'][number]>()
        let sinceUtcMs = Math.max(0, Math.floor(options.sinceUtcMs ?? 0))
        const slot = options.slot ?? 1
        for (let page = 0; page < SONY_CONTENT_LIST_MAX_PAGES; page++) {
            const { recordCount, ...list } = await this.readContentPage(slot, limit, sinceUtcMs, options.retryStatusError ?? true)
            if (list.slot !== slot) throw new SonyContentListError(`Sony returned slot ${list.slot} for slot ${slot}`)
            const before = contents.size
            for (const content of list.contents) contents.set(content.contentId, content)
            if (recordCount < limit) return { ...list, contents: [...contents.values()] }
            const next = Math.max(...list.contents.map(content => content.createdUtcMs)) - SONY_CONTENT_LIST_OVERLAP_MS
            if (contents.size === before || next <= sinceUtcMs) break
            sinceUtcMs = next
        }
        throw new SonyContentListError('Cannot verify the complete Sony card index')
    }

    private async readContentPage(slot: 1 | 2, limit: number, sinceUtcMs: number, retryStatusError: boolean) {
        const since = BigInt(sinceUtcMs)
        const response = await this.sendCardIndexRead(
            this.registry.operations.SDIO_GetContentInfoList,
            {
                CreateTimeLower: Number(since & 0xffffffffn),
                CreateTimeUpper: Number(since >> 32n),
                ContentLimit: limit,
                Extra1: slot,
                Extra2: 0,
            },
            SONY_CONTENT_LIST_MAX_BYTES,
            'Sony content list',
            retryStatusError
        )
        if (!(response.data instanceof Uint8Array) || response.data.length === 0)
            throw new SonyContentListError('Sony returned no card index')
        return parseSonyContentInfoList(response.data)
    }

    /** A content's JPEG thumbnail (small) or screennail (larger), for photos and videos alike. */
    async getContentPreview(
        contentId: number,
        fileId: number,
        options: { slot?: 1 | 2; size?: 'thumbnail' | 'screennail' } = {}
    ): Promise<Uint8Array> {
        const slot = options.slot ?? 1
        // Right after a download the body is still in content-transfer mode and answers previews with
        // CameraStatusError (0xA106, an a6700 on darkgrade01, 2026-11-25): the read leaves it first.
        // Live view still returns the body to shooting by itself afterwards.
        const response = await this.sendCardIndexRead(
            this.registry.operations.SDIO_GetContentCompressedData,
            {
                ContentID: contentId,
                SlotAndFileID: ((slot & 0xff) << 24) | (fileId & 0xffff),
                Type: options.size === 'screennail' ? 2 : 1,
            },
            SONY_CONTENT_PREVIEW_MAX_BYTES,
            'Sony content preview',
            false
        )
        if (!(response.data instanceof Uint8Array) || response.data.length === 0)
            throw new Error('The camera returned no preview')
        return completePreview(response.data)
    }

    /**
     * Sets the camera clock to the given moment in the host's local time and offset, and waits for
     * the camera to confirm. Date/Time Setting (0xD223) is write-only, so this writes it directly
     * rather than through set(), which reads values back; the standard DateTime property is not used.
     */
    override async setClock(moment: Date): Promise<void> {
        // Card-index creation times follow the camera clock: the next lookup reads every content.
        this.#newestContent = undefined
        await this.disableContentTransferMode()
        const value = sonyDateTimeString(moment)
        const result = await this.awaitEvent(
            this.registry.events.SDIE_DateTimeSettingResult,
            params => Number(params['Setting Result']),
            async () => {
                const response = await this.send(
                    this.registry.operations.SDIO_SetExtDevicePropValue,
                    { DevicePropCode: this.registry.properties.DateTimeSetting.code, flagOfDevicePropertyOption: 'ENABLE' },
                    this.registry.codecs.string.encode(value)
                )
                if (response.code !== OK.code)
                    throw new CameraRefusedError(
                        'setClock',
                        `The camera refused the date and time (0x${response.code.toString(16)})`
                    )
            },
            SONY_DATE_TIME_RESULT_TIMEOUT_MS
        )
        if (result === undefined)
            throw new CameraOutcomeUnknownError('setClock', 'The camera did not confirm the new date and time')
        if (result !== 1)
            throw new CameraRefusedError(
                'setClock',
                `The camera refused the date and time: ${SONY_DATE_TIME_RESULTS[result] ?? `result ${result}`}`
            )
    }

    async captureImage(
        options: {
            includeInfo?: boolean
            includeData?: boolean
            autofocus?: boolean
            destination?: 'card' | 'memory'
            /** The copy sent to the computer is to be the photo itself, where the body can send it (see sendFullSizeCopy). */
            fullSizeCopy?: boolean
        } = {}
    ): Promise<SonyImage> {
        if (options.destination === 'memory' && options.includeData === false)
            throw new Error('Sony memory capture requires transfer of the captured image')
        const destination = this.registry.properties.StillImageSaveDestination
        const focus = this.registry.properties.FocusMode
        const needsHostImage = options.includeInfo !== false || options.includeData !== false
        // Without a host image the card is the only destination, so the camera sends the computer nothing.
        const requestedDestination =
            options.destination === 'memory' ? 'HOST_DEVICE' : needsHostImage ? 'BOTH_DEVICES' : 'CAMERA_DEVICE'
        const originalDestination = await this.get(destination)
        const currentFocus = await this.get(focus)
        if (options.autofocus === false && this.focusModeLocked())
            throw new CameraUnsupportedError('takePhoto', focusModeLockedReason)
        // In manual focus the body never reports focus: waiting for it only times out with no photo, so the
        // shutter fires as set (the bench FX2 in MF refused every autofocus capture this way).
        const manualFocus = isManualFocus(currentFocus)
        const captureOptions = manualFocus ? { ...options, autofocus: false } : options
        if (requestedDestination === 'BOTH_DEVICES')
            try {
                await this.sendFullSizeCopy(options.fullSizeCopy === true)
            } catch {
                // Not a reason to lose the photo: the copy is then whatever the body sends, as before.
            }
        const shutter = { sent: false }
        const changes: ModeChange[] = []
        if (originalDestination !== requestedDestination)
            changes.push({
                apply: () => this.set(destination, requestedDestination),
                restore: async () => {
                    // The body disables the destination control while it writes the image to the card.
                    // Wait for it, then restore either way and let the camera's answer decide.
                    await this.waitForPropertyEnabled(destination.code)
                    await this.set(destination, originalDestination)
                },
            })
        if (options.autofocus === false && !manualFocus)
            changes.push({
                apply: () => this.set(focus, 'Manual'),
                restore: async () => {
                    if (!(await this.waitForPropertyEnabled(focus.code)))
                        throw new Error('Sony focus control remained busy after releasing the shutter')
                    await this.set(focus, currentFocus)
                },
            })
        try {
            return await holdModes(
                changes,
                () => this.captureWithCurrentDestination(captureOptions, shutter),
                'Sony capture settings',
                (restorationErrors, failure) => {
                    const errors = [...(failure ? [failure.error] : []), ...restorationErrors]
                    const restoration = new AggregateError(
                        errors,
                        `Sony capture/settings restoration failed: ${errors.map(String).join('; ')}`
                    )
                    // After S2 a photo may exist, so a failed restoration never reads as a refusal.
                    return afterPossibleRelease(restoration, shutter.sent)
                }
            )
        } finally {
            this.shootingResumeNeeded = true
        }
    }

    /** True when the last inventory shows an autofocus mode that the body does not let Slate change to manual focus. */
    private focusModeLocked(): boolean {
        const mode = this.propertyCache.get(this.registry.properties.FocusMode.code)
        return mode !== undefined && !mode.vendorExtensions.enabled && !isManualFocus(mode.currentValueDecoded)
    }

    /**
     * A body that saves a photo to the card and the computer can send the computer a reduced copy (the menu's
     * PC Save Image Size: 2M; an FX2 sent 134,584 bytes of a 1.2 MB JPEG, darkgrade02 2026-12-15). Whoever wants
     * the photo itself then has to fetch the card's file, which takes content-transfer mode: live view stops, every
     * file on the card is asked about and the session is reopened. So before the first such release of a session
     * the body is asked for the original, and the person's setting is remembered and written back at disconnect:
     * the copy is then the card's file (byte-identical on the FX2) and nothing more is read. Photos after the first
     * cost nothing extra. Only where the inventory lists the setting enabled and writable with the original among
     * its values (a body is never asked for a setting it does not list), and only while the still format reads
     * JPEG or RAW (an FX2 then sends the ARW itself, 33,894,400 bytes, byte-identical, where at 2M it sent a JPEG
     * stand-in and the ARW was fetched from the card). RAW+JPEG makes two files and is not touched: the person's
     * setting is put back first and the photo is taken exactly as before.
     * A session that ends without a disconnect (the cable pulled, the process killed) leaves the body on the
     * original, which changes nothing on the card.
     */
    private async sendFullSizeCopy(wanted: boolean): Promise<void> {
        const { PcSaveImageSize: size, StillFileFormat: format } = this.registry.properties
        // Both were read with the destination a moment ago.
        const listed = this.propertyCache.get(size.code)
        const offered = listed?.vendorExtensions.enumValuesGetSet?.raw ?? listed?.vendorExtensions.enumValuesSet?.raw
        if (!listed?.vendorExtensions.enabled || listed.sonyGetSetFlag !== 1 || !offered?.includes(SONY_PC_SAVE_ORIGINAL)) return
        const still = this.propertyCache.get(format.code)?.currentValueDecoded
        if (still !== 'JPEG' && still !== 'RAW') return this.restoreCopySize()
        if (!wanted || listed.currentValueRaw === SONY_PC_SAVE_ORIGINAL) return
        const theirs = await this.get(size)
        if (theirs === 'ORIGINAL') return
        // Remembered by the host before the body is changed, until the value is back on it.
        heldSettings.write(size.code, theirs)
        await this.set(size, 'ORIGINAL')
        this.#restoreCopySize = async atDisconnect => {
            if (atDisconnect) {
                // One write the body acknowledges, not waited for in its inventory: a disconnect is never held up.
                const response = await this.send(
                    this.registry.operations.SDIO_SetExtDevicePropValue,
                    { DevicePropCode: size.code, flagOfDevicePropertyOption: 'ENABLE' },
                    this.resolveCodec(size.codec).encode(theirs)
                )
                this.assertOk(response.code, `Sony property ${size.name}`)
            } else {
                // Like the destination, the body may hold the control while it writes an image.
                await this.waitForPropertyEnabled(size.code)
                await this.set(size, theirs)
            }
            heldSettings.write(size.code, undefined)
        }
    }

    /**
     * Writes the person's PC Save Image Size back when this session changed it (see sendFullSizeCopy): confirmed
     * like any setting before a release, and as one unconfirmed write at disconnect.
     */
    private async restoreCopySize(atDisconnect = false): Promise<void> {
        const restore = this.#restoreCopySize
        this.#restoreCopySize = undefined
        await restore?.(atDisconnect)
    }

    private async captureWithCurrentDestination(
        { includeInfo = true, includeData = true, autofocus = true } = {},
        shutter = { sent: false }
    ): Promise<SonyImage> {
        await this.disableContentTransferMode()
        // Card-only callers do not consume the host post-view object. Enabling it
        // leaves an unread image pending and can keep the camera's controls busy.
        if (includeInfo || includeData) await this.startLiveView()
        else {
            await this.stopLiveView()
            await this.set(this.registry.properties.SetPostViewEnable, 'DISABLE')
        }

        let exposureMs = 0
        const release = async () => {
            // A failed read ends the capture here, before any button: nothing was taken.
            const statesBeforePress = autofocus ? await this.refreshPropertyStates() : []
            // Sony requires S1 to remain held through S2, including manual focus.
            // libgphoto2 camera_sony_capture uses the same two-stage release.
            try {
                await this.set(this.registry.properties.ShutterHalfReleaseButton, 'DOWN')
                if (autofocus) {
                    try {
                        await this.waitForFocus(SONY_FOCUS_TIMEOUT_MILLISECONDS, true, statesBeforePress)
                    } catch (error) {
                        // The body could not focus and S2 was never pressed: nothing was taken.
                        throw shutterRefused(error)
                    }
                } else await this.waitMs(SONY_HALF_PRESS_DWELL_MILLISECONDS)
                exposureMs = await this.heldExposureMs(autofocus)
                shutter.sent = true
                await this.set(this.registry.properties.ShutterReleaseButton, 'DOWN')
                await this.waitMs(SONY_FULL_PRESS_HOLD_MILLISECONDS)
            } finally {
                try {
                    await this.set(this.registry.properties.ShutterReleaseButton, 'UP')
                } finally {
                    await this.set(this.registry.properties.ShutterHalfReleaseButton, 'UP')
                }
            }
        }
        // Once S2 was sent, a photo may exist: any later failure is an unknown outcome, never a retry.
        const confirm = async <Result>(work: () => Promise<Result>): Promise<Result> => {
            try {
                return await work()
            } catch (error) {
                throw shutter.sent ? shutterOutcomeUnknown(error) : error
            }
        }
        // A card workflow verifies the newly indexed object itself. It must not
        // require the separate host-delivery event when no host image was requested.
        const timeoutMs = () => sonyCaptureTimeoutMs(exposureMs)
        if (!includeInfo && !includeData) {
            await confirm(() => this.waitForCapturedImageObjectHandle(release, false, timeoutMs))
            return {}
        }
        return confirm(async () =>
            this.transferCapturedImage(
                await this.waitForCapturedImageObjectHandle(release, true, timeoutMs),
                includeInfo,
                includeData
            )
        )
    }

    /**
     * The exposure the body will make once S2 is pressed, in milliseconds, read with S1 held (where
     * a program mode locks its metering). 0 for Bulb or a value Slate cannot read: the plain wait.
     * An FX2 that Slate had switched from Movie Flexible Exposure to Program Auto in a dim room
     * chose 10" at ISO 1250 (darkgrade02, 2026-11-25, DSC00245.JPG): with long-exposure noise
     * reduction the image arrived well after the fixed 15 s wait for it.
     */
    private async heldExposureMs(inventoryFresh: boolean): Promise<number> {
        const code = this.registry.properties.ShutterSpeed.code
        try {
            // Autofocus polled the inventory under S1 already; manual focus reads it once here.
            if (!inventoryFresh || !this.propertyCache.has(code)) await this.refreshPropertyStates()
        } catch {
            // A read, never a reason to stop the release: keep what the last inventory said.
        }
        return sonyExposureMs(this.propertyCache.get(code)?.currentValueRaw)
    }

    private async transferCapturedImage(handle: number, includeInfo: boolean, includeData: boolean): Promise<SonyImage> {
        const infoResponse = await this.send(this.registry.operations.GetObjectInfo, { ObjectHandle: handle })
        this.assertOk(infoResponse.code, 'Sony captured-image information')
        const info = infoResponse.data
        const size = info?.objectCompressedSize ?? 0
        if (!info || !Number.isSafeInteger(size) || size <= 0 || size > this.captureBufferSize)
            throw new Error('Sony captured-image metadata is missing or exceeds the transfer bound')
        if (!includeData) return { info: includeInfo ? info : undefined, data: undefined }
        const objectResponse = await this.send(
            this.registry.operations.GetObject,
            { ObjectHandle: handle },
            undefined,
            info.objectCompressedSize + this.bufferPadding
        )
        this.assertOk(objectResponse.code, 'Sony captured-image transfer')
        const data = objectResponse.data
        if (!data || data.length !== info.objectCompressedSize)
            throw new Error('Sony captured-image transfer length differs from its metadata')
        return { info: includeInfo ? info : undefined, data }
    }

    // A verified idle playback exit may reopen this very body. Only that intentional
    // transition is allowed to bind a new native recipe to a different generation.
    private async prepareLiveViewOutput(): Promise<number | undefined> {
        let reopened = false
        if (this.mediaReadSinceShooting) reopened = await this.returnToShooting()
        else if (this.shootingResumeNeeded) await this.resumeShooting()
        else await this.disableContentTransferMode()
        const reopenedGeneration = reopened ? this.sessionGeneration : undefined
        await this.startLiveView()
        return reopenedGeneration
    }

    async captureLiveView({ includeInfo = true, includeData = true } = {}): Promise<SonyLiveViewImage> {
        await this.prepareLiveViewOutput()
        try {
            return await this.readLiveViewFrame(includeInfo, includeData)
        } catch (error) {
            if (!(error instanceof PTPResponseError) || error.code !== SONY_ACCESS_DENIED) throw error
            // Still refused after the frame deadline: the body is showing its card or a shot review.
            // Return it to shooting once (reads only; no capture or record command), then ask again.
            await this.returnToShooting()
            await this.startLiveView()
            return this.readLiveViewFrame(includeInfo, includeData)
        }
    }

    async prepareNativeLiveView(): Promise<PreparedLiveView> {
        await this.showFaceFramesWhileDetecting()
        const reopenedGeneration = await this.prepareLiveViewOutput()
        return {
            reopenedGeneration,
            overlay: {
                recipe: { operation: this.registry.operations.SDIO_GetOsdImage.code, parameters: [], maxDataLength: this.liveViewBufferSize + this.bufferPadding,
                    busyCodes: [SONY_ACCESS_DENIED, DeviceBusy.code], layout: { kind: 'ranges', format: 'png', littleEndian: true,
                        image: { offsetAt: 0, lengthAt: 4 }, metadata: { offsetAt: 8, lengthAt: 12 } } },
                configure: async enabled => {
                    if (!this.propertyCache.has(this.registry.properties.OsdImageMode.code)) await this.refreshPropertyStates()
                    if (!this.listPropertyStates().some(state => state.name === 'OsdImageMode'))
                        throw new CameraUnsupportedError('getLiveViewFrame', overlayUnsupported)
                    await this.configureOsdOutput(enabled)
                },
                region: bytes => {
                    const m = parseOsdMetaInfo(bytes, this.registry)
                    if (!m?.liveViewPositionExists || !m.osdWidth || !m.osdHeight || !m.liveViewWidth || !m.liveViewHeight) return undefined
                    return { x: (m.liveViewPositionX - m.liveViewWidth/2) / m.osdWidth, y: (m.liveViewPositionY - m.liveViewHeight/2) / m.osdHeight,
                        width: m.liveViewWidth / m.osdWidth, height: m.liveViewHeight / m.osdHeight, degrees: m.degree }
                },
            },
            recipe: { operation: this.registry.operations.GetObject.code, parameters: [SONY_LIVE_VIEW_OBJECT_HANDLE], maxDataLength: this.liveViewBufferSize + this.bufferPadding,
                busyCodes: [SONY_ACCESS_DENIED, DeviceBusy.code], layout: { kind: 'ranges', littleEndian: true,
                    image: { offsetAt: 0, lengthAt: 4 }, metadata: { offsetAt: 8, lengthAt: 12 } } },
            focusFrames: bytes => parseSonyFocalFrameInfo(bytes).frames,
            stop: async () => { try { await this.configureOsdOutput(false) } finally { await this.stopLiveView() } },
        }
    }

    private async readLiveViewFrame(includeInfo: boolean, includeData: boolean): Promise<SonyLiveViewImage> {
        let info: ObjectInfo | undefined
        if (includeInfo) {
            const infoResponse = await this.send(this.registry.operations.GetObjectInfo, {
                ObjectHandle: SONY_LIVE_VIEW_OBJECT_HANDLE,
            })
            this.assertOk(infoResponse.code, 'Sony live-view object information')
            info = infoResponse.data
        }
        if (!includeData) return { info, data: undefined, sonyFocalFrames: undefined }
        // A picture without its JPEG end marker is read once more (a read, never a command that
        // changes the camera); a second one is reported, never handed back as a picture.
        for (let attempt = 0; ; attempt++) {
            const objectResponse = await this.nextLiveViewObject()
            this.assertOk(objectResponse.code, 'Sony live-view image')
            if (!objectResponse.data?.length) throw new Error('Sony live-view response contained no dataset')
            const { liveViewImage, focalFrameInfo, incomplete } = parseLiveViewDataset(objectResponse.data, this.registry)
            this.recordLiveViewFrame(objectResponse.requestStartedMs)
            if (incomplete && attempt === 0) continue
            if (incomplete)
                throw new CameraOutcomeUnknownError(
                    'getLiveViewFrame',
                    'The camera sent two live-view pictures without a JPEG end marker; no picture was returned'
                )
            if (!liveViewImage.length) throw new Error('Sony live-view dataset contained no image')
            const sonyFocalFrames = focalFrameInfo ? parseSonyFocalFrameInfo(focalFrameInfo).frames : []
            return { info, data: liveViewImage, sonyFocalFrames }
        }
    }

    private liveViewLastFrameRequestMs = 0
    private liveViewIntervalsMs: number[] = []

    /** The camera's measured frame interval: the median of recent ones, or null until there are enough. */
    private liveViewFrameIntervalMs(): number | null {
        if (this.liveViewIntervalsMs.length < 3) return null
        const sorted = [...this.liveViewIntervalsMs].sort((a, b) => a - b)
        return sorted[Math.floor(sorted.length / 2)]
    }

    /**
     * Milliseconds until the next live-view frame is due (0 when it may already be). Callers that
     * share the camera with other commands can wait this out first, so the wait never blocks them.
     */
    millisecondsUntilNextLiveViewFrame(): number {
        const intervalMs = this.liveViewFrameIntervalMs()
        if (intervalMs === null) return 0
        const dueMs = this.liveViewLastFrameRequestMs + intervalMs - SONY_LIVE_VIEW_EARLY_MS
        return Math.max(0, dueMs - performance.now())
    }

    /**
     * The camera makes a new live-view frame every frame interval (33 ms at 30 fps) and answers
     * Access Denied (0x200F) when asked before it's ready: wait until just before the next frame is
     * due, then ask again with a short bounded backoff, never in a tight loop.
     */
    private async nextLiveViewObject(): Promise<{ code: number; data?: Uint8Array; requestStartedMs: number }> {
        const waitMs = this.millisecondsUntilNextLiveViewFrame()
        if (waitMs > 0) await new Promise(resolve => setTimeout(resolve, waitMs))
        const deadline = Date.now() + SONY_LIVE_VIEW_NEXT_FRAME_TIMEOUT_MS
        let retryMs = SONY_LIVE_VIEW_RETRY_MS
        for (;;) {
            const requestStartedMs = performance.now()
            const response = await this.send(this.registry.operations.GetObject, {
                ObjectHandle: SONY_LIVE_VIEW_OBJECT_HANDLE,
            })
            if (response.code !== SONY_ACCESS_DENIED) return { ...response, requestStartedMs }
            const remainingMs = deadline - Date.now()
            if (remainingMs <= 0) return { ...response, requestStartedMs }
            await new Promise(resolve => setTimeout(resolve, Math.min(retryMs, remainingMs)))
            if (Date.now() >= deadline) return { ...response, requestStartedMs }
            retryMs = Math.min(retryMs * 2, SONY_LIVE_VIEW_MAX_RETRY_MS)
        }
    }

    private recordLiveViewFrame(requestStartedMs: number): void {
        const intervalMs = requestStartedMs - this.liveViewLastFrameRequestMs
        this.liveViewLastFrameRequestMs = requestStartedMs
        if (intervalMs < SONY_LIVE_VIEW_INTERVAL_MIN_MS || intervalMs > SONY_LIVE_VIEW_INTERVAL_MAX_MS) return
        this.liveViewIntervalsMs.push(intervalMs)
        if (this.liveViewIntervalsMs.length > SONY_LIVE_VIEW_INTERVAL_SAMPLES) this.liveViewIntervalsMs.shift()
    }

    async sendStartRecording(): Promise<void> {
        await this.disableContentTransferMode()
        await this.setMovieButton('DOWN')
    }

    async sendStopRecording(): Promise<void> {
        await this.disableContentTransferMode()
        try {
            await this.setMovieButton('UP')
        } finally {
            this.shootingResumeNeeded = true
        }
    }

    private async setMovieButton(value: 'DOWN' | 'UP'): Promise<void> {
        if (this.movieButtonAttemptedAt !== undefined) {
            const remaining = SONY_MOVIE_BUTTON_INTERVAL_MS - (performance.now() - this.movieButtonAttemptedAt)
            if (remaining > 0) await this.waitMs(Math.ceil(remaining))
        }
        // The FX2 can report recording before its separate movie-result interrupt arrives.
        // Keep that interrupt inside the initiating command, not a subsequent Stop preflight.
        // This is a wake-up only: the recording lifecycle still checks the body's actual state.
        const result = this.registry.events.SDIE_MovieRecOperationResults
        let wake!: () => void
        const advertised = this.reportsEvent(result.code)
        const arrived = advertised ? new Promise<void>(resolve => { wake = resolve }) : undefined
        let timer: ReturnType<typeof setTimeout> | undefined
        if (arrived) this.on(result, wake)
        try {
            try { await this.set(this.registry.properties.MovieRecButton, value) }
            finally {
                // A lost write acknowledgement must still space a subsequent cleanup release.
                this.movieButtonAttemptedAt = performance.now()
            }
            if (arrived) {
                timer = setTimeout(wake, SONY_MOVIE_BUTTON_INTERVAL_MS)
                await arrived
            }
        } finally {
            if (timer !== undefined) clearTimeout(timer)
            if (arrived) this.off(result, wake)
        }
    }

    override readonly captureOptions = { memory: true, withoutAutofocus: true, rawCompression: false }

    // The photo program this session last saw on a body whose movie program is Flexible Exposure: where "photo"
    // returns to, however the body got to movie (#181). A fresh movie-only connection cannot infer what still
    // program the operator last selected, and one camera's program is never another's.
    #flexibleReturn?: { session: number | null; program: string }
    private get previousFlexiblePhoto(): string | undefined {
        return this.#flexibleReturn?.session === this.sessionId ? this.#flexibleReturn?.program : undefined
    }

    /** Sony publishes one authoritative live inventory; ISO is composed with its gain mode. */
    override async observeControlStates(): Promise<ControlObservation> {
        const observed = await this.refreshPropertyStates()
        const iso = this.isoControlState(observed)
        const photoProgram = sonyPhotoProgramBeforeFlexible(observed.find(state => state.code === this.registry.properties.ExposureProgramMode.code))
        if (photoProgram !== undefined) this.#flexibleReturn = { session: this.sessionId, program: photoProgram }
        const photoVideoMode = sonyPhotoVideoModeState(observed, this.previousFlexiblePhoto)
        return {
            states: observed.map(state => (state.name === 'Iso' && iso ? iso : state)),
            mappings: {
                ...sonyControlProperties,
                ...(photoVideoMode?.value === 'video' ? sonyMovieControlProperties : {}),
                ...sonyShutterMapping(observed),
            },
            inventory: 'sony',
            composed: { photoVideoMode },
            lens: sonyLens(observed),
        }
    }

    /** ISO goes through the gain-mode composite; every other control is the observed property. */
    override async writeControlValue(write: ControlWrite): Promise<void> {
        if (write.id !== 'iso') return writeObservedProperty(this, write)
        if (!propertyWithCode(this, write.state.source.code))
            throw new CameraUnsupportedError(write.id, 'Camera control property disappeared')
        await this.setIso(write.vendorLabel)
    }

    /** Selects the same program in the other half (Manual ↔ Movie Manual), only when the body advertises it. */
    override async sendPhotoVideoMode(requested: PhotoVideoMode, state: CameraControlState): Promise<void> {
        // The admission read just refreshed this inventory.
        const program = this.listPropertyStates().find(candidate => candidate.code === state.source.code)
        const target = program && sonyAdvertisedCounterpart(program, this.previousFlexiblePhoto)
        if (!program || target === undefined || sonyExposureProgramKind(target) !== requested)
            throw new CameraRefusedError(
                'photoVideoMode',
                `The camera advertises no ${requested} counterpart of its current exposure program (${String(program?.value)})`
            )
        await this.set(this.registry.properties.ExposureProgramMode, target)
        const photoProgram = sonyPhotoProgramBeforeFlexible(program)
        this.#flexibleReturn = photoProgram === undefined ? undefined : { session: this.sessionId, program: photoProgram }
    }

    /** Holds an advertised still mode across one capture and its transfer, then restores the movie mode. */
    override async withMode<Result>(_required: BodyMode, action: () => Promise<Result>): Promise<Result> {
        return holdModes(sonyStillMode(this), action, 'Sony movie mode')
    }

    /** The host sees Sony's card as read-only; the body's native card status says whether it records. */
    override async storageCanRecord(storageId: number) {
        return sonyStorageCanRecord({
            driver: this,
            send: (operation, params, data, maxDataLength) => this.send(operation, params, data, maxDataLength),
            getSonyPropertyStates: async () => {
                await this.refreshPropertyStates()
                return this.listPropertyStates()
            },
        }, storageId)
    }

    /**
     * Card enumeration requires Sony content-transfer mode, even before any download. Callers read
     * object handles here to compare against later, so this session keeps its handle numbering
     * (it is not reopened) until the next connect.
     */
    async prepareStorageRead(): Promise<void> {
        this.objectHandleBaselineHeld = true
        await this.enableContentTransferMode()
    }

    /**
     * Content-transfer mode for one of Slate's own media downloads, which finds its file by name and
     * holds no handle baseline. The body is left in Playback, so the next live-view frame returns it
     * to shooting.
     */
    async prepareMediaDownload(): Promise<void> {
        this.mediaReadSinceShooting = true
        await this.enableContentTransferMode()
    }

    /** Downloads an object in chunks; onProgress reports bytes received after each chunk. */
    async getObject(
        objectHandle: number,
        objectSize: number,
        onProgress?: (receivedBytes: number, totalBytes: number) => void,
        signal?: AbortSignal,
        onChunk?: MediaChunkHandler
    ): Promise<Uint8Array> {
        if (!Number.isSafeInteger(objectSize) || objectSize < 0)
            throw new Error('Sony object size must be a non-negative safe integer')
        await this.enableContentTransferMode()
        return this.downloadObjectChunks(
            objectHandle,
            objectSize,
            'SDIO_GetPartialLargeObject',
            async (offset, bytesToRead) => {
                const chunkResponse = await this.send(
                    this.registry.operations.SDIO_GetPartialLargeObject,
                    {
                        ObjectHandle: objectHandle,
                        OffsetLower: offset >>> 0,
                        OffsetUpper: Math.floor(offset / 0x100000000),
                        MaxBytes: bytesToRead,
                    },
                    undefined,
                    bytesToRead + 12
                )
                this.assertOk(chunkResponse.code, 'Sony partial object download')
                return chunkResponse.data
            },
            onProgress,
            signal,
            onChunk
        )
    }

    protected async waitForCapturedImageObjectHandle(
        capture: () => Promise<void>,
        requireObject = true,
        timeoutMs: () => number = () => SONY_CAPTURE_TIMEOUT_MS
    ): Promise<number> {
        const { SDIE_ObjectAdded, SDIE_CapturedEvent } = this.registry.events
        let waitedMs = SONY_CAPTURE_TIMEOUT_MS
        // Measured once the release has returned, so it covers the exposure read under S1.
        const timeout = () => (waitedMs = timeoutMs())
        const handle = requireObject
            ? await this.awaitEvent(SDIE_ObjectAdded, event => event.ObjectHandle || undefined, capture, timeout)
            : await this.awaitEvent(SDIE_CapturedEvent, () => 0, capture, timeout)
        if (handle !== undefined) return handle
        const awaited = requireObject ? 'captured-image handle' : 'capture completion'
        throw new Error(`Timed out after ${waitedMs / 1000} seconds waiting for Sony ${awaited}`)
    }

    /** Runs `action` with a listener armed, then waits up to `timeoutMs` for the first event `read` accepts. */
    private async awaitEvent<E extends EventDefinition, Result>(
        event: E,
        read: (params: EventParams<E>) => Result | undefined,
        action: () => Promise<void>,
        timeoutMs: number | (() => number)
    ): Promise<Result | undefined> {
        let result: Result | undefined
        const handler = (params: EventParams<E>) => {
            result ??= read(params)
        }
        this.on(event, handler)
        try {
            await action()
            const deadline = Date.now() + (typeof timeoutMs === 'function' ? timeoutMs() : timeoutMs)
            while (result === undefined && Date.now() < deadline) await this.waitMs(50)
            return result
        } finally {
            this.off(event, handler)
        }
    }

    /** Waits for focus after a half-press. `statesBeforePress` is the inventory read immediately before it. */
    private async waitForFocus(
        timeoutMilliseconds = SONY_FOCUS_TIMEOUT_MILLISECONDS,
        requireConfirmation = true,
        statesBeforePress: readonly SonyPropertyState[] = []
    ): Promise<FocusResult> {
        const pressedAt = Date.now()
        let isFocused = false
        let lastStatus: string | undefined
        // The body can still show the focus of an earlier half-press. A read of that focus counts only after the body
        // showed another status, or after the limit.
        let earlierFocus = statesBeforePress.find(state => state.name === 'FocusIndication' && isFocusedStatus(state.value))?.value
        // Focus once confirmed stays confirmed: in AF-C the body alternates AF_C_TRACKING (0x05) and
        // AF_C_FOCUSED (0x06), and an inventory read that was already in flight when an SDIE_AFStatus
        // reported 0x06 must not take it back (the bench a6700 reported 0x05 then 0x06 and still timed out).
        const observe = (status: string | undefined) => {
            if (status === undefined) return
            lastStatus = status
            earlierFocus = undefined
            isFocused ||= isFocusedStatus(status)
        }
        const handler = (event: { Status?: string }) => observe(event.Status)
        this.on(this.registry.events.SDIE_AFStatus, handler)
        const deadline = pressedAt + timeoutMilliseconds
        try {
            while (!isFocused && Date.now() < deadline) {
                // An event can clear `earlierFocus` while this read is in flight, and the read can still show that focus.
                const ignored = Date.now() - pressedAt < SONY_EARLIER_FOCUS_LIMIT_MILLISECONDS ? earlierFocus : undefined
                try {
                    const status = String(await this.get(this.registry.properties.FocusIndication))
                    if (status !== ignored) observe(status)
                } catch {}
                if (!isFocused) await this.waitMs(50)
            }
            if (isFocused) return 'acquired'
            const notFocused = lastStatus === 'AF_C_NOT_FOCUSED' || lastStatus === 'AF_S_NOT_FOCUSED'
            if (!requireConfirmation) return notFocused ? 'not-acquired' : 'unknown'
            // Say what the body reported: a dark or featureless scene is not a driver fault.
            const reported = notFocused
                ? 'the camera reported it could not focus (low contrast or too dark)'
                : lastStatus === 'AF_C_TRACKING'
                  ? 'the camera was still tracking the subject'
                  : lastStatus
                    ? `the camera last reported ${lastStatus}`
                    : 'the camera reported no focus status'
            throw new Error(`Sony autofocus did not report focus within ${timeoutMilliseconds} ms; ${reported}`)
        } finally {
            this.off(this.registry.events.SDIE_AFStatus, handler)
        }
    }

    private async readDescriptor(propertyCode: number): Promise<SonyDevicePropDesc> {
        await this.refreshPropertyStates({
            preserveTransferMode: propertyCode === this.registry.properties.ContentTransferEnable.code,
        })
        const descriptor = this.propertyCache.get(propertyCode)
        if (descriptor) return descriptor
        throw new Error(`Sony property 0x${propertyCode.toString(16)} is not advertised in the current property inventory`)
    }

    private assertPropertyEnabled(property: PropertyDefinition, descriptor: SonyDevicePropDesc): void {
        if (descriptor.vendorExtensions.enabled) return
        throw new Error(
            `${property.name} is currently disabled by the attached Sony camera (availability flag ${descriptor.sonyEnabledFlag}); another camera setting or operating mode may need to change first`
        )
    }

    private assertAdvertisedValue(property: PropertyDefinition, descriptor: SonyDevicePropDesc, target: RawValue): void {
        const advertised = descriptor.supportedValuesRaw
        if (advertised?.length && !advertised.includes(target))
            throw new Error(`${property.name} value ${String(target)} was not advertised by the attached Sony camera`)
        const { minimumValue: minimum, maximumValue: maximum, stepSize: step } = descriptor
        if (typeof target !== 'number' || typeof minimum !== 'number' || typeof maximum !== 'number') return
        if (target < minimum || target > maximum)
            throw new Error(`${property.name} value ${target} is outside the advertised range ${minimum}–${maximum}`)
        if (typeof step === 'number' && step > 0 && (target - minimum) % step !== 0)
            throw new Error(`${property.name} value ${target} does not align to step ${step}`)
    }

    private decodeRawPropertyValue(descriptor: SonyDevicePropDesc, encodedValue: Uint8Array): RawValue {
        const datatype = getDatatypeByCode(descriptor.dataType)
        if (!datatype?.codec) throw new Error(`Unsupported Sony datatype 0x${descriptor.dataType.toString(16)}`)
        const value = this.resolveCodec(datatype.codec).decode(encodedValue).value
        if (Array.isArray(value)) throw new Error(`Sony datatype 0x${descriptor.dataType.toString(16)} was not scalar`)
        return value
    }

    private isIncrementalProperty(code: number): boolean {
        return [
            this.registry.properties.Aperture.code,
            this.registry.properties.ShutterSpeed.code,
            this.registry.properties.Iso.code,
            this.registry.properties.ExposureCompensation.code,
            SONY_ZOOM_CONTROL_CODE,
        ].includes(code)
    }

    private async setIncrementalProperty(property: PropertyDefinition, targetRaw: RawValue): Promise<void> {
        for (let attempt = 0; attempt < 100; attempt++) {
            const descriptor = this.propertyCache.get(property.code) ?? (await this.readDescriptor(property.code))
            if (descriptor.currentValueRaw === targetRaw) return
            this.assertPropertyEnabled(property, descriptor)
            this.assertAdvertisedValue(property, descriptor, targetRaw)

            const current = descriptor.currentValueRaw
            const currentIndex = descriptor.supportedValuesRaw?.indexOf(current) ?? -1
            const targetIndex = descriptor.supportedValuesRaw?.indexOf(targetRaw) ?? -1
            let direction: number
            if (currentIndex >= 0 && targetIndex >= 0) direction = targetIndex > currentIndex ? 1 : -1
            else if (typeof current === 'number' && typeof targetRaw === 'number') direction = targetRaw > current ? 1 : -1
            else throw new Error(`${property.name} cannot be incremented from the camera's current descriptor`)

            const before = descriptor.currentValueRaw
            const step = this.registry.codecs.int8.encode(direction)
            await this.controlDevice(property.code, step, `Sony incremental property ${property.name}`)

            const changed = await this.pollDescriptor(property.code, current =>
                current && current.currentValueRaw !== before ? current : undefined
            )
            if (!changed) {
                throw new Error(
                    `Sony accepted the ${property.name} command but its value did not change from ${String(before)}`
                )
            }
            if (changed.currentValueRaw === targetRaw) return
        }
        throw new Error(`${property.name} did not reach ${String(targetRaw)} within 100 Sony control steps`)
    }

    /** Rereads the inventory until `found` gives a result, or undefined once the settle timeout passes. */
    private async pollDescriptor<Result>(
        propertyCode: number,
        found: (descriptor: SonyDevicePropDesc | undefined) => Result | undefined,
        intervalMs = 100
    ): Promise<Result | undefined> {
        const deadline = Date.now() + SONY_CONTROL_SETTLE_TIMEOUT_MS
        while (Date.now() < deadline) {
            await this.refreshPropertyStates()
            const result = found(this.propertyCache.get(propertyCode))
            if (result !== undefined) return result
            await this.waitMs(intervalMs)
        }
        return undefined
    }

    /** Waits, bounded by the control settle timeout, until the body reports the property enabled; false if it never does. */
    async waitForPropertyEnabled(propertyCode: number): Promise<boolean> {
        return (await this.pollDescriptor(propertyCode, descriptor => descriptor?.vendorExtensions.enabled || undefined)) ?? false
    }

    private async waitForPropertyValue(propertyCode: number, target: RawValue, requestedMode?: string): Promise<SonyDevicePropDesc> {
        const reached = await this.pollDescriptor(propertyCode, descriptor =>
            descriptor?.currentValueRaw === target ? descriptor : undefined
        )
        if (reached) return reached
        if (requestedMode !== undefined) {
            const observed = this.propertyCache.get(propertyCode)?.currentValueDecoded
            throw new CameraConfirmationError(
                'exposureProgram',
                requestedMode,
                observed === undefined ? null : String(observed)
            )
        }
        // The write was acknowledged but never observed: report it unconfirmed, never resend it.
        throw new CameraOutcomeUnknownError(
            `0x${propertyCode.toString(16)}`,
            `Sony property 0x${propertyCode.toString(16)} did not report target ${String(target)} within ${SONY_CONTROL_SETTLE_TIMEOUT_MS} ms`
        )
    }

    /** Throws the camera's response by name (Sony's own and the standard ones) and code. */
    private assertOk(responseCode: number, action: string): void {
        if (responseCode === OK.code) return
        throw new PTPResponseError(responseCode, `${action} returned ${this.responseDescription(responseCode)}`)
    }

    /**
     * A card-index read (the list, a preview) out of content-transfer mode, which the camera answers
     * with CameraStatusError (0xA106) while still in it: an FX2 after a download, 2/2 (darkgrade02,
     * 2026-11-25). Still CameraStatusError, the read is asked once more after a short settle, but
     * not during identity verification or a payload request: a content address can be reused.
     */
    private async sendCardIndexRead<Op extends OperationDefinition>(
        operation: Op,
        params: OperationParams<Op>,
        maxDataLength: number,
        action: string,
        retryStatusError: boolean
    ): Promise<OperationResponse<Op>> {
        await this.disableContentTransferMode()
        let response = await this.send(operation, params, undefined, maxDataLength)
        if (retryStatusError && response.code === SONY_CAMERA_STATUS_ERROR) {
            await this.waitMs(SONY_CAMERA_STATUS_SETTLE_MS)
            response = await this.send(operation, params, undefined, maxDataLength)
        }
        this.assertOk(response.code, action)
        return response
    }

    /** Sony's Remote Control with Transfer Mode needs Set LiveView Enable and Set PostView Enable. */
    private async startLiveView(): Promise<void> {
        if (this.liveViewPostViewEnabled) return
        await this.set(this.registry.properties.SetLiveViewEnable, 'ENABLE')
        await this.set(this.registry.properties.SetPostViewEnable, 'ENABLE')
        this.liveViewPostViewEnabled = true
        const status = this.registry.properties.LiveViewStatus.code
        if (!this.propertyCache.has(status)) return
        const reported = await this.pollDescriptor(status, found => [1, 2].find(value => value === found?.currentValueRaw), 50)
        if (reported === 2) throw new Error('Sony live view is unavailable in the current camera mode')
        if (reported === undefined) throw new Error('Sony did not report live view ready before the startup deadline')
    }

    private async stopLiveView(): Promise<void> {
        if (!this.liveViewPostViewEnabled) return
        await this.set(this.registry.properties.SetLiveViewEnable, 'DISABLE')
        await this.set(this.registry.properties.SetPostViewEnable, 'DISABLE')
        this.liveViewPostViewEnabled = false
    }

    private async enableContentTransferMode(): Promise<void> {
        this.requireListed('downloadMedia', [this.registry.operations.SDIO_SetContentsTransferMode])
        if (this.contentTransferModeEnabled) return
        await this.stopLiveView()
        await this.switchContentTransferMode(true)
    }

    /**
     * Puts the body back into remote shooting regardless of what this session believes: leaves
     * content-transfer mode unconditionally, waits for the camera to confirm it, and forces the
     * next live-view frame to re-enable live view and post view. Use after card access, or when
     * live view answers AccessDenied (0x200F) because the body is still showing playback. A body
     * whose property inventory (read at connect) has no ContentTransferEnable (0xD295) has no
     * transfer mode to leave, so unless this session entered it, nothing is sent and 0xD295 is
     * never read. With no inventory read yet, it leaves transfer mode as before.
     */
    async resumeShooting(): Promise<void> {
        this.shootingResumeNeeded = false
        this.liveViewPostViewEnabled = false
        if (!this.contentTransferModeEnabled && this.inventoryLacks(this.registry.properties.ContentTransferEnable)) return
        this.contentTransferModeEnabled = true
        await this.disableContentTransferMode()
    }

    /** True when the last inventory does not list the property. With no inventory read yet, nothing is known: false. */
    private inventoryLacks({ code }: PropertyDefinition): boolean {
        return this.propertyCache.size > 0 && !this.propertyCache.has(code)
    }

    /**
     * Returns the body to remote shooting; the next live-view frame calls this after one of Slate's
     * own media downloads, or when live view is still refused after its frame deadline. Reading the
     * card switches CameraOperatingMode to Playback, which is read-only over PTP and survives leaving
     * content-transfer mode; live view then serves the playback image. When the body still reports
     * Playback, this reopens the session (about 350 ms on an α7 V), which restores Record mode, and
     * returns true. It reopens only when the native recording state reads exactly idle (missing or
     * unknown telemetry never proves idle) and no caller holds an object-handle baseline this session.
     * The photo capability calls it before a release, under the same guards.
     * @internal
     */
    async returnToShooting(): Promise<boolean> {
        this.mediaReadSinceShooting = false
        await this.resumeShooting()
        const states = await this.refreshPropertyStates()
        const operatingMode = states.find(state => state.code === this.registry.properties.CameraOperatingMode.code)
        if (operatingMode?.value !== 'Playback') return false
        if (this.objectHandleBaselineHeld) return false
        if ((await readSonyPtpRecordingState({ getSonyPropertyStates: async () => states })) !== 0) return false
        await this.reopenSession(this.sessionDevice)
        return true
    }

    /** Reopens with the same device and session mode this session was opened with. */
    async reopenSession(device: DeviceDescriptor | undefined = this.sessionDevice): Promise<void> {
        const options = this.sessionOptions
        // This reopen is the driver's own, not a new connection: the photo program this session left stays its own.
        const photoProgram = this.previousFlexiblePhoto
        const remote = this.transport.remoteSession && this.sessionId !== null
        let disconnected = false
        const stop = remote ? this.subscribe('disconnected', () => { disconnected = true }) : undefined
        try {
            await this.closeSessionAndTransport()
            await this.connect(device, options)
        } catch (error) {
            if (!remote) throw error
            // A rejected replacement peer may still have open sockets. Close only a session we acquired.
            try {
                if (this.transport.isConnected()) await this.closeSessionAndTransport()
            } catch (cleanup) {
                throw new AggregateError([error, cleanup], 'Sony Wi-Fi session reopen and cleanup failed')
            } finally {
                if (!disconnected) this.emitter.emit('disconnected', undefined)
            }
            throw error
        } finally {
            stop?.()
        }
        if (photoProgram !== undefined) this.#flexibleReturn = { session: this.sessionId, program: photoProgram }
    }

    private async disableContentTransferMode(): Promise<void> {
        await this.switchContentTransferMode(false)
    }

    private async switchContentTransferMode(enable: boolean): Promise<void> {
        for (let attempt = 1; attempt <= SONY_TRANSFER_MODE_MAXIMUM_ATTEMPTS; attempt += 1) {
            if (this.contentTransferModeEnabled === enable) return
            await this.send(this.registry.operations.SDIO_SetContentsTransferMode, {
                ContentsSelectType: 'HOST',
                TransferMode: enable ? 'ENABLE' : 'DISABLE',
                AdditionalInformation: 'NONE',
            })
            await this.waitMs(100)
            this.contentTransferModeEnabled =
                (await this.get(this.registry.properties.ContentTransferEnable)) === 'ENABLE'
        }
        if (this.contentTransferModeEnabled === enable) return
        throw new Error(
            `Sony content-transfer mode did not ${enable ? 'enable' : 'disable'} after ${SONY_TRANSFER_MODE_MAXIMUM_ATTEMPTS} attempts`
        )
    }

    /** USB authentication works without DeviceInfo. A refusal here limits diagnostics and leaves the listed operations unknown. */
    private async readIdentityForDiagnostics(): Promise<void> {
        this.#cardIndexSignal = undefined
        this.#listedOperations = undefined
        try {
            this.noteCardIndexEvent(await this.send(this.registry.operations.GetDeviceInfo, {}))
        } catch (error) {
            this.logWarning(`Sony identity read skipped: ${errorText(error)}`)
        }
    }

    /**
     * Sony's documented sequence is SDIO_Connect phase 1, phase 2, SDIO_GetExtDeviceInfo, phase 3.
     * A body that refuses the 3.00 announcement leaves its handshake state undefined, so the whole
     * sequence is restarted from phase 1 announcing 2.00.
     */
    private async authenticate(): Promise<void> {
        const refusals: string[] = []
        let refusedCode: number = OK.code
        for (const version of SONY_INITIATOR_VERSIONS) {
            const refusal = await this.authenticateAnnouncing(version)
            if (refusal === undefined) return
            refusedCode = refusal
            refusals.push(`${version} (0x${refusal.toString(16)})`)
            this.logWarning(`Sony refused initiator version ${version} with 0x${refusal.toString(16)}`)
        }
        throw new PTPResponseError(
            refusedCode,
            `Sony extended device information refused initiator versions ${refusals.join(' and ')}`
        )
    }

    /** Runs the handshake announcing one version; returns the extended-information refusal code, if any. */
    private async authenticateAnnouncing(version: SonyInitiatorVersion): Promise<number | undefined> {
        await this.connectPhase(1)
        await this.connectPhase(2)
        const refusal = await this.readExtendedDeviceInformation(version)
        if (refusal !== undefined) return refusal
        await this.connectPhase(3)
        return undefined
    }

    private async connectPhase(phase: 1 | 2 | 3): Promise<void> {
        const response = await this.send(this.registry.operations.SDIO_Connect, {
            phaseType: `PHASE_${phase}`,
            keyCode1: 'DEFAULT',
            keyCode2: 'DEFAULT',
        })
        this.assertOk(response.code, `Sony authentication phase ${phase}`)
    }

    private async readExtendedDeviceInformation(version: SonyInitiatorVersion): Promise<number | undefined> {
        try {
            const information = await this.send(
                this.registry.operations.SDIO_GetExtDeviceInfo,
                version === '3.00'
                    ? { initiatorVersion: version, flagOfDevicePropertyOption: 'ENABLE' }
                    : { initiatorVersion: version }
            )
            if (information.code !== OK.code) return information.code
            this.extendedDeviceInfo = information.data
        } catch (error) {
            // The camera accepted the announcement; only its dataset is unreadable.
            if (!(error instanceof PTPDecodeError)) throw error
            this.logWarning(`Sony extended device information unreadable: ${error.message}`)
        }
        return undefined
    }

    // Driver contract (`@camera/driver`).

    /** The spot size and face-frame check of this session; a new session starts fresh. */
    #focus: SonyFocusSession = freshFocusSession(this.sessionGeneration)
    /** Puts back the person's PC Save Image Size while this driver holds the body on the original (see sendFullSizeCopy). */
    #restoreCopySize?: (atDisconnect: boolean) => Promise<void>
    /** What setFocusPoint changed on this body, so resetFocusPoint and disconnect can put it back. */
    readonly #focusChanges = new FocusPointChanges()
    /** True until the camera confirms its overlay output is off. */
    #overlayOutput = false
    /** When the overlay output may next be switched off: an idle interval after the last overlay request or failed attempt. */
    #overlaySwitchOffDueMs = 0
    /** Zoom Operation's value is the signed speed level (see ZOOM_SPEED's range): positive tele, negative wide, 0 stops. */
    readonly #zoom = new HeldZoom(
        async drive => {
            if (drive === 'stop') return this.sendZoomOperation(0, 'Sony zoom stop')
            const reported = this.listPropertyStates().find(state => state.name === 'ZoomSpeed')?.range?.maximum
            const maximum = reported !== undefined && Number.isInteger(reported) && reported >= 1 ? reported : 1
            const level = drive.speed === 'slow' ? 1 : drive.speed === 'fast' ? maximum : Math.max(1, Math.round(maximum / 2))
            await this.sendZoomOperation(drive.direction === 'in' ? level : -level, `Sony zoom ${drive.direction}`)
        },
        () => (this.#zoomStoppedAtMs = Date.now())
    )
    /** When Slate last stopped a zoom it started, until the reading is seen to hold still: the lens may still be coasting. */
    #zoomStoppedAtMs?: number
    #rocker?: { name: string; from: number; landed?: number }
    /** How each lens has moved at each speed in this session, learned from zoomTo landings. */
    readonly #zoomMotion = new Map<string, ZoomMotion>()
    /** Per lens name: the speed zoomTo drives in place of speed 1, for a lens far slower than the bench's. */
    readonly #zoomSlowSpeed = new Map<string, ZoomSpeed>()
    #video?: VideoCapability
    #sonyMedia?: SonyMediaCapability
    /** The card-index watch armed before Record, which names the clip after Stop. */
    #clipWatch?: SonyCardIndexWatch
    /** Whether this session's DeviceInfo lists the card-index event, so a new file's media id can be read once saved. */
    #cardIndexSignal?: 'typed' | 'untyped' | 'none'
    /** The operations this session's DeviceInfo lists, or undefined when unknown. */
    #listedOperations?: number[]
    /** The highest-numbered card-index content this session read, so a lookup lists only newer contents. */
    #newestContent?: SonyNewestContent & { generation: number }

    protected override async mediaGroup(): Promise<MediaCapability> {
        return (this.#sonyMedia ??= sonyMediaCapability(this))
    }

    override async openSession(
        device: DeviceDescriptor | undefined,
        { observeOnly, expectedIdentity }: ConnectOptions
    ): Promise<void> {
        await this.connect(device, { configure: !observeOnly, ...(expectedIdentity && { expectedIdentity }) })
    }

    /**
     * Refuses up front what a Sony body would only half-apply: a tracking focus area while focus is
     * AF-S (Lock-on AF needs continuous focus). Everything else is the shared write; an exposure mode,
     * and a photo/video switch (a change of exposure program too), resolves once the settings it hands
     * to the photographer are theirs (`awaitExposureHandover`).
     */
    override async setControl<Id extends CameraControlId>(
        id: Id,
        value: CameraControlInputs[Id],
        context?: ExposureContext
    ): Promise<CameraControlState> {
        if (id === 'focusArea' && sonyTrackingPrefix(String(value)) !== undefined) {
            const focusMode = (await this.refreshPropertyStates()).find(state => state.name === 'FocusMode')
            if (focusMode?.value === 'AF-S')
                throw new CameraRefusedError(
                    'focusArea',
                    `${String(value)} tracks a subject, which needs AF-C; the camera is in AF-S`
                )
        }
        const written = await super.setControl(id, value, context)
        if (id === 'exposureMode') await this.awaitExposureHandover(SONY_EXPOSURE_HANDOVER_MS, 0)
        else if (id === 'photoVideoMode') await this.awaitExposureHandover(SONY_PHOTO_VIDEO_HANDOVER_MS, SONY_PHOTO_VIDEO_HOLD_MS)
        return written
    }

    /**
     * Right after an exposure-mode change a Sony body can still show the old mode's shutter speed and
     * aperture, read-only (a bench a6700 23 ms after Auto to Manual: 1/10 and f/4 chosen by Auto, where
     * a later read showed the photographer's 1/125 and f/8, writable). So a mode that hands shutter speed
     * or aperture to the photographer resolves once each the camera reports is writable, read again at
     * each property-changed event (every 100 ms without one), for at most `withinMs`, and, when
     * `holdMs` is set, once they have stayed writable on every read for that long (a photo/video
     * switch). After that it resolves anyway: the mode itself is confirmed, and a lens without an
     * aperture control never hands one over. The mode is the one the camera reports now.
     */
    private async awaitExposureHandover(withinMs: number, holdMs: number): Promise<void> {
        const deadline = Date.now() + withinMs
        let writableSince: number | undefined
        while (true) {
            const { controls } = await this.getCapabilities()
            const mode = controls.exposureMode?.value
            const handed = (mode !== undefined && EXPOSURE_HANDOVER[mode]) || []
            if (!handed.length) return
            const pending = handed.filter(id => controls[id] && !(controls[id].enabled && controls[id].writable))
            writableSince = pending.length ? undefined : (writableSince ?? Date.now())
            if (writableSince !== undefined && Date.now() - writableSince >= holdMs) return
            if (Date.now() >= deadline) return
            await this.nextPropertyChange(Math.min(100, deadline - Date.now()))
        }
    }

    /** Resolves at the camera's next SDIE_DevicePropChanged, or after `milliseconds` without one. */
    private nextPropertyChange(milliseconds: number): Promise<void> {
        const event = this.registry.events.SDIE_DevicePropChanged
        return new Promise(resolve => {
            const changed = () => {
                clearTimeout(timer)
                this.off(event, changed)
                resolve()
            }
            const timer = setTimeout(changed, milliseconds)
            this.on(event, changed)
        })
    }

    override subscribe(event: CameraEventName, handler: CameraEventHandler): () => void {
        const stopEmitted = super.subscribe(event, handler)
        if (event === 'recordingChanged') {
            const { SDIE_DevicePropChanged, SDIE_MovieRecOperationResults } = this.registry.events
            // The FX2 sends the same reserved zero on unrelated property changes even during
            // a take. Its advertised movie result wakes the observer on both Start and Stop.
            const broad = () => { if (!this.reportsEvent(SDIE_MovieRecOperationResults.code)) handler() }
            this.on(SDIE_DevicePropChanged, broad)
            return () => { this.off(SDIE_DevicePropChanged, broad); stopEmitted() }
        }
        if (event === 'mediaInventoryChanged') {
            // Without an advertised card-index signal, don't drop the body's broad invalidation.
            const changed = this.registry.events.SDIE_DevicePropChanged
            const fallback = () => { if (!this.#cardIndexSignal || this.#cardIndexSignal === 'none') handler() }
            this.on(changed, fallback)
            return () => { this.off(changed, fallback); stopEmitted() }
        }
        if (event !== 'mediaAdded') return stopEmitted
        const stopIndex = this.onCardIndexAddition(handler)
        return () => {
            stopEmitted()
            stopIndex()
        }
    }

    /**
     * A Sony body saving to its card announces the file in its card index rather than with
     * ObjectAdded. Event type 1 followed each new photo and clip on an α7 V (bench, 2026-11-24).
     */
    private onCardIndexAddition(handler: () => void): () => void {
        const definition = this.registry.events.SDIE_ContentInfoListChanged
        const listener = (params: EventParams<typeof definition>) => {
            if (Number(params['Event Type']) === SONY_CONTENT_ADDED_EVENT_TYPE) handler()
        }
        this.on(definition, listener)
        return () => this.off(definition, listener)
    }

    /**
     * Whether this session's DeviceInfo lists the operations: one answer for getCapabilities and for requireListed. An
     * ILCE-7M3 stalls the pipe when it gets an operation that it does not list. An unknown list refuses nothing.
     * @internal
     */
    operationsListed(operations: readonly OperationDefinition[]): OperationAvailability {
        return operationsAdvertised({ advertisedOperations: this.#listedOperations ?? null }, operations)
    }

    /** @internal */
    requireListed(operation: CameraOperationName, operations: readonly OperationDefinition[]): void {
        const listed = this.operationsListed(operations)
        if (!listed.supported) throw new CameraUnsupportedError(operation, String(listed.reason))
    }

    private noteCardIndexEvent(
        information: { code: number; data?: { eventsSupportedRaw?: unknown; operationsSupportedRaw?: number[] } }
    ): boolean {
        this.#listedOperations = listedOperations(information)
        const events = information.data?.eventsSupportedRaw
        this.noteAdvertisedEvents(Array.isArray(events) ? events : undefined) // Also on internal playback → shooting reopen.
        const { SDIE_ContentInfoListChanged, SDIE_ContentInfoListChangedOld } = this.registry.events
        this.#cardIndexSignal = Array.isArray(events) && events.includes(SDIE_ContentInfoListChanged.code) ? 'typed'
            : Array.isArray(events) && events.includes(SDIE_ContentInfoListChangedOld.code) ? 'untyped' : 'none'
        return this.#cardIndexSignal === 'typed'
    }

    /** From the DeviceInfo connect read, or read now when that read failed. */
    private async announcesCardIndex(): Promise<boolean> {
        if (this.#cardIndexSignal !== undefined) return this.#cardIndexSignal === 'typed'
        return this.noteCardIndexEvent(await this.send(this.registry.operations.GetDeviceInfo, {}))
    }

    /**
     * Listens for the card index to announce a new file. `find` waits for an announcement and then
     * reads the card index once (only contents newer than this session's last lookup) for the file
     * `matches` accepts; a further announcement reads it once more. No announcement in time is an
     * unknown outcome: the card is never scanned instead. The camera indexes by its own clock, so a
     * read from the last creation time that shows no newer content is read again in full, still
     * taking only contents numbered above the last: an FX2 whose clock was set back listed its new
     * photo (17:21) before older-numbered ones (18:07) (darkgrade02, 2026-11-25).
     */
    private watchCardIndex(operation: 'takePhoto' | 'stopRecording'): SonyCardIndexWatch {
        let announcements = 0
        const stop = this.onCardIndexAddition(() => announcements++)
        const newest = this.#newestContent?.generation === this.sessionGeneration ? this.#newestContent : undefined
        return {
            stop,
            find: async (matches, timeoutMilliseconds) => {
                const deadline = Date.now() + timeoutMilliseconds
                let handled = 0
                try {
                    for (;;) {
                        while (announcements === handled && Date.now() < deadline) await this.waitMs(50)
                        if (announcements === handled)
                            throw new CameraOutcomeUnknownError(
                                operation,
                                `The camera did not list the new file in its card index within ${timeoutMilliseconds / 1000} seconds`
                            )
                        handled = announcements
                        let found = await findSonyCardItem(this, operation, matches, newest)
                        if (newest && !found.newer)
                            found = await findSonyCardItem(this, operation, matches, newest, { everything: true })
                        if (found.newest) this.#newestContent = { generation: this.sessionGeneration, ...found.newest }
                        if (found.item) return found.item
                    }
                } finally {
                    stop()
                }
            },
        }
    }

    /**
     * Still mode for a body in a movie mode, shooting mode after a card read, then one two-stage
     * release confirmed by the camera's object-added event. The photo is saved to the card and sent
     * to the computer (Sony's "both" destination), so the event names the new file; its bytes are
     * always read, which releases the camera's copy, and returned only for 'computer'. Its id and
     * size are the ones `listMedia()` gives it, from one card-index read after the camera lists it.
     * 'computerOnly' saves to the computer only (the "host" destination) and returns that image.
     * `download: false` saves to the card only, so the camera sends nothing, and names the photo
     * from the card index alone; a body without a card index cannot, and is refused before anything is sent.
     */
    async takePhoto(request: PhotoRequest): Promise<ConfirmedPhotoFile> {
        return classified(async confirmed => {
            this.refuseUnsupportedPhotoOptions(request)
            const { autofocus, destination, includeInfo } = request
            const cardOnly = request.download === false
            // A body without a card index has no media ids, so its photo has none.
            const cardIndex = destination !== 'computerOnly' && (await this.announcesCardIndex())
            if (cardOnly && !cardIndex)
                throw new CameraUnsupportedError('takePhoto', `${sonyNamesByCopy}; nothing was sent`)
            if (cardOnly && includeInfo)
                throw new CameraUnsupportedError('takePhoto', `${sonyDescribesByCopy}; nothing was sent`)
            await this.returnToShooting()
            if (this.inventoryLacks(this.registry.properties.StillImageSaveDestination))
                throw new CameraUnsupportedError('takePhoto', noSaveDestinationReason)
            const watch = cardIndex ? this.watchCardIndex('takePhoto') : undefined
            let capture: SonyImage
            try {
                capture = await this.withMode('still', async () => {
                    const captured = await this.captureImage({
                        autofocus,
                        includeInfo: !cardOnly,
                        includeData: !cardOnly,
                        destination: destination === 'computerOnly' ? 'memory' : 'card',
                        // The computer is to get the photo itself: asked of the body, not fetched from the card after.
                        fullSizeCopy: destination === 'computer',
                    })
                    confirmed()
                    return captured
                })
            } catch (error) {
                watch?.stop()
                throw error
            }
            if (destination === 'computerOnly') return computerOnlyFile(capture, includeInfo)
            if (cardOnly && watch) {
                // Of a RAW+JPEG pair, findSonyCardItem prefers the JPEG, as the host copy names it.
                const item = await afterShutterRelease(() =>
                    watch.find(candidate => candidate.kind === 'photo', SONY_CARD_INDEX_TIMEOUT_MS)
                )
                if (item.sizeBytes === undefined)
                    throw new CameraOutcomeUnknownError('takePhoto', `The photo ${item.name} was taken, but the card index gave no size`)
                return { mediaId: item.id, name: item.name, sizeBytes: item.sizeBytes }
            }
            const { info, data } = describedFile(capture, destination === 'computer')
            // The host copy of a RAW-only photo is a JPEG preview with the photo's stem (DSC00451.JPG for the
            // card's DSC00451.ARW, a6700 2026-12-02): the card file is the photo, by name or else by stem.
            const stem = (name: string) => name.replace(/\.[^.]*$/, '').toUpperCase()
            const item =
                watch &&
                (await afterShutterRelease(() =>
                    watch.find(
                        candidate => candidate.name === info.filename || (candidate.kind === 'photo' && stem(candidate.name) === stem(info.filename)),
                        SONY_CARD_INDEX_TIMEOUT_MS
                    )
                ))
            // The host transfer (0xFFFFC001) can be a reduced copy: an a6700 sent 149,462 bytes of a 2,705,530-byte
            // card JPEG (darkgrade01, 2026-11-25). The computer gets the card file, as on every other vendor.
            const bytes =
                item && data && data.length !== item.sizeBytes
                    ? await afterShutterRelease(async () => (this.#sonyMedia ??= sonyMediaCapability(this)).downloadNewPhoto(item.id))
                    : data
            return {
                ...(item && { mediaId: item.id }),
                name: item?.name ?? info.filename,
                sizeBytes: item?.sizeBytes ?? info.objectCompressedSize,
                ...(bytes && { data: bytes }),
                ...(includeInfo && { info }),
            }
        })
    }

    /** Sony describes a card photo only in the copy it sends the computer, and names it without one only from its card index. */
    protected override photoOptions(capabilities?: CameraCapabilities): Record<PhotoOption, OperationAvailability> {
        const options = super.photoOptions(capabilities)
        if (this.#cardIndexSignal !== undefined && this.#cardIndexSignal !== 'typed') options.withoutDownload = unsupported(sonyNamesByCopy)
        // From a movie program, takePhoto first selects a still program, which can unlock the focus mode.
        if (capabilities && capabilities.controls.photoVideoMode?.value !== 'video' && this.focusModeLocked())
            options.withoutAutofocus = unsupported(focusModeLockedReason)
        return options
    }

    /** True when the body lists its control codes without the AF-area position. An empty or unread list says nothing. */
    private lacksAreaPosition(): boolean {
        const listed = this.extendedDeviceInfo?.controlCodes ?? []
        return listed.length > 0 && !listed.includes(SONY_AF_AREA_POSITION_CODE)
    }

    private availabilityOfFocus(capabilities: CameraCapabilities): OperationAvailability {
        if (this.lacksAreaPosition()) return unsupported(noAreaPositionReason)
        const area = capabilities.controls.focusArea
        const spot = area?.value !== undefined ? sonyAreaLabel(area.value) : undefined
        const movable = spot !== undefined && isMovableFocusArea(spot)
        if (movable) this.focusSession().lastSpot = sonyPlainArea(spot)
        if (!area) return unsupported('The camera reports no focus area to place a point in')
        return movable || area.writable ? supported : unsupported(focusAreaLockedReason)
    }

    /** This session's focus memory. A point placed before a disconnect never changes a later session. */
    private focusSession(): SonyFocusSession {
        if (this.#focus.generation !== this.sessionGeneration) this.#focus = freshFocusSession(this.sessionGeneration)
        return this.#focus
    }

    /**
     * Face and eye frames stay out of live view unless Face/Eye Frame Display is on, so eye tracking
     * would show nothing. Turned on once per session while subject detection is on, by the operations
     * that show frames (autofocus, live view), from the property states last read; getCapabilities
     * never writes it. This is display only: a body that refuses keeps its own setting, and the
     * refusal is logged rather than raised.
     */
    private async showFaceFramesWhileDetecting(): Promise<void> {
        const current = this.focusSession()
        if (current.faceFramesChecked) return
        const properties = this.registry.properties
        const states = this.listPropertyStates()
        if (states.find(state => state.name === properties.SubjectRecognitionInAF.name)?.value !== 'On') return
        current.faceFramesChecked = true
        const display = states.find(state => state.name === properties.FaceEyeFrameDisplay.name)
        if (!display || display.value === 'ON' || !display.writable) return
        try {
            await this.set(properties.FaceEyeFrameDisplay, 'ON')
        } catch (error) {
            if (!(error instanceof PTPResponseError)) throw error
            this.logWarning(`Sony Face/Eye Frame Display stayed off: ${error.message}`)
        }
    }

    /** The spot to switch to from an area without a position, keeping tracking when it was on. */
    private async spotFor(area: string): Promise<string> {
        const states = await this.refreshPropertyStates()
        const offered = (states.find(state => state.name === 'FocusArea')?.allowedValues ?? []).map(String)
        const tracking = sonyTrackingPrefix(area) !== undefined
        const { lastSpot } = this.focusSession()
        const preferred = tracking ? SONY_TRACKING_PREFIXES.map(prefix => `${prefix}${lastSpot}`) : [lastSpot]
        const match = preferred.find(candidate => offered.includes(candidate))
        if (match) return match
        const alternative = offered.find(
            candidate => isMovableFocusArea(candidate) && (sonyTrackingPrefix(candidate) !== undefined) === tracking
        )
        if (!alternative)
            throw new CameraUnsupportedError('setFocusPoint', `The camera offers no movable focus area from ${area}`)
        return alternative
    }

    async autofocus(): Promise<FocusResult> {
        await this.showFaceFramesWhileDetecting()
        return this.performAutofocus()
    }

    async setFocusPoint(x: number, y: number, options: FocusPointOptions): Promise<void> {
        requirePoint(x, y)
        if (this.lacksAreaPosition()) throw new CameraUnsupportedError('setFocusPoint', noAreaPositionReason)
        const properties = this.registry.properties
        const current = this.focusSession()
        const area = String(await this.get(properties.FocusArea))
        const changes = await this.focusPointChanges()
        if (isMovableFocusArea(area)) current.lastSpot = sonyPlainArea(area)
        else {
            if (!this.propertyCache.get(properties.FocusArea.code)?.vendorExtensions.enabled)
                throw new CameraUnsupportedError('setFocusPoint', focusAreaLockedReason)
            const spot = await this.spotFor(area)
            await this.set(properties.FocusArea, spot)
            changes.changed(properties.FocusArea.name, area, spot)
        }
        const subjectDetection = (await this.refreshPropertyStates()).find(state => state.name === 'SubjectRecognitionInAF')
        if (subjectDetection?.value === 'On') {
            await this.set(properties.SubjectRecognitionInAF, 'Off')
            changes.changed(properties.SubjectRecognitionInAF.name, 'On', 'Off')
        }
        await this.setAfAreaPosition(Math.round(x * SONY_AF_AREA_X_MAX), Math.round(y * SONY_AF_AREA_Y_MAX))
        if (options.autofocus) await this.performAutofocus()
    }

    async resetFocusPoint(): Promise<void> {
        if (this.lacksAreaPosition()) throw new CameraUnsupportedError('resetFocusPoint', noAreaPositionReason)
        const properties = this.registry.properties
        const changes = await this.focusPointChanges()
        await restoreAll('resetFocusPoint', [
            async () => {
                if (isMovableFocusArea(String(await this.get(properties.FocusArea))))
                    await this.setAfAreaPosition(
                        Math.floor((SONY_AF_AREA_X_MAX + 1) / 2),
                        Math.floor((SONY_AF_AREA_Y_MAX + 1) / 2)
                    )
            },
            ...this.focusRestoreSteps(changes),
        ])
    }

    /** The focus area and subject detection a focus point changed, put back where the body still shows them. */
    private focusRestoreSteps(changes: FocusPointChanges): (() => Promise<void>)[] {
        const { FocusArea, SubjectRecognitionInAF } = this.registry.properties
        return changes.restoreSteps(
            async name => {
                if (name !== FocusArea.name) return String(await this.get(SubjectRecognitionInAF))
                // The FX2 can lock the area briefly after centering the point. Check ownership
                // against the settled value so an intervening change on the body wins.
                const area = await this.readDescriptor(FocusArea.code)
                if (area.vendorExtensions.enabled) return String(area.currentValueDecoded)
                await this.waitForPropertyEnabled(FocusArea.code)
                return String(await this.get(FocusArea))
            },
            (name, value) =>
                name === FocusArea.name ? this.set(FocusArea, value) : this.set(SubjectRecognitionInAF, value === 'Off' ? 'Off' : 'On')
        )
    }

    /** This body's focus-point record, joined by its serial number once the body has been identified. */
    private async focusPointChanges(): Promise<FocusPointChanges> {
        const info = await this.getInfo().catch(() => undefined)
        if (info) this.#focusChanges.identify(info)
        return this.#focusChanges
    }

    settingWritten(id: CameraControlId): void {
        const properties = this.registry.properties
        if (id === 'focusArea') this.#focusChanges.forget(properties.FocusArea.name)
        if (id === 'subjectDetection') {
            this.#focusChanges.forget(properties.SubjectRecognitionInAF.name)
            this.focusSession().faceFramesChecked = false
        }
    }

    /**
     * Waits for the camera's next frame before asking (pacing, measured from the frames so far), so a
     * caller never polls in a tight loop, and the frame request itself is one transaction. The
     * on-screen display output is switched on by the first overlay request and off once overlays stop.
     */
    async getLiveViewFrame({ overlay }: { overlay: boolean }): Promise<LiveViewFrame> {
        await this.showFaceFramesWhileDetecting()
        const untilNextFrameMilliseconds = this.millisecondsUntilNextLiveViewFrame()
        if (untilNextFrameMilliseconds > 0) await this.waitMs(untilNextFrameMilliseconds)
        let frame: Awaited<ReturnType<SonyCamera['captureLiveView']>>
        try {
            frame = await this.captureLiveView({ includeInfo: false })
        } catch (error) {
            if (error instanceof Error && /unavailable in the current camera mode/.test(error.message))
                throw new CameraUnsupportedError('getLiveViewFrame', error.message)
            throw error
        }
        const focusFrames: FocusFrame[] = (frame.sonyFocalFrames ?? []).map(
            ({ kind, focused, centerX, centerY, width, height }) => ({ kind, focused, centerX, centerY, width, height })
        )
        const jpeg = requireImage(frame.data)
        if (overlay) return { jpeg, focusFrames, overlay: await this.readOverlay() }
        if (this.#overlayOutput && Date.now() > this.#overlaySwitchOffDueMs) await this.switchOverlayOutputOff()
        return { jpeg, focusFrames }
    }

    /**
     * The frame already read is never lost to this: a failed or unconfirmed switch-off is logged
     * and tried again on a frame one idle interval later.
     */
    private async switchOverlayOutputOff(): Promise<void> {
        try {
            await this.setOsdImageMode(false)
            this.#overlayOutput = false
        } catch (error) {
            this.#overlaySwitchOffDueMs = Date.now() + OVERLAY_IDLE_MILLISECONDS
            this.logWarning(`Switching the camera's overlay output off was not confirmed; trying again later: ${errorText(error)}`)
        }
    }

    private async readOverlay(): Promise<{ png: Uint8Array }> {
        if (!this.listPropertyStates().some(state => state.name === 'OsdImageMode'))
            throw new CameraUnsupportedError('getLiveViewFrame', overlayUnsupported)
        this.#overlaySwitchOffDueMs = Date.now() + OVERLAY_IDLE_MILLISECONDS
        this.#overlayOutput = true
        const { image } = await this.captureOsdImage()
        return { png: image }
    }

    private logWarning(message: string): void {
        this.logger.addLog({ type: 'console', level: 'warn', consoleLevel: 'warn', args: [message] })
    }

    /**
     * Native Sony PTP: 0xd21d is 0 idle and 1 recording; 2 (failed) and 3 (interval waiting) are
     * neither. Preparation selects the advertised movie mode and checks the movie card's remaining
     * time in it. The clip is named by the card index after Stop, so ids match `listMedia()`.
     */
    private video(): VideoCapability {
        if (this.#video) return this.#video
        const owner = this.requireOwner()
        const steps = cardSteps(this, owner)
        const readsHandles = () =>
            this.operationsListed([this.registry.operations.SDIO_SetContentsTransferMode]).supported
        const recording: VendorRecording = {
            ...steps,
            readState: async () => {
                const state = await readSonyPtpRecordingState({ getSonyPropertyStates: () => this.refreshPropertyStates() })
                return state === 0 ? 'idle' : state === 1 ? 'recording' : 'unknown'
            },
            prepare: async () => (await openSonyRecordingMode(owner)).restore,
            // A body without a card index names its clip by object handle, when it lists the mode that reads the handles.
            listHandles: async () => {
                this.#clipWatch?.stop()
                this.#clipWatch = undefined
                if (!(await this.announcesCardIndex())) return readsHandles() ? steps.listHandles() : new Set()
                this.#clipWatch = this.watchCardIndex('stopRecording')
                return new Set()
            },
            findClip: async baseline => {
                const watch = this.#clipWatch
                this.#clipWatch = undefined
                if (!watch) {
                    if (readsHandles()) return steps.findClip(baseline)
                    throw new CameraClipNotFoundError(
                        'stopRecording',
                        'Recording stopped, but this camera does not list its card files over this connection, so its clip cannot be identified; it remains on the card'
                    )
                }
                const item = await watch.find(candidate => candidate.kind === 'clip', clipFinalizationMilliseconds)
                return { mediaId: item.id, name: item.name, sizeBytes: item.sizeBytes }
            },
            sendStart: () => this.sendStartRecording(),
            sendStop: () => this.sendStopRecording(),
            // The movie button is a press and release; Stop releases a press the body ignored.
            releaseIgnoredStart: () => this.sendStopRecording(),
        }
        return (this.#video = recordingCapability(recording))
    }

    async getRecordingState(): Promise<CameraRecordingState> {
        return this.video().getRecordingState()
    }

    async startRecording(): Promise<void> {
        return this.video().startRecording()
    }

    async stopRecording(): Promise<Clip> {
        return this.video().stopRecording()
    }

    /**
     * Press-and-hold zoom with a safety stop (SDIO_ControlDevice Zoom Operation): optical on a
     * power-zoom lens, Clear Image or digital otherwise, until stopZoom.
     */
    async startZoom(direction: ZoomDirection, options: ZoomOptions): Promise<void> {
        const stopsAtStart = this.#zoom.stops
        requireZoom(direction, options?.speed)
        const states = await this.refreshPropertyStates()
        if (!remoteZoomAvailable(states)) throw new CameraUnsupportedError('startZoom', zoomUnavailableReason)
        const lens = sonyLens(states)
        this.#rocker = undefined
        if (await this.#zoom.start('startZoom', direction, options.speed, stopsAtStart) && options.speed === 'slow' && lens?.name && lens.focalLengthMillimetres != null && this.#zoom.stops === stopsAtStart)
            this.#rocker = { name: lens.name, from: lens.focalLengthMillimetres }
    }

    /**
     * Always sent: a stop wins over a start or zoomTo still being prepared. After stopping a zoom Slate
     * started, it resolves once the focal length holds still (the lens coasts on and ZoomDistance
     * trails it by up to 0.4 s), so what the caller reads next is where the lens rests. The stop is what
     * was asked: a reading that cannot be had, or does not settle, leaves the next zoomTo to settle first.
     */
    async stopZoom(): Promise<void> {
        await this.#zoom.stop()
        const stroke = this.#rocker
        if (this.zoomSettling) {
            const landed = await this.settledFocalLength(false).catch(() => undefined)
            if (stroke && this.#rocker === stroke) stroke.landed = landed
        }
    }

    /** True for a while after Slate stopped a zoom, until the reading is seen to hold still. */
    private get zoomSettling(): boolean {
        const stoppedAtMs = this.#zoomStoppedAtMs
        return stoppedAtMs !== undefined && Date.now() - stoppedAtMs < ZOOM_SETTLE_MILLISECONDS
    }

    /**
     * Zooms towards a focal length and resolves to where the lens landed, read back once it settles:
     * the camera, not the request, decides. ZoomDistance trails the lens by about 0.25 s and the lens
     * coasts on after the stop, so every movement stops early by what it expects the lens to cover
     * still (its measured rate over the reading's lag, plus its coast), and the coast is learned from
     * each landing in this session. A long way off, a medium movement first brings the lens short of
     * the target; slow ones then approach it, always from the same side: a lens that goes past backs
     * off and approaches again. Within a millimetre (readings are whole millimetres) it has arrived.
     * Stalling on the way is the end of the lens's range, and resolves there. A lens not brought within
     * a millimetre in ZOOM_PASSES movements fails with CameraOutcomeUnknownError naming where it is.
     * No movement is shorter than the lens's shortest (minimumZoomTravel): a target nearer than that is
     * approached from farther back, and from the other side when the end of the range is in the way.
     * Right after a zoom Slate stopped, the starting focal length is read once it holds still.
     */
    async zoomTo(focalLengthMillimetres: number): Promise<number> {
        const stopsAtStart = this.#zoom.stops
        if (!Number.isFinite(focalLengthMillimetres) || focalLengthMillimetres <= 0)
            throw new CameraRefusedError('zoomTo', 'The focal length must be a positive number of millimetres')
        // A press still driving is stopped first: zoomTo starts from where the lens comes to rest.
        if (this.#zoom.zooming) await this.#zoom.halt()
        let states = await this.refreshPropertyStates()
        if (!remoteZoomAvailable(states)) throw new CameraUnsupportedError('zoomTo', zoomUnavailableReason)
        let start = sonyFocalLengthMillimetres(states)
        if (start === null) throw new CameraUnsupportedError('zoomTo', noFocalLengthReason)
        if (this.zoomSettling) {
            start = await this.settledFocalLength(false)
            states = this.listPropertyStates()
        }
        const target = focalLengthMillimetres
        const arrived = (landed: number) => Math.abs(landed - target) <= ZOOM_ARRIVAL_TOLERANCE_MILLIMETRES
        const stroke = this.#rocker; this.#rocker = undefined
        // A *measured* single half-mm detent on the slow rocker is not rounding noise. Reverse that
        // exact stroke once, never infer a fine step from the requested number or a lens model.
        if (stroke?.landed === start && stroke.from === target && Math.abs(start-target) === 0.5 && stroke.name === sonyLens(states)?.name) {
            const pass = await this.zoomPass(start,target,'slow','slow',states,stopsAtStart,ZOOM_REVERSAL_MILLISECONDS,false,true)
            if (!pass.interrupted && !arrived(pass.landed)) throw new CameraOutcomeUnknownError('zoomTo', `Lens settled at ${pass.landed} mm after returning toward ${target} mm`)
            return pass.landed
        }
        if (arrived(start)) return start

        const scaleBefore = zoomScale(states)
        const lensName = sonyLens(states)?.name ?? ''
        // The speed that moves this lens as the bench's speed 1 does: speed 1 itself unless a movement showed it far slower.
        let slow: ZoomSpeed = this.#zoomSlowSpeed.get(lensName) ?? 'slow'
        let promotions = 0
        const towards = Math.sign(target - start)
        // The way the last movement goes. It changes only when backing off is blocked by the end of the range.
        let approach = towards
        let at = start
        let previousSign = 0
        let repositioned = false
        for (let passes = 0; passes < ZOOM_PASSES + promotions; passes++) {
            const first = passes === 0
            const last = passes === ZOOM_PASSES + promotions - 1
            const shortest = minimumZoomTravel(this.zoomMotion(states, slow, approach, 'slow'))
            // Nearer than the shortest movement, a movement on would go past: it backs off first, unless it
            // just did (the approach is then as long as the lens allows).
            const shortBy = (target - at) * approach
            const short: boolean = shortBy > 0 && (repositioned || shortBy >= shortest - ZOOM_ARRIVAL_TOLERANCE_MILLIMETRES)
            // With one movement left there is no backing off: it goes straight for the target, whichever side.
            const direct = last && !short
            const medium = first && slow === 'slow' && Math.abs(target - start) > ZOOM_MEDIUM_SPEED_DISTANCE_MILLIMETRES
            const backOff = Math.max(ZOOM_REPOSITION_MILLIMETRES, shortest + 1)
            const aim = medium
                ? target - approach * ZOOM_MEDIUM_SHORT_MILLIMETRES
                : short || direct
                  ? target
                  : // Far enough back that the approach can be longer than the shortest movement.
                    target - approach * backOff
            const sign = Math.sign(aim - at)
            const startMilliseconds = previousSign !== 0 && sign !== previousSign ? ZOOM_REVERSAL_MILLISECONDS : ZOOM_STALL_MILLISECONDS
            // A reposition's landing is not learned from: it may have aimed past the end of the range.
            const speed: ZoomSpeed = medium ? 'medium' : slow
            const pass = await this.zoomPass(at, aim, speed, medium ? 'medium' : 'slow', first ? states : this.listPropertyStates(), stopsAtStart, startMilliseconds, short || direct)
            if (pass.interrupted) return pass.landed
            // Far short of where the bench lens would have gone, the lens is far slower than the bench's lens at this speed: the next
            // speed up drives it the way the bench's speed 1 does, for the rest of this session.
            const faster = speed === 'slow' ? 'medium' : speed === 'medium' ? 'fast' : undefined
            const bench = SONY_ZOOM_MOTION[medium ? 'medium' : 'slow']
            const expected = bench.coast + (bench.rate * Math.max(0, pass.drivenMilliseconds - ZOOM_MOTOR_START_MILLISECONDS)) / 1000
            const travelled = Math.abs(pass.landed - at)
            if (faster && travelled > 0 && expected >= ZOOM_RATE_JUDGED_MILLIMETRES && travelled < ZOOM_SLOW_LENS_FRACTION * expected) {
                slow = faster
                this.#zoomSlowSpeed.set(lensName, slow)
                promotions++
                previousSign = 0
                at = pass.landed
                if (arrived(at)) return at
                continue
            }
            // A movement towards the target, at least the shortest pulse long, left a lens that had never moved where it was.
            if (pass.sent && sign === towards && at === start && pass.landed === start)
                this.reportUnmovedLens(start, scaleBefore)
            if (arrived(pass.landed)) return pass.landed
            // Driving towards the target, the lens stopped by itself: the end of its range.
            if (pass.stalled && short) return pass.landed
            // Backing off could not get far enough back: the end of the range. Approach from the other side.
            const backedOff = (target - pass.landed) * approach >= shortest - ZOOM_ARRIVAL_TOLERANCE_MILLIMETRES
            if (!short && !direct && !medium && !backedOff) approach = -approach
            previousSign = sign
            repositioned = !short && backedOff
            at = pass.landed
        }
        const off = Math.round(Math.abs(at - target) * 10) / 10
        throw new CameraOutcomeUnknownError(
            'zoomTo',
            `The lens landed at ${at} mm, ${off} mm from the requested ${target} mm, after ${ZOOM_PASSES} movements`
        )
    }

    /**
     * The focal length never moved. With only optical zoom and no change in Zoom Scale, nothing
     * changed and the camera in effect refused; otherwise its digital zoom may have moved instead.
     */
    private reportUnmovedLens(start: number, scaleBefore: number | undefined): never {
        const states = this.listPropertyStates()
        const scaleAfter = zoomScale(states)
        const unchanged =
            scaleBefore !== undefined && scaleAfter !== undefined
                ? scaleAfter === scaleBefore
                : states.find(state => state.name === 'ZoomSetting')?.value === 'Optical Zoom Only'
        if (unchanged)
            throw new CameraRefusedError('zoomTo', `The focal length stayed at ${start} mm: zoomTo needs a power-zoom lens`)
        throw new CameraOutcomeUnknownError(
            'zoomTo',
            `The focal length read back ${start} mm, unchanged, but the camera may have moved its digital zoom instead (Clear Image or Digital Zoom is on)`
        )
    }

    /**
     * One movement towards `aim`, stopped when the lens is expected to come to rest there; or when it
     * stalls (no new reading for `startMilliseconds` before it first moves, ZOOM_STALL_MILLISECONDS
     * after), or stopZoom is called. Once the reading shows the lens moving, the stop is timed to the
     * millisecond rather than to the next read. With `learn`, its landing teaches this session's motion
     * for the speed and way.
     */
    private async zoomPass(
        from: number,
        aim: number,
        speed: ZoomSpeed,
        /** The bench speed whose numbers this lens's movement starts from (speed itself, unless the lens was promoted). */
        reference: ZoomSpeed,
        states: readonly SonyPropertyState[],
        stopsAtStart: number,
        startMilliseconds: number,
        learn: boolean,
        oneDetent = false
    ): Promise<{ landed: number; interrupted: boolean; sent: boolean; stalled: boolean; drivenMilliseconds: number }> {
        const direction: ZoomDirection = aim > from ? 'in' : 'out'
        const sign = direction === 'in' ? 1 : -1
        const motion = this.zoomMotion(states, speed, sign, reference)
        const sent = await this.#zoom.start('zoomTo', direction, speed, stopsAtStart)
        // A stop came in before the start went out: the lens was not moved, and `from` was just read.
        if (!sent) return { landed: from, interrupted: true, sent, stalled: false, drivenMilliseconds: 0 }
        const startedAtMs = Date.now()
        const movement = new ZoomMovement(from, sign, motion, SONY_ZOOM_MOTION[reference], startedAtMs)
        let last = from
        let lastChangeMs = Date.now()
        let lastReadMs = 0
        let stalled = false
        let onEstimate = false
        const deadline = Date.now() + ZOOM_SAFETY_STOP_MILLISECONDS
        try {
            while (Date.now() < deadline && this.#zoom.stops === stopsAtStart) {
                const untilStop = oneDetent ? Infinity : movement.millisecondsUntilStop(aim, Date.now())
                if (untilStop < ZOOM_POLL_MILLISECONDS + lastReadMs) {
                    if (untilStop > 0) await this.waitMs(Math.round(untilStop))
                    onEstimate = this.#zoom.stops === stopsAtStart
                    break
                }
                await this.waitMs(ZOOM_POLL_MILLISECONDS)
                const readStartMs = Date.now()
                const current = sonyFocalLengthMillimetres(await this.refreshPropertyStates())
                lastReadMs = Date.now() - readStartMs
                if (current === null) break
                movement.observe(current, Date.now())
                if (oneDetent && current !== from) break
                if (current !== last) {
                    last = current
                    lastChangeMs = Date.now()
                } else if (Date.now() - lastChangeMs > (movement.moved ? ZOOM_STALL_MILLISECONDS : startMilliseconds)) {
                    stalled = true
                    break
                }
            }
        } catch (error) {
            await this.#zoom.halt()
            throw new CameraOutcomeUnknownError('zoomTo', `The focal length could not be read while zooming: ${errorText(error)}`)
        }
        const interrupted = this.#zoom.stops !== stopsAtStart
        const stoppedAtMs = Date.now()
        movement.stopped(stoppedAtMs)
        if (!interrupted) await this.#zoom.halt()
        const landed = await this.settledFocalLength(movement.moved)
        const learned = learn && onEstimate ? movement.learn(landed) : undefined
        if (learned) this.#zoomMotion.set(zoomMotionKey(states, speed, sign), learned)
        return { landed, interrupted, sent, stalled, drivenMilliseconds: stoppedAtMs - startedAtMs }
    }

    /**
     * How the attached lens moves at a speed and way (1 tele, -1 wide): learned in this session, else
     * as learned the other way (the a6700's coasts within a millimetre of each other), else the bench's.
     */
    private zoomMotion(states: readonly SonyPropertyState[], speed: ZoomSpeed, sign: number, reference: ZoomSpeed = speed): ZoomMotion {
        const learned = this.#zoomMotion.get(zoomMotionKey(states, speed, sign))
        if (learned) return learned
        const otherWay = this.#zoomMotion.get(zoomMotionKey(states, speed, -sign))
        return otherWay ? { ...otherWay, coastSamples: 0, lagSamples: 0 } : SONY_ZOOM_MOTION[reference]
    }

    /**
     * Reads until the focal length has held still for ZOOM_STILL_MILLISECONDS; the camera's value,
     * never the requested one. Two equal reads are not enough: a lens still coasting can report the
     * same focal length twice. Until the reading has changed at all (`moved` false: a short movement
     * stopped before ZoomDistance showed it, which takes up to 0.4 s on the a6700), it must hold for
     * ZOOM_STALL_MILLISECONDS instead.
     */
    private async settledFocalLength(moved: boolean): Promise<number> {
        const stoppedAtMs = this.#zoomStoppedAtMs
        const deadline = Date.now() + ZOOM_SETTLE_MILLISECONDS
        let previous: number | null = null
        let stillSinceMs = Date.now()
        while (Date.now() < deadline) {
            const current = sonyFocalLengthMillimetres(await this.refreshPropertyStates())
            if (current === null)
                throw new CameraOutcomeUnknownError('zoomTo', 'The lens stopped reporting its focal length after zooming')
            if (previous !== null && current !== previous) moved = true
            const stillFor = moved ? ZOOM_STILL_MILLISECONDS : ZOOM_STALL_MILLISECONDS
            if (current !== previous) stillSinceMs = Date.now()
            else if (Date.now() - stillSinceMs >= stillFor) {
                // Seen at rest since the last stop; a later stop needs its own settle.
                if (this.#zoomStoppedAtMs === stoppedAtMs) this.#zoomStoppedAtMs = undefined
                return current
            }
            previous = current
            await this.waitMs(ZOOM_POLL_MILLISECONDS)
        }
        throw new CameraOutcomeUnknownError(
            'zoomTo',
            `The focal length was still changing (${previous} mm) after the zoom stopped`
        )
    }

    /**
     * One zoom-start command, unless stopZoom was called since the operation began (then nothing is
     * sent and this resolves false). The safety stop is armed first, so even an unconfirmed start
     * stops by itself. A stopZoom during the start's transaction queues behind it and stops the lens.
     * Sony's speed is 1 (slowest) to the top of Zoom Speed Range from the inventory just read; a
     * fixed-speed body, or one that reports no range, gets 1.
     */
    private async sendZoomOperation(value: number, action: string): Promise<void> {
        await this.controlDevice(SONY_ZOOM_OPERATION_CODE, this.registry.codecs.int8.encode(value), action)
    }

    /**
     * One Near/Far step (see SONY_NEAR_FAR_CODE). The lens's end is read from its focus position
     * (0xE043: 0 at the far end, 0xFFFF at the near end); a body that does not move that reading (an
     * a6700 kept 14948 while its focus moved) is never said to be at its end.
     */
    async nudgeFocus(direction: FocusDirection, size: FocusStepSize): Promise<FocusNudge> {
        requireNudge(direction, size)
        const states = await this.refreshPropertyStates()
        const mode = states.find(state => state.name === this.registry.properties.FocusMode.name)?.value
        if (mode !== 'Manual' && mode !== 'DMF') throw new CameraUnsupportedError('nudgeFocus', nudgeNeedsManualFocus)
        const step = SONY_FOCUS_STEPS[size] * (direction === 'far' ? 1 : -1)
        try {
            await this.controlDevice(SONY_NEAR_FAR_CODE, this.registry.codecs.int16.encode(step), `Sony focus ${direction}`)
        } catch (error) {
            if (error instanceof PTPResponseError) throw new CameraRefusedError('nudgeFocus', `The camera refused the focus step: ${errorText(error)}`)
            throw new CameraOutcomeUnknownError('nudgeFocus', `The focus step was not confirmed: ${errorText(error)}`)
        }
        await this.waitMs(SONY_FOCUS_SETTLE_MS)
        const after = await this.refreshPropertyStates()
            .then(read => Number(read.find(state => state.name === this.registry.properties.FocusPositionCurrentValue.name)?.rawValue))
            .catch(() => NaN)
        return { atLimit: direction === 'far' ? after === 0 : after === 0xffff }
    }

    override async availability(
        operation: CameraOperationName,
        capabilities: CameraCapabilities
    ): Promise<OperationAvailability | undefined> {
        if (operation === 'autofocus' || operation === 'setClock') return supported
        if (operation === 'nudgeFocus') {
            const mode = this.listPropertyStates().find(state => state.name === this.registry.properties.FocusMode.name)?.value
            return mode === 'Manual' || mode === 'DMF' ? supported : unsupported(nudgeNeedsManualFocus)
        }
        if (operation === 'setFocusPoint' || operation === 'resetFocusPoint') return this.availabilityOfFocus(capabilities)
        if (operation === 'getLiveViewFrame') return this.liveViewAvailability()
        if (operation === 'takePhoto' && this.inventoryLacks(this.registry.properties.StillImageSaveDestination))
            return unsupported(noSaveDestinationReason)
        const states = this.listPropertyStates()
        if (operation === 'startZoom' || operation === 'zoomTo') {
            if (!remoteZoomAvailable(states)) return unsupported(zoomUnavailableReason)
            if (operation === 'zoomTo' && sonyFocalLengthMillimetres(states) === null)
                return unsupported(noFocalLengthReason)
            return supported
        }
        return super.availability(operation, capabilities)
    }

    private liveViewAvailability(): OperationAvailability {
        const states = this.listPropertyStates()
        const overlay = states.some(state => state.name === 'OsdImageMode') ? supported : unsupported(overlayUnsupported)
        if (states.find(state => state.name === 'LiveViewStatus')?.value === 'NOT_SUPPORTED')
            return {
                supported: false,
                reason: 'The camera reports live view unavailable in its current mode',
                options: { overlay },
            }
        return { supported: true, options: { overlay } }
    }
}

interface SonyCardIndexWatch {
    find(matches: (item: MediaItem) => boolean, timeoutMilliseconds: number): Promise<MediaItem>
    stop(): void
}

/**
 * What a focus point changed on a Sony body, so `resetFocusPoint` can put it back: the focus area
 * it switched from (Wide, Zone and Center have no position) and subject detection it paused
 * (eye tracking would otherwise pull focus straight back to a face).
 */
interface SonyFocusSession {
    generation: number
    /** The spot size last active on the camera, without its tracking prefix. */
    lastSpot: string
    /** Face/Eye Frame Display was checked since subject detection was last seen turning on. */
    faceFramesChecked: boolean
}

function freshFocusSession(generation: number): SonyFocusSession {
    return { generation, lastSpot: SONY_DEFAULT_SPOT, faceFramesChecked: false }
}

function sonyTrackingPrefix(area: string): string | undefined {
    return SONY_TRACKING_PREFIXES.find(prefix => area.startsWith(prefix))
}

/** A spot without its tracking prefix: "Lock on AF Flexible Spot M" and "Tracking Flexible Spot M" are "Flexible Spot M". */
function sonyPlainArea(area: string): string {
    return area.slice(sonyTrackingPrefix(area)?.length ?? 0)
}

/** Sony's own label for a canonical focus area, from the vendor value names. */
function sonyAreaLabel(canonical: string): string | undefined {
    const names = controlValueNames('sony', 'focusArea')?.FocusArea ?? {}
    return Object.entries(names).find(([, name]) => name === canonical)?.[0]
}

const remoteZoomAvailable = (states: readonly SonyPropertyState[]) =>
    states.find(state => state.name === 'ZoomEnableStatus')?.value === 'Enabled'

/** Learned zoom motion is kept per lens (by its reported name), speed and way: a lens may coast further one way. */
function zoomMotionKey(states: readonly SonyPropertyState[], speed: ZoomSpeed, sign: number): string {
    return `${sonyLens(states)?.name ?? ''}|${speed}|${sign > 0 ? 'in' : 'out'}`
}

/** Zoom Scale (thousandths): the body's digital zoom magnification, when it reports one. */
function zoomScale(states: readonly SonyPropertyState[]): number | undefined {
    const scale = states.find(state => state.name === 'ZoomScale' && state.enabled)?.rawValue
    return scale === undefined ? undefined : Number(scale)
}

/**
 * The operations that a DeviceInfo reply lists, or undefined when the reply does not tell: a refusal, no list, or an
 * empty list, which cannot be true of a body that answered GetDeviceInfo.
 */
function listedOperations(reply: { code: number; data?: { operationsSupportedRaw?: number[] } }): number[] | undefined {
    const listed = reply.code === OK.code ? reply.data?.operationsSupportedRaw : undefined
    return listed?.length ? listed : undefined
}

function isTransportFailure(error: unknown): boolean {
    return (
        error instanceof PTPTimeoutError ||
        error instanceof PTPDisconnectedError ||
        error instanceof PTPProtocolError ||
        error instanceof PTPRecoveryRequiredError
    )
}

const isManualFocus = (mode: unknown) => mode === 'Manual' || mode === 'Manual Reverse'

const isFocusedStatus = (status: unknown) => status === 'AF_C_FOCUSED' || status === 'AF_S_FOCUSED'

/** A focus area whose position can be moved: any spot, in Sony's words (Flexible Spot) or Slate's (Spot). */
export function isMovableFocusArea(area: string): boolean {
    return /spot/i.test(area)
}

function errorText(error: unknown): string {
    return error instanceof Error ? error.message : String(error)
}
