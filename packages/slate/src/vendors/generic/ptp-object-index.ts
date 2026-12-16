import { CameraOutcomeUnknownError, CameraRefusedError } from '@camera/errors'
import type { MediaChunkHandler, MediaDownloadOptions, MediaItem } from '@camera/driver'
import type { GenericCamera } from '@vendors/generic/generic-camera'
import { PTPError, PTPResponseError } from '@core/ptp-errors'
import type { ObjectInfo } from '@ptp/datasets/object-info-dataset'
import { cardSlotNumbers } from '@vendors/generic/media-id'
import { GetDeviceInfo, GetObjectHandles, GetObjectInfo, GetStorageIDs, GetThumb } from '@ptp/definitions/operation-definitions'
import { DeviceBusy, OK } from '@ptp/definitions/response-definitions'
import { encodeMediaId, mediaKind, objectMediaReference, ptpDateToIso, type ObjectMediaReference } from '@vendors/generic/media-id'

const ASSOCIATION_FORMAT = 0x3001
/**
 * A Canon answers GetObjectHandles with 0xA107 while its card index is not ready (an EOS R6 Mark III finalizing a
 * file: three listMedia refusals in telemetry, 2026-12-10; the wait for a new movie in storage.ts reads through the
 * same answer). No reference Slate holds names this code: its meaning rests on those observations.
 */
const CARD_INDEX_NOT_READY = 0xa107
/** How long a listing waits for a busy card index, and how often it asks again. */
const CARD_INDEX_WAIT_MILLISECONDS = 3000
const CARD_INDEX_RETRY_MILLISECONDS = 250

export interface IndexedObject {
    storageId: number
    objectHandle: number
    info: ObjectInfo
    item: MediaItem
}

/** A missing previously observed field is not a match, nor proof that a namesake is a different file. */
function compareObject(reference: ObjectMediaReference, indexed: IndexedObject): 'match' | 'different' | 'incomplete' {
    const { info } = indexed
    if (info.storageID !== reference.storageId || info.filename !== reference.name ||
        (reference.sizeBytes !== undefined && indexed.item.sizeBytes !== reference.sizeBytes)) return 'different'
    let incomplete = false
    for (const [expected, current] of [
        [reference.captureDate, indexed.item.capturedAt && info.captureDate],
        [reference.widthPixels, info.imagePixWidth],
        [reference.heightPixels, info.imagePixHeight],
    ]) {
        if (expected === undefined) continue
        if (!current) incomplete = true
        else if (current !== expected) return 'different'
    }
    return incomplete ? 'incomplete' : 'match'
}

/**
 * A host's say over a card listing, file by file. Asked before each object whose information has not been read
 * this session, with how many of the storage's objects are known and how many it holds. Answering false ends the
 * reading for this listing, which then returns the files known so far instead of the whole card: nothing is in
 * flight, nothing is thrown, and the next listing reads on from there. It lets a host show the newest files of a
 * full card at once and let other commands in between pieces. It is awaited while the listing holds the camera,
 * so it must not wait on anything that itself needs the camera.
 */
export type CardListGate = (progress: { read: number; total: number }) => boolean | Promise<boolean>

type ObjectDriver = Pick<GenericCamera, 'send' | 'sessionGeneration'>

function refused(operation: string, action: string, code: number): CameraRefusedError {
    return new CameraRefusedError(operation, `The camera refused ${action} (0x${code.toString(16)})`)
}

/**
 * Runs one read or write, reporting the camera's refusal (a PTP response other than OK) as
 * CameraRefusedError and any other protocol failure (a timeout, a lost transport, an unreadable
 * reply) as CameraOutcomeUnknownError. Each keeps the protocol error as `cause`, so a host still
 * sees that the session needs a reconnect. Nothing is sent again.
 */
export async function reportingRefusals<Result>(operation: string, work: () => Promise<Result>): Promise<Result> {
    try {
        return await work()
    } catch (error) {
        if (error instanceof PTPResponseError) throw new CameraRefusedError(operation, error.message, { cause: error })
        if (error instanceof PTPError) throw new CameraOutcomeUnknownError(operation, error.message, { cause: error })
        throw error
    }
}

