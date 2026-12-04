import {
    Camera,
    PTPDisconnectedError,
    PTPRecoveryRequiredError,
    type CameraCapabilities,
    type CameraControlState,
    type MediaItem,
    type TransactionPolicy,
} from '@darkgrade/slate'
import { VendorIDs } from '@darkgrade/slate/protocol'
import type { ActionAvailability, CameraControlName, FileEntry, FilePreview } from '@shared/ipc'

// Constants and helpers the camera service's area modules share.

export type Broadcast = (channel: string, payload: unknown) => void

export type DeviceDescriptor = NonNullable<ConstructorParameters<typeof Camera>[0]>['device']

export const PREVIEWABLE_EXTENSIONS = ['jpg', 'jpeg', 'png', 'gif', 'webp']

export const PREVIEW_MAX_BYTES = 40 * 1024 * 1024

/** Slate waits for each new frame itself (Sony makes up to 30 a second), so only yield between frames. */
export const LIVE_VIEW_FRAME_DELAY_MS = 0

export const LIVE_VIEW_STATISTICS_INTERVAL_MS = 10_000

export const LIVE_VIEW_ERROR_DELAY_MS = 500

export const LIVE_VIEW_MAX_CONSECUTIVE_ERRORS = 3

export const CONNECT_RETRY_DELAY_MS = 400

export const DISCOVERY_ATTEMPTS = 5

export const DISCOVERY_RETRY_DELAY_MS = 700

export const HOTPLUG_CONNECT_DELAY_MS = 1500

export const BATTERY_POLL_INTERVAL_MS = 60_000

export const RECOVERY_RECONNECT_DELAY_MS = 1200

/**
 * Slate resets the USB pipe itself after a timeout or framing fault. A shorter base timeout than
 * Slate's 30s default keeps the UI responsive; large transfers still get throughput-scaled time.
 */
export const TRANSACTION_POLICY: Partial<TransactionPolicy> = {
    timeoutMilliseconds: 12_000,
    automaticUSBReset: true,
}

export const SETTINGS_EVENT_DEBOUNCE_MS = 400

export const STILL_IMAGE_CLASS = 0x06
export const PTP_OK = 0x2001

export const DOWNLOAD_PROGRESS_INTERVAL_MS = 100

/** Settings that change what the camera focuses on: changing one refocuses. */
export const REFOCUS_CONTROLS = new Set<CameraControlName>([
    'focusArea',
    'subjectDetection',
    'detectionSubject',
    'eyeSelection',
])

/** How often the camera's on-screen display is refreshed while it is overlaid. */
export const OSD_FRAME_INTERVAL_MS = 250

export const CLOCK_SYNC_INTERVAL_MS = 60 * 60 * 1000

/** Colour temperature is listed every 100 K where the camera's own step is finer. */
export const KELVIN_MENU_STEP = 100

/** The most choices a menu built from a range lists; a longer range is listed at a wider stride of the camera's steps. */
export const RANGE_CHOICES_MAX = 200

export const PTP_ACCESS_DENIED = 0x200f

export const FILES_REFRESH_DELAY_MS = 1500

export const PREVIEW_CACHE_MAX_BYTES = 64 * 1024 * 1024

export const VENDOR_NAMES: Record<number, string> = {
    [VendorIDs.SONY]: 'Sony',
    [VendorIDs.NIKON]: 'Nikon',
    [VendorIDs.CANON]: 'Canon',
}

/** The USB vendor whose make Slate reports, for the Studio features still chosen by vendor. */
export function vendorIdForMake(make: string | undefined): number | null {
    const entry = Object.entries(VENDOR_NAMES).find(([, name]) => name === make)
    return entry ? Number(entry[0]) : null
}

export const KNOWN_CAMERA_VENDOR_IDS = new Set<number>([VendorIDs.SONY, VendorIDs.NIKON, VendorIDs.CANON])

export { errorMessage, formatBytes } from '@shared/format'

export function delay(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms))
}

