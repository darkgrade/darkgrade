import type {
    CameraCapabilities,
    CameraControlId,
    CameraControlInputs,
    CameraControlState,
    CameraRecordingState,
    OperationAvailability,
} from '@camera/controls'
import type { ExposureContext } from '@camera/exposure-time'
import type { RawCompression } from '@camera/settings/values'
import type { ObjectInfo } from '@ptp/datasets/object-info-dataset'
import type { Camera } from '@camera/index'
import type { DeviceDescriptor } from '@transport/interfaces/device.interface'
import type { CameraRecoveryReport, GenericCamera } from '@vendors/generic/generic-camera'

/** How `Camera.connect` opens the camera. */
export interface ConnectOptions {
    /**
     * Read without changing any setting. Slate still opens the vendor's control session (Canon's
     * remote and event modes, Sony's authenticated remote session) because nothing can be read
     * without it, but it writes no host preference: Sony keeps its dial priority and saved image
     * destination. Default false.
     */
    observeOnly?: boolean
    /** A previously observed physical body. Refuse a different session before applying host preferences. */
    expectedIdentity?: { model: string; serialNumber: string }
    /** The body to open, when it differs from the `device` given to the constructor. */
    device?: DeviceDescriptor
}

/** What the body reports about itself. Fields the body does not report are absent, never guessed. */
export interface CameraInfo {
    /** The make, such as `Sony`. */
    manufacturer: string
    /** As the camera names itself, such as `ILCE-7M5`. */
    model: string
    /** Its common name, such as `Nikon Z6 III`. */
    name: string
    firmware: string
    /** The body's serial number, when it reports one. */
    serialNumber?: string
    /** Present only for model families whose mount follows from the name (E, A, Z, F, RF). */
    lensMount?: string
    /** `ip` is PTP/IP, over Wi-Fi or Ethernet; `wifi` is a vendor's own Wi-Fi session. */
    connection: 'usb' | 'wifi' | 'ip'
}

/** What a driver reads from the body: `CameraInfo` before `Camera` names it. */
export type DriverCameraInfo = Omit<CameraInfo, 'name'> & { name?: string }

/** One attached camera found by `Camera.discover()`, without opening a session. */
export interface DiscoveredCamera {
    /** The USB vendor id. */
    vendorId: number
    /** The USB product id. */
    productId: number
    /** The USB serial number, when the device reports one. */
    serialNumber?: string
    /** The USB manufacturer string, as the device reports it. */
    manufacturer?: string
    /** The USB product string, as the device reports it. */
    model?: string
}

/**
 * What `Camera.recover()` did: each software step, whether the camera answered GetDeviceInfo
 * afterwards, and whether only power or hub cycling is left. `CameraRecoveryReport` is the same type.
 */
export type RecoveryReport = CameraRecoveryReport

/**
 * - `acquired`: the camera reported focus.
 * - `not-acquired`: the camera reported it could not focus (low contrast, too dark, too close).
 * - `unknown`: the camera focused for a while but reports nothing either way (Canon's timed hold,
 *   Sony in movie mode).
 */
export type FocusResult = 'acquired' | 'not-acquired' | 'unknown'

export type FocusDirection = 'near' | 'far'

/** A small, medium or large manual-focus step, like the < << <<< buttons in vendor remote apps. */
export type FocusStepSize = 'small' | 'medium' | 'large'

/** What a focus nudge did. */
export interface FocusNudge {
    /**
     * The lens stopped at the end of its focus travel that way: it moved less than the step, or
     * not at all when it was already there. Another nudge the same way will not move it.
     */
    atLimit: boolean
}

export interface FocusPointOptions {
    /** Focus once at the point after moving it (default true). */
    autofocus: boolean
}

export type ZoomDirection = 'in' | 'out'
export type ZoomSpeed = 'slow' | 'medium' | 'fast'

export interface ZoomOptions {
    speed: ZoomSpeed
}

/** The longest a zoom started with startZoom runs before Slate stops it by itself. */
export const ZOOM_SAFETY_STOP_MILLISECONDS = 10_000

/**
 * Where a photo goes: the camera's card; the card and this computer (its bytes come back); or this
 * computer only, never saved to the card (`computerOnly`).
 */
