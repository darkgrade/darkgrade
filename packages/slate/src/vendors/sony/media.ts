import type { CardStatus, MediaDownloadOptions, MediaItem, MediaPreviewSize } from '@camera/driver'
import type { MediaCapability } from '@vendors/generic/capability-groups'
import { CameraRefusedError, CameraUnsupportedError } from '@camera/errors'
import type { SonyCamera, SonyPropertyState } from '@vendors/sony/sony-camera'
import { PTPResponseError } from '@core/ptp-errors'
import { SonyContentListError, type SonyContent, type SonyContentFile } from '@vendors/sony/content-info-list'
import { encodeMediaId, decodeMediaId, mediaKind, newestFirst, type SonyContentMediaReference } from '@vendors/generic/media-id'
import { PtpObjectIndex, reportingRefusals, streamedTo, type IndexedObject } from '@vendors/generic/ptp-object-index'
import { OBJECT_SIZE_UNREPORTED } from '@ptp/datasets/object-info-dataset'
import { sonyPtpCardSlot, sonyPtpMovieMode } from '@vendors/sony/ptp-recording-card'

const OPERATION_NOT_SUPPORTED = 0x2005
const SLOTS = [1, 2] as const

/** Each card slot from Sony's property snapshot; Sony's PTP storage byte capacity is not card space. */
export function sonyCardStatus(properties: SonyPropertyState[]): CardStatus[] {
    const movieMode = sonyPtpMovieMode(properties)
    return SLOTS.map(slot => sonyPtpCardSlot(properties, slot, { movieMode }))
        .filter(card => card.code !== undefined)
        .map(card => ({
            slot: card.slot,
            state: card.status,
            ...(card.photos !== undefined && { photosRemaining: card.photos }),
            ...(card.seconds !== undefined && { recordingSecondsRemaining: card.seconds }),
        }))
}

/** Each card slot from the Sony Camera Remote SDK, whose slot status numbers native 1..9 as 0..8. */
export function sonySdkCardStatus(properties: { name: string; value: string }[]): CardStatus[] {
    const read = (name: string) => {
        const value = properties.find(property => property.name === name)?.value
        const number = value === undefined || value === '' ? NaN : Number(value)
        return Number.isSafeInteger(number) && number >= 0 && number < 0xffffffff ? number : undefined
    }
    return SLOTS.flatMap((slot): CardStatus[] => {
        const code = read(`MediaSLOT${slot}_Status`)
        if (code === undefined) return []
        const photos = read(`MediaSLOT${slot}_RemainingNumber`)
        // Zero time is also what still mode reports; only a positive time is evidence.
        const seconds = read(`MediaSLOT${slot}_RemainingTime`)
        return [{
            slot,
            state: code === 0 ? 'ready' : code === 1 ? 'absent' : code <= 8 ? 'error' : 'unknown',
            ...(photos !== undefined && { photosRemaining: photos }),
            ...(seconds !== undefined && seconds > 0 && { recordingSecondsRemaining: seconds }),
        }]
    })
}

function contentFileReference(slot: 1 | 2, content: SonyContent, file: SonyContentFile) {
    return {
        source: 'sony-content' as const,
        slot,
        createdLocalMs: content.createdLocalMs,
        contentId: content.contentId,
        fileId: file.fileId,
        name: file.path.split('/').pop() || file.path,
        sizeBytes: file.sizeBytes,
        observation: { path: file.path, createdUtcMs: content.createdUtcMs },
    }
}

function sonyItem(slot: 1 | 2, content: SonyContent, file: SonyContentFile): MediaItem {
    const reference = contentFileReference(slot, content, file)
    const name = reference.name
    const kind = file.video ? 'clip' : mediaKind(name)
    const width = file.video?.width ?? file.width
    const height = file.video?.height ?? file.height
    return {
        id: encodeMediaId(reference),
        name,
        kind,
        slot,
        sizeBytes: file.sizeBytes,
        // Sony stores the camera's local wall time as if it were UTC.
        ...(content.createdLocalMs > 0 && { capturedAt: new Date(content.createdLocalMs).toISOString().slice(0, 19) }),
        ...(width && height && { widthPixels: width, heightPixels: height }),
        previews: kind === 'other' ? [] : ['thumbnail', 'preview'],
    }
}

/**
 * How old a property snapshot may be for a card-status report. A settings refresh reads the full
 * inventory and then the card status in the same queued operation; this reuses that read.
 */
const CARD_STATUS_SNAPSHOT_MAXIMUM_AGE_MS = 1_000

/** Slots whose card is ready; a body that reports no slot status still has its first slot read. */
async function readableSlots(driver: SonyCamera): Promise<(1 | 2)[]> {
    const cards = sonyCardStatus(await driver.recentPropertyStates(CARD_STATUS_SNAPSHOT_MAXIMUM_AGE_MS))
    const slots = SLOTS.filter(slot => cards.some(card => card.slot === slot && card.state === 'ready'))
    return slots.length || cards.length ? slots : [1]
}

