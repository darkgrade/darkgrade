import { cameraControlDefinitions } from '@camera/controls'
import type { CameraRecoveryOptions, CameraRecoveryReport } from '@vendors/generic/generic-camera'
import type { ObjectInfo } from '@ptp/datasets/object-info-dataset'
import type { PhotoVideoMode } from '@camera/settings/values'
import type { CameraCapabilities, CameraControlId, CameraControlState, CameraRecordingState, OperationAvailability } from '@camera/controls'
import type { CameraEventHandler, CameraEventName, CameraOperationName, CardStatus, Clip, ConfirmedPhotoFile, FocusPointOptions, FocusResult, LiveViewFrame, MediaDownloadOptions, MediaItem, MediaPreviewSize, Overheating, PhotoRequest } from '@camera/driver'
import { CameraOutcomeUnknownError, CameraRefusedError, CameraUnsupportedError } from '@camera/errors'
import { parseExposureTime } from '@camera/exposure-time'
import { Logger } from '@core/logger'
import type { CameraPower } from '@workflows/camera-power'
import { PTPDecodeError, PTPDisconnectedError, PTPResponseError, PTPTimeoutError } from '@core/ptp-errors'
import type { DeviceInfo } from '@ptp/datasets/device-info-dataset'
import { OK } from '@ptp/definitions/response-definitions'
import { VendorIDs } from '@ptp/definitions/vendor-ids'
import type { OperationDefinition } from '@ptp/types/operation'
import type { PropertyDefinition } from '@ptp/types/property'
import type { OperationParams, OperationResponse } from '@ptp/types/type-helpers'
import { FujifilmWifiTransport } from '@transport/fujifilm-wifi/fujifilm-wifi-transport'
import type { DeviceDescriptor } from '@transport/interfaces/device.interface'
import { PTPEvent, TransportInterface } from '@transport/interfaces/transport.interface'
import type { ControlPropertyMap } from '@vendors/control-properties'
import {
    FujiFocusAtPoint,
    FujiGetLastImage,
    FujiStartRecording,
    FujiStopRecording,
    FujiStepExposureBias,
    FujiStepFNumber,
    FujiStepShutterSpeed,
    FujiUnlockFocus,
} from '@vendors/fujifilm/definitions/fujifilm-operation-definitions'
import {
    FujiCameraState,
    FujiClientState,
    FujiRemoteFocusMode,
    FujiRemoteImageSize,
    FujiRemoteAspectRatio,
    FujiJpegQuality,
    FujiRemoteShutterType,
    FujiRemoteISO,
    FujiRemoteMovieISO,
    FujiRemoteSessionVersion,
    FujiRemoteShutterSpeed,
    FujiRemoteDriveMode,
    FujiRemoteFlashMode,
    FujiRemoteSelfTimer,
    FujiSelfTimerDelay,
    FujiTetherISO,
    FujiExposureMicroseconds,
    FujiRemoteWhiteBalance,
    FujiBatteryInfo,
    FujiLensFNumberList,
    FujiViewCompression,
    FujiViewFolderVersion,
    FujiViewHandles,
    FujiViewRealSize,
    FujiViewVersion,
} from '@vendors/fujifilm/properties'
import {
    fujifilmApertureLabel,
    fujifilmBatteryLevel,
    fujifilmCompensationSteps,
    fujifilmExposureModes,
    fujifilmFilmSimulations,
    fujifilmFocusModes,
    fujifilmRawCompressions,
    fujifilmLiveViewSizes,
    fujifilmSelfTimerDelayLabel,
    fujifilmTetherIsoLabel,
    fujifilmTetherShutterLabel,
    fujifilmTetherShutterValue,
    fujifilmTetherShutters,
    fujifilmImageSizes,
    fujifilmFocusPoint,
    fujifilmIsoIsAuto,
    fujifilmIsoLabel,
    fujifilmNominalShutter,
    fujifilmShutterLabel,
    fujifilmShutterRank,
    fujifilmSigned16,
    fujifilmUnnamed,
    fujifilmDriveModes,
    fujifilmFlashModes,
    fujifilmPhotoFormats,
    fujifilmJpegQualities,
    fujifilmShutterTypes,
    fujifilmWritesRaw,
    fujifilmSelfTimers,
    fujifilmRemoteWhiteBalances,
    fujifilmWhiteBalances,
    fujifilmBatteryPercent,
    fujifilmUsbKelvin,
    fujifilmUsbLookChoices,
    parseFujifilmChanges,
    parseFujifilmRemoteDescriptors,
    type FujifilmRemoteDescriptor,
} from '@vendors/fujifilm/remote-state'
import { propertyWithCode, readControlDeviceInfo, type ControlObservation, type ControlWrite, type PropertyState } from '@vendors/generic/control-observation'
import { operationsAdvertised, requirePoint, supported, unsupported } from '@vendors/generic/generic-operations'
import { jpegThroughEnd } from '@vendors/generic/jpeg-end'
import { reportingRefusals } from '@vendors/generic/ptp-object-index'
import { cardObjectFile, classified } from '@vendors/generic/shutter-outcome'
import { VendorExtensionCamera } from '@vendors/generic/vendor-extension-camera'
import { createFujifilmRegistry } from '@vendors/registry'

const REMOTE_SHOOTING = 6
const REMOTE_LIVE_VIEW = 22
const IMAGE_VIEWING = 20
/** The one card an image-viewing session reads; the body answers no GetStorageIDs there. */
const VIEWING_STORAGE = 0x10000001
const CHANGED_VALUES = 0xd212
const EXPOSURE_PROGRAM = 0x500e
/** InvalidDevicePropValue: what a body answers a value it does not take. */
const INVALID_PROPERTY_VALUE = 0x201c
const F_NUMBER = 0x5007
const EXPOSURE_BIAS = 0x5010
/** A step shows in the body's state about half a second after it is acknowledged. */
const STEP_SETTLE_MS = 2_000
/** Fujifilm's event for a finished photo whose preview can be read; libfuji fujiptp.h PTP_EC_FUJI_PreviewAvailable. */
const PREVIEW_AVAILABLE = 0xc001
/** A release with its exposure, focus and write; the X100VI answered within two seconds at 1/30 s. */
const PHOTO_TIMEOUT_MS = 60_000
/** How long ending a session waits for the operation in flight. */
const CLOSE_WAITS_MS = 15_000
/** How long one live view read waits for a frame (the first after a card read took 2.3 s on an X100VI). */
const LIVE_VIEW_READ_MS = 4_000
/** The standard CaptureComplete event: the photo is on the card and the body takes every operation again. */
const CAPTURE_COMPLETE = 0x400d
/** The X100VI sent CaptureComplete three seconds after the preview; past this the wait is given up. */
const SAVE_TIMEOUT_MS = 15_000
const FOCUS_POINT = 0xd17c
/** 1 while the body holds focus after FujiFocusAtPoint, 0 otherwise; read on an X100VI. */
const FOCUS_HELD = 0xd209
const BATTERY_LEVEL = 0xd242
/** How often the state list is read for a `settingsChanged` subscriber; XApp polls the same list while it shows the remote screen. */
const SETTINGS_POLL_MS = 1_000
/**
 * The state-list entries behind Slate's settings: white balance, aperture, focus mode, flash,
 * exposure mode, compensation, self-timer, film simulation, quality, both sensitivities, shutter,
 * size and aspect, photo or video, and the focus point. The rest of the list (card counts, battery,
 * held focus, and one entry an X100VI moved after each photo) is not a setting.
 */
const SETTINGS = new Set([0x5005, F_NUMBER, 0x500a, 0x500c, EXPOSURE_PROGRAM, EXPOSURE_BIAS, 0x5012, 0xd001, 0xd018, 0xd02a, 0xd02b, 0xd240, 0xd241, 0xd246, FOCUS_POINT])
/**
 * The body's fault word in its state (0xD21B): 0 is none and 14 is the high-temperature limit, after
 * which it shuts down. Values: XApp 2.7.6 CameraControlActivity (PROPERTY_DEVICE_ERROR). An X100VI
 * read 0 throughout and 0x3000 once after a stop; 14 was never seen on one.
 */
const DEVICE_ERROR = 0xd21b
const DEVICE_ERROR_NONE = 0
const DEVICE_ERROR_TOO_HOT = 14
/** Photos the card still holds at the current quality; fell by one with each release on an X100VI. */
const PHOTOS_REMAINING = 0xd229
/** Seconds of movie the card still holds; libfuji fujiptp.h names it the remaining movie time. */
const MOVIE_SECONDS_REMAINING = 0xd22a
const MANUAL_FOCUS = 0x0001
/** The X100VI held focus about 1.5 seconds after the command in room light. */
const FOCUS_TIMEOUT_MS = 5_000
const VIEW_LISTING = 0x10000001
/** The X100VI reported the clip's object 0.2 s after the start. */
const STILLS = 0
const MOVIE = 1
/** The body ignores an end of open capture while it closes the clip's file. */
const RECORD_SAVE_MS = 3_000
/** How long a card listing is re-read for the file of a photo the body has reported saved. */
const LISTING_SETTLE_MS = 5_000
const recordingNeedsRemote = 'Fujifilm records by remote command only over the camera\'s own Wi-Fi'
/**
 * An X100VI's access point usually carried 0.3 to 1.4 MB a second, and twice stalled to about 70 KB
 * a second (700,832 bytes of a 1 MB chunk in the 10 s transaction timeout, 2026-12-10). A quarter
 * megabyte still arrives in time at that rate.
 */
const WIFI_CHUNK_BYTES = 256 * 1024
/** How many times one download chunk is asked for when the body's Wi-Fi stalls under it. */
const WIFI_CHUNK_ATTEMPTS = 3
/**
 * Tethered shooting over USB: an action is written to CameraAction (0xD208) and InitiateCapture carries
 * it out. The property codes are named in libfuji (lib/fujiptp.h at 59034fb7) and listed by an X-T4
 * (firmware 1.00) in its capability dump. The action values and the order they are sent in have not
 * run on a camera and no second source confirms them.
 */
const TETHER_HALF_PRESS = 0x0200
const TETHER_RELEASE_HALF_PRESS = 0x0004
const TETHER_SHOOT = 0x0304
/** [start, stop] actions of a focus drive: the AF modes, manual focus, and the X-Pro2 in an AF mode. Not run on a camera. */
const TETHER_AF_DRIVE = [0x9300, 0x0005] as const
const TETHER_AF_DRIVE_MANUAL = [0xa000, 0x0006] as const
const TETHER_AF_DRIVE_XPRO2 = [0x9100, 0x0001] as const
const TETHER_FOCUS_MODE_MANUAL = 1
/** From this value up 0x500D is a code, not microseconds; one the table lacks is waited for about two hours (the wait is twice the time). */
const TETHER_LONG_EXPOSURE_CODES = 10_079_368
const TETHER_UNKNOWN_EXPOSURE_SECONDS = 3630
const TETHER_AF_BUSY = 1
const TETHER_AF_FOCUSED = 2
const TETHER_AF_FAILED = 3
const TETHER_PRIORITY_CAMERA = 1
const TETHER_PRIORITY_COMPUTER = 2
const TETHER_FOCUS_TIMEOUT_MS = 10_000
/** The file is waited for 35 seconds, and twice the exposure more for a long one. Not measured on a camera. */
const TETHER_FILE_TIMEOUT_MS = 35_000
type TetherFile = { info: ObjectInfo; objectHandle: number }
/** How long a RAW listed first waits for its JPEG pair. */
const TETHER_PAIR_GRACE_MS = 1_000
const ASSOCIATION = 0x3001
/** Where a tethered body keeps its newest live view frame. Not read from a camera yet. */
const TETHER_LIVE_VIEW_OBJECT = 0x80000001
const TETHER_LIVE_VIEW_TRIES = 40
const INVALID_OBJECT_HANDLE = 0x2009
const DEVICE_BUSY = 0x2019
const ACCESS_DENIED = 0x200f
const overlayUnsupported = 'Fujifilm live view carries no display overlay'
const needsWifi =
    'Fujifilm bodies take remote shooting over their own Wi-Fi, started from Bluetooth; over USB this body offers files or RAW conversion only'

/**
 * A Fujifilm body. Over USB it is the generic driver with Fujifilm's cited operations. Over the
 * body's own Wi-Fi (`connectFujifilmWifiCamera`) it opens remote shooting: exposure settings, the
 * live view stream and the shutter, all in PTP containers on Fujifilm's TCP sockets.
 */
