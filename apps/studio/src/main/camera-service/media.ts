import { CameraUnsupportedError, type Camera, type CardStatus } from '@darkgrade/slate'
import type { OperationReply } from '@darkgrade/slate/runtime'
import type { CameraService } from '@main/camera-service'
import {
    DOWNLOAD_PROGRESS_INTERVAL_MS,
    FILES_REFRESH_DELAY_MS,
    IMAGE_MIME_TYPES,
    PREVIEW_CACHE_MAX_BYTES,
    VIDEO_MIME_TYPES,
    buildPreview,
    errorMessage,
    fileEntry,
    requiresReconnect,
} from '@main/camera-service/shared'
import { progressThrottle } from '@main/progress-throttle'
import type {
    DownloadProgress,
    DownloadRequest,
    DownloadSummary,
    FileEntry,
    FilePreview,
    FilesUpdate,
    PreviewProgress,
} from '@shared/ipc'
import { IPC_EVENTS } from '@shared/ipc'
import { randomUUID } from 'node:crypto'
import { mkdir, open, readdir, rename, rm, type FileHandle } from 'node:fs/promises'
import { basename, join, parse } from 'node:path'

/** What a card request is told while a download or a preview owns the card. */
const CARD_BUSY = 'The camera is reading its card. Try again when the transfer finishes.'

/** Thumbnails kept in the main process (a few kilobytes each); the window keeps its own for the session. */
const THUMBNAIL_CACHE_MAX_ENTRIES = 1000

/** A card that refuses this many files in a row refuses the rest the same way: the download stops asking. */
const DOWNLOAD_MAX_CONSECUTIVE_FAILURES = 3

/**
 * A card file above this is not read into memory to be shown. A preview holds the whole file about three
 * times over on its way to the screen (read here, copied to the window, copied into the player), so 500 MB
 * keeps that under about 2 GB and the read to seconds over USB; anything larger is downloaded instead.
 */
export const CARD_PREVIEW_MAX_BYTES = 500_000_000

/** A download being written: `.<name>.<8 hex digits>.part`, hidden, beside where the file will be. */
const PARTIAL_FILE_PATTERN = /^\..+\.[0-9a-f]{8}\.part$/

/** The partial files this run of Studio is writing now, which a sweep must leave alone. */
const partialFilesInUse = new Set<string>()

/**
 * Removes the partial files a Studio that quit or crashed mid-download left in `directory`: regular files
 * named exactly as Studio names its own, and nothing else. Studio runs once at a time, so any such file this
 * run is not writing is abandoned. Resolves to the names removed; a folder that cannot be read removes none.
 */
export async function removeAbandonedPartialFiles(directory: string): Promise<string[]> {
    const entries = await readdir(directory, { withFileTypes: true }).catch(() => [])
    const removed: string[] = []
    for (const entry of entries) {
        const path = join(directory, entry.name)
        if (!entry.isFile() || !PARTIAL_FILE_PATTERN.test(entry.name) || partialFilesInUse.has(path)) continue
        await rm(path, { force: true }).then(
            () => removed.push(entry.name),
            () => {}
        )
    }
    return removed
}

/** A speed measured over less than this is a guess, so no time remaining is shown before it. */
const REMAINING_TIME_MIN_ELAPSED_MS = 1500

/** Seconds left in a transfer at its average speed so far; null until there is enough to judge by. */
export function secondsRemaining(receivedBytes: number, totalBytes: number, elapsedMs: number): number | null {
    if (totalBytes <= 0 || receivedBytes <= 0 || elapsedMs < REMAINING_TIME_MIN_ELAPSED_MS) return null
    return Math.max(0, Math.ceil(((totalBytes - receivedBytes) * elapsedMs) / receivedBytes / 1000))
}

/** The download folder cannot take the file (full, or not writable): every other file would fail the same way. */
export class DownloadFolderError extends Error {}

/** Why a file could not be written, in words; the system's own message for anything unexpected. */
function saveError(error: unknown): Error {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOSPC' || code === 'EDQUOT')
        return new DownloadFolderError('There is not enough space in the download folder', { cause: error })
    if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS')
        return new DownloadFolderError('Studio can’t write to the download folder', { cause: error })
    return error instanceof Error ? error : new Error(String(error))
}

/** Hands a download's bytes to the file being written, in order; resolves once they are written. */
type WriteChunk = (chunk: Uint8Array) => Promise<void>