/** One slot of Sony's card index; a body without one answers CameraUnsupportedError. */
async function listSlot(driver: SonyCamera, operation: string, slot: 1 | 2, options: { sinceUtcMs?: number; retryStatusError?: boolean } = {}) {
    try {
        return await driver.listContents({ slot, ...options })
    } catch (error) {
        if (error instanceof PTPResponseError && error.code === OPERATION_NOT_SUPPORTED)
            throw new CameraUnsupportedError(operation, 'This camera does not offer its card index over USB')
        if (error instanceof PTPResponseError || error instanceof SonyContentListError)
            throw new CameraRefusedError(operation, error.message, { cause: error })
        throw error
    }
}

/** The card-index content with the highest id a lookup saw: the camera numbers each new content higher. */
export interface SonyNewestContent {
    contentId: number
    createdUtcMs: number
}

/**
 * The newest card file `matches` accepts, as `listMedia()` lists it, from one card-index read per
 * readable slot, and the content with the highest id that read saw. With `after`, only contents
 * numbered above it are candidates, and the read starts two seconds (a creation time may be stored
 * at whole-second precision) before its creation time, unless `everything` reads the whole index.
 */
export async function findSonyCardItem(
    driver: SonyCamera,
    operation: string,
    matches: (item: MediaItem) => boolean,
    after?: SonyNewestContent,
    { everything = false } = {}
): Promise<{ item?: MediaItem; newest?: SonyNewestContent; newer: boolean }> {
    const sinceUtcMs = after && !everything ? after.createdUtcMs - 2_000 : undefined
    let found: { item: MediaItem; contentId: number } | undefined
    let newest: SonyNewestContent | undefined
    let newer = false
    for (const slot of await reportingRefusals(operation, () => readableSlots(driver))) {
        for (const content of (await listSlot(driver, operation, slot, { sinceUtcMs })).contents) {
            if (!newest || content.contentId > newest.contentId)
                newest = { contentId: content.contentId, createdUtcMs: content.createdUtcMs }
            if (after && content.contentId <= after.contentId) continue
            newer = true
            if (found && found.contentId > content.contentId) continue
            // Of a RAW+JPEG pair that both match, the JPEG, as the camera's host copy names it.
            const candidates = content.files.map(file => sonyItem(slot, content, file)).filter(matches)
            const item = candidates.find(candidate => /\.jpe?g$/i.test(candidate.name)) ?? candidates[0]
            if (item) found = { item, contentId: content.contentId }
        }
    }
    return { ...(found && { item: found.item }), ...(newest && { newest }), newer }
}

function contentReference(operation: string, id: string): SonyContentMediaReference {
    const reference = decodeMediaId(operation, id)
    if (reference.source !== 'sony-content')
        throw new CameraRefusedError(operation, `${reference.name} is not a file this camera listed`)
    return reference
}

const ptpSize = (sizeBytes: number) => Math.min(sizeBytes, OBJECT_SIZE_UNREPORTED)
const ambiguousFile = (operation: string, name: string) => new CameraRefusedError(operation, `More than one file matches ${name} on its card`)

/** Content/file numbers are addresses, not identity, even in the session that listed them. */
async function resolveContent(driver: SonyCamera, operation: 'getMediaPreview' | 'downloadMedia', reference: SonyContentMediaReference) {
    const { slot, name, sizeBytes, observation } = reference
    const list = await listSlot(driver, operation, slot, { retryStatusError: false })
    const candidates = list.contents.flatMap(content => content.files.map(file => contentFileReference(slot, content, file)))
        .filter(file => file.name === name && ptpSize(file.sizeBytes) === ptpSize(sizeBytes))
    // Only basename and 32-bit size are common to both inventories on a body with flat handles.
    if (operation === 'downloadMedia' && candidates.length > 1) throw ambiguousFile(operation, name)
    const matches = candidates.filter(file => {
        if (file.sizeBytes !== sizeBytes) return false
        if (!observation) return true
        const { path, createdUtcMs } = file.observation
        return path === observation.path && (!createdUtcMs || !observation.createdUtcMs || createdUtcMs === observation.createdUtcMs)
    })
    if (matches.length > 1) throw ambiguousFile(operation, name)
    if (!matches[0]) throw new CameraRefusedError(operation, `${name} is no longer on the card`)
    if (observation?.createdUtcMs && !matches[0].observation.createdUtcMs)
        throw new CameraRefusedError(operation, `Cannot verify the creation time of ${name}`)
    return matches[0]
}

/**
 * Sony card media. The list and previews come from the camera's own card index (Remote Control
 * with Transfer Mode), which needs no content-transfer mode, so live view keeps running. A
 * download enters content-transfer mode and finds the file's object handle by name; the next
 * live-view frame returns the body to shooting by itself.
 */