/**
 * The session is unusable until a fresh disconnect/connect. Camera operations report a lost
 * transport or pending recovery as CameraOutcomeUnknownError with the PTP error as its `cause`.
 */
export function requiresReconnect(error: unknown): boolean {
    let failure = error
    for (let depth = 0; depth < 4 && failure !== undefined; depth++) {
        if (failure instanceof PTPDisconnectedError || failure instanceof PTPRecoveryRequiredError) return true
        failure = failure instanceof Error ? failure.cause : undefined
    }
    return false
}

/**
 * The choices of a setting the camera reports as a range, not a list: values from its own minimum to
 * its own maximum on its own step, and the current value. Nothing outside the range or off its steps
 * is offered; a range with no step lists nothing. A fine step is listed at a stride of whole steps
 * (`menuStep` apart where that is a multiple, and never more than RANGE_CHOICES_MAX entries).
 */
export function rangeChoices(
    range: NonNullable<CameraControlState['range']>,
    current: string | undefined,
    menuStep = 0
): string[] {
    const { minimum, maximum, step } = range
    if (![minimum, maximum, step].every(Number.isFinite) || step <= 0 || maximum < minimum) return []
    const lastIndex = Math.floor((maximum - minimum) / step + 1e-9)
    let stride = Math.max(1, Math.round(menuStep / step))
    while (lastIndex / stride + 1 > RANGE_CHOICES_MAX) stride *= 2
    const valueAt = (index: number): number => Number((minimum + index * step).toPrecision(12))
    // Start on a round value (2500 K, not 2550 K) when the range's own steps reach one.
    const span = stride * step
    let first = 0
    for (let index = 0; index < stride; index++)
        if (Math.abs(valueAt(index) / span - Math.round(valueAt(index) / span)) < 1e-9) {
            first = index
            break
        }
    const values = new Set<number>([minimum])
    for (let index = first; index <= lastIndex; index += stride) values.add(valueAt(index))
    values.add(valueAt(lastIndex))
    const now = current === undefined || current.trim() === '' ? NaN : Number(current)
    if (Number.isFinite(now) && now >= minimum && now <= maximum) values.add(now)
    return [...values].sort((left, right) => left - right).map(String)
}

/** What Studio calls each operation in a sentence, for a camera that has no reason of its own to give. */
const OPERATION_WORDS = {
    autofocus: 'Autofocus',
    setFocusPoint: 'Click to focus',
    resetFocusPoint: 'Resetting the focus point',
    nudgeFocus: 'Manual focus from the computer',
    startZoom: 'Zoom',
    zoomTo: 'Zooming to a focal length',
    takePhoto: 'Taking photos',
    startRecording: 'Video recording',
} as const

export type ReportedOperation = keyof typeof OPERATION_WORDS

/**
 * Whether an operation can run now, from Slate's getCapabilities().operations, with a sentence to
 * show when it cannot. Slate's own reason is kept; its placeholder for a driver without the method
 * (`startZoom is not supported by this camera`) and a missing reason read as Studio's words. An
 * operation Slate left unreported is `whenUnreported`: optional hardware (zoom, a focus point) stays
 * off until the camera says it is there, while the shutter is never switched off on no evidence.
 */
export function operationAvailability(
    capabilities: CameraCapabilities,
    operation: ReportedOperation,
    whenUnreported: boolean
): ActionAvailability {
    const reported = capabilities.operations?.[operation]
    if (reported ? reported.supported : whenUnreported) return { supported: true, reason: null }
    const placeholder = `${operation} is not supported by this camera`
    const reason = reported?.reason && reported.reason !== placeholder ? reported.reason : null
    return { supported: false, reason: reason ?? `${OPERATION_WORDS[operation]} isn’t available on this camera` }
}

/** One card file as the renderer shows it. */
export function fileEntry(item: MediaItem): FileEntry {
    return {
        id: item.id,
        slot: item.slot,
        filename: item.name,
        sizeBytes: item.sizeBytes ?? 0,
        kind: item.kind,
        captureDate: item.capturedAt ?? '',
        ...(item.widthPixels !== undefined && { width: item.widthPixels }),
        ...(item.heightPixels !== undefined && { height: item.heightPixels }),
        previews: item.previews,
    }
}

