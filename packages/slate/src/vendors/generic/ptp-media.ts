import type { CameraCapabilities } from '@camera/controls'
import type { CardStatus, MediaDownloadOptions, MediaItem, MediaPreviewSize } from '@camera/driver'
import type { MediaCapability } from '@vendors/generic/capability-groups'
import { CameraRefusedError, CameraUnsupportedError } from '@camera/errors'
import type { CameraDriverInstance } from '@camera/camera-context'
import { readCameraStorages, type StorageDriver } from '@vendors/generic/storage'
import { GetThumb } from '@ptp/definitions/operation-definitions'
import { completePreview } from '@vendors/generic/jpeg-end'
import { OK } from '@ptp/definitions/response-definitions'
import { operationsAdvertised } from '@vendors/generic/generic-operations'
import { dcfNumber, decodeMediaId, mergeNewestFirst, newestFirst, type ObjectMediaReference } from '@vendors/generic/media-id'
import { PtpObjectIndex, reportingRefusals, streamedTo, type IndexedObject } from '@vendors/generic/ptp-object-index'

const NO_IMAGE_COUNT = 0xffffffff

function objectReference(operation: string, id: string): ObjectMediaReference {
    const reference = decodeMediaId(operation, id)
    if (reference.source !== 'object')
        throw new CameraRefusedError(operation, `${reference.name} is not a file this camera listed`)
    return reference
}

/** Card space from each populated storage's StorageInfo (standard PTP bodies: Canon, Nikon and others). */
export async function readStorageCardStatus(driver: StorageDriver): Promise<CardStatus[]> {
    const storages = await readCameraStorages(driver)
    return storages.map((storage): CardStatus => ({
        slot: storage.slot,
        state: 'ready',
        writable: storage.writable,
        ...(storage.capacityBytes > 0 && { capacityBytes: storage.capacityBytes, freeBytes: storage.freeBytes }),
        ...(storage.freeImages !== undefined && storage.freeImages !== NO_IMAGE_COUNT && { photosRemaining: storage.freeImages }),
    }))
}

/** The full size of an object, using the driver's 64-bit query when ObjectInfo cannot hold it. */
async function objectSize(driver: CameraDriverInstance, indexed: IndexedObject): Promise<number> {
    const reported = indexed.info.objectCompressedSize
    try {
        return await driver.fullObjectSize(indexed.objectHandle, reported)
    } catch (error) {
        if (!(error instanceof CameraUnsupportedError)) throw error
        throw new CameraUnsupportedError(
            'downloadMedia',
            `${indexed.item.name} is larger than 4 GiB and this camera does not report its full size; copy it from the card`
        )
    }
}

/**
 * Card media through standard PTP object handles: StorageInfo for space, ObjectInfo for the list,
 * GetThumb for thumbnails and the driver's own chunked transfer for downloads.
 */
export function ptpMediaCapability(driver: CameraDriverInstance, large?: {
    operation: Omit<typeof GetThumb, 'code' | 'name' | 'description'> & { code: number; name: string; description: string }
    accepts: (item: MediaItem) => boolean
}): MediaCapability {
    const index = new PtpObjectIndex(driver)
    return {
        getCardStatus: () => reportingRefusals('getCardStatus', () => readStorageCardStatus(driver)),

        async listMedia(): Promise<MediaItem[]> {
            const objects = await reportingRefusals('listMedia', () => index.list('listMedia'))
            const numbers = new Map(objects.map(indexed => [indexed.item.id, dcfNumber(indexed.item.name, index.folderName(indexed))]))
            const handles = new Map(objects.map(indexed => [indexed.item.id, indexed.objectHandle]))
            const extra = large && await index.advertises('listMedia', large.operation.code) ? large : undefined
            const items = objects.map(({ item }): MediaItem => extra?.accepts(item) && item.previews.includes('thumbnail')
                ? { ...item, previews: [...item.previews, 'preview'] } : item)
            // Each numbering orders its own files; the two are merged by capture time.
            return mergeNewestFirst(
                newestFirst(items.filter(item => numbers.get(item.id) !== undefined), item => numbers.get(item.id) ?? 0),
                newestFirst(items.filter(item => numbers.get(item.id) === undefined), item => handles.get(item.id) ?? 0)
            )
        },

        async getMediaPreview(id: string, size: MediaPreviewSize): Promise<Uint8Array> {
            const reference = objectReference('getMediaPreview', id)
            if (size !== 'thumbnail' && !(size === 'preview' && large && await index.advertises('getMediaPreview', large.operation.code)))
                throw new CameraUnsupportedError('getMediaPreview', 'This camera only offers thumbnails; download the file for a larger picture')
            const indexed = await reportingRefusals('getMediaPreview', () => index.resolve('getMediaPreview', reference))
            if (!indexed.item.previews.includes('thumbnail'))
                throw new CameraUnsupportedError('getMediaPreview', `The camera has no thumbnail of ${reference.name}`)
            if (size === 'preview' && !large?.accepts(indexed.item))
                throw new CameraUnsupportedError('getMediaPreview', `The camera has no larger preview of ${reference.name}`)
            const op = size === 'preview' ? large!.operation : GetThumb
            const response = await driver.send(op, { ObjectHandle: indexed.objectHandle })
            if (response.code !== OK.code)
                throw new CameraRefusedError('getMediaPreview', `The camera refused the ${size} (0x${response.code.toString(16)})`)
            if (!(response.data instanceof Uint8Array) || response.data.length === 0)
                throw new CameraRefusedError('getMediaPreview', 'The camera returned an empty thumbnail')
            return completePreview(response.data)
        },

        async downloadMedia(id: string, options: MediaDownloadOptions): Promise<Uint8Array> {
            const reference = objectReference('downloadMedia', id)
            return reportingRefusals('downloadMedia', async () => {
                const indexed = await index.resolve('downloadMedia', reference)
                const size = await objectSize(driver, indexed)
                return driver.getObject(indexed.objectHandle, size, options.onProgress, options.signal, ...streamedTo(options))
            })
        },

        /** The standard operations these paths send, as the body's DeviceInfo advertises them. */
        async availability(capabilities: CameraCapabilities) {
            const { GetStorageIDs, GetStorageInfo, GetObjectHandles, GetObjectInfo } = driver.registry.operations
            const cards = operationsAdvertised(capabilities, [GetStorageIDs, GetStorageInfo])
            const files = operationsAdvertised(capabilities, [GetStorageIDs, GetObjectHandles, GetObjectInfo])
            const availability: Awaited<ReturnType<NonNullable<MediaCapability['availability']>>> = {}
            if (!cards.supported) availability.getCardStatus = cards
            if (!files.supported) return { ...availability, listMedia: files, getMediaPreview: files, downloadMedia: files }
            const thumbnails = await reportingRefusals('getMediaPreview', () => index.thumbnailsSupported('getMediaPreview'))
            if (!thumbnails)
                availability.getMediaPreview = { supported: false, reason: 'This camera does not offer thumbnails of its card files' }
            return availability
        },
    }
}