/** Where one file sits in the download it is part of. */
interface DownloadPosition {
    index: number
    count: number
    /** Bytes of the files before this one, and of the whole download (0 when a size is unknown). */
    bytesBefore: number
    batchBytes: number
    startedAtMs: number
}

/** The card the pill describes: the first slot with a readable card, else the first slot reported. */
function shownCard(cards: CardStatus[]): CardStatus | undefined {
    return cards.find(card => card.state === 'ready') ?? cards[0]
}

/** The camera service's card status, card browser, previews and downloads. Installed on CameraService in camera-service.ts. */
export interface MediaOperations {
    /** Reads card space through Slate. Call only from inside the queue (it does not enqueue). */
    readCardStatus(camera: Camera): Promise<void>
    /** Keeps the renderer's card list current without the user asking: debounced, never while recording. */
    scheduleFilesRefresh(delayMs?: number): void
    refreshFilesNow(): Promise<void>
    /** On demand (voice): read the card now and push the result like an automatic refresh. */
    listFiles(): Promise<FileEntry[]>
    /** Slate lists the card newest first; on Sony from the camera's own index, so live view keeps running. */
    readCardList(): Promise<FileEntry[]>
    /** The camera's small JPEG of a card file, or null when it has none. Refused while a download or preview reads the card. */
    thumbnail(entry: DownloadRequest): Promise<Uint8Array | null>
    cancelPreview(): void
    previewFile(entry: DownloadRequest): Promise<FilePreview>
    /**
     * Downloads card files one after another with live view paused (a Sony body serves card bytes only in
     * content-transfer mode). A file that fails is reported and the rest carry on; Cancel, a lost camera or a
     * card that keeps refusing stops it. Whatever happens, the window's progress ends.
     */
    downloadFiles(entries: DownloadRequest[]): Promise<DownloadSummary>
    downloadFilesInner(entries: DownloadRequest[], signal: AbortSignal): Promise<DownloadSummary>
    /**
     * Reads one file from the card straight into the download folder, part by part as it arrives, so a clip of
     * any size is never held in memory. Nothing is left under the file's name unless the whole file arrived.
     */
    downloadOne(entry: DownloadRequest, position: DownloadPosition, signal: AbortSignal): Promise<string>
    /** Stops the download under way between two parts of the file being read. */
    cancelDownload(): void
    /** One file; rejects with the reason when it was not saved. */
    downloadFile(entry: DownloadRequest): Promise<string>
    /** Every file on the card as it is now; resolves to the paths saved. */
    downloadAll(): Promise<string[]>
    /** A camera tool's download: read on the queue and written as it arrives, answered as Slate's runtime answers. */
    toolDownload(id: string): Promise<OperationReply>
    /** Tells the window no download is running. */
    finishDownloadProgress(): void
    /**
     * Writes into the download folder and resolves to the path, numbered (`name (2).jpg`) rather than replacing a
     * file. The bytes go to a hidden partial file first, so a write that fails leaves nothing under the name.
     */
    saveToDownloadDir(filename: string, data: Uint8Array): Promise<string>
    /**
     * The same save for bytes that arrive in parts: `receive` is given the function that writes the next part
     * and resolves when the file is complete. If it rejects (a cancel, a camera error) or a part cannot be
     * written, the partial file is removed and nothing is left under the name.
     */
    streamToDownloadDir(
        filename: string,
        receive: (write: WriteChunk) => Promise<void>
    ): Promise<{ savedPath: string; bytes: number }>
    /** A card file's name by its media id; lists the card when the id is new. Call only from inside the queue. */
    mediaName(id: string | undefined): Promise<string | undefined>
}