export class FujifilmCamera extends VendorExtensionCamera {
    declare public registry: ReturnType<typeof createFujifilmRegistry>
    /** The Wi-Fi sockets, when this session runs over them; the driver's own transport is the instrumented one. */
    private readonly wifi?: FujifilmWifiTransport
    /** The latest value of each property the body has reported through 0xD212, as unsigned 32 bits. */
    private readonly remoteValues = new Map<number, number>()
    private remoteDescriptors: FujifilmRemoteDescriptor[] = []
    /** The transaction that opened remote capture; TerminateOpenCapture names it. */
    private openCapture?: number
    /** True once this session took the computer's priority on a tethered body; it is handed back on disconnect. */
    private tetherPrioritized = false
    private usbInfo?: DeviceInfo
    private cardCounts: { photos?: number; seconds?: number } = {}
    /**
     * Resolves once the body has finished saving the last photo (CaptureComplete, about three seconds
     * after the preview on an X100VI). Until then it drops TerminateOpenCapture without answering.
     */
    private saving: Promise<unknown> = Promise.resolve()
    /** The transaction id of the unanswered FujiStartRecording, while a clip runs. */
    private recording?: number
    /** The session is image viewing: the card is readable and nothing else is. */
    private viewing = false
    private viewingList: number[] = []
    private readonly eventWaiters = new Map<number, Array<() => void>>()
    /** Cancels for the event waits still armed, so a failed release or a disconnect leaves no timer behind. */
    private readonly eventWaits = new Set<() => void>()
    /** The card has been listed in this session, so a later listing can be compared with it. */
    private listed = false
    /** A switch between shooting and viewing failed part-way: the session is in neither, until a reconnect. */
    private unsettled = false
    private readonly settingsHandlers = new Set<() => void>()
    private settingsPoll?: ReturnType<typeof setTimeout>
    /** The shutter in use as last read (0xD243); undefined where the body does not answer it. */
    private shutterType?: number
    /** True while a poll's read is queued or running: the one loop restarts when it ends, never a second beside it. */
    private settingsReading = false
    /** Above 0 while Slate steps a setting itself: the steps between are not each a change to report. */
    private settingsQuiet = 0
    private settingsMoved = false
    /** This session wrote movie mode itself; one found there says nothing about a clip already running. */
    private wroteMovie = false
    /** A start or stop went unanswered, so whether a clip is running is not known. */
    private recordingInDoubt = false
    /** @internal Event waits still armed; none outlasts the operation that asked for it. */
    get armedEventWaits(): number {
        return this.eventWaits.size
    }

    /** @internal How long a taken photo may take to be saved, and then to be listed; tests shorten both. */
    saveTimeoutMs = SAVE_TIMEOUT_MS
    /** @internal How long a later release or switch is held back for a photo the body has not reported saved. */
    saveHoldMs = PHOTO_TIMEOUT_MS
    listingSettleMs = LISTING_SETTLE_MS
    /** One operation at a time: live view, the card and the recorder are polled off the camera's own queue. */
    private turn: Promise<unknown> = Promise.resolve()
    /** The Auto ISO value this session last saw, the only Auto offered: the body lists six and names none. */
    private autoIso?: number

    constructor(transport: TransportInterface, logger: Logger) {
        super(transport, logger, createFujifilmRegistry(transport.isLittleEndian()), VendorIDs.FUJIFILM)
        if (transport instanceof FujifilmWifiTransport) {
            this.wifi = transport
            this.defaultChunkSize = WIFI_CHUNK_BYTES
            // An unanswered command leaves this transport in step: it reads a container whole or not at
            // all, and the transaction layer drops an answer that comes for a transaction already given
            // up. So the session goes on after a timeout, which keeps Stop sendable for an unanswered start.
            this.configureTransactions({ recoverTransport: async () => {} })
        }
    }

    /** Over Wi-Fi the body takes session 1 only; any other id is refused with InvalidParameter (0x201D). */
    protected override createSessionId(): number {
        return this.wifi ? 1 : super.createSessionId()
    }

    /**
     * Runs one operation with the session to itself. Every operation here may move the session
     * between shooting and viewing, and one arriving in the middle of another's switch would be sent
     * to a body that is in neither.
     */
    private exclusive<Result>(operation: string, action: () => Promise<Result>): Promise<Result> {
        const run = this.turn.then(async () => {
            if (this.unsettled)
                throw new CameraRefusedError(operation, 'The camera did not finish changing between shooting and reading its card; reconnect to it')
            return action()
        })
        this.turn = run.catch(() => undefined)
        return run
    }

    /** Over Wi-Fi the shutter is stepped; a tethered body lists no times and is written one from the cited table. */
    override stepsShutterSpeed(): boolean {
        return this.wifi !== undefined || (this.usbInfo?.devicePropertiesSupported.includes(this.registry.properties.FujiCaptureControl.code) ?? false)
    }

    /**
     * Over Wi-Fi recovery never closes the session: an X100VI ends its Wi-Fi when the session closes
     * (CloseSession answered OK, and every command after it SessionNotOpen, 2026-12-10), and only a
     * Bluetooth wake brings it back. So a session that still answers is kept, open; one that does
     * not is reported as needing that wake.
     */
    override async recover(device?: DeviceDescriptor, options: CameraRecoveryOptions = {}): Promise<CameraRecoveryReport> {
        const wifi = this.wifi
        if (!wifi) return super.recover(device, options)
        const started = Date.now()
        const stepTimeout = options.stepTimeoutMilliseconds ?? 8_000
        await Promise.race([this.turn, this.waitMs(CLOSE_WAITS_MS)])
        let detail = 'The camera is not connected'
        if (this.transport.isConnected() && this.sessionId !== null) {
            try {
                await this.exclusive('recover', async () => {
                    let timer: ReturnType<typeof setTimeout> | undefined
                    const late = new Promise<never>((_, reject) => {
                        timer = setTimeout(() => reject(new PTPTimeoutError('response', stepTimeout)), stepTimeout)
                    })
                    try {
                        await Promise.race([this.readRemoteChanges(), late])
                    } finally {
                        clearTimeout(timer)
                    }
                })
                const info = this.remoteDeviceInfo()
                return {
                    recovered: true,
                    needsPhysicalAction: false,
                    steps: [{ step: 'session', ok: true, durationMilliseconds: Date.now() - started }],
                    durationMilliseconds: Date.now() - started,
                    identity: { manufacturer: String(info.manufacturer ?? ''), model: String(info.model ?? ''), firmware: String(info.deviceVersion ?? '') },
                }
            } catch (error) {
                detail = error instanceof Error ? error.message : String(error)
            }
        }
        // What is left of a session that does not answer is dropped; the body has to be woken again.
        this.unsettled = false
        await this.closeSessionAndTransport().catch(() => undefined)
        return {
            recovered: false,
            needsPhysicalAction: true,
            steps: [{ step: 'session', ok: false, durationMilliseconds: Date.now() - started, detail: `${detail}. Wake the camera's Wi-Fi over Bluetooth and connect again.` }],
            durationMilliseconds: Date.now() - started,
        }
    }

    override async connect(device?: DeviceDescriptor): Promise<void> {
        // A session that is open stays as it is: opening another would close this one, and with it the camera's Wi-Fi.
        if (this.wifi && this.transport.isConnected() && this.sessionId !== null && !this.unsettled) {
            await this.wifi.openEventChannel()
            this.pollSettings()
            return
        }
        await super.connect(device)
        // A new session knows nothing of the last one, over USB as over Wi-Fi.
        this.openCapture = undefined
        this.tetherPrioritized = false
        if (!this.wifi) {
            this.usbInfo = undefined
            return
        }
        // A new session knows nothing of the last one: not a switch it stopped in, a clip it started or a card it listed.
        this.unsettled = false
        this.viewing = false
        this.viewingList = []
        this.listed = false
        this.recording = undefined
        this.recordingInDoubt = false
        this.wroteMovie = false
        this.shutterType = undefined
        this.saving = Promise.resolve()
        this.cardCounts = {}
        this.autoIso = undefined
        this.remoteValues.clear()
        this.remoteDescriptors = []
        try {
            // Wi-Fi answers GetDeviceInfo locally from the registration reply, even if opening the mode fails.
            if (this.wifi.model) await this.identifyDevice(this.remoteDeviceInfo())
            if (this.wifi.purpose === 'viewing') await this.openImageViewing()
            else await this.openRemoteShooting()
        } catch (error) {
            await this.closeSessionAndTransport().catch(() => undefined)
            throw error
        }
        // Listeners kept from before a failed recover are told again from this session on.
        this.pollSettings()
    }

    /**
     * The order libfuji uses for bodies of the X100VI's generation, each step read back on that body:
     * the body says what it started Wi-Fi for, the client asks for remote shooting with live view,
     * echoes the session version and opens capture; only then does the body accept the event and
     * live view sockets.
     */
    private async openRemoteShooting(returning = false): Promise<void> {
        // Returning from image viewing, what was read before stands: the body reports changes only, and
        // a setting missing from the first read back is not one that reads as nothing.
        if (!returning) this.remoteValues.clear()
        this.openCapture = undefined
        // Coming back from image viewing the body reports that state (20 on an X100VI); the write below is what returns it.
        let state = returning ? REMOTE_SHOOTING : 0
        for (const deadline = Date.now() + 20_000; !state && Date.now() < deadline; await this.waitMs(250)) {
            await this.readRemoteChanges()
            state = this.remoteValues.get(FujiCameraState.code) ?? (await this.readValue(FujiCameraState))
        }
        if (state !== REMOTE_SHOOTING)
            throw new CameraRefusedError(
                'connect',
                `The camera started its Wi-Fi for something other than remote shooting (state ${state}); start it for remote shooting from Bluetooth`
            )
        await this.set(FujiCameraState, REMOTE_SHOOTING)
        await this.set(FujiClientState, REMOTE_LIVE_VIEW)
        await this.set(FujiRemoteSessionVersion, await this.readValue(FujiRemoteSessionVersion))
        const opened = await this.send(this.registry.operations.InitiateOpenCapture, { StorageID: 0, ObjectFormatCode: 0 })
        if (opened.code !== OK.code) throw new PTPResponseError(opened.code, undefined, { operation: 'InitiateOpenCapture' })
        this.openCapture = this.wifi!.lastTransactionId
        await this.wifi!.openEventChannel()
        await this.wifi!.openLiveViewChannel()
        if (returning) this.wifi!.discardLiveView()
        await this.readRemoteChanges()
        this.remoteDescriptors = await this.readRemoteDescriptors()
    }

    /** FujiKit's order for image viewing, which listed and read this X100VI's card. */
    private async openImageViewing(): Promise<void> {
        this.viewing = false
        await this.readRemoteChanges()
        await this.set(FujiClientState, IMAGE_VIEWING)
        await this.set(FujiViewVersion, await this.readValue(FujiViewVersion))
        await this.set(FujiViewCompression, 0)
        await this.set(FujiViewRealSize, 0)
        // The body answers no listing until these have been asked, whatever they answer.
        const operations = this.registry.operations
        await this.send(operations.FujiGetViewObjectInfo, { ObjectHandle: VIEW_LISTING })
        await this.send(operations.FujiGetViewThumb, { ObjectHandle: VIEW_LISTING })
        await this.send(operations.FujiGetImportFolders, {})
        await this.readValue(FujiViewFolderVersion)
        await this.send(operations.FujiGetImportDates, { First: 0, Count: 30_000 })
        this.viewingList = await this.viewingHandles()
        this.listed = true
        await this.set(FujiViewCompression, 2)
        await this.set(FujiViewRealSize, 1)
        this.viewing = true
    }

    /*
     * One Wi-Fi session does both, one at a time: XApp ends open capture and asks for image viewing
     * to read the card, then asks for remote shooting again. On an X100VI the first took 2.2 s and
     * the second 1.2 s, and the photo just taken headed the viewing list. So a card operation moves
     * the session to viewing and a shooting operation moves it back; settings, battery and card
     * counts read in shooting stand while the session views.
     */
    private noteCardCounts(): void {
        if (this.driveMode() === STILLS)
            this.cardCounts = { photos: this.remoteValue(PHOTOS_REMAINING), seconds: this.remoteValue(MOVIE_SECONDS_REMAINING) }
    }