export type PhotoDestination = 'card' | 'computer' | 'computerOnly'

export interface TakePhotoOptions {
    /** Default true: focus before the shutter. False releases without waiting for focus. */
    autofocus?: boolean
    /**
     * Default 'card'. With 'computer' the photo is still saved to the card, and its bytes are returned.
     * With 'computerOnly' the camera sends it to the computer and does not save it to the card, so it has no media id.
     */
    destination?: PhotoDestination
    /**
     * Default true. False keeps every byte of the photo on the camera, even the copy some cameras send
     * the computer to name a new file (Sony); the card's own listing confirms it. Only with destination 'card'.
     */
    download?: boolean
    /** RAW compression for this photo only, put back afterwards, such as 'Lossless'. */
    rawCompression?: RawCompression
    /** Also return the camera's own description of the photo (its PTP ObjectInfo) as `info`. */
    includeInfo?: boolean
}

/** A photo confirmed on the card. */
export interface CardPhoto {
    destination: 'card'
    /**
     * The card file's media id, the same id `listMedia()` gives it, for `getMediaPreview()` and
     * `downloadMedia()`. Absent only when the camera offers no card listing over this connection
     * (`listMedia` is unsupported), so no id can name the file.
     */
    mediaId?: string
    /** The file name the camera gave the photo, such as `DSC01234.JPG`. */
    name: string
    /** The size of the card file, as `listMedia()` reports it. */
    sizeBytes: number
    /**
     * With `includeInfo`: the ObjectInfo the camera sent for the photo. On Sony it describes the copy
     * the camera sends the computer, whose size can be smaller than the card file's `sizeBytes`.
     */
    info?: ObjectInfo
}

/**
 * A photo whose bytes reached this computer. With destination 'computer' it is also on the card,
 * and `data` is the card file. With 'computerOnly' it is not on the card: it has no `mediaId`.
 */
export interface ComputerPhoto extends Omit<CardPhoto, 'destination'> {
    destination: 'computer' | 'computerOnly'
    data: Uint8Array
}

export type Photo = CardPhoto | ComputerPhoto

/** What a driver is asked for one release; Camera fills every field. */
export interface PhotoRequest {
    autofocus: boolean
    destination: PhotoDestination
    /** False: no byte of the photo crosses to the computer. Undefined is true. */
    download?: boolean
    rawCompression?: RawCompression
    includeInfo?: boolean
}

/** What a driver confirms for one release: the new file, its bytes when asked, its ObjectInfo when asked. */
export interface ConfirmedPhotoFile {
    mediaId?: string
    name: string
    sizeBytes: number
    data?: Uint8Array
    info?: ObjectInfo
}

/** A frame the camera draws over its picture: its focus area, a detected face or a tracked subject. */
export interface FocusFrame {
    kind: 'focus' | 'face' | 'tracking'
    /** True once the camera reports this frame in focus. */
    focused: boolean
    /** Centre and size as fractions of the picture, 0–1 from the top-left. */
    centerX: number
    centerY: number
    width: number
    height: number
}

/** The camera's own on-screen info (menus, dialogs, shooting info), drawn to lay over the picture. */
export interface LiveViewOverlay {
    /** A PNG with transparency, the size of the camera's display. */
    png: Uint8Array
}

export interface LiveViewFrame {
    /** The current picture as a JPEG. */
    jpeg: Uint8Array
    focusFrames: FocusFrame[]
    /** Present when the overlay was requested. */
    overlay?: LiveViewOverlay
}

export interface LiveViewFrameOptions {
    /** Also read the camera's on-screen info. */
    overlay?: boolean
}

/** A finished movie file the camera wrote to its card during one recording. */
export interface Clip {
    /** The clip's media id: the one `listMedia()` gives it, or its PTP object handle in decimal on a camera that names card files only by handle. */
    mediaId: string
    /** The file name on the card, such as `C0001.MP4`. */
    name: string
    /** Bytes on the card; absent when the camera reports a size it cannot state (over 4 GiB). */
    sizeBytes?: number
}