/**
 * The camera DARKGRADE_CAMERA names as VID:PID, or VID:PID:SERIAL for one of two bodies of a model, as
 * the darkgrade CLI reads it; undefined when it is unset.
 */
export function requestedCamera(
    value = process.env.DARKGRADE_CAMERA
): { vendorId: number; productId: number; serialNumber?: string } | undefined {
    if (!value) return undefined
    const match = /^([a-f0-9]{4}):([a-f0-9]{4})(?::(.+))?$/i.exec(value)
    if (!match) throw new Error(`DARKGRADE_CAMERA must be a USB id such as 054c:0e78, not "${value}"`)
    return {
        vendorId: parseInt(match[1], 16),
        productId: parseInt(match[2], 16),
        ...(match[3] !== undefined && { serialNumber: match[3] }),
    }
}

export const VIDEO_MIME_TYPES: Record<string, string> = { mp4: 'video/mp4', mov: 'video/quicktime', m4v: 'video/mp4' }

export const IMAGE_MIME_TYPES: Record<string, string> = {
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    png: 'image/png',
    heic: 'image/heic',
    hif: 'image/heic',
}

export function buildPreview(filename: string, data: Uint8Array): FilePreview {
    const extension = filename.split('.').pop()?.toLowerCase() ?? ''
    if (VIDEO_MIME_TYPES[extension]) return { kind: 'video', mimeType: VIDEO_MIME_TYPES[extension], data }
    if (IMAGE_MIME_TYPES[extension]) return { kind: 'image', mimeType: IMAGE_MIME_TYPES[extension], data }
    const embedded = largestEmbeddedJpeg(data)
    if (embedded) return { kind: 'image', mimeType: 'image/jpeg', data: embedded }
    return { kind: 'unsupported', mimeType: '', data: new Uint8Array() }
}

/**
 * RAW files (Sony ARW, Nikon NEF, Canon CR2…) are TIFF containers that carry full-size JPEG
 * previews. Walks every IFD and SubIFD and returns the largest JPEGInterchangeFormat block.
 */
export function largestEmbeddedJpeg(data: Uint8Array): Uint8Array | null {
    if (data.byteLength < 8) return null
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
    const order = String.fromCharCode(data[0], data[1])
    if (order !== 'II' && order !== 'MM') return null
    const littleEndian = order === 'II'
    const u16 = (offset: number): number => view.getUint16(offset, littleEndian)
    const u32 = (offset: number): number => view.getUint32(offset, littleEndian)
    const pending = [u32(4)]
    const visited = new Set<number>()
    let best: { offset: number; length: number } | null = null
    while (pending.length > 0) {
        const ifd = pending.pop() as number
        if (ifd === 0 || ifd + 2 > data.byteLength || visited.has(ifd)) continue
        visited.add(ifd)
        const count = u16(ifd)
        let jpegOffset = 0
        let jpegLength = 0
        for (let index = 0; index < count; index++) {
            const entry = ifd + 2 + index * 12
            if (entry + 12 > data.byteLength) break
            const tag = u16(entry)
            const valueCount = u32(entry + 4)
            if (tag === 0x0201) jpegOffset = u32(entry + 8)
            if (tag === 0x0202) jpegLength = u32(entry + 8)
            if (tag === 0x014a) {
                const first = valueCount === 1 ? entry + 8 : u32(entry + 8)
                for (let sub = 0; sub < valueCount && first + sub * 4 + 4 <= data.byteLength; sub++)
                    pending.push(u32(first + sub * 4))
            }
        }
        const fits = jpegOffset > 0 && jpegLength > 0 && jpegOffset + jpegLength <= data.byteLength
        if (fits && (!best || jpegLength > best.length)) best = { offset: jpegOffset, length: jpegLength }
        const next = ifd + 2 + count * 12
        if (next + 4 <= data.byteLength) pending.push(u32(next))
    }
    return best ? data.slice(best.offset, best.offset + best.length) : null
}