    private async enterViewing(operation: string): Promise<void> {
        if (!this.wifi || this.viewing) return
        if (this.recording !== undefined) throw new CameraRefusedError(operation, 'The camera is recording')
        await this.saving
        try {
            // The last shooting-mode reading is what the session answers from while it views the card.
            await this.readRemoteChanges()
            this.noteCardCounts()
            if (this.openCapture !== undefined) {
                const transaction = this.openCapture
                const ended = await this.send(this.registry.operations.TerminateOpenCapture, { TransactionID: transaction })
                if (ended.code !== OK.code) throw new PTPResponseError(ended.code, undefined, { operation: 'TerminateOpenCapture' })
                this.openCapture = undefined
            }
            await this.set(FujiCameraState, REMOTE_SHOOTING)
            await this.openImageViewing()
        } catch (error) {
            this.unsettled = true
            throw error
        }
    }

    private async enterShooting(): Promise<void> {
        if (!this.wifi || !this.viewing) return
        try {
            await this.openRemoteShooting(true)
            this.viewing = false
        } catch (error) {
            this.viewing = false
            this.unsettled = true
            throw error
        }
    }

    /** The card's handles in an image-viewing session: a count, then that many handles. */
    private async viewingHandles(): Promise<number[]> {
        const operation = this.registry.operations.GetDevicePropValue
        const response = await this.send(operation, { DevicePropCode: FujiViewHandles.code })
        if (response.code !== OK.code) throw new PTPResponseError(response.code, undefined, { operation: operation.name })
        const data: unknown = response.data
        if (!(data instanceof Uint8Array) || data.length < 4) throw new PTPDecodeError('The camera sent no handle list')
        const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
        const count = view.getUint32(0, true)
        if (data.length < 4 + 4 * count) throw new PTPDecodeError(`The camera listed ${count} handles in ${data.length} bytes`)
        return Array.from({ length: count }, (_, index) => view.getUint32(4 + 4 * index, true))
    }

    override async disconnect(): Promise<void> {
        this.settingsHandlers.clear()
        await super.disconnect()
    }

    protected override async closeSessionAndTransport(): Promise<void> {
        // An operation in flight finishes first (a start still waiting for its answer would otherwise
        // leave a clip no session can stop), for a bounded time.
        await Promise.race([this.turn, this.waitMs(CLOSE_WAITS_MS)])
        // The reading stops with the session; the listeners stay for a session opened again after a
        // failed recover, and go on disconnect, as the shared ones do.
        if (this.settingsPoll !== undefined) clearTimeout(this.settingsPoll)
        this.settingsPoll = undefined
        this.viewing = false
        this.usbInfo = undefined
        for (const cancel of [...this.eventWaits]) cancel()
        // A clip this session started is stopped before the session ends: Stop names the start's
        // transaction, which no later session has, so a clip left running could not be stopped from Slate.
        if (this.wifi && this.recording !== undefined && this.transport.isConnected()) {
            const transaction = this.recording
            this.recording = undefined
            const stopped = await this.send(FujiStopRecording, { StartTransactionID: transaction }).catch(() => undefined)
            if (stopped?.code === OK.code) this.saving = this.waitMs(RECORD_SAVE_MS)
        }
        if (this.openCapture !== undefined && this.transport.isConnected()) {
            const transaction = this.openCapture
            this.openCapture = undefined
            await this.saving
            await this.send(this.registry.operations.TerminateOpenCapture, { TransactionID: transaction }).catch(() => undefined)
            this.wifi?.closeLiveViewChannel()
        }
        this.openCapture = undefined
        if (this.tetherPrioritized && this.transport.isConnected()) await this.tetherPriority(TETHER_PRIORITY_CAMERA).catch(() => undefined)
        this.tetherPrioritized = false
        await super.closeSessionAndTransport()
    }

    /**
     * In remote shooting the body answers GetDeviceInfo with OK and no dataset. What the session
     * itself has read stands in: the model from the registration answer, the settings the body
     * listed as remote and the operations this driver sends there.
     */
    override async send<Op extends OperationDefinition>(
        operation: Op,
        params: OperationParams<Op>,
        data?: Uint8Array,
        maxDataLength?: number
    ): Promise<OperationResponse<Op>> {
        const { operations } = this.registry
        if (this.wifi && operation.code === operations.GetDeviceInfo.code)
            return { code: OK.code, data: this.remoteDeviceInfo() } as OperationResponse<Op>
        // The body's access point stalls for ten seconds and more at times (X100VI, three downloads
        // on 2026-12-10). A chunk is a read, and the transport drops the late answer, so it is asked again.
        if (this.wifi && operation.code === operations.GetPartialObject.code)
            for (let attempt = 1; ; attempt++)
                try {
                    return await super.send(operation, params, data, maxDataLength)
                } catch (error) {
                    if (!(error instanceof PTPTimeoutError) || attempt === WIFI_CHUNK_ATTEMPTS || !this.transport.isConnected()) throw error
                }
        // Image viewing answers none of these three; what the session knows stands in.
        if (this.viewing && operation.code === operations.GetStorageIDs.code)
            return { code: OK.code, data: [VIEWING_STORAGE] } as OperationResponse<Op>
        if (this.viewing && operation.code === operations.GetObjectHandles.code)
            return { code: OK.code, data: this.viewingList } as OperationResponse<Op>
        if (this.viewing && operation.code === operations.GetStorageInfo.code)
            return {
                code: OK.code,
                data: {
                    storageType: 4,
                    filesystemType: 3,
                    accessCapability: 1,
                    maxCapacity: 0n,
                    freeSpaceInBytes: 0n,
                    freeSpaceInImages: 0,
                    storageDescription: '',
                    volumeLabel: '',
                },
            } as OperationResponse<Op>
        return super.send(operation, params, data, maxDataLength)
    }

    private remoteDeviceInfo(): DeviceInfo {
        const { operations } = this.registry
        const sent = this.viewing
            ? [
                  operations.GetDeviceInfo,
                  operations.OpenSession,
                  operations.CloseSession,
                  operations.GetStorageIDs,
                  operations.GetStorageInfo,
                  operations.GetObjectHandles,
                  operations.GetObjectInfo,
                  operations.GetThumb,
                  operations.GetPartialObject,
                  operations.GetDevicePropValue,
                  operations.SetDevicePropValue,
              ]
            : this.shootingOperations()
        const properties = [...new Set([...this.remoteDescriptors.map(descriptor => descriptor.code), ...this.remoteValues.keys()])]
        return this.deviceInfoOf(sent, properties)
    }

    private shootingOperations(): OperationDefinition[] {
        const { operations } = this.registry
        return [
            operations.GetDeviceInfo,
            operations.OpenSession,
            operations.CloseSession,
            operations.InitiateCapture,
            operations.GetDevicePropValue,
            operations.SetDevicePropValue,
            operations.TerminateOpenCapture,
            operations.InitiateOpenCapture,
            operations.FujiGetDeviceInfo,
            operations.FujiGetLastImage,
            operations.FujiStepShutterSpeed,
            operations.FujiStepFNumber,
            operations.FujiStepExposureBias,
            operations.FujiFocusAtPoint,
            operations.FujiUnlockFocus,
        ]
    }

    private deviceInfoOf(sent: OperationDefinition[], properties: number[]): DeviceInfo {
        return {
            standardVersion: 100,
            vendorExtensionID: VendorIDs.FUJIFILM,
            vendorExtensionVersion: 0,
            vendorExtensionDesc: '',
            functionalMode: 0,
            operationsSupportedRaw: sent.map(operation => operation.code),
            operationsSupportedDecoded: sent.map(operation => operation.name),
            eventsSupportedRaw: [],
            eventsSupportedDecoded: [],
            devicePropertiesSupported: properties,
            devicePropertiesSupportedDecoded: properties.map(code => propertyWithCode(this, code)?.name ?? `0x${code.toString(16)}`),
            captureFormats: [],
            imageFormatsRaw: [],
            imageFormatsDecoded: [],
            manufacturer: 'FUJIFILM',
            model: this.wifi?.model ?? '',
            deviceVersion: '',
            serialNumber: '',
        }
    }

    /** Folds what changed since the last read into the session's picture of the body. */
    private async readRemoteChanges(): Promise<void> {
        const operation = this.registry.operations.GetDevicePropValue
        const response = await this.send(operation, { DevicePropCode: CHANGED_VALUES })
        if (response.code !== OK.code) throw new PTPResponseError(response.code, undefined, { operation: operation.name })
        if (!(response.data instanceof Uint8Array)) return
        let changed = false
        for (const [code, value] of parseFujifilmChanges(response.data)) {
            const before = this.remoteValues.get(code)
            if (before !== undefined && before !== value && SETTINGS.has(code)) changed = true
            this.remoteValues.set(code, value)
            // Movie mode reads 0xFFFFFFFF here, which is not one of the stills Auto settings.
            if (code === FujiRemoteISO.code && fujifilmIsoIsAuto(value) && value >>> 0 !== 0xffffffff) this.autoIso = value
        }
        if (!changed) return
        if (this.settingsQuiet > 0) {
            this.settingsMoved = true
            return
        }
        this.tellSettingsChanged()
    }

    /** A listener that throws must not fail the read that noticed the change, nor the listeners after it. */
    private tellSettingsChanged(): void {
        for (const handler of [...this.settingsHandlers]) {
            try {
                handler()
            } catch {
                continue
            }
        }
    }

    /**
     * Reads the state list once a second while someone listens for `settingsChanged`, each read
     * scheduled after the last one ends and taking its turn with every other operation. It stops
     * with the last listener, and reads nothing while the session reads the card or is closed.
     */
    private pollSettings(): void {
        if (this.settingsPoll !== undefined || this.settingsReading || !this.settingsHandlers.size) return
        // What a session can be read in is asked again once the read has its turn: it may have closed while waiting.
        const ready = () => this.wifi !== undefined && this.transport.isConnected() && this.sessionId !== null && !this.viewing && !this.unsettled
        this.settingsPoll = setTimeout(() => {
            this.settingsPoll = undefined
            this.settingsReading = true
            void (ready() ? this.exclusive('settingsChanged', () => (ready() ? this.readRemoteChanges() : Promise.resolve())) : Promise.resolve())
                .catch(() => undefined)
                .then(() => {
                    this.settingsReading = false
                    this.pollSettings()
                })
        }, SETTINGS_POLL_MS)
        if (typeof this.settingsPoll === 'object' && 'unref' in this.settingsPoll) this.settingsPoll.unref()
    }

    /** A body without the code answers DevicePropNotSupported: then there is no shutter type to report. */
    private async readShutterType(): Promise<number | undefined> {
        try {
            return await this.readValue(FujiRemoteShutterType)
        } catch (error) {
            // A body that never answers this one read has no shutter type to report either; its other settings still read.
            if (error instanceof PTPResponseError || error instanceof PTPDecodeError || error instanceof PTPTimeoutError) return undefined
            throw error
        }
    }

    private async readRemoteDescriptors(): Promise<FujifilmRemoteDescriptor[]> {
        const response = await this.send(this.registry.operations.FujiGetDeviceInfo, {})
        if (response.code !== OK.code) throw new PTPResponseError(response.code, undefined, { operation: 'FujiGetDeviceInfo' })
        const data: unknown = response.data
        return data instanceof Uint8Array ? parseFujifilmRemoteDescriptors(data) : []
    }

    /** A property's value in the body's own state; a signed 16-bit one is read as such. */
    private remoteValue(code: number): number | undefined {
        const value = this.remoteValues.get(code)
        return value === undefined ? undefined : code === EXPOSURE_BIAS ? fujifilmSigned16(value) : value
    }

    override async observeControlStates(requested?: CameraControlId, deviceInfo?: DeviceInfo): Promise<ControlObservation> {
        if (!this.wifi) return this.exclusive('getCapabilities', () => this.observeUsbLook(requested, deviceInfo))
        return this.exclusive('getCapabilities', () => this.observeRemote(requested))
    }

    /** The USB session's DeviceInfo: what the body advertises changes only with its USB mode, which re-enumerates it. */
    private async usbDeviceInfo(given?: DeviceInfo): Promise<DeviceInfo> {
        return (this.usbInfo ??= given ?? (await readControlDeviceInfo(this)))
    }

    /** A property's descriptor over USB, where the body's present mode answers one. */
    private async usbDescriptor(code: number) {
        try {
            const response = await this.send(this.registry.operations.GetDevicePropDesc, { DevicePropCode: code })
            return response.code === OK.code && response.data?.devicePropertyCode === code ? response.data : undefined
        } catch (error) {
            if (error instanceof PTPResponseError || error instanceof PTPDecodeError) return undefined
            throw error
        }
    }