/** One card slot as the camera reports it now. A field the camera does not report is absent. */
export interface CardStatus {
    /** 1 for the first slot. */
    slot: number
    /** `ready`: a card is in and readable. `unknown`: the camera did not say. */
    state: 'ready' | 'absent' | 'error' | 'unknown'
    /** Whether the camera says it can record to this card; absent when it does not say. */
    writable?: boolean
    capacityBytes?: number
    freeBytes?: number
    photosRemaining?: number
    recordingSecondsRemaining?: number
}

export type MediaPreviewSize = 'thumbnail' | 'preview'

export interface MediaItem {
    /** Opaque; survives a reconnect while the file stays on the card. */
    id: string
    /** The file name on the card, such as `DSC01234.ARW`. */
    name: string
    kind: 'photo' | 'clip' | 'other'
    slot: number
    sizeBytes?: number
    /** The camera's local wall time, ISO 8601 without an offset (`2026-11-24T14:05:09`). */
    capturedAt?: string
    widthPixels?: number
    heightPixels?: number
    /** The preview sizes `getMediaPreview` can return for this file. */
    previews: readonly MediaPreviewSize[]
}

export interface MediaDownloadOptions {
    /** Called after each chunk with the bytes received so far. */
    onProgress?: (receivedBytes: number, totalBytes: number) => void
    /** Cancels between chunks; the download rejects with the signal's reason. */
    signal?: AbortSignal
    /**
     * Streams the file instead of returning it: called with each chunk in file order (about 10 MB each,
     * `offsetBytes` being where it starts in the file) and awaited before the camera is asked for the next,
     * so a slow writer slows the download and at most one chunk is held. `downloadMedia` then resolves with
     * an empty array once the last chunk has been handled. If it throws or rejects, the download stops
     * between chunks and rejects with an Error whose `cause` is what it threw.
     */
    onChunk?: MediaChunkHandler
}

/** Receives one chunk of a streamed download; see `MediaDownloadOptions.onChunk`. */
export type MediaChunkHandler = (chunk: Uint8Array, offsetBytes: number) => void | Promise<void>

/** What the camera reports about its power now. A field the camera does not report is absent. */
export interface Battery {
    /** 0–100, when the camera reports a percentage. */
    percent?: number
    /** The camera's coarse level, when it reports one (Canon reports only this). */
    level?: 'empty' | 'low' | 'medium' | 'high' | 'full'
    /** The camera's own estimate for current conditions; never derived from the percentage. */
    minutesRemaining?: number
    /** `unknown` unless the camera says; a USB cable or an outlet is not evidence. */
    powerSource: 'battery' | 'usb' | 'dc' | 'poe' | 'unknown'
    /** Present only when the camera reports it. */
    batteryPresent?: boolean
}

/**
 * How hot the camera says it is running. `normal`: no warning. `warm`: the camera warns that it is heating up and
 * may stop recording or turn itself off if it goes on. `hot`: it is at its limit and is about to stop recording or
 * turn itself off to cool down.
 */
export interface Overheating {
    /** `warm`: heating up. `hot`: about to stop recording or turn off. */
    level: 'normal' | 'warm' | 'hot'
}

/** Status events are invalidations; read the corresponding getter for the new observation. */
export const cameraEvents = ['settingsChanged', 'mediaAdded', 'mediaInventoryChanged', 'batteryChanged', 'cardChanged', 'recordingChanged', 'disconnected'] as const
/** Notifications delivered by Camera.on, including observed loss of the camera session. */
export type CameraEventName = typeof cameraEvents[number]

export type CameraEventHandler = () => void

/**
 * The session contract: what one open connection to a camera serves, under Camera's own names,
 * whichever vendor and transport implement it. Every native driver's PTP session over USB or PTP/IP
 * is one, and so is Sony's Camera Remote SDK session over Wi-Fi (`vendors/sony/sdk-camera.ts`, which
 * serves the operations it can; no SDK is ever on a USB path). Each operation is optional: a session
 * that lacks one cannot do it, and Camera reports CameraUnsupportedError. A session never fakes support
 * it lacks: a method it has but cannot run now says so through `availability`. Camera checks arguments,
 * queues writes and maps nothing vendor-specific; the session sends each command once and confirms by
 * reading. Vendor behaviour (modes, codes, dwell times) stays behind it, in `vendors/<brand>`.
 */
