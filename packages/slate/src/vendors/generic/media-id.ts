import { CameraRefusedError } from '@camera/errors'
import type { MediaItem } from '@camera/driver'
import { OBJECT_SIZE_UNREPORTED, type ObjectInfo } from '@ptp/datasets/object-info-dataset'
import { ptpDateTimeFields } from '@ptp/datasets/codecs/date-time'

/** A file found through standard PTP object handles. */
export interface ObjectMediaReference {
    source: 'object'
    storageId: number
    objectHandle: number
    name: string
    sizeBytes?: number
    /** Keep the camera's capture string, including fractions and zone (the display time drops them). */
    captureDate?: string
    widthPixels?: number
    heightPixels?: number
}

/** List, shutter and movie receipts name the same observation without another camera read. */
export function objectMediaReference(objectHandle: number, info: ObjectInfo, storageId = info.storageID): ObjectMediaReference {
    return {
        source: 'object', storageId, objectHandle, name: info.filename || `object-${objectHandle}`,
        ...(info.objectCompressedSize !== OBJECT_SIZE_UNREPORTED && { sizeBytes: info.objectCompressedSize }),
        ...(ptpDateTimeFields(info.captureDate) && { captureDate: info.captureDate }),
        ...(info.imagePixWidth > 0 && { widthPixels: info.imagePixWidth }),
        ...(info.imagePixHeight > 0 && { heightPixels: info.imagePixHeight }),
    }
}

/** A file in Sony's own card index (Remote Control with Transfer Mode). */
export interface SonyContentMediaReference {
    source: 'sony-content'
    slot: 1 | 2
    contentId: number
    fileId: number
    name: string
    sizeBytes: number
    /** Historical ids recorded only the basename. */
    observation?: { path: string; createdUtcMs: number }
}

export type MediaReference = ObjectMediaReference | SonyContentMediaReference

const OBJECT_PREFIX = 'ptp'
const SONY_CONTENT_PREFIX = 'sony'

/**
 * Media ids are opaque to callers. Each carries the file's name and size, so a driver can find the
 * same file again after a reconnect, when the camera may number its objects differently.
 */
export function encodeMediaId(reference: MediaReference): string {
    const name = encodeURIComponent(reference.name)
    if (reference.source === 'object') {
        const { storageId, objectHandle, sizeBytes, captureDate, widthPixels, heightPixels } = reference
        const observed = captureDate || widthPixels || heightPixels
            ? [encodeURIComponent(captureDate ?? ''), widthPixels ?? '', heightPixels ?? ''] : []
        return [OBJECT_PREFIX, storageId.toString(16), objectHandle.toString(16), sizeBytes ?? '', ...observed, name].join(':')
    }
    const file = reference.observation
        ? [reference.observation.createdUtcMs, encodeURIComponent(reference.observation.path)] : [name]
    return [SONY_CONTENT_PREFIX, reference.slot, reference.contentId, reference.fileId, reference.sizeBytes, ...file].join(':')
}

const unknownId = (operation: string, id: string) =>
    new CameraRefusedError(operation, `${JSON.stringify(id)} is not a media id from listMedia()`)

function wholeNumber(text: string | undefined, radix = 10): number | undefined {
    if (text === undefined || !(radix === 16 ? /^[0-9a-f]{1,8}$/ : /^\d{1,16}$/).test(text)) return undefined
    const value = Number.parseInt(text, radix)
    return Number.isSafeInteger(value) ? value : undefined
}

function decodedName(text: string | undefined): string | undefined {
    if (!text) return undefined
    try {
        return decodeURIComponent(text)
    } catch {
        return undefined
    }
}

/** Historical five-part ids constrain only the fields they actually recorded. */
function objectObservation(operation: string, id: string, parts: string[]) {
    if (parts.length === 5) return {}
    const captureDate = decodedName(parts[4])
    const dimension = (text: string) => {
        if (!text) return undefined
        const pixels = wholeNumber(text)
        if (!pixels || pixels > 0xffffffff) throw unknownId(operation, id)
        return pixels
    }
    const widthPixels = dimension(parts[5]!), heightPixels = dimension(parts[6]!)
    if ((parts[4] && !ptpDateTimeFields(captureDate)) || !(captureDate || widthPixels || heightPixels))
        throw unknownId(operation, id)
    return { captureDate, widthPixels, heightPixels }
}