    /** The look settings a USB body advertises, by the control each one is. */
    private usbLook() {
        const { properties } = this.registry
        return [
            ['whiteBalance', FujiRemoteWhiteBalance],
            ['colorTemperature', properties.FujiColorTemperature],
            ['pictureStyle', properties.FujiFilmSimulation],
            ['photoFormat', properties.FujiImageQuality],
            ['jpegQuality', FujiJpegQuality],
            ['focusMode', FujiRemoteFocusMode],
            ['exposureMode', properties.ExposureProgramMode],
            ['driveMode', FujiSelfTimerDelay],
            ['iso', FujiTetherISO],
            ['shutterSpeed', FujiExposureMicroseconds],
            ['rawCompression', properties.FujiRawCompression],
            ['liveViewQuality', properties.FujiLiveViewImageSize],
        ] as const
    }

    /**
     * Over USB in RAW CONV./BACKUP RESTORE mode a body advertises its current look (white balance,
     * Kelvin, film simulation, image quality) and answers GetDevicePropValue and SetDevicePropValue for
     * it, but no descriptor, so the standard read finds nothing. Each advertised one is read by value;
     * choices exist only for the model they were measured on, and any other body's are read-only.
     * In tethered shooting a body answers the descriptor (an X-T4's capability dump, firmware 1.00):
     * its own list is then the choices, on any model, under the same names. Not run on such a body.
     */
    private async observeUsbLook(requested?: CameraControlId, deviceInfo?: DeviceInfo): Promise<ControlObservation> {
        const base = await super.observeControlStates(requested, deviceInfo)
        const info = await this.usbDeviceInfo(deviceInfo)
        const look = this.usbLook().filter(([id, property]) => info.devicePropertiesSupported.includes(property.code) && (!requested || requested === id))
        const stops = !requested || requested === 'aperture' ? await this.tetherApertures(info, base) : undefined
        if (!look.length && !stops) return base
        const measured = info.model === 'X100VI'
        const states = base.states.filter(state => !look.some(([, property]) => property.code === state.code)).map(state => (stops && state.code === F_NUMBER ? { ...state, allowedValues: stops, writable: true } : state))
        const mapped: Partial<Record<CameraControlId, readonly PropertyDefinition[]>> = {}
        for (const [id, property] of look) {
            const descriptor = await this.usbDescriptor(property.code)
            if (descriptor && typeof descriptor.currentValueRaw === 'number') {
                const listed = (descriptor.supportedValuesRaw ?? []).filter((choice): choice is number => typeof choice === 'number')
                // A write is sent in the width Slate knows the setting by: a body that counts it in another is read only.
                const width = (datatype: unknown) => (typeof datatype === 'number' ? ({ 1: 1, 2: 1, 3: 2, 4: 2, 5: 4, 6: 4 } as Record<number, number>)[datatype] : undefined)
                const known = width(property.datatype)
                const settable = descriptor.getSet === 'GET_SET' && (known === undefined || known === width(descriptor.dataType))
                const state = { code: property.code, name: property.name, value: descriptor.currentValueRaw }
                mapped[id] = [property]
                if (id === 'colorTemperature') {
                    // The body lists every Kelvin value it takes; an even list is the range it spans.
                    const [minimum = 0, second = 0] = listed
                    const step = second - minimum
                    const even = step > 0 && listed.every((choice, index) => choice === minimum + index * step)
                    states.push({ ...state, writable: settable && even && state.value !== 0, ...(even ? { range: { minimum, maximum: minimum + (listed.length - 1) * step, step } } : {}) })
                    // The exposure program follows the body's dials: reported, never offered.
                } else if (id === 'exposureMode') states.push({ ...state, writable: false })
                else if (id === 'iso') {
                    // One Auto is offered: the one the body is on, or its first.
                    const auto = (state.value | 0) < 0 ? state.value : listed.find(choice => (choice | 0) < 0)
                    const choices = listed.filter(choice => (choice | 0) >= 0 || choice === auto)
                    states.push({ ...state, ...(choices.length ? { allowedValues: choices } : {}), writable: settable && choices.length > 0 })
                } else if (id === 'shutterSpeed') {
                    // An X-T4 lists no exposure times: one from the cited table is then written and the body judges it.
                    const choices = listed.filter(choice => fujifilmTetherShutters.has(choice))
                    states.push({ ...state, ...(choices.length ? { allowedValues: choices } : {}), writable: settable })
                }
                else if (id === 'jpegQuality') {
                    // RAW alone has no JPEG quality. The choices are the qualities that leave the RAW file as it is.
                    const choices = listed.filter(choice => fujifilmJpegQualities[choice] && fujifilmWritesRaw(choice) === fujifilmWritesRaw(state.value))
                    if (fujifilmJpegQualities[state.value]) states.push({ ...state, ...(choices.length ? { allowedValues: choices } : {}), writable: settable && choices.length > 0 })
                    else delete mapped[id]
                }
                else states.push({ ...state, ...(listed.length ? { allowedValues: listed } : {}), writable: settable && listed.length > 0 })
                continue
            }
            // Without a descriptor, only the look settings are read by value.
            if (id !== 'whiteBalance' && id !== 'colorTemperature' && id !== 'pictureStyle' && id !== 'photoFormat' && id !== 'jpegQuality') continue
            let value: number
            try {
                value = await this.readValue(property)
            } catch (error) {
                // A body may advertise a setting its present mode does not answer.
                if (error instanceof PTPResponseError) continue
                throw error
            }
            mapped[id] = [property]
            if (id === 'colorTemperature') {
                // Kelvin reads 0 unless white balance is on Color Temperature; 0 is reported inapplicable.
                states.push({ code: property.code, name: property.name, value, writable: measured && value !== 0, ...(measured ? { range: { ...fujifilmUsbKelvin } } : {}) })
                continue
            }
            if (id === 'jpegQuality' && !fujifilmJpegQualities[value]) {
                delete mapped[id]
                continue
            }
            const every = measured ? fujifilmUsbLookChoices[property.code] : undefined
            const choices = id === 'jpegQuality' ? every?.filter(choice => fujifilmJpegQualities[choice] && fujifilmWritesRaw(choice) === fujifilmWritesRaw(value)) : every
            states.push({ code: property.code, name: property.name, value, ...(choices ? { allowedValues: [...choices] } : {}), writable: choices !== undefined })
        }
        const named = new Set<string>(look.filter(([id]) => id !== 'colorTemperature').map(([, property]) => property.name))
        return {
            ...base,
            states,
            mappings: { ...base.mappings, ...mapped },
            // The tethered exposure time is named from its cited table, so its label is an exposure Slate can read.
            exactExposure: [...(base.exactExposure ?? []), FujiExposureMicroseconds.name],
            label: (name, value) => (named.has(name) ? this.spell(name, Number(value)) : (base.label?.(name, value) ?? String(value))),
        }
    }

    /**
     * A tethered body lists no f-numbers for the aperture; its lens does, as text (0xD38D). Those are
     * the choices, in the standard property's own spelling, where the aperture has none of its own.
     */
    private async tetherApertures(info: DeviceInfo, base: ControlObservation): Promise<string[] | undefined> {
        const aperture = base.states.find(state => state.code === F_NUMBER)
        if (!aperture || aperture.allowedValues?.length || !info.devicePropertiesSupported.includes(FujiLensFNumberList.code)) return undefined
        if ((await this.usbDescriptor(F_NUMBER))?.getSet !== 'GET_SET') return undefined
        let text: string
        try {
            text = await this.readValue(FujiLensFNumberList)
        } catch (error) {
            if (error instanceof PTPResponseError || error instanceof PTPDecodeError) return undefined
            throw error
        }
        const stops = text.split(',').map(Number).filter(stop => Number.isInteger(stop) && stop > 0)
        return stops.length ? stops.map(stop => `f/${stop / 100}`) : undefined
    }

    /** One look setting written over USB: the body refuses what it does not take, and nothing is rounded. */
    private async writeUsbLook(write: ControlWrite, property: PropertyDefinition<number>): Promise<void> {
        let raw: number
        if (write.id === 'colorTemperature') {
            // The shared write admission has already held the number to the advertised range and step.
            raw = Number(write.requested)
        } else if (write.id === 'shutterSpeed') {
            let time
            try {
                time = parseExposureTime(write.requested)
            } catch {
                time = undefined
            }
            const value = time?.kind === 'duration' ? fujifilmTetherShutterValue(time.seconds) : undefined
            if (value === undefined) throw new CameraRefusedError('shutterSpeed', `${write.requested} is not a shutter speed this camera is known to take`)
            raw = value
        } else {
            // The value for a name is one the body lists itself, or one of the set measured on an X100VI.
            const listed = (await this.usbDescriptor(property.code))?.supportedValuesRaw?.filter((choice): choice is number => typeof choice === 'number')
            let choices = listed?.length ? listed : (fujifilmUsbLookChoices[property.code] ?? [])
            if (property.name === FujiJpegQuality.name) {
                // A quality is written as the image quality value that keeps the RAW file as it is now.
                const raw = fujifilmWritesRaw(await this.readValue(property))
                choices = choices.filter(choice => fujifilmJpegQualities[choice] && fujifilmWritesRaw(choice) === raw)
            }
            // The offered choice carries its own value, so of several under one name (a body's Auto ISO settings) the one offered is written.
            raw = Number(write.vendorChoice?.raw ?? choices.find(value => this.spell(property.name, value) === write.vendorLabel))
            if (!choices.includes(raw)) throw new CameraRefusedError(write.id, `${write.requested} is not a value this camera takes`)
        }
        try {
            await this.set(property, raw)
        } catch (error) {
            if (error instanceof PTPResponseError && error.code === INVALID_PROPERTY_VALUE)
                throw new CameraRefusedError(write.id, `The camera refused ${write.requested}`)
            throw error
        }
    }