/** The streaming argument of a driver's `getObject`, present only for a streamed download so every other call is sent as before. */
export function streamedTo(options: MediaDownloadOptions): [MediaChunkHandler] | [] {
    return options.onChunk ? [options.onChunk] : []
}

/**
 * Hands one chunk of a streamed download to the caller and waits for it. A handler that fails stops
 * the download between chunks, where no transaction is open, with what it threw as the `cause`.
 */
export async function handedTo(onChunk: MediaChunkHandler, chunk: Uint8Array, offsetBytes: number): Promise<void> {
    try {
        await onChunk(chunk, offsetBytes)
    } catch (cause) {
        const reason = cause instanceof Error ? cause.message : String(cause)
        throw new Error(`The download stopped because its chunk handler failed: ${reason}`, { cause })
    }
}

/**
 * The card's objects through standard PTP handles. Listings reuse ObjectInfo within a session;
 * resolving an id for a transfer verifies it against the camera.
 */
export class PtpObjectIndex {
    private generation?: number
    private objects = new Map<number, IndexedObject | { storageId: number; folder: string; root: boolean }>()
    /** Each storage's card slot, from the last GetStorageIDs. */
    private slots = new Map<number, number>()
    private advertisedOperations?: Set<number>

    constructor(private readonly driver: ObjectDriver) {}

    private currentSession(): void {
        if (this.driver.sessionGeneration === this.generation) return
        this.generation = this.driver.sessionGeneration
        this.objects.clear()
        this.advertisedOperations = undefined
    }

    /** Whether DeviceInfo advertises GetThumb; read once per session. */
    async thumbnailsSupported(operation: string): Promise<boolean> {
        return this.advertises(operation, GetThumb.code)
    }

    async advertises(operation: string, code: number): Promise<boolean> {
        this.currentSession()
        if (!this.advertisedOperations) {
            const response = await this.driver.send(GetDeviceInfo, {})
            if (response.code !== OK.code || !response.data) throw refused(operation, 'its device information', response.code)
            this.advertisedOperations = new Set(response.data.operationsSupportedRaw)
        }
        return this.advertisedOperations.has(code)
    }

    /** Populated storages; an empty-slot placeholder (low word zero) is not a readable card. */
    async storageIds(operation: string): Promise<number[]> {
        const response = await this.driver.send(GetStorageIDs, {})
        if (response.code !== OK.code || !Array.isArray(response.data))
            throw refused(operation, 'to list its cards', response.code)
        this.slots = cardSlotNumbers(response.data)
        for (const [handle, cached] of this.objects) {
            const slot = this.slots.get(cached.storageId)
            if (slot === undefined) this.objects.delete(handle)
            else if ('item' in cached && cached.item.slot !== slot)
                this.objects.set(handle, { ...cached, item: { ...cached.item, slot } })
        }
        return response.data.filter(storageId => (storageId & 0xffff) !== 0)
    }

    /**
     * A host that has read this card through its gate paces its own card work: it asks again
     * itself, and whatever it has queued behind a card request (a shutter press) must not wait here. For it the
     * camera's first answer stands, as it did before #174. Every other host is waited for.
     */
    private hostPaces = false

    /** Until when a busy answer is asked again: not at all for a host that paces its own card work. */
    private busyDeadline(): number {
        return this.hostPaces ? 0 : Date.now() + CARD_INDEX_WAIT_MILLISECONDS
    }

    /** A storage's handles, asked again while the body says it is busy or its card index is not ready. */
    private async objectHandles(operation: string, storageId: number): Promise<Set<number>> {
        const deadline = this.busyDeadline()
        for (;;) {
            const response = await this.driver.send(GetObjectHandles, { StorageID: storageId })
            const waiting = response.code === DeviceBusy.code || response.code === CARD_INDEX_NOT_READY
            if (waiting && Date.now() < deadline) {
                await new Promise(resolve => setTimeout(resolve, CARD_INDEX_RETRY_MILLISECONDS))
                continue
            }
            if (response.code !== OK.code || !Array.isArray(response.data))
                throw refused(operation, 'to list the files on its card', response.code)
            return new Set(response.data)
        }
    }