/** The reference an id was made from, or CameraRefusedError when it is not one of ours. */
export function decodeMediaId(operation: string, id: string): MediaReference {
    const parts = typeof id === 'string' ? id.split(':') : []
    const name = decodedName(parts[parts.length - 1])
    if ((parts.length === 5 || parts.length === 8) && parts[0] === OBJECT_PREFIX && name) {
        const storageId = wholeNumber(parts[1], 16)
        const objectHandle = wholeNumber(parts[2], 16)
        const sizeBytes = parts[3] === '' ? undefined : wholeNumber(parts[3])
        if (storageId !== undefined && objectHandle !== undefined && (parts[3] === '' || sizeBytes !== undefined))
            return { source: 'object', storageId, objectHandle, name, ...(sizeBytes !== undefined && { sizeBytes }), ...objectObservation(operation, id, parts) }
    }
    if ((parts.length === 6 || parts.length === 7) && parts[0] === SONY_CONTENT_PREFIX && name) {
        const slot = wholeNumber(parts[1])
        const contentId = wholeNumber(parts[2])
        const fileId = wholeNumber(parts[3])
        const sizeBytes = wholeNumber(parts[4])
        if ((slot !== 1 && slot !== 2) || contentId === undefined || contentId > 0xffffffff ||
            fileId === undefined || fileId > 0xffff || sizeBytes === undefined) throw unknownId(operation, id)
        const reference = { source: 'sony-content', slot, contentId, fileId, name, sizeBytes } as const
        if (parts.length === 6) return reference
        const createdUtcMs = wholeNumber(parts[5]), basename = name.split('/').pop()
        if (createdUtcMs === undefined || !basename) throw unknownId(operation, id)
        return { ...reference, name: basename, observation: { path: name, createdUtcMs } }
    }
    throw unknownId(operation, id)
}

const PHOTO_EXTENSIONS = new Set([
    'jpg', 'jpeg', 'arw', 'srf', 'sr2', 'cr2', 'cr3', 'crw', 'nef', 'nrw', 'hif', 'heif', 'heic', 'dng', 'raf',
    'orf', 'rw2', 'pef', 'tif', 'tiff',
])
const CLIP_EXTENSIONS = new Set(['mp4', 'mov', 'mxf', 'mts', 'm2ts', 'avi', 'm4v', 'crm'])

export function mediaKind(name: string): MediaItem['kind'] {
    const extension = name.split('.').pop()?.toLowerCase() ?? ''
    if (PHOTO_EXTENSIONS.has(extension)) return 'photo'
    if (CLIP_EXTENSIONS.has(extension)) return 'clip'
    return 'other'
}

/** PTP's `YYYYMMDDThhmmss[.s][zone]` as ISO 8601 local wall time, or undefined when unreadable. */
export function ptpDateToIso(value: string | undefined): string | undefined {
    const fields = ptpDateTimeFields(value)
    if (!fields) return undefined
    const [year, month, day, hour, minute, second] = fields
    return `${year}-${month}-${day}T${hour}:${minute}:${second}`
}

/**
 * Newest first by the camera's own numbering (a DCF file number, a Sony content id), which grows with
 * each new file whatever the camera's clock says: a Z5 II whose clock reset to 2025-01-01 dated its
 * new photos before older ones (darkgrade01, 2026-11-25). Capture time only breaks a tie.
 */
export function newestFirst<Item extends { capturedAt?: string }>(items: Item[], order: (item: Item) => number): Item[] {
    return [...items].sort((left, right) => {
        const byNumber = order(right) - order(left)
        return byNumber !== 0 ? byNumber : (right.capturedAt ?? '').localeCompare(left.capturedAt ?? '')
    })
}

/**
 * A file's place in the camera's DCF numbering (folder 100–999, then file 0001–9999 within it), which
 * each new file advances, or undefined for a name outside it (a Canon custom clip name). An object
 * handle is no count: a Nikon handle carries the file's type in its top byte (Z5 II: JPG 0x29…, MOV
 * 0x59…, the file number in its low 16 bits), so a new NEF listed below older files (Z6 III V2.00,
 * darkgrade02, 2026-11-25), and a Canon handle carries its folder.
 */
export function dcfNumber(name: string, folderName: string | undefined): number | undefined {
    const file = /^[A-Z0-9_]{4}(\d{4})\.[A-Z0-9]{3}$/i.exec(name)
    if (!file || Number(file[1]) === 0) return undefined
    const folder = /^(\d{3})[A-Z0-9_]{5}$/i.exec(folderName ?? '')
    return (folder ? Number(folder[1]) : 0) * 10_000 + Number(file[1])
}

/** Two newest-first lists in different numberings as one, taking whichever head was captured later (the first list's on a tie). */
export function mergeNewestFirst<Item extends { capturedAt?: string }>(first: Item[], second: Item[]): Item[] {
    const merged: Item[] = []
    let firstIndex = 0
    let secondIndex = 0
    while (firstIndex < first.length && secondIndex < second.length) {
        const later = (second[secondIndex]!.capturedAt ?? '') > (first[firstIndex]!.capturedAt ?? '')
        merged.push(later ? second[secondIndex++]! : first[firstIndex++]!)
    }
    return [...merged, ...first.slice(firstIndex), ...second.slice(secondIndex)]
}

/**
 * The card slot each storage is in, numbered from 1 in the order of the slots GetStorageIDs lists
 * (empty slots too, as their low-word-zero placeholders). A storage id's high word is not the slot:
 * Canon numbers its SD slot 2 whether or not the body has another (the single-slot R8 Mark II
 * reports 0x00020001, darkgrade01, 2026-11-25).
 */
export function cardSlotNumbers(storageIds: readonly number[]): Map<number, number> {
    const slots = [...new Set(storageIds.map(storageId => storageId >>> 16))].sort((left, right) => left - right)
    return new Map(storageIds.map(storageId => [storageId, slots.indexOf(storageId >>> 16) + 1]))
}