    private async observeRemote(requested?: CameraControlId): Promise<ControlObservation> {
        // A session that began in viewing has read no setting yet; one that shot answers from what it read.
        if (this.viewing && !this.remoteDescriptors.length) await this.enterShooting()
        // In viewing the body never answers the descriptor read (0x902B) and its state list holds
        // only the session's purpose, so both are read in shooting alone (X100VI, 2026-12-10).
        if (!this.viewing) {
            await this.readRemoteChanges()
            if (requested === undefined) this.remoteDescriptors = await this.readRemoteDescriptors()
        }
        const descriptor = (code: number) => this.remoteDescriptors.find(entry => entry.code === code)
        const { properties } = this.registry
        const states: PropertyState[] = []
        const mode = this.remoteValue(EXPOSURE_PROGRAM)
        // In movie mode the body reports program 0: the stills program has no meaning there.
        if (mode) states.push({ code: EXPOSURE_PROGRAM, name: properties.ExposureProgramMode.name, value: mode, writable: false })
        // Movie mode has its own sensitivity and its own list; the stills one reads 0xFFFFFFFF there.
        const isoProperty = this.driveMode() === MOVIE ? FujiRemoteMovieISO : FujiRemoteISO
        const iso = this.remoteValue(isoProperty.code)
        if (iso !== undefined) {
            const listed = (descriptor(isoProperty.code)?.values ?? []).map(value => value >>> 0)
            const choices = isoProperty === FujiRemoteMovieISO ? listed : listed.filter(value => !fujifilmIsoIsAuto(value) || value === this.autoIso)
            states.push({
                code: isoProperty.code,
                name: isoProperty.name,
                value: iso,
                ...(choices.length ? { allowedValues: choices } : {}),
                writable: choices.length > 0,
            })
        }
        const bias = this.remoteValue(EXPOSURE_BIAS)
        if (bias !== undefined) {
            const steps = fujifilmCompensationSteps(descriptor(EXPOSURE_BIAS)?.values)
            states.push({
                code: EXPOSURE_BIAS,
                name: properties.ExposureBiasCompensation.name,
                value: bias,
                ...(steps.length ? { allowedValues: steps } : {}),
                writable: steps.length > 0,
            })
        }
        const listed = (code: number, definition: { code: number; name: string }, writable = true) => {
            const value = this.remoteValue(code)
            if (value === undefined) return
            const choices = writable ? (descriptor(code)?.values ?? []) : []
            states.push({
                code,
                name: definition.name,
                value,
                ...(choices.length ? { allowedValues: choices } : {}),
                writable: choices.length > 0,
            })
        }
        const session = this.driveMode()
        if (session !== undefined)
            states.push({
                code: FujiRemoteDriveMode.code,
                name: FujiRemoteDriveMode.name,
                value: session,
                allowedValues: [STILLS, MOVIE],
                writable: this.recording === undefined,
            })
        listed(FujiRemoteWhiteBalance.code, FujiRemoteWhiteBalance)
        listed(properties.FujiFilmSimulation.code, properties.FujiFilmSimulation)
        listed(FujiRemoteFlashMode.code, FujiRemoteFlashMode)
        listed(FujiRemoteSelfTimer.code, FujiRemoteSelfTimer)
        // The focus mode is the body's own switch: reported, never offered.
        listed(FujiRemoteFocusMode.code, FujiRemoteFocusMode, false)
        // In movie mode the same property reads another number (2 where stills read 4).
        if (session === STILLS) {
            listed(properties.FujiImageQuality.code, properties.FujiImageQuality, false)
            // RAW alone has no JPEG quality to report.
            if (fujifilmJpegQualities[this.remoteValue(FujiJpegQuality.code) ?? -1]) listed(FujiJpegQuality.code, FujiJpegQuality, false)
        }
        // A code with no cited name is not reported as a size; movie mode reads 0, which has none.
        if (fujifilmImageSizes[this.remoteValue(FujiRemoteImageSize.code) ?? -1]) {
            listed(FujiRemoteImageSize.code, FujiRemoteImageSize, false)
            listed(FujiRemoteAspectRatio.code, FujiRemoteAspectRatio, false)
        }
        // The shutter in use is outside the state list: one read of its own, in stills, reported and never offered.
        if (session === STILLS && !this.viewing && (requested === undefined || requested === 'shutterType')) this.shutterType = await this.readShutterType()
        if (session === STILLS && this.shutterType !== undefined && fujifilmShutterTypes[this.shutterType])
            states.push({ code: FujiRemoteShutterType.code, name: FujiRemoteShutterType.name, value: this.shutterType, writable: false })
        const mappings = {
            photoVideoMode: [FujiRemoteDriveMode],
            shutterType: [FujiRemoteShutterType],
            whiteBalance: [FujiRemoteWhiteBalance],
            pictureStyle: [properties.FujiFilmSimulation],
            flashMode: [FujiRemoteFlashMode],
            driveMode: [FujiRemoteSelfTimer],
            focusMode: [FujiRemoteFocusMode],
            photoFormat: [properties.FujiImageQuality],
            jpegQuality: [FujiJpegQuality],
            photoSize: [FujiRemoteImageSize],
            aspectRatio: [FujiRemoteAspectRatio],
            exposureMode: [properties.ExposureProgramMode],
            iso: [FujiRemoteISO, FujiRemoteMovieISO],
            exposureCompensation: [properties.ExposureBiasCompensation],
        } satisfies ControlPropertyMap
        const composed: CameraCapabilities['controls'] = {}
        const aperture = this.remoteValue(F_NUMBER)
        if (aperture !== undefined) composed.aperture = this.apertureState(aperture, mode)
        const shutter = this.remoteValue(FujiRemoteShutterSpeed.code)
        if (shutter !== undefined) composed.shutterSpeed = this.shutterState(shutter, mode)
        return {
            states,
            mappings,
            inventory: 'standard',
            composed,
            label: (name, value) => this.spell(name, Number(value)),
        }
    }

    /** The session's own stills/movie switch (0xD246), which the drive dial does not set. */
    override async sendPhotoVideoMode(requested: PhotoVideoMode, state: CameraControlState): Promise<void> {
        if (!this.wifi) return super.sendPhotoVideoMode(requested, state)
        return this.exclusive('photoVideoMode', async () => {
            await this.enterShooting()
            if (this.recording !== undefined) throw new CameraRefusedError('photoVideoMode', 'The camera is recording')
            await this.writeDriveMode(requested === 'video' ? MOVIE : STILLS, 'photoVideoMode')
        })
    }

    /** A property value in words: Slate's where it has them, the body's number otherwise. */
    private spell(name: string, raw: number): string {
        const { properties } = this.registry
        if (name === properties.ExposureProgramMode.name) return fujifilmExposureModes[raw] ?? String(raw)
        if (name === FujiRemoteISO.name || name === FujiRemoteMovieISO.name) return fujifilmIsoLabel(raw)
        if (name === FujiRemoteShutterSpeed.name) return fujifilmShutterLabel(raw) ?? String(raw)
        if (name === FujiRemoteWhiteBalance.name) return (this.wifi ? fujifilmRemoteWhiteBalances : fujifilmWhiteBalances)[raw] ?? fujifilmUnnamed(raw)
        if (name === properties.FujiFilmSimulation.name) return fujifilmFilmSimulations[raw] ?? fujifilmUnnamed(raw)
        if (name === FujiRemoteDriveMode.name) return fujifilmDriveModes[raw] ?? fujifilmUnnamed(raw)
        if (name === FujiRemoteFlashMode.name) return fujifilmFlashModes[raw] ?? fujifilmUnnamed(raw)
        if (name === FujiRemoteSelfTimer.name) return fujifilmSelfTimers[raw] ?? fujifilmUnnamed(raw)
        if (name === FujiRemoteFocusMode.name) return fujifilmFocusModes[raw] ?? fujifilmUnnamed(raw)
        if (name === FujiSelfTimerDelay.name) return fujifilmSelfTimerDelayLabel(raw)
        if (name === FujiTetherISO.name) return fujifilmTetherIsoLabel(raw)
        if (name === FujiExposureMicroseconds.name) return fujifilmTetherShutterLabel(raw)
        if (name === properties.FujiRawCompression.name) return fujifilmRawCompressions[raw] ?? fujifilmUnnamed(raw)
        if (name === properties.FujiLiveViewImageSize.name) return fujifilmLiveViewSizes[raw] ?? fujifilmUnnamed(raw)
        if (name === properties.FujiImageQuality.name) return fujifilmPhotoFormats[raw] ?? fujifilmUnnamed(raw)
        if (name === FujiJpegQuality.name) return fujifilmJpegQualities[raw] ?? fujifilmUnnamed(raw)
        if (name === FujiRemoteShutterType.name) return fujifilmShutterTypes[raw] ?? fujifilmUnnamed(raw)
        if (name === FujiRemoteImageSize.name) return fujifilmImageSizes[raw]?.[0] ?? fujifilmUnnamed(raw)
        if (name === FujiRemoteAspectRatio.name) return fujifilmImageSizes[raw]?.[1] ?? fujifilmUnnamed(raw)
        return String(raw)
    }

    /**
     * The aperture has no list worth offering (the X100VI's descriptor names stops its lens does not
     * have), so it is reported without choices and written by stepping the ring to the asked stop.
     * The body sets it itself in Program and Shutter priority.
     */
    private apertureState(raw: number, mode: number | undefined): CameraControlState {
        const { label, aliases } = cameraControlDefinitions.aperture
        return {
            id: 'aperture',
            label,
            aliases,
            source: { name: this.registry.properties.FNumber.name, code: F_NUMBER, protocol: 'ptp' },
            value: fujifilmApertureLabel(raw),
            writable: raw !== 0xffff && (mode === 1 || mode === 3),
            enabled: true,
        }
    }

    /**
     * The shutter speed, like the aperture, comes without a list and is written by stepping. The
     * body sets it itself in Program and Aperture priority (its shutter dial on A), where a step is
     * acknowledged and does nothing.
     */
    private shutterState(raw: number, mode: number | undefined): CameraControlState {
        const { label, aliases } = cameraControlDefinitions.shutterSpeed
        return {
            id: 'shutterSpeed',
            label,
            aliases,
            source: { name: FujiRemoteShutterSpeed.name, code: FujiRemoteShutterSpeed.code, protocol: 'ptp' },
            value: fujifilmShutterLabel(raw) ?? String(raw),
            writable: fujifilmShutterRank(raw) !== undefined && (mode === 1 || mode === 4),
            enabled: true,
        }
    }

    override async writeControlValue(write: ControlWrite): Promise<void> {
        if (!this.wifi) {
            const look = this.usbLook().find(([id, property]) => id === write.id && property.name === write.state.source.name)
            // The exposure program is never offered, so no write of it arrives here.
            return this.exclusive(write.id, async () => {
                // The computer's priority is held for everything written to a tethered body.
                if (await this.tethers()) await this.takeTetherPriority()
                return look && look[0] !== 'exposureMode' ? this.writeUsbLook(write, look[1]) : super.writeControlValue(write)
            })
        }
        return this.exclusive(write.id, () => this.writeRemote(write))
    }

    private async writeRemote(write: ControlWrite): Promise<void> {
        await this.enterShooting()
        switch (write.id) {
            case 'iso':
                return this.writeListed(write, write.state.source.name === FujiRemoteMovieISO.name ? FujiRemoteMovieISO : FujiRemoteISO)
            case 'whiteBalance':
                return this.writeListed(write, FujiRemoteWhiteBalance)
            case 'pictureStyle':
                return this.writeListed(write, this.registry.properties.FujiFilmSimulation)
            case 'flashMode':
                return this.writeListed(write, FujiRemoteFlashMode)
            case 'driveMode':
                return this.writeListed(write, FujiRemoteSelfTimer)
            case 'exposureCompensation': {
                const raw = Number(write.vendorChoice?.raw)
                if (!Number.isFinite(raw))
                    throw new CameraRefusedError('exposureCompensation', `${write.requested} is not a step this camera listed`)
                return this.stepTo('exposureCompensation', EXPOSURE_BIAS, FujiStepExposureBias, raw, value => `${(value / 1000).toFixed(1)} EV`)
            }
            case 'aperture': {
                const stop = /^f\/(\d+(?:\.\d+)?)$/.exec(write.requested)
                if (!stop) throw new CameraRefusedError('aperture', `${write.requested} is not an aperture`)
                return this.stepTo('aperture', F_NUMBER, FujiStepFNumber, Math.round(Number(stop[1]) * 100), fujifilmApertureLabel)
            }
            case 'shutterSpeed': {
                let time
                try {
                    time = parseExposureTime(write.requested)
                } catch {
                    time = undefined
                }
                if (time?.kind !== 'duration') throw new CameraRefusedError('shutterSpeed', `${write.requested} is not a shutter speed this camera steps to`)
                const spell = (rank: number) => fujifilmNominalShutter(1000 / rank)
                const target = Math.round(1000 / time.seconds)
                const byName = spell(target) === String(write.requested).trim()
                return this.stepTo('shutterSpeed', FujiRemoteShutterSpeed.code, FujiStepShutterSpeed, target, spell, fujifilmShutterRank, byName)
            }
            default:
                throw new CameraUnsupportedError(write.id, `${write.id} cannot be set on this camera over Wi-Fi`)
        }
    }

    /**
     * A setting the body takes as a plain write (sensitivity, white balance, film simulation). The
     * body acknowledges a write it then discards, so the write counts once its own state shows it.
     */
    private async writeListed(write: ControlWrite, property: PropertyDefinition<number>): Promise<void> {
        // A setting without canonical names arrives as the word it was offered under.
        const listed = this.remoteDescriptors.find(entry => entry.code === property.code)?.values ?? []
        const raw = Number(write.vendorChoice?.raw ?? listed.find(value => this.spell(property.name, value) === write.vendorLabel))
        if (!Number.isFinite(raw)) throw new CameraRefusedError(write.id, `${write.requested} is not a value this camera listed`)
        await this.set(property, raw)
        if ((await this.untilRemote(property.code, value => value === raw >>> 0)) === undefined)
            throw new CameraRefusedError(write.id, `The camera acknowledged ${write.requested} and kept its own value`)
    }

    /** Polls the body's state until one property satisfies `done`; the value it settled on, or undefined in time. */
    private async untilRemote(code: number, done: (value: number) => boolean, timeoutMilliseconds = STEP_SETTLE_MS): Promise<number | undefined> {
        for (const deadline = Date.now() + timeoutMilliseconds; ; await this.waitMs(100)) {
            await this.readRemoteChanges()
            const value = this.remoteValue(code)
            if (value !== undefined && done(value)) return value
            if (Date.now() >= deadline) return undefined
        }
    }