export interface SonyMediaCapability extends MediaCapability {
    /**
     * downloadMedia for the photo this session has just taken, whose card file is the newest on the card: its
     * handle is found among the newest instead of by asking about every file (see PtpObjectIndex.newest), with
     * the same checks of its name, size and folder; when it is not among them, the whole card is read as before.
     */
    downloadNewPhoto(id: string): Promise<Uint8Array>
}

export function sonyMediaCapability(driver: SonyCamera): SonyMediaCapability {
    const objects = new PtpObjectIndex(driver)
    const cardStatus = async () => sonyCardStatus(await driver.recentPropertyStates(CARD_STATUS_SNAPSHOT_MAXIMUM_AGE_MS))

    return {
        getCardStatus: async () => reportingRefusals('getCardStatus', cardStatus),

        async listMedia(): Promise<MediaItem[]> {
            const items: MediaItem[] = []
            const order = new Map<string, number>()
            for (const slot of await reportingRefusals('listMedia', () => readableSlots(driver))) {
                const list = await listSlot(driver, 'listMedia', slot)
                for (const content of list.contents)
                    for (const file of content.files) {
                        const item = sonyItem(slot, content, file)
                        // Content ids grow with each capture; files within a content keep their order.
                        order.set(item.id, content.contentId * 0x10000 - file.fileId)
                        items.push(item)
                    }
            }
            return newestFirst(items, item => order.get(item.id) ?? 0)
        },

        async getMediaPreview(id: string, size: MediaPreviewSize): Promise<Uint8Array> {
            const requested = contentReference('getMediaPreview', id)
            if (mediaKind(requested.name) === 'other')
                throw new CameraUnsupportedError('getMediaPreview', `The camera has no preview of ${requested.name}`)
            return reportingRefusals('getMediaPreview', async () => {
                const reference = await resolveContent(driver, 'getMediaPreview', requested)
                try {
                    return await driver.getContentPreview(reference.contentId, reference.fileId, {
                        slot: reference.slot,
                        size: size === 'preview' ? 'screennail' : 'thumbnail',
                    })
                } catch (error) {
                    if (error instanceof Error && error.message === 'The camera returned no preview')
                        throw new CameraRefusedError('getMediaPreview', error.message)
                    throw error
                }
            })
        },

        downloadMedia: (id: string, options: MediaDownloadOptions) => download(id, options, false),
        downloadNewPhoto: (id: string) => download(id, {}, true),
    }

    function download(id: string, options: MediaDownloadOptions, justTaken: boolean): Promise<Uint8Array> {
        {
            const reference = contentReference('downloadMedia', id)
            return reportingRefusals('downloadMedia', async () => {
                const content = await resolveContent(driver, 'downloadMedia', reference)
                // Card enumeration and transfer require content-transfer mode.
                await driver.prepareMediaDownload()
                const storages = (await objects.storageIds('downloadMedia')).filter(
                    storageId => storageId >>> 16 === reference.slot
                )
                const isPlausible = ({ info }: IndexedObject) => info.objectCompressedSize === ptpSize(reference.sizeBytes) &&
                    (!info.filename || info.filename === reference.name)
                // The photo just taken is the newest file of that name and size: an older namesake is not it.
                let found = justTaken
                    ? await objects.newest('downloadMedia', storages, indexed => isPlausible(indexed) && indexed.info.filename === reference.name)
                    : undefined
                if (!found) {
                    const plausible = (await objects.list('downloadMedia', storages, { fresh: true })).filter(isPlausible)
                    if (plausible.length > 1) throw ambiguousFile('downloadMedia', reference.name)
                    found = plausible[0]
                }
                if (!found?.info.filename) throw new CameraRefusedError('downloadMedia', `Cannot verify ${reference.name} on its card`)
                // Some bodies expose a flat root. If a parent is addressed, it must be verifiable.
                const expected = content.observation.path.split('/').at(-2)
                const parent = found.info.parentObject
                if (expected && parent !== 0 && parent !== 0xffffffff && objects.folderName(found) !== expected) {
                    // The FX2 can expose a virtual date folder instead of the physical DCIM directory.
                    // Require the original indexed identity and the camera's own local timestamp (not the host zone).
                    const local = new Date(content.createdLocalMs)
                    const stamp = Number.isFinite(local.getTime()) && content.createdLocalMs > 0 ? local.toISOString().slice(0, 19) : ''
                    if (!reference.observation?.createdUtcMs || !stamp || objects.folderName(found, true) !== stamp.slice(0, 10) ||
                        found.info.captureDate !== stamp.replace(/[-:]/g, ''))
                        throw new CameraRefusedError('downloadMedia', `Cannot verify the folder of ${reference.name}`)
                }
                return driver.getObject(found.objectHandle, reference.sizeBytes, options.onProgress, options.signal, ...streamedTo(options))
            })
        }
    }
}