    /**
     * Every file on the given storages (all populated ones by default); folders are left out.
     *
     * A host may read a big card in pieces by setting `globalThis.__darkgradeCardListGate` for the length of one
     * listing (see CardListGate). Unset, or with `fresh`, the listing is whole or it throws, as it always was.
     */
    async list(operation: string, storageIds?: number[], { fresh = false } = {}): Promise<IndexedObject[]> {
        this.currentSession()
        const thumbnails = await this.thumbnailsSupported(operation)
        const listed: IndexedObject[] = []
        // Studio's launch gate: Studio's camera service sets it around its own listMedia() and removes it after. Read once.
        const gate = fresh ? undefined : (globalThis as { __darkgradeCardListGate?: CardListGate }).__darkgradeCardListGate
        if (gate) this.hostPaces = true
        let gateClosed = false
        for (const storageId of storageIds ?? (await this.storageIds(operation))) {
            const present = await this.objectHandles(operation, storageId)
            for (const [objectHandle, indexed] of this.objects)
                if (indexed.storageId === storageId && !present.has(objectHandle)) this.objects.delete(objectHandle)
            if (gate) {
                // Gated, the files not yet known are read newest first (handles rise with each capture on the bodies
                // read this way), each only once the gate allows it. Once it answers false nothing more is read in
                // this listing: what is known is returned below, in the usual order, and the next listing reads on.
                let read = 0
                for (const objectHandle of present) if (this.objects.get(objectHandle)?.storageId === storageId) read++
                for (const objectHandle of [...present].sort((left, right) => right - left)) {
                    if (this.objects.get(objectHandle)?.storageId === storageId) continue
                    if (gateClosed || (await gate({ read, total: present.size })) === false) {
                        gateClosed = true
                        break
                    }
                    if ((await this.readObject(storageId, objectHandle, thumbnails)) === undefined)
                        throw new CameraRefusedError(operation, 'Could not verify the complete card listing. Read the card again.')
                    read++
                }
            }
            for (const objectHandle of present) {
                const cached = fresh ? undefined : this.objects.get(objectHandle)
                if (cached?.storageId === storageId) {
                    if ('item' in cached) listed.push(cached)
                } else if (gateClosed) {
                    continue
                } else {
                    const fresh = await this.readObject(storageId, objectHandle, thumbnails)
                    if (fresh === undefined) throw new CameraRefusedError(operation, 'Could not verify the complete card listing. Read the card again.')
                    if (fresh) listed.push(fresh)
                }
            }
        }
        return listed
    }

    /**
     * The file a camera has just made, found without a listing. A listing asks about every file on the card (an
     * FX2 with 540 files: 5 s, with live view stopped the while), and a photo is then slower with every file on
     * the card. Handles rise with each capture, so they are read from the highest down until `matches` accepts
     * one, at most `limit` reads: the file just made is the first of them. Its folder is read too, so
     * folderName() answers for it. Undefined when none of the newest matched or one could not be read: the
     * caller then reads the whole card, as before.
     */
    async newest(
        operation: string,
        storageIds: number[],
        matches: (indexed: IndexedObject) => boolean,
        limit = 8
    ): Promise<IndexedObject | undefined> {
        this.currentSession()
        const thumbnails = await this.thumbnailsSupported(operation)
        for (const storageId of storageIds) {
            const handles = [...(await this.objectHandles(operation, storageId))].sort((left, right) => right - left)
            for (const objectHandle of handles.slice(0, limit)) {
                const indexed = await this.readObject(storageId, objectHandle, thumbnails)
                if (indexed === undefined) return undefined
                if (!indexed || !matches(indexed)) continue
                const parent = indexed.info.parentObject
                if (parent !== 0 && parent !== 0xffffffff && !this.objects.has(parent))
                    await this.readObject(storageId, parent, thumbnails)
                return indexed
            }
        }
        return undefined
    }

    /** The name of the folder an object is in, when the listing showed it (`100NZ6_3`). */
    folderName(indexed: IndexedObject, rootOnly = false): string | undefined {
        const parent = this.objects.get(indexed.info.parentObject)
        return parent?.storageId === indexed.storageId && 'folder' in parent && (!rootOnly || parent.root) ? parent.folder : undefined
    }