    /**
     * Fujifilm's remote dials move one step a transaction and the body lists no stops, so a write
     * steps towards the value and reads each step back. A value between two stops is refused with
     * the setting put back where it was; a dial at its end is refused where it stopped.
     */
    private async stepTo(
        id: CameraControlId,
        code: number,
        operation: typeof FujiStepFNumber | typeof FujiStepExposureBias | typeof FujiStepShutterSpeed,
        target: number,
        spell: (value: number) => string,
        /** Where a raw value stands on the dial, rising with a step up; the value itself unless given. */
        rank: (raw: number) => number | undefined = raw => raw,
        /** True when the request is a stop's own name, so a stop spelled the same is that stop. */
        byName = false
    ): Promise<void> {
        // The steps on the way are one change, told once the setting has stopped moving.
        this.settingsQuiet += 1
        try {
            await this.stepUntil(id, code, operation, target, spell, rank, byName)
        } finally {
            this.settingsQuiet -= 1
            if (!this.settingsQuiet && this.settingsMoved) {
                this.settingsMoved = false
                this.tellSettingsChanged()
            }
        }
    }

    private async stepUntil(
        id: CameraControlId,
        code: number,
        operation: typeof FujiStepFNumber | typeof FujiStepExposureBias | typeof FujiStepShutterSpeed,
        target: number,
        spell: (value: number) => string,
        rank: (raw: number) => number | undefined,
        byName: boolean
    ): Promise<void> {
        await this.readRemoteChanges()
        const read = () => {
            const raw = this.remoteValue(code)
            return raw === undefined ? undefined : rank(raw)
        }
        const start = read()
        if (start === undefined) throw new CameraUnsupportedError(id, `The camera has not reported its ${id}`)
        const step = async (from: number, up: boolean) => {
            const response = await this.send(operation, { Direction: up ? 1 : 0 })
            if (response.code !== OK.code) throw new PTPResponseError(response.code, undefined, { operation: operation.name })
            return (await this.untilRemote(code, value => rank(value) !== from)) === undefined ? undefined : read()
        }
        let current = start
        // A stop is reached by its own name: 0.8" asks for rank 1250 and the dial's 1/1.3 s stands at 1300.
        // A time that is only rounded to that name (0.75") is between two steps, as before.
        const reached = (value: number) => value === target || (byName && spell(value) === spell(target))
        for (let steps = 0; !reached(current) && steps < 64; steps += 1) {
            const up = target > current
            const next = await step(current, up)
            if (next === undefined) throw new CameraRefusedError(id, `The camera stopped at ${spell(current)}; it does not go to ${spell(target)}`)
            if (!reached(next) && (up ? next > target : next < target)) {
                for (let back = next, steps = 0; back !== start && steps < 64; steps += 1) {
                    const moved = await step(back, start > back)
                    if (moved === undefined) break
                    back = moved
                }
                throw new CameraRefusedError(id, `${spell(target)} is between two of the camera's steps, ${spell(current)} and ${spell(next)}`)
            }
            current = next
        }
    }

    /**
     * Remote shooting sends no property-changed event, so `settingsChanged` comes from the state
     * list (0xD212), read once a second while someone listens and by every read of the settings: a
     * value that differs from the last one seen is a change, whoever made it. `mediaAdded` is the
     * body's CaptureComplete, which an X100VI sends once a photo is saved, about three seconds after
     * the release; nothing was seen for a clip.
     */
    override subscribe(event: CameraEventName, handler: CameraEventHandler): () => void {
        if (!this.wifi) return super.subscribe(event, handler)
        if (event === 'settingsChanged') {
            const listener = () => handler()
            this.settingsHandlers.add(listener)
            this.pollSettings()
            return () => {
                this.settingsHandlers.delete(listener)
                if (!this.settingsHandlers.size && this.settingsPoll !== undefined) {
                    clearTimeout(this.settingsPoll)
                    this.settingsPoll = undefined
                }
            }
        }
        // Every other event is the shared driver's: a saved photo is not a lost camera or a changed battery.
        if (event !== 'mediaAdded') return super.subscribe(event, handler)
        const saved = this.registry.events.CaptureComplete
        const listener = () => handler()
        this.on(saved, listener)
        return () => this.off(saved, listener)
    }

    protected override handleEvent(event: PTPEvent): void {
        super.handleEvent(event)
        for (const resolve of this.eventWaiters.get(event.code)?.splice(0) ?? []) resolve()
    }

    /** `arrived` is true when the body sends the event, false once the time is up or the wait is cancelled. Ask before the operation that causes it. */
    private eventWithin(code: number, timeoutMilliseconds: number): { arrived: Promise<boolean>; cancel: () => void } {
        let cancel = () => {}
        const arrived = new Promise<boolean>(resolve => {
            const waiters = this.eventWaiters.get(code) ?? []
            this.eventWaiters.set(code, waiters)
            const settle = (value: boolean) => {
                clearTimeout(timer)
                const at = waiters.indexOf(came)
                if (at >= 0) waiters.splice(at, 1)
                this.eventWaits.delete(cancel)
                resolve(value)
            }
            const came = () => settle(true)
            const timer = setTimeout(() => settle(false), timeoutMilliseconds)
            cancel = () => settle(false)
            this.eventWaits.add(cancel)
            waiters.push(came)
        })
        return { arrived, cancel }
    }

    /**
     * One release over Wi-Fi: InitiateCapture, the body's preview event, then the preview read, which
     * is what lets the live view stream go on. The photo is written to the card; remote shooting
     * answers no object or storage operation (GetObjectInfo 0x2009, GetObjectHandles 0x2005 on an
     * X100VI), so the file has no name, size or media id here.
     */
    async getRecordingState(): Promise<CameraRecordingState> {
        if (!this.wifi) throw new CameraUnsupportedError('getRecordingState', recordingNeedsRemote)
        return this.exclusive('getRecordingState', async () => {
            // An unanswered start or stop says nothing either way, whatever transaction is held for Stop.
            if (this.recordingInDoubt) return 'unknown'
            if (this.recording !== undefined) return 'recording'
            // The session never leaves shooting for the card while a clip runs, and reading the recorder moves it nowhere.
            if (!this.viewing) await this.readRemoteChanges()
            const mode = this.driveMode()
            // A stills session records nothing; a movie session this driver did not open may hold a clip the body started.
            return mode === STILLS || (mode === MOVIE && this.wroteMovie) ? 'idle' : 'unknown'
        })
    }

    /**
     * The remote session's still or movie mode, which does not follow the body's own drive setting.
     * The switch property (0xD246) is no reading of it: it echoes the last write until the next state
     * read and is 0 from then on, in either mode (X100VI, firmware 1.32). The state list is: in
     * movie mode the exposure program reads 0, which no stills program is. Undefined until the body
     * has reported a program.
     */
    private driveMode(): number | undefined {
        const program = this.remoteValue(EXPOSURE_PROGRAM)
        return program === undefined ? undefined : program === 0 ? MOVIE : STILLS
    }

    private async readDriveMode(): Promise<number | undefined> {
        await this.readRemoteChanges()
        return this.driveMode()
    }

    private async writeDriveMode(raw: number, operation: string): Promise<void> {
        if ((await this.readDriveMode()) === raw) return
        // Leaving stills: its card counts are kept, since movie mode reads them as other numbers.
        this.noteCardCounts()
        await this.saving
        await this.set(FujiRemoteDriveMode, raw)
        if (raw === MOVIE) this.wroteMovie = true
        for (const deadline = Date.now() + STEP_SETTLE_MS; ; await this.waitMs(100)) {
            if ((await this.readDriveMode()) === raw) break
            if (Date.now() >= deadline) throw new CameraRefusedError(operation, 'The camera acknowledged the mode and kept its own')
        }
        // Each mode lists its own choices (movie mode its own sensitivity), so the lists are read again.
        this.remoteDescriptors = await this.readRemoteDescriptors().catch(() => this.remoteDescriptors)
    }

    /**
     * Recording needs the session in movie mode, whatever the body's drive setting shows: in stills
     * the start command takes a photo. So the mode is written first, and stays on movie afterwards.
     * A start the body does not answer in time may still have begun a clip: the session is kept and
     * Stop stays sendable.
     */
    async startRecording(): Promise<void> {
        const wifi = this.wifi
        if (!wifi) throw new CameraUnsupportedError('startRecording', recordingNeedsRemote)
        return this.exclusive('startRecording', async () => {
            await this.enterShooting()
            if (this.recording !== undefined) throw new CameraRefusedError('startRecording', 'The camera is already recording')
            await this.writeDriveMode(MOVIE, 'startRecording')
            let started
            try {
                started = await this.send(FujiStartRecording, { StorageID: 0, ObjectFormatCode: 0 })
            } catch (error) {
                if (!(error instanceof PTPTimeoutError)) throw error
                this.recording = wifi.lastTransactionId
                this.recordingInDoubt = true
                throw new CameraOutcomeUnknownError('startRecording', 'The camera did not answer the start in time and may be recording; stop the recording to be sure', { cause: error })
            }
            if (started.code !== OK.code) throw new PTPResponseError(started.code, undefined, { operation: FujiStartRecording.name })
            this.recording = wifi.lastTransactionId
        })
    }

    /**
     * The body's OK is all that says the clip ended: its state names no recorder (X100VI). The clip
     * stays on the card, unnamed here; `listMedia` names it.
     */
    async stopRecording(): Promise<Clip> {
        if (!this.wifi) throw new CameraUnsupportedError('stopRecording', recordingNeedsRemote)
        return this.exclusive('stopRecording', async () => {
            const transaction = this.recording
            if (transaction === undefined) throw new CameraRefusedError('stopRecording', 'The camera is not recording')
            let stopped
            try {
                stopped = await this.send(FujiStopRecording, { StartTransactionID: transaction })
            } catch (error) {
                if (!(error instanceof PTPTimeoutError)) throw error
                this.recordingInDoubt = true
                throw new CameraOutcomeUnknownError('stopRecording', 'The camera did not answer the stop in time and may still be recording; stop it again', { cause: error })
            }
            if (stopped.code !== OK.code) {
                // A start the body never answered may have begun no clip; a Stop it then refuses ends the doubt,
                // so the session is not held to a recording that does not exist.
                if (this.recordingInDoubt) {
                    this.recording = undefined
                    this.recordingInDoubt = false
                }
                throw new PTPResponseError(stopped.code, undefined, { operation: FujiStopRecording.name })
            }
            this.recording = undefined
            this.recordingInDoubt = false
            this.saving = this.waitMs(RECORD_SAVE_MS)
            return { mediaId: '', name: '' }
        })
    }

    /** True over USB when the body advertises the tethered-shooting action and the release that carries it out. */
    private async tethers(): Promise<boolean> {
        if (this.wifi) return false
        const info = await this.usbDeviceInfo()
        return info.devicePropertiesSupported.includes(this.registry.properties.FujiCaptureControl.code) && info.operationsSupportedRaw.includes(this.registry.operations.InitiateCapture.code)
    }

    private async tetherAction(action: number): Promise<void> {
        await this.set(this.registry.properties.FujiCaptureControl, action)
        const done = await this.send(this.registry.operations.InitiateCapture, { StorageID: 0, ObjectFormatCode: 0 })
        if (done.code !== OK.code) throw new PTPResponseError(done.code, undefined, { operation: 'InitiateCapture' })
    }

    /**
     * Starts focusing and waits for the body's verdict: focused, failed, or undefined when it stays
     * busy. The deadline is Slate's own: nothing says how long a body may take.
     */
    private async tetherFocus(start = TETHER_HALF_PRESS): Promise<number | undefined> {
        await this.tetherAction(start)
        for (const deadline = Date.now() + TETHER_FOCUS_TIMEOUT_MS; ; await this.waitMs(50)) {
            const status = await this.readValue(this.registry.properties.FujiAfStatus)
            if (status !== TETHER_AF_BUSY) return status
            if (Date.now() >= deadline) return undefined
        }
    }

    private async tetherHandles(): Promise<number[]> {
        const listed = await this.send(this.registry.operations.GetObjectHandles, { StorageID: 0xffffffff })
        if (listed.code !== OK.code || !Array.isArray(listed.data)) throw new PTPResponseError(listed.code, undefined, { operation: 'GetObjectHandles' })
        return listed.data
    }

    /**
     * The computer's priority (PriorityMode 0xD207), taken once and kept until disconnect, through live
     * view, focus and photos. 0xD38C is not written with it: libfuji and the X-T4 both name that code a
     * lens zoom position.
     */
    private async takeTetherPriority(): Promise<void> {
        if (this.tetherPrioritized) return
        await this.tetherPriority(TETHER_PRIORITY_COMPUTER)
        this.tetherPrioritized = true
    }