export interface CameraSession {
    /** Opens the PTP session and whatever the vendor's session prepares; observeOnly changes no saved setting. */
    openSession(device: DeviceDescriptor | undefined, options: { observeOnly: boolean; expectedIdentity?: ConnectOptions['expectedIdentity'] }): Promise<void>
    /** Without `name`, which `Camera.getInfo()` adds from the make, model and USB id. */
    getInfo(): Promise<DriverCameraInfo>
    /** Every setting's value and choices (without `operations`, which Camera adds). */
    getCapabilities(requested?: CameraControlId): Promise<CameraCapabilities>
    setControl<Id extends CameraControlId>(
        id: Id,
        value: CameraControlInputs[Id],
        context?: ExposureContext
    ): Promise<CameraControlState>
    autofocus(): Promise<FocusResult>
    setFocusPoint(x: number, y: number, options: FocusPointOptions): Promise<void>
    resetFocusPoint(): Promise<void>
    nudgeFocus(direction: FocusDirection, size: FocusStepSize): Promise<FocusNudge>
    /** Resolves to the focal length, in millimetres, where the lens landed (read back, never assumed). */
    zoomTo(focalLengthMillimetres: number): Promise<number>
    /** Starts zooming and returns; the driver stops by itself after ZOOM_SAFETY_STOP_MILLISECONDS. */
    startZoom(direction: ZoomDirection, options: ZoomOptions): Promise<void>
    /** Always allowed: never waits for another operation and never refused for the camera's mode. */
    stopZoom(): Promise<void>
    /**
     * One shutter release, resolved only once the camera shows the new file. Mode preparation is
     * undone afterwards. Unconfirmed: CameraOutcomeUnknownError, never repeated; refused: CameraRefusedError.
     */
    takePhoto(options: PhotoRequest): Promise<ConfirmedPhotoFile>
    getLiveViewFrame(options: { overlay: boolean }): Promise<LiveViewFrame>
    /** What the camera reports now; unknown never counts as idle. */
    getRecordingState(): Promise<CameraRecordingState>
    /** Prepares, checks the card, sends Record once and resolves once the camera reports recording. */
    startRecording(): Promise<void>
    /** Always allowed. Sends Stop once, confirms idle, finds the new clip, then restores. */
    stopRecording(): Promise<Clip>
    getCardStatus(): Promise<CardStatus[]>
    /** Newest first. */
    listMedia(): Promise<MediaItem[]>
    getMediaPreview(id: string, size: MediaPreviewSize): Promise<Uint8Array>
    downloadMedia(id: string, options: MediaDownloadOptions): Promise<Uint8Array>
    getBattery(): Promise<Battery>
    getOverheating(): Promise<Overheating>
    /** Sets the clock and resolves once the camera confirms it. */
    setClock(moment: Date): Promise<void>
    /** Calls `handler` for each `settingsChanged` or `mediaAdded`; returns the function that stops it. */
    subscribe(event: CameraEventName, handler: CameraEventHandler): () => void
    /**
     * Whether an operation this driver has can run now, and why not, judged from `capabilities`
     * (the observation just made). Undefined means supported. Sends nothing a getCapabilities
     * would not; a check that throws leaves the operation unreported.
     */
    availability(
        operation: CameraOperationName,
        capabilities: CameraCapabilities
    ): OperationAvailability | undefined | Promise<OperationAvailability | undefined>
    /** Called with each getCapabilities observation, before availability. */
    capabilitiesObserved(capabilities: CameraCapabilities): Promise<void>
    /** Called after each confirmed setControl, so state a driver derived from that setting is dropped. */
    settingWritten(id: CameraControlId): void
}

export type CameraSessionOperation = keyof CameraSession

/** A public Camera method, by name. */
export type CameraOperationName = Extract<keyof Camera, string>

/** The PTP core every native driver has: session lifecycle, transactions, properties and events. */
export type DriverCore = Pick<
    GenericCamera,
    'vendorId' | 'sessionId' | 'registry' | 'connect' | 'disconnect' | 'recover' | 'send' | 'get' | 'set' | 'on' | 'off'
>

/** A native driver: the PTP core and the camera session it serves over it. */
export interface CameraDriver extends DriverCore, Partial<CameraSession> {}