    /**
     * The object a media id names in this session: its handle when a fresh read shows it still holds the same file,
     * otherwise a unique fresh match on the original storage, never a namesake on another card.
     */
    async resolve(operation: string, reference: ObjectMediaReference): Promise<IndexedObject> {
        this.currentSession()
        // Always read the handle's info again: the file may have been deleted on the camera since.
        const thumbnails = await this.thumbnailsSupported(operation)
        const fresh = await this.readNamedObject(operation, reference, thumbnails)
        if (fresh && compareObject(reference, fresh) === 'match') return fresh
        // A renumbered card can have reused sibling handles too. Cached information cannot
        // establish either the identity of a candidate or the absence of a second match.
        let found: IndexedObject | undefined
        if ((await this.storageIds(operation)).includes(reference.storageId)) {
            for (const handle of await this.objectHandles(operation, reference.storageId)) {
                const indexed = handle === reference.objectHandle
                    ? fresh
                    : await this.readObject(reference.storageId, handle, thumbnails)
                if (indexed === undefined)
                    throw new CameraRefusedError(operation, `Cannot verify ${reference.name} on its original card`)
                if (!indexed) continue
                const identity = compareObject(reference, indexed)
                if (identity === 'different') continue
                if (identity === 'incomplete')
                    throw new CameraRefusedError(operation, `Cannot verify ${reference.name} on its original card`)
                if (found) throw new CameraRefusedError(operation, `More than one file matches ${reference.name} on its card`)
                found = indexed
            }
        }
        if (!found) throw new CameraRefusedError(operation, `${reference.name} is no longer on the card`)
        return found
    }

    /**
     * The handle a media id names, read afresh. A body that answers busy or "card index not ready" (an EOS R6
     * Mark III while it records or finalizes a file) has said nothing about the file: that answer is asked again
     * for as long as a listing waits, then refused as busy, and never taken for a handle that may hold another
     * file now. Taking it so started the read of every file on the card below, which held the camera for eight
     * seconds on a 749-file card (Everest's R6 III, 2026-12-16, a thumbnail asked during a take).
     */
    private async readNamedObject(operation: string, reference: ObjectMediaReference, thumbnails: boolean) {
        const deadline = this.busyDeadline()
        for (;;) {
            const busy: { code?: number } = {}
            const fresh = await this.readObject(reference.storageId, reference.objectHandle, thumbnails, busy)
            if (busy.code === undefined) return fresh
            if (Date.now() >= deadline) throw refused(operation, `to read ${reference.name} on its card`, busy.code)
            await new Promise(resolve => setTimeout(resolve, CARD_INDEX_RETRY_MILLISECONDS))
        }
    }

    /** A folder is a known non-file (null); an unreadable handle is unknown (undefined), and `busy` is told when the body only said it is busy. */
    private async readObject(storageId: number, objectHandle: number, thumbnails: boolean, busy?: { code?: number }): Promise<IndexedObject | null | undefined> {
        this.objects.delete(objectHandle)
        let response
        try {
            response = await this.driver.send(GetObjectInfo, { ObjectHandle: objectHandle })
        } catch (error) {
            if (!(error instanceof PTPResponseError)) throw error
            response = { code: error.code, data: undefined }
        }
        if (busy && (response.code === DeviceBusy.code || response.code === CARD_INDEX_NOT_READY)) busy.code = response.code
        const info = response.data
        if (response.code !== OK.code || !info || info.storageID !== storageId) return undefined
        if (info.associationType !== 0 || info.objectFormat === ASSOCIATION_FORMAT) {
            this.objects.set(objectHandle, { storageId, folder: info.filename, root: info.parentObject === 0 || info.parentObject === 0xffffffff })
            return null
        }
        const reference = objectMediaReference(objectHandle, info, storageId)
        const { name, sizeBytes } = reference
        const capturedAt = ptpDateToIso(info.captureDate)
        const kind = mediaKind(name)
        const item: MediaItem = {
            id: encodeMediaId(reference),
            name,
            kind,
            slot: this.slots.get(storageId) ?? storageId >>> 16,
            ...(sizeBytes !== undefined && { sizeBytes }),
            ...(capturedAt && { capturedAt }),
            ...(info.imagePixWidth > 0 && info.imagePixHeight > 0 && { widthPixels: info.imagePixWidth, heightPixels: info.imagePixHeight }),
            previews: thumbnails && info.thumbCompressedSize > 0 ? ['thumbnail'] : [],
        }
        const indexed = { storageId, objectHandle, info, item }
        this.objects.set(objectHandle, indexed)
        return indexed
    }
}