    private async tetherPriority(priority: number): Promise<void> {
        const { FujiPriorityMode } = this.registry.properties
        if (!(await this.usbDeviceInfo()).devicePropertiesSupported.includes(FujiPriorityMode.code)) return
        await this.set(FujiPriorityMode, priority).catch(error => {
            if (!(error instanceof PTPResponseError)) throw error
        })
    }

    /** True when the tethered body also advertises what its live view is read with. */
    private async tetherLiveViews(): Promise<boolean> {
        if (!(await this.tethers())) return false
        const { InitiateOpenCapture, TerminateOpenCapture, GetObjectInfo, GetObject, DeleteObject } = this.registry.operations
        const advertised = (await this.usbDeviceInfo()).operationsSupportedRaw
        return [InitiateOpenCapture, TerminateOpenCapture, GetObjectInfo, GetObject, DeleteObject].every(operation => advertised.includes(operation.code))
    }

    /** Ends the open capture live view runs in, before every release. */
    private async endTetherLiveView(): Promise<void> {
        const transaction = this.openCapture
        if (transaction === undefined) return
        // Forgotten before it is ended: one refused end does not block every later release.
        this.openCapture = undefined
        const ended = await this.send(this.registry.operations.TerminateOpenCapture, { TransactionID: transaction })
        if (ended.code !== OK.code) throw new PTPResponseError(ended.code, undefined, { operation: 'TerminateOpenCapture' })
    }

    /**
     * One live view frame over USB: open capture is started once, the frame is the object at a fixed
     * handle, and it is deleted after each read so the body makes the next.
     */
    private async tetherLiveViewFrame(): Promise<LiveViewFrame> {
        const { InitiateOpenCapture, GetObjectInfo, GetObject, DeleteObject } = this.registry.operations
        await this.takeTetherPriority()
        // Asked up to five times while the body says it is busy.
        for (let attempt = 0; this.openCapture === undefined; attempt += 1, await this.waitMs(100)) {
            const opened = await this.send(InitiateOpenCapture, { StorageID: 0, ObjectFormatCode: 0 })
            if (opened.code === OK.code) this.openCapture = this.transactionOf(opened)
            else if (opened.code !== DEVICE_BUSY || attempt >= 4) throw new PTPResponseError(opened.code, undefined, { operation: 'InitiateOpenCapture' })
        }
        for (let attempt = 0; attempt < TETHER_LIVE_VIEW_TRIES; attempt += 1, await this.waitMs(25)) {
            const described = await this.send(GetObjectInfo, { ObjectHandle: TETHER_LIVE_VIEW_OBJECT })
            // The frame is not there yet.
            if (described.code === INVALID_OBJECT_HANDLE) continue
            if (described.code !== OK.code || !described.data) throw new PTPResponseError(described.code, undefined, { operation: 'GetObjectInfo' })
            const read = await this.send(GetObject, { ObjectHandle: TETHER_LIVE_VIEW_OBJECT }, undefined, described.data.objectCompressedSize + 12)
            if (read.code === DEVICE_BUSY || read.code === ACCESS_DENIED) continue
            if (read.code !== OK.code || !(read.data instanceof Uint8Array)) throw new PTPResponseError(read.code, undefined, { operation: 'GetObject' })
            // A frame the body kept would be read again as if it were new.
            const deleted = await this.send(DeleteObject, { ObjectHandle: TETHER_LIVE_VIEW_OBJECT })
            if (deleted.code !== OK.code) throw new PTPResponseError(deleted.code, undefined, { operation: 'DeleteObject' })
            const jpeg = jpegThroughEnd(read.data)
            if (!jpeg) throw new CameraOutcomeUnknownError('getLiveViewFrame', `The camera sent a ${read.data.length}-byte live view frame without a JPEG end marker; no picture was returned`)
            return { jpeg, focusFrames: [] }
        }
        throw new CameraOutcomeUnknownError('getLiveViewFrame', 'The camera started live view and made no frame in time')
    }

    private async takeTetheredPhoto(request: PhotoRequest): Promise<ConfirmedPhotoFile> {
        return classified(async confirmed => {
            this.refuseUnsupportedPhotoOptions(request)
            await this.endTetherLiveView()
            await this.takeTetherPriority()
            {
                const before = new Set(await this.tetherHandles())
                const exposure = (await this.readValue(FujiExposureMicroseconds).catch(() => 0)) >>> 0
                // The half-press is let go whenever no release followed it: a failed focus, a body
                // still busy at Slate's deadline, a status read that failed, a release the body refused.
                let released = false
                try {
                    const focus = await this.tetherFocus()
                    // The release follows any verdict but "failed".
                    if (focus === TETHER_AF_FAILED || focus === undefined)
                        throw new CameraRefusedError('takePhoto', focus === TETHER_AF_FAILED ? 'The camera did not focus, so no photo was taken' : 'The camera did not finish focusing, so no photo was taken')
                    await this.tetherAction(TETHER_SHOOT)
                    released = true
                } finally {
                    if (!released) {
                        await this.tetherAction(TETHER_RELEASE_HALF_PRESS).catch(() => undefined)
                        // The priority goes back to the body after a focus that failed.
                        await this.tetherPriority(TETHER_PRIORITY_CAMERA).catch(() => undefined)
                        this.tetherPrioritized = false
                    }
                }
                // A long exposure and its dark frame come before the file. Above 60 s the value is a
                // code for minutes, so the time comes from the table; bulb and a code the table lacks
                // get two hours.
                const seconds = fujifilmTetherShutters.get(exposure) ?? (exposure >= TETHER_LONG_EXPOSURE_CODES ? TETHER_UNKNOWN_EXPOSURE_SECONDS : exposure / 1_000_000)
                const wait = TETHER_FILE_TIMEOUT_MS + (Number.isFinite(seconds) && seconds > 0 ? 2000 * seconds : 0)
                // Of a RAW + JPEG pair the JPEG is the photo returned, as on a Nikon: a file that is not
                // a JPEG waits a short bounded time for its pair before it is taken itself.
                let first: TetherFile | undefined
                let pairDeadline = 0
                const taken = async ({ info, objectHandle }: TetherFile) => {
                    const wantsData = request.destination === 'computer'
                    const data = wantsData ? await this.getObject(objectHandle, info.objectCompressedSize) : undefined
                    return cardObjectFile({ info, data, objectHandle }, wantsData, request.includeInfo)
                }
                for (const deadline = Date.now() + wait; ; await this.waitMs(250)) {
                    for (const objectHandle of await this.tetherHandles()) {
                        if (before.has(objectHandle) || objectHandle === TETHER_LIVE_VIEW_OBJECT) continue
                        const described = await this.send(this.registry.operations.GetObjectInfo, { ObjectHandle: objectHandle })
                        const info = described.code === OK.code ? described.data : undefined
                        // A file the body is still writing is asked about again on the next pass (an X-T3 answers AccessDenied meanwhile).
                        if (!info) continue
                        before.add(objectHandle)
                        // A folder the body made for the photo is not the photo.
                        if (info.objectFormat === ASSOCIATION) continue
                        confirmed()
                        if (/\.jpe?g$/i.test(info.filename)) return taken({ info, objectHandle })
                        if (!first) {
                            first = { info, objectHandle }
                            pairDeadline = Date.now() + TETHER_PAIR_GRACE_MS
                        }
                    }
                    if (first && Date.now() >= pairDeadline) return taken(first)
                    if (Date.now() >= deadline)
                        throw new CameraOutcomeUnknownError('takePhoto', `The camera accepted the release and listed no new file within ${Math.round(wait / 1000)} seconds`)
                }
            }
        })
    }

    /**
     * A focus drive: the action depends on the focus mode,
     * the body's verdict is read, and the focus lock is let go. An X-Pro2 has its own pair and gives
     * no verdict.
     */
    private async tetheredAutofocus(): Promise<FocusResult> {
        await this.endTetherLiveView()
        await this.takeTetherPriority()
        const manual = (await this.readValue(FujiRemoteFocusMode)) === TETHER_FOCUS_MODE_MANUAL
        const xpro2 = (await this.usbDeviceInfo()).model === 'X-Pro2'
        const [start, stop] = manual ? TETHER_AF_DRIVE_MANUAL : xpro2 ? TETHER_AF_DRIVE_XPRO2 : TETHER_AF_DRIVE
        let focus: number | undefined
        try {
            if (xpro2 && !manual) await this.tetherAction(start)
            else focus = await this.tetherFocus(start)
        } finally {
            await this.tetherAction(stop).catch(error => {
                if (focus !== undefined) throw error
            })
        }
        return focus === TETHER_AF_FOCUSED ? 'acquired' : focus === TETHER_AF_FAILED ? 'not-acquired' : 'unknown'
    }

    override async takePhoto(request: PhotoRequest): Promise<ConfirmedPhotoFile> {
        const wifi = this.wifi
        if (!wifi) return (await this.tethers()) ? this.exclusive('takePhoto', () => this.takeTetheredPhoto(request)) : super.takePhoto(request)
        return this.exclusive('takePhoto', async () => {
            await this.enterShooting()
            return classified(async confirmed => {
                this.refuseUnsupportedPhotoOptions(request)
                if (this.recording !== undefined) throw new CameraRefusedError('takePhoto', 'The camera is recording')
                if (!wifi.eventChannelOpen)
                    throw new CameraRefusedError('takePhoto', 'The camera closed its event channel, so a photo could not be confirmed; reconnect to it')
                // In movie mode the release command does not take a photo.
                await this.writeDriveMode(STILLS, 'takePhoto')
                await this.saving
                const filesBefore = this.listed ? this.viewingList.length : undefined
                // A long exposure and its dark frame come before the preview: twice the exposure is allowed on top.
                const shutter = this.remoteValue(FujiRemoteShutterSpeed.code) ?? 0
                const thousandths = (shutter >>> 0) & 0x0fffffff
                const exposureMs = shutter >>> 0 >= 0x80000000 || !thousandths ? 0 : thousandths
                const photoTimeoutMs = PHOTO_TIMEOUT_MS + 2 * exposureMs
                const preview = this.eventWithin(PREVIEW_AVAILABLE, photoTimeoutMs)
                const saved = this.eventWithin(CAPTURE_COMPLETE, photoTimeoutMs + this.saveTimeoutMs + this.saveHoldMs)
                try {
                    const released = await this.send(this.registry.operations.InitiateCapture, { StorageID: 0, ObjectFormatCode: 0 })
                    if (released.code !== OK.code) throw new PTPResponseError(released.code, undefined, { operation: 'InitiateCapture' })
                } catch (error) {
                    preview.cancel()
                    saved.cancel()
                    throw error
                }
                // From an accepted release until the body reports the photo saved it ignores another
                // release and the end of open capture, so whatever comes next waits for that report,
                // for a bounded time, however this call ends.
                this.saving = Promise.race([saved.arrived, this.waitMs(photoTimeoutMs + this.saveHoldMs)]).then(() => saved.cancel())
                if (!(await preview.arrived))
                    throw new CameraOutcomeUnknownError('takePhoto', `The camera accepted the release and reported no photo within ${Math.round(photoTimeoutMs / 1000)} seconds`)
                confirmed()
                // The photo exists now; the save that follows it is shorter than an exposure may be.
                this.saving = Promise.race([saved.arrived, this.waitMs(this.saveHoldMs)]).then(() => saved.cancel())
                const written = Promise.race([saved.arrived, this.waitMs(this.saveTimeoutMs).then(() => false)])
                const image = await this.send(FujiGetLastImage, {})
                if (image.code !== OK.code) throw new PTPResponseError(image.code, undefined, { operation: FujiGetLastImage.name })
                // Until the body says the photo is saved it ignores the end of open capture, and the card may not list the file yet.
                if (!(await written)) {
                    throw new CameraOutcomeUnknownError(
                        'takePhoto',
                        `The camera took the photo and did not report it saved within ${this.saveTimeoutMs / 1000} seconds, so its file was not read`
                    )
                }
                // Remote shooting names no file; image viewing lists the card with the newest first.
                await this.enterViewing('takePhoto')
                for (const deadline = Date.now() + this.listingSettleMs; filesBefore !== undefined && this.viewingList.length <= filesBefore; await this.waitMs(500)) {
                    if (Date.now() >= deadline)
                        throw new CameraOutcomeUnknownError('takePhoto', 'The camera took the photo and its card lists no new file, so none was named')
                    this.viewingList = await this.viewingHandles()
                }
                const objectHandle = this.viewingList[0]
                const described = objectHandle === undefined ? undefined : await this.send(this.registry.operations.GetObjectInfo, { ObjectHandle: objectHandle })
                const info = described?.code === OK.code ? described.data : undefined
                const wantsData = request.destination === 'computer'
                const data = wantsData && info && objectHandle !== undefined ? await this.getObject(objectHandle, info.objectCompressedSize) : undefined
                return cardObjectFile({ info, data, objectHandle }, wantsData, request.includeInfo)
            })
        })
    }