export const mediaOperations: MediaOperations & ThisType<CameraService> = {
    async readCardStatus(camera: Camera): Promise<void> {
        try {
            const card = shownCard(await camera.getCardStatus())
            this.card = card
                ? {
                      freeBytes: card.freeBytes ?? null,
                      remainingPhotos: card.photosRemaining ?? null,
                      remainingVideoSeconds: card.recordingSecondsRemaining ?? null,
                  }
                : null
            this.broadcastState()
        } catch (error) {
            if (requiresReconnect(error)) throw error
            // Card space is best-effort; the last reading stays until a read succeeds.
        }
    },

    /** Keeps the renderer's card list current without the user asking: debounced, never while recording. */
    scheduleFilesRefresh(delayMs = FILES_REFRESH_DELAY_MS): void {
        if (this.filesRefreshTimer) clearTimeout(this.filesRefreshTimer)
        this.filesRefreshTimer = setTimeout(() => {
            this.filesRefreshTimer = null
            void this.refreshFilesNow()
        }, delayMs)
    },

    async refreshFilesNow(): Promise<void> {
        if (!this.connected || this.recording || this.storageSessionActive || this.filesRefreshRunning) {
            if (this.connected && !this.recording) this.scheduleFilesRefresh()
            return
        }
        this.filesRefreshRunning = true
        this.broadcast(IPC_EVENTS.Files, { files: null, updating: true } satisfies FilesUpdate)
        try {
            const files = await this.readCardList()
            this.broadcast(IPC_EVENTS.Files, { files, updating: false } satisfies FilesUpdate)
        } catch (error) {
            // A camera that is gone shows as disconnected; only a connected one has a card read to explain.
            this.broadcast(IPC_EVENTS.Files, {
                files: null,
                updating: false,
                ...(this.connected && { error: errorMessage(error) }),
            } satisfies FilesUpdate)
            this.log('system', `Couldn't read the card: ${errorMessage(error)}`, 'error')
        } finally {
            this.filesRefreshRunning = false
        }
    },

    /** On demand (voice): read the card now and push the result like an automatic refresh. */
    async listFiles(): Promise<FileEntry[]> {
        if (this.storageSessionActive) throw new Error(CARD_BUSY)
        this.broadcast(IPC_EVENTS.Files, { files: null, updating: true } satisfies FilesUpdate)
        try {
            const files = await this.readCardList()
            this.broadcast(IPC_EVENTS.Files, { files, updating: false } satisfies FilesUpdate)
            return files
        } catch (error) {
            this.broadcast(IPC_EVENTS.Files, {
                files: null,
                updating: false,
                ...(this.connected && { error: errorMessage(error) }),
            } satisfies FilesUpdate)
            throw error
        }
    },

    async readCardList(): Promise<FileEntry[]> {
        const camera = this.requireCamera()
        return this.enqueue(async () => {
            const items = await camera.listMedia()
            this.mediaNames = new Map(items.map(item => [item.id, item.name]))
            await this.readCardStatus(camera)
            return items.map(fileEntry)
        })
    },

    async thumbnail(entry: DownloadRequest): Promise<Uint8Array | null> {
        if (!entry.previews.includes('thumbnail')) return null
        // No camera is a failure, not "this file has none": the window asks again once one is connected.
        const camera = this.requireCamera()
        const cached = this.thumbnailCache.get(entry.id)
        if (cached) return cached
        const reading = this.thumbnailReads.get(entry.id)
        if (reading) return reading
        const read = this.enqueue(async () => {
            // Asked again once the card is free: a preview read takes a Sony body out of content-transfer mode
            // under the download, and the check is here because the transfer may have started while this waited.
            if (this.storageSessionActive) throw new Error(CARD_BUSY)
            return camera.getMediaPreview(entry.id, 'thumbnail')
        })
            .then(
                jpeg => {
                    this.thumbnailCache.set(entry.id, jpeg)
                    for (const oldest of this.thumbnailCache.keys()) {
                        if (this.thumbnailCache.size <= THUMBNAIL_CACHE_MAX_ENTRIES) break
                        this.thumbnailCache.delete(oldest)
                    }
                    return jpeg
                },
                error => {
                    // The camera has no thumbnail of this file after all: the window shows its placeholder.
                    if (error instanceof CameraUnsupportedError) return null
                    throw error
                }
            )
            .finally(() => this.thumbnailReads.delete(entry.id))
        this.thumbnailReads.set(entry.id, read)
        return read
    },

    cancelPreview(): void {
        this.previewAbort?.abort()
        this.previewAbort = null
    },

    async previewFile(entry: DownloadRequest): Promise<FilePreview> {
        const camera = this.requireCameraForControl()
        // A camera that serves a large JPEG of a photo needs no card read and no RAW download.
        if (entry.kind !== 'clip' && entry.previews.includes('preview')) {
            const jpeg = await this.enqueue(() => camera.getMediaPreview(entry.id, 'preview'))
            return { kind: 'image', mimeType: 'image/jpeg', data: jpeg }
        }
        const cached = this.previewCache.get(entry.id)
        if (cached) return cached
        // Showing a file means holding all of it in memory: a long clip is downloaded to disk instead.
        if (entry.sizeBytes > CARD_PREVIEW_MAX_BYTES) return { kind: 'tooLarge', mimeType: '', data: new Uint8Array() }
        const data = await this.withLiveViewPaused(async () => {
            const due = progressThrottle(DOWNLOAD_PROGRESS_INTERVAL_MS)
            this.previewAbort?.abort()
            const abort = new AbortController()
            this.previewAbort = abort
            abort.signal.throwIfAborted()
            return this.enqueue(() =>
                camera.downloadMedia(entry.id, {
                    onProgress: receivedBytes => {
                        if (!due()) return
                        this.broadcast(IPC_EVENTS.PreviewProgress, {
                            receivedBytes,
                            fileBytes: entry.sizeBytes,
                        } satisfies PreviewProgress)
                    },
                    signal: abort.signal,
                })
            )
        })
        const preview = buildPreview(entry.filename, data)
        if (data.byteLength <= PREVIEW_CACHE_MAX_BYTES) this.previewCache.set(entry.id, preview)
        return preview
    },

    async downloadFiles(entries: DownloadRequest[]): Promise<DownloadSummary> {
        if (this.downloadAbort) throw new Error('A download is already running')
        // A preview still being read owns the card; two transfers at once would end each other's card session.
        this.requireCameraForControl()
        const abort = new AbortController()
        this.downloadAbort = abort
        try {
            return await this.withLiveViewPaused(() => this.downloadFilesInner(entries, abort.signal))
        } finally {
            this.downloadAbort = null
            this.finishDownloadProgress()
        }
    },

    async downloadFilesInner(entries: DownloadRequest[], signal: AbortSignal): Promise<DownloadSummary> {
        const summary: DownloadSummary = {
            requested: entries.length,
            saved: [],
            failed: [],
            notAttempted: [],
            cancelled: false,
        }
        // One unknown size makes the total unknown: the window then counts files, and shows no time remaining.
        const batchBytes = entries.every(entry => entry.sizeBytes > 0)
            ? entries.reduce((sum, entry) => sum + entry.sizeBytes, 0)
            : 0
        const startedAtMs = Date.now()
        let bytesBefore = 0
        let consecutiveFailures = 0
        let stopped = false
        for (const [index, entry] of entries.entries()) {
            if (stopped || signal.aborted) {
                summary.notAttempted.push(entry.id)
                continue
            }
            try {
                const position = { index, count: entries.length, bytesBefore, batchBytes, startedAtMs }
                const savedPath = await this.downloadOne(entry, position, signal)
                summary.saved.push({ id: entry.id, filename: entry.filename, savedPath })
                consecutiveFailures = 0
            } catch (error) {
                if (signal.aborted) {
                    summary.notAttempted.push(entry.id)
                    continue
                }
                summary.failed.push({ id: entry.id, filename: entry.filename, error: errorMessage(error) })
                this.log('system', `Couldn't download ${entry.filename}: ${errorMessage(error)}`, 'error')
                consecutiveFailures++
                // A camera that is gone, or a card that refuses file after file, fails the rest the same way.
                stopped =
                    !this.connected ||
                    requiresReconnect(error) ||
                    error instanceof DownloadFolderError ||
                    consecutiveFailures >= DOWNLOAD_MAX_CONSECUTIVE_FAILURES
            }
            bytesBefore += entry.sizeBytes
        }
        summary.cancelled = signal.aborted
        if (summary.cancelled)
            this.log('system', `Download cancelled after ${summary.saved.length} of ${entries.length}`)
        return summary
    },

    async downloadOne(entry: DownloadRequest, position: DownloadPosition, signal: AbortSignal): Promise<string> {
        const camera = this.requireCamera()
        const report = (receivedBytes: number): void => {
            const batchReceivedBytes = position.bytesBefore + receivedBytes
            this.broadcast(IPC_EVENTS.FilesProgress, {
                completed: position.index,
                total: position.count,
                currentFilename: entry.filename,
                receivedBytes,
                fileBytes: entry.sizeBytes,
                batchReceivedBytes,
                batchBytes: position.batchBytes,
                secondsRemaining: secondsRemaining(
                    batchReceivedBytes,
                    position.batchBytes,
                    Date.now() - position.startedAtMs
                ),
            } satisfies DownloadProgress)
        }
        report(0)
        const due = progressThrottle(DOWNLOAD_PROGRESS_INTERVAL_MS)
        const { savedPath } = await this.streamToDownloadDir(entry.filename, async write => {
            await this.enqueue(() =>
                camera.downloadMedia(entry.id, {
                    // Slate waits for each part to be written before it asks the camera for the next.
                    onChunk: write,
                    // Reported once the part is on disk, so the bar never runs ahead of the file.
                    onProgress: receivedBytes => {
                        if (due()) report(receivedBytes)
                    },
                    signal,
                })
            )
            // Cancel can land as the last part arrives: the file is dropped all the same.
            signal.throwIfAborted()
        })
        this.log('system', `Downloaded ${entry.filename} → ${savedPath}`)
        return savedPath
    },

    async toolDownload(id: string): Promise<OperationReply> {
        const camera = this.requireCamera()
        return this.enqueue(async () => {
            // Its name on the card is the one to save it under.
            const filename = (await this.mediaName(id)) ?? `${id}-download`
            const { savedPath, bytes } = await this.streamToDownloadDir(filename, async write => {
                await camera.downloadMedia(id, { onChunk: write })
            })
            this.log('system', `Downloaded ${filename} → ${savedPath}`)
            const extension = filename.split('.').pop()?.toLowerCase() ?? ''
            const mimeType = VIDEO_MIME_TYPES[extension] ?? IMAGE_MIME_TYPES[extension] ?? 'application/octet-stream'
            return {
                result: { file: filename, bytes },
                files: [{ role: 'download', name: filename, mimeType, bytes, path: savedPath }],
            }
        })
    },

    cancelDownload(): void {
        this.downloadAbort?.abort()
    },

    /** Slate finds the file again by its id, even after the camera renumbered its objects. */
    async downloadFile(entry: DownloadRequest): Promise<string> {
        const summary = await this.downloadFiles([entry])
        const saved = summary.saved[0]
        if (!saved) throw new Error(summary.failed[0]?.error ?? 'The download was cancelled')
        return saved.savedPath
    },

    async downloadAll(): Promise<string[]> {
        const summary = await this.downloadFiles(await this.readCardList())
        return summary.saved.map(saved => saved.savedPath)
    },

    finishDownloadProgress(): void {
        this.broadcast(IPC_EVENTS.FilesProgress, {
            completed: 1,
            total: 1,
            currentFilename: '',
            receivedBytes: 0,
            fileBytes: 0,
        } satisfies DownloadProgress)
    },

    async mediaName(id: string | undefined): Promise<string | undefined> {
        if (id === undefined) return undefined
        if (!this.mediaNames.has(id))
            this.mediaNames = new Map((await this.requireCamera().listMedia()).map(item => [item.id, item.name]))
        return this.mediaNames.get(id)
    },

    async saveToDownloadDir(filename: string, data: Uint8Array): Promise<string> {
        return (await this.streamToDownloadDir(filename, write => write(data))).savedPath
    },

    async streamToDownloadDir(
        filename: string,
        receive: (write: WriteChunk) => Promise<void>
    ): Promise<{ savedPath: string; bytes: number }> {
        // A name from the camera is only ever a file in the download folder, never a path out of it.
        const safeName = ['', '.', '..'].includes(basename(filename)) ? 'download' : basename(filename)
        const { name, ext } = parse(safeName)
        // The folder can change while Studio runs: read once, so the file is claimed where it was written.
        const directory = this.downloadDir
        const partialPath = join(directory, `.${safeName}.${randomUUID().slice(0, 8)}.part`)
        partialFilesInUse.add(partialPath)
        let partial: FileHandle | null = null
        let reservedPath: string | null = null
        let bytes = 0
        // What the disk said, kept apart from what the camera said: Slate wraps a failed write in its own error.
        let writeFailure: unknown = null
        try {
            await mkdir(directory, { recursive: true })
            await removeAbandonedPartialFiles(directory)
            const file = (partial = await open(partialPath, 'wx'))
            await receive(async chunk => {
                try {
                    await file.writeFile(chunk)
                } catch (error) {
                    writeFailure ??= error
                    throw error
                }
                bytes += chunk.byteLength
            })
            await file.close()
            partial = null
            // Cameras reuse names after a counter reset or a new card: a file already here is kept, and this one
            // numbered. Creating the name empty claims it, so two saves at once never share one.
            for (let copy = 1; reservedPath === null; copy++) {
                const candidate = join(directory, copy === 1 ? safeName : `${name} (${copy})${ext}`)
                try {
                    await (await open(candidate, 'wx')).close()
                    reservedPath = candidate
                } catch (error) {
                    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
                }
            }
            await rename(partialPath, reservedPath)
            return { savedPath: reservedPath, bytes }
        } catch (error) {
            await partial?.close().catch(() => {})
            await rm(partialPath, { force: true }).catch(() => {})
            if (reservedPath) await rm(reservedPath, { force: true }).catch(() => {})
            throw saveError(writeFailure ?? error)
        } finally {
            partialFilesInUse.delete(partialPath)
        }
    },
}