    /**
     * Focus over Wi-Fi is one command: the body moves its AF point to the cell, focuses and holds
     * focus until it is unlocked. The hold is released here, so the next release focuses for itself
     * and the body is left as a half-press let go would leave it.
     */
    private async focusAtPoint(operation: 'autofocus' | 'setFocusPoint' | 'resetFocusPoint', place?: { x: number; y: number }, focus = true): Promise<FocusResult> {
        if (!this.wifi) throw new CameraUnsupportedError(operation, needsWifi)
        await this.enterShooting()
        await this.saving
        await this.readRemoteChanges()
        const current = this.remoteValue(FOCUS_POINT)
        if (current === undefined) throw new CameraUnsupportedError(operation, 'The camera reports no focus point over Wi-Fi')
        if (focus && this.remoteValue(FujiRemoteFocusMode.code) === MANUAL_FOCUS)
            throw new CameraRefusedError(operation, "The camera's focus switch is on manual focus")
        const point = place ? fujifilmFocusPoint(current, place.x, place.y) : current
        const moved = await this.send(FujiFocusAtPoint, { Point: point })
        if (moved.code !== OK.code) throw new PTPResponseError(moved.code, undefined, { operation: FujiFocusAtPoint.name })
        const held = focus ? await this.untilRemote(FOCUS_HELD, value => value !== 0, FOCUS_TIMEOUT_MS) : undefined
        const unlocked = await this.send(FujiUnlockFocus, {})
        if (unlocked.code !== OK.code) throw new PTPResponseError(unlocked.code, undefined, { operation: FujiUnlockFocus.name })
        if ((await this.untilRemote(FOCUS_POINT, value => value === point)) === undefined)
            throw new CameraOutcomeUnknownError(operation, 'The camera accepted the focus point and reports its AF point elsewhere')
        return held === undefined ? 'not-acquired' : 'acquired'
    }

    async autofocus(): Promise<FocusResult> {
        return reportingRefusals('autofocus', async () => this.exclusive('autofocus', async () => ((await this.tethers()) ? this.tetheredAutofocus() : this.focusAtPoint('autofocus'))))
    }

    /** The picture is a grid of 13 by 9 AF points on an X100VI; the point is the cell that holds (x, y). */
    async setFocusPoint(x: number, y: number, options: FocusPointOptions): Promise<void> {
        requirePoint(x, y)
        await reportingRefusals('setFocusPoint', () => this.exclusive('setFocusPoint', () => this.focusAtPoint('setFocusPoint', { x, y }, options.autofocus)))
    }

    async resetFocusPoint(): Promise<void> {
        await reportingRefusals('resetFocusPoint', () => this.exclusive('resetFocusPoint', () => this.focusAtPoint('resetFocusPoint', { x: 0.5, y: 0.5 }, false)))
    }

    /** Over USB a body that advertises its battery text (0xD36B) gives the percentage there. */
    private async readUsbBatteryText(): Promise<CameraPower | undefined> {
        const info = await this.usbDeviceInfo()
        if (!info.devicePropertiesSupported.includes(FujiBatteryInfo.code)) return undefined
        let text: string
        try {
            text = await this.readValue(FujiBatteryInfo)
        } catch (error) {
            if (error instanceof PTPResponseError || error instanceof PTPDecodeError) return undefined
            throw error
        }
        const percent = fujifilmBatteryPercent(text)
        if (percent === undefined) return undefined
        return { observedAt: new Date().toISOString(), source: 'fujifilm-usb', percent, powerSource: 'battery', raw: { FujiBatteryInfo: text } }
    }

    /**
     * The standard BatteryLevel. In USB CARD READER mode an X100VI answers it on a scale of 0 to 10,
     * and read 10 there minutes after its own battery text said 50%, so a value on any scale but
     * 0 to 100 is kept as evidence and never reported as a percentage.
     */
    private async readUsbBatteryLevel(): Promise<CameraPower | undefined> {
        let descriptor
        try {
            const response = await this.send(this.registry.operations.GetDevicePropDesc, { DevicePropCode: 0x5001 })
            descriptor = response.code === OK.code ? response.data : undefined
        } catch (error) {
            if (error instanceof PTPResponseError || error instanceof PTPDecodeError) return undefined
            throw error
        }
        if (!descriptor || descriptor.devicePropertyCode !== 0x5001) return undefined
        const level = Number(descriptor.currentValueRaw)
        const maximum = descriptor.maximumValue === undefined ? undefined : Number(descriptor.maximumValue)
        const power: CameraPower = { observedAt: new Date().toISOString(), source: 'ptp-battery-level', powerSource: 'unknown', raw: { BatteryLevel: level } }
        if (maximum !== undefined) power.raw = { ...power.raw, BatteryLevelMaximum: maximum }
        if ((maximum === undefined || maximum === 100) && Number.isInteger(level) && level >= 0 && level <= 100) power.percent = level
        return power
    }

    /**
     * The one thing remote shooting says about heat is its shutdown warning: `hot` at that fault,
     * `normal` with no fault, and no answer for any other fault or before the state was read.
     */
    async getOverheating(): Promise<Overheating> {
        if (!this.wifi) throw new CameraUnsupportedError('getOverheating', 'getOverheating is not supported by this camera')
        return reportingRefusals('getOverheating', () =>
            this.exclusive('getOverheating', async () => {
                if (!this.viewing) await this.readRemoteChanges()
                const fault = this.remoteValue(DEVICE_ERROR)
                if (fault === DEVICE_ERROR_TOO_HOT) return { level: 'hot' as const }
                if (fault === DEVICE_ERROR_NONE) return { level: 'normal' as const }
                throw new CameraUnsupportedError('getOverheating', 'The camera is not reporting whether it is overheating')
            })
        )
    }

    /** Remote shooting reports the battery as bars (0xD242), never a percentage. */
    override async readPower(): Promise<CameraPower | undefined> {
        if (!this.wifi) return (await this.readUsbBatteryText()) ?? this.readUsbBatteryLevel()
        await this.exclusive('getBattery', async () => {
            if (!this.viewing) await this.readRemoteChanges()
        })
        const raw = this.remoteValue(BATTERY_LEVEL)
        const level = raw === undefined ? undefined : fujifilmBatteryLevel(raw)
        if (raw === undefined || !level) return undefined
        return { observedAt: new Date().toISOString(), source: 'fujifilm-remote', level, powerSource: 'battery', raw: { FujiBatteryLevel: raw } }
    }

    /**
     * Remote shooting answers no storage operation; what the card still holds is in the body's
     * state. Zero photos is also what an empty slot would read, so the state is then unknown.
     */
    override async listMedia(): Promise<MediaItem[]> {
        if (!this.wifi) return super.listMedia()
        return this.exclusive('listMedia', async () => {
            await this.enterViewing('listMedia')
            return super.listMedia()
        })
    }

    override async getMediaPreview(id: string, size: MediaPreviewSize): Promise<Uint8Array> {
        if (!this.wifi) return super.getMediaPreview(id, size)
        return this.exclusive('getMediaPreview', async () => {
            await this.enterViewing('getMediaPreview')
            return super.getMediaPreview(id, size)
        })
    }

    override async downloadMedia(id: string, options: MediaDownloadOptions): Promise<Uint8Array> {
        if (!this.wifi) return super.downloadMedia(id, options)
        return this.exclusive('downloadMedia', async () => {
            await this.enterViewing('downloadMedia')
            return super.downloadMedia(id, options)
        })
    }

    override async getCardStatus(): Promise<CardStatus[]> {
        if (!this.wifi) return super.getCardStatus()
        return reportingRefusals('getCardStatus', () => this.exclusive('getCardStatus', async () => {
            if (!this.viewing) {
                await this.readRemoteChanges()
                // In movie mode the two counts read as other numbers (293 and 0 on an X100VI holding
                // 283 shots and 1,218 s), so the last stills-mode reading stands until the mode is left.
                this.noteCardCounts()
            }
            // A session that has only ever seen movie mode has no count it can stand behind.
            const live = !this.viewing && this.driveMode() === STILLS
            const photosRemaining = this.cardCounts.photos ?? (live ? this.remoteValue(PHOTOS_REMAINING) : undefined)
            const recordingSecondsRemaining = this.cardCounts.seconds ?? (live ? this.remoteValue(MOVIE_SECONDS_REMAINING) : undefined)
            return [
                {
                    slot: 1,
                    state: photosRemaining ? 'ready' : 'unknown',
                    ...(photosRemaining ? { writable: true } : {}),
                    ...(photosRemaining === undefined ? {} : { photosRemaining }),
                    ...(recordingSecondsRemaining === undefined ? {} : { recordingSecondsRemaining }),
                },
            ]
        }))
    }

    /** The newest frame of the remote-shooting stream; the body sends them unasked on its own socket. */
    async getLiveViewFrame({ overlay }: { overlay: boolean }): Promise<LiveViewFrame> {
        const wifi = this.wifi
        if (!wifi) {
            if (!(await this.tetherLiveViews())) throw new CameraUnsupportedError('getLiveViewFrame', needsWifi)
            if (overlay) throw new CameraUnsupportedError('getLiveViewFrame', overlayUnsupported)
            return reportingRefusals('getLiveViewFrame', () => this.exclusive('getLiveViewFrame', () => this.tetherLiveViewFrame()))
        }
        if (overlay) throw new CameraUnsupportedError('getLiveViewFrame', overlayUnsupported)
        return this.exclusive('getLiveViewFrame', async () => {
            await this.enterShooting()
            if (!wifi.liveViewOpen) throw new PTPDisconnectedError('The Fujifilm camera is not connected, so it has no live view; connect to it again')
            // A quiet stream gives up its turn soon: a Stop queued behind this read must not wait out a command timeout.
            const frame = await wifi.readLiveViewFrame(LIVE_VIEW_READ_MS)
            const jpeg = jpegThroughEnd(frame.jpeg)
            // A frame cut short by a pause took the start of the next one with it: the stream is found again from its next header.
            if (!jpeg) wifi.resyncLiveView()
            if (!jpeg)
                throw new CameraOutcomeUnknownError('getLiveViewFrame', `The camera sent a ${frame.jpeg.length}-byte live view frame without a JPEG end marker; no picture was returned`)
            return { jpeg, focusFrames: [] }
        })
    }

    /**
     * Focus and live view exist only in Wi-Fi remote shooting; over USB they are reported as any
     * camera without them is, and the release is judged by what the body advertises.
     */
    override async availability(operation: CameraOperationName, capabilities: CameraCapabilities): Promise<OperationAvailability | undefined> {
        const remoteOnly = operation === 'startRecording' || operation === 'stopRecording' || operation === 'getRecordingState' || operation === 'getOverheating' || operation === 'getLiveViewFrame' || operation === 'autofocus' || operation === 'setFocusPoint' || operation === 'resetFocusPoint'
        if (!this.wifi) {
            if (operation === 'autofocus' && (await this.tethers())) return supported
            if (operation === 'getLiveViewFrame' && (await this.tetherLiveViews())) return { supported: true, options: { overlay: { supported: false, reason: overlayUnsupported } } }
            if (remoteOnly) return unsupported(`${operation} is not supported by this camera`)
            if (operation !== 'takePhoto') return super.availability(operation, capabilities)
            const release = operationsAdvertised(capabilities, [this.registry.operations.InitiateCapture])
            return release.supported ? { ...release, options: this.photoOptions(capabilities) } : release
        }
        if (operation === 'getLiveViewFrame') return { supported: true, options: { overlay: { supported: false, reason: overlayUnsupported } } }
        if (operation === 'getCardStatus' || operation === 'listMedia' || operation === 'getMediaPreview' || operation === 'downloadMedia') return supported
        return (await super.availability(operation, capabilities)) ?? supported
    }
}
