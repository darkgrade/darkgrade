import { CameraUnsupportedError, PTPDisconnectedError } from '@darkgrade/slate'
import { CameraService } from '@main/camera-service'
import { CARD_PREVIEW_MAX_BYTES, removeAbandonedPartialFiles, secondsRemaining } from '@main/camera-service/media'
import { IPC_EVENTS, type DownloadProgress, type DownloadRequest, type FilesUpdate } from '@shared/ipc'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

/** Studio's own folder (its preferences) for this file's services, apart from every other test's. */
const home = await vi.hoisted(async () => {
    const { mkdtempSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    return mkdtempSync(`${tmpdir()}/studio-media-`)
})
/** A download folder that runs out of space: set to the bytes it still takes, null for a disk with room. */
const disk = vi.hoisted(() => ({ roomBytes: null as number | null }))
vi.mock('node:fs/promises', async importOriginal => {
    const real = await importOriginal<typeof import('node:fs/promises')>()
    const open: typeof real.open = async (...args) => {
        const handle = await real.open(...args)
        const writeFile = handle.writeFile.bind(handle)
        handle.writeFile = async (data, options) => {
            if (disk.roomBytes !== null && (disk.roomBytes -= (data as Uint8Array).byteLength) < 0)
                throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' })
            return writeFile(data, options)
        }
        return handle
    }
    return { ...real, default: { ...real, open }, open }
})
vi.mock('electron', () => ({ app: { getPath: () => home, getPathForFile: () => home } }))
vi.mock('@main/usb-experiments', () => ({ stopSwiftLiveView: () => {}, onUsbTransportChanged: () => {} }))
vi.mock('usb', async () => {
    const { EventEmitter } = await import('node:events')
    return { usb: new EventEmitter() }
})

type Signal = {
    signal?: AbortSignal
    onProgress?: (received: number, total: number) => void
    onChunk?: (chunk: Uint8Array, offsetBytes: number) => void | Promise<void>
}

/**
 * Hands a file over as Slate's downloadMedia does: whole when nothing streams it; otherwise part by part to
 * onChunk, each awaited before the next, the signal read before each, a failed handler ending the read with
 * its error as the cause, and nothing returned.
 */
async function deliver(data: Uint8Array, options: Signal = {}, partBytes = data.byteLength): Promise<Uint8Array> {
    if (!options.onChunk) return data
    for (let offset = 0; offset < data.byteLength; offset += partBytes) {
        options.signal?.throwIfAborted()
        const part = data.subarray(offset, offset + partBytes)
        try {
            await options.onChunk(part, offset)
        } catch (cause) {
            throw new Error(`The download stopped because its chunk handler failed: ${(cause as Error).message}`, { cause })
        }
        options.onProgress?.(offset + part.byteLength, data.byteLength)
    }
    return new Uint8Array()
}

/** The hidden partial files in a folder. */
function partials(directory: string): string[] {
    return existsSync(directory) ? readdirSync(directory).filter(name => name.endsWith('.part')) : []
}

function entry(name: string, extra: Partial<DownloadRequest> = {}): DownloadRequest {
    return { id: `id-${name}`, filename: name, sizeBytes: 3, captureDate: '', kind: 'photo', previews: [], ...extra }
}

/** A connected camera whose card holds `names`; each file's bytes are its name's length, three times. */
function fixture(names = ['DSC0001.JPG', 'DSC0002.JPG', 'DSC0003.JPG']) {
    const bytes = (id: string): Uint8Array => new Uint8Array(3).fill(id.length)
    const camera = {
        takePhoto: vi.fn(async () => ({
            mediaId: 'id-DSC0001.JPG',
            name: 'DSC0001.JPG',
            sizeBytes: 3,
            data: new Uint8Array([9, 9, 9]),
        })),
        downloadMedia: vi.fn(async (id: string, options: Signal = {}) => deliver(bytes(id), options)),
        listMedia: vi.fn(async () =>
            names.map(name => ({ id: `id-${name}`, name, kind: 'photo', slot: 1, sizeBytes: 3, previews: [] }))
        ),
        getCardStatus: vi.fn(async () => []),
        getMediaPreview: vi.fn(async () => new Uint8Array([0xff, 0xd8, 0xff, 0xd9])),
    }
    const service = new CameraService()
    const events: [string, unknown][] = []
    service.setBroadcast((channel, payload) => events.push([channel, payload]))
    const downloadDir = join(home, `downloads-${Math.random()}`)
    Object.assign(service, { camera, connected: true, downloadDir })
    const sent = <Payload>(channel: string): Payload[] =>
        events.filter(([name]) => name === channel).map(([, payload]) => payload as Payload)
    /** What the window is left showing: its last progress event says whether a download still runs. */
    const downloadShown = (): boolean => {
        const last = sent<DownloadProgress>(IPC_EVENTS.FilesProgress).at(-1)
        return last !== undefined && last.completed < last.total
    }
    const saved = (): string[] => (existsSync(downloadDir) ? readdirSync(downloadDir).sort() : [])
    return { service, camera, downloadDir, sent, downloadShown, saved }
}

describe('saving to the download folder', () => {
    it('never replaces a file: every way a file reaches this Mac numbers a name already there', async () => {
        const { service, downloadDir, saved } = fixture()
        mkdirSync(downloadDir, { recursive: true })
        writeFileSync(join(downloadDir, 'DSC0001.JPG'), 'an earlier download')

        await service.capture() // the window's Take photo
        await service.operation('takePhoto', { destination: 'computer' }) // a camera tool, and voice
        await service.operation('downloadMedia', { id: 'id-DSC0001.JPG' }) // a tool's download
        await service.downloadFile(entry('DSC0001.JPG')) // one file from the window
        await service.downloadFiles([entry('DSC0001.JPG')]) // the selected files
        await service.downloadAll() // the whole card

        expect(saved()).toEqual([
            'DSC0001 (2).JPG',
            'DSC0001 (3).JPG',
            'DSC0001 (4).JPG',
            'DSC0001 (5).JPG',
            'DSC0001 (6).JPG',
            'DSC0001 (7).JPG',
            'DSC0001.JPG',
            'DSC0002.JPG',
            'DSC0003.JPG',
        ])
        expect(readFileSync(join(downloadDir, 'DSC0001.JPG'), 'utf8')).toBe('an earlier download')
        expect([...readFileSync(join(downloadDir, 'DSC0001 (2).JPG'))]).toEqual([9, 9, 9])
    })

    it('gives two files of one name saved at the same moment a name each', async () => {
        const { service, saved } = fixture()
        const paths = await Promise.all(
            [1, 2, 3, 4].map(value => service.saveToDownloadDir('C0001.MP4', new Uint8Array([value])))
        )
        expect(new Set(paths).size).toBe(4)
        expect(saved()).toEqual(['C0001 (2).MP4', 'C0001 (3).MP4', 'C0001 (4).MP4', 'C0001.MP4'])
        // Each file holds one save's bytes whole, never a mix.
        expect(paths.map(path => readFileSync(path)[0]).sort()).toEqual([1, 2, 3, 4])
    })

    it('keeps a name from the camera inside the download folder', async () => {
        const { service, downloadDir } = fixture()
        expect(await service.saveToDownloadDir('../../escaped.jpg', new Uint8Array([1]))).toBe(
            join(downloadDir, 'escaped.jpg')
        )
    })

    it('leaves nothing behind when the file cannot be written, and says why', async () => {
        const { service, downloadDir, saved } = fixture()
        mkdirSync(downloadDir, { recursive: true })
        chmodSync(downloadDir, 0o555)
        try {
            const summary = await service.downloadFiles([entry('DSC0001.JPG')])
            expect(summary.failed).toEqual([
                { id: 'id-DSC0001.JPG', filename: 'DSC0001.JPG', error: 'Studio can’t write to the download folder' },
            ])
        } finally {
            chmodSync(downloadDir, 0o755)
        }
        expect(saved()).toEqual([])
    })
})

describe('reading the card', () => {
    it('ends “Reading the card…” with the reason when a read fails, and a retry shows the files', async () => {
        const { service, camera, sent } = fixture()
        camera.listMedia.mockRejectedValueOnce(new Error('The camera refused to list the files on its card (0x2019)'))

        await service.refreshFilesNow()
        expect(sent<FilesUpdate>(IPC_EVENTS.Files)).toEqual([
            { files: null, updating: true },
            { files: null, updating: false, error: 'The camera refused to list the files on its card (0x2019)' },
        ])
        expect(service.filesRefreshRunning).toBe(false)

        // Retry in the Card section.
        const files = await service.listFiles()
        expect(files.map(file => file.filename)).toEqual(['DSC0001.JPG', 'DSC0002.JPG', 'DSC0003.JPG'])
        expect(sent<FilesUpdate>(IPC_EVENTS.Files).slice(2)).toEqual([
            { files: null, updating: true },
            { files, updating: false },
        ])
    })

    it('a retry that fails says so too, and one cut off by an unplug reports no error for a camera that is gone', async () => {
        const { service, camera, sent } = fixture()
        camera.listMedia.mockRejectedValueOnce(new Error('No card'))
        await expect(service.listFiles()).rejects.toThrow('No card')
        expect(sent<FilesUpdate>(IPC_EVENTS.Files).at(-1)).toEqual({ files: null, updating: false, error: 'No card' })

        camera.listMedia.mockImplementationOnce(async () => {
            service.connected = false
            throw new Error('The camera was unplugged')
        })
        await service.refreshFilesNow()
        expect(sent<FilesUpdate>(IPC_EVENTS.Files).at(-1)).toEqual({ files: null, updating: false })
    })
})

describe('downloading from the card', () => {
    it('reports the file that failed and why, carries on with the rest, and takes its progress down', async () => {
        const { service, camera, sent, downloadShown, saved } = fixture()
        camera.downloadMedia.mockImplementation(async (id: string, options: Signal = {}) => {
            if (id === 'id-DSC0002.JPG') throw new Error('DSC0002.JPG is no longer on the card')
            return deliver(new Uint8Array([1, 2, 3]), options)
        })

        const summary = await service.downloadFiles(
            ['DSC0001.JPG', 'DSC0002.JPG', 'DSC0003.JPG'].map(name => entry(name))
        )

        expect(summary).toMatchObject({
            requested: 3,
            saved: [{ filename: 'DSC0001.JPG' }, { filename: 'DSC0003.JPG' }],
            failed: [{ filename: 'DSC0002.JPG', error: 'DSC0002.JPG is no longer on the card' }],
            notAttempted: [],
            cancelled: false,
        })
        expect(saved()).toEqual(['DSC0001.JPG', 'DSC0003.JPG'])
        expect(sent<DownloadProgress>(IPC_EVENTS.FilesProgress)[0]).toMatchObject({
            completed: 0,
            total: 3,
            currentFilename: 'DSC0001.JPG',
            batchBytes: 9,
        })
        expect(downloadShown()).toBe(false)
        // The camera is free again: controls are allowed, and another download can start.
        expect(service.storageSessionActive).toBe(false)
        expect((await service.downloadFiles([entry('DSC0002.JPG')])).failed).toHaveLength(1)
        expect(downloadShown()).toBe(false)
    })

    it('a single file that fails rejects with the camera’s reason and still ends its progress', async () => {
        const { service, camera, downloadShown, saved } = fixture()
        camera.downloadMedia.mockRejectedValueOnce(new Error('The camera is busy'))
        await expect(service.downloadFile(entry('DSC0001.JPG'))).rejects.toThrow('The camera is busy')
        expect(downloadShown()).toBe(false)
        expect(saved()).toEqual([])
    })

    it('stops asking once the camera is unplugged, and names the files it never reached', async () => {
        const { service, camera, downloadShown, saved } = fixture()
        // A reconnect is the connection's own work; here only the download's ending is under test.
        service.recoveryInProgress = true
        camera.downloadMedia.mockImplementation(async (id: string, options: Signal = {}) => {
            if (id !== 'id-DSC0001.JPG') throw new Error('Lost', { cause: new PTPDisconnectedError('USB device gone') })
            return deliver(new Uint8Array([1, 2, 3]), options)
        })

        const summary = await service.downloadFiles(
            ['DSC0001.JPG', 'DSC0002.JPG', 'DSC0003.JPG'].map(name => entry(name))
        )

        expect(summary).toMatchObject({
            saved: [{ filename: 'DSC0001.JPG' }],
            failed: [{ filename: 'DSC0002.JPG', error: 'Lost' }],
            notAttempted: ['id-DSC0003.JPG'],
        })
        expect(camera.downloadMedia).toHaveBeenCalledTimes(2)
        expect(saved()).toEqual(['DSC0001.JPG'])
        expect(downloadShown()).toBe(false)
        expect(service.storageSessionActive).toBe(false)
    })

    it('stops after three files in a row are refused (a card pulled out), not once per file on the card', async () => {
        const names = Array.from({ length: 40 }, (_, index) => `DSC${index}.JPG`)
        const { service, camera } = fixture(names)
        camera.downloadMedia.mockRejectedValue(new Error('The camera refused to list its cards (0x2013)'))
        const summary = await service.downloadFiles(names.map(name => entry(name)))
        expect(camera.downloadMedia).toHaveBeenCalledTimes(3)
        expect([summary.failed.length, summary.notAttempted.length]).toEqual([3, 37])
    })

    it('Cancel stops between two parts of a file, keeps what was saved, drops the rest and leaves the camera usable', async () => {
        const { service, camera, downloadDir, downloadShown, saved } = fixture()
        let pressed = false
        let partialAtCancel: string[] = []
        // As Slate reads a file: part by part, looking at the signal before each.
        camera.downloadMedia.mockImplementation(async (id: string, options: Signal = {}) =>
            deliver(
                new Uint8Array([1, 2, 3]),
                {
                    ...options,
                    onProgress: (received, total) => {
                        options.onProgress?.(received, total)
                        if (id !== 'id-DSC0002.JPG' || pressed) return
                        pressed = true
                        // The first part is already on disk, in the hidden partial file.
                        partialAtCancel = partials(downloadDir)
                        service.cancelDownload()
                    },
                },
                1
            )
        )

        const summary = await service.downloadFiles(
            ['DSC0001.JPG', 'DSC0002.JPG', 'DSC0003.JPG'].map(name => entry(name))
        )

        expect(summary).toMatchObject({
            saved: [{ filename: 'DSC0001.JPG' }],
            failed: [],
            notAttempted: ['id-DSC0002.JPG', 'id-DSC0003.JPG'],
            cancelled: true,
        })
        // Nothing of the cancelled file, under its name or any other: its partial file went with the cancel.
        expect(partialAtCancel).toEqual([expect.stringMatching(/^\.DSC0002\.JPG\.[0-9a-f]{8}\.part$/)])
        expect(saved()).toEqual(['DSC0001.JPG'])
        expect(camera.downloadMedia).toHaveBeenCalledTimes(2)
        expect(downloadShown()).toBe(false)
        expect(service.storageSessionActive).toBe(false)
        // A cancel is spent with its download: the next one runs to the end.
        const next = await service.downloadFiles([entry('DSC0002.JPG')])
        expect(next).toMatchObject({ saved: [{ filename: 'DSC0002.JPG' }], cancelled: false })
    })

    it('drops a file whose last part arrived as Cancel was pressed', async () => {
        const { service, camera, saved } = fixture()
        camera.downloadMedia.mockImplementation(async (_id: string, options: Signal = {}) => {
            const nothing = await deliver(new Uint8Array([1, 2, 3]), options)
            service.cancelDownload()
            return nothing
        })
        expect(await service.downloadFiles([entry('DSC0001.JPG')])).toMatchObject({ saved: [], cancelled: true })
        expect(saved()).toEqual([])
    })

    it('runs one download at a time, and none while a preview reads the card', async () => {
        const { service, camera } = fixture()
        let release!: () => void
        camera.downloadMedia.mockImplementationOnce(async (_id: string, options: Signal = {}) => {
            await new Promise<void>(resolve => (release = resolve))
            return deliver(new Uint8Array([1, 2, 3]), options)
        })
        const first = service.downloadFiles([entry('DSC0001.JPG')])
        await expect(service.downloadFiles([entry('DSC0002.JPG')])).rejects.toThrow('already running')
        await vi.waitFor(() => expect(release).toBeDefined())
        release()
        expect((await first).saved).toHaveLength(1)

        service.storageSessionActive = true
        await expect(service.downloadFiles([entry('DSC0002.JPG')])).rejects.toThrow('reading its card')
        expect(service.downloadAbort).toBeNull()
    })

    it('writes a clip to disk part by part as it arrives, and never holds or is handed the whole file', async () => {
        const { service, camera, downloadDir, sent, saved } = fixture()
        const clip = Uint8Array.from({ length: 20 }, (_, index) => index)
        const onDisk: number[] = []
        let returned: Uint8Array | undefined
        camera.downloadMedia.mockImplementation(async (_id: string, options: Signal = {}) => {
            expect(options.onChunk).toBeTypeOf('function')
            returned = await deliver(
                clip,
                {
                    ...options,
                    // Called once Studio's write of the part has resolved, before the next part is read.
                    onProgress: (received, total) => {
                        const [partial] = partials(downloadDir)
                        onDisk.push(readFileSync(join(downloadDir, partial)).byteLength)
                        options.onProgress?.(received, total)
                    },
                },
                4
            )
            return returned
        })

        const path = await service.downloadFile(entry('C0001.MP4', { kind: 'clip', sizeBytes: 20 }))

        // Each part was in the file before the camera was asked for the next.
        expect(onDisk).toEqual([4, 8, 12, 16, 20])
        // Slate returned no bytes: the file on disk can only have come from the parts.
        expect(returned?.byteLength).toBe(0)
        expect([...readFileSync(path)]).toEqual([...clip])
        expect(saved()).toEqual(['C0001.MP4'])
        expect(sent<DownloadProgress>(IPC_EVENTS.FilesProgress)[0]).toMatchObject({ receivedBytes: 0, fileBytes: 20 })
    })

    it('a camera tool’s download is written the same way and answered as Slate’s runtime answers', async () => {
        const { service, camera, downloadDir } = fixture()
        const reply = await service.operation('downloadMedia', { id: 'id-DSC0002.JPG' })
        expect(camera.downloadMedia).toHaveBeenCalledWith('id-DSC0002.JPG', { onChunk: expect.any(Function) })
        expect(reply).toEqual({
            result: { file: 'DSC0002.JPG', bytes: 3 },
            files: [
                {
                    role: 'download',
                    name: 'DSC0002.JPG',
                    mimeType: 'image/jpeg',
                    bytes: 3,
                    path: join(downloadDir, 'DSC0002.JPG'),
                },
            ],
        })
        expect(readFileSync(join(downloadDir, 'DSC0002.JPG')).byteLength).toBe(3)
    })

    it('stops when the download folder fills up: says so, leaves nothing behind and asks for no more files', async () => {
        const { service, camera, saved, downloadShown } = fixture()
        const parts: number[] = []
        camera.downloadMedia.mockImplementation(async (_id: string, options: Signal = {}) =>
            deliver(
                new Uint8Array(12),
                { ...options, onChunk: (chunk, offset) => (parts.push(offset), options.onChunk?.(chunk, offset)) },
                4
            )
        )
        disk.roomBytes = 6
        try {
            const summary = await service.downloadFiles(
                ['C0001.MP4', 'C0002.MP4', 'C0003.MP4'].map(name => entry(name, { kind: 'clip', sizeBytes: 12 }))
            )
            expect(summary).toMatchObject({
                saved: [],
                failed: [
                    { id: 'id-C0001.MP4', filename: 'C0001.MP4', error: 'There is not enough space in the download folder' },
                ],
                notAttempted: ['id-C0002.MP4', 'id-C0003.MP4'],
                cancelled: false,
            })
        } finally {
            disk.roomBytes = null
        }
        // The read ended at the part that could not be written, and a full disk fails every file the same way.
        expect(parts).toEqual([0, 4])
        expect(camera.downloadMedia).toHaveBeenCalledTimes(1)
        expect(saved()).toEqual([])
        expect(downloadShown()).toBe(false)
        expect(service.storageSessionActive).toBe(false)
        // With room again the same file downloads.
        expect((await service.downloadFiles([entry('C0001.MP4', { kind: 'clip', sizeBytes: 12 })])).saved).toHaveLength(1)
    })

    it('reports real bytes as they arrive, with the time left once there is a speed to go by', () => {
        expect(secondsRemaining(10, 100, 500)).toBeNull()
        expect(secondsRemaining(0, 100, 5000)).toBeNull()
        expect(secondsRemaining(50, 0, 5000)).toBeNull()
        expect(secondsRemaining(25_000_000, 100_000_000, 5000)).toBe(15)
        expect(secondsRemaining(100, 100, 5000)).toBe(0)
    })
})

describe('partial files left by a crash', () => {
    const abandoned = '.C0001.MP4.0a1b2c3d.part'
    /** Names close to Studio's own that are someone else's, and a folder under its exact pattern. */
    const others = [
        '.C0009.MP4.0A1B2C3D.part',
        '.C0001.MP4.0a1b2c3.part',
        '.C0001.MP4.0a1b2c3d.partial',
        '.DS_Store',
        '.notes.part',
        'C0001.MP4',
        'C0001.MP4.0a1b2c3d.part',
        'movie.mp4.part',
    ]
    const folder = '.folder.0a1b2c3d.part'

    function litter(downloadDir: string): void {
        mkdirSync(join(downloadDir, folder), { recursive: true })
        for (const name of [abandoned, ...others]) writeFileSync(join(downloadDir, name), 'x')
    }

    it('removes only files named as Studio names its own partial files', async () => {
        const { downloadDir, saved } = fixture()
        litter(downloadDir)
        expect(await removeAbandonedPartialFiles(downloadDir)).toEqual([abandoned])
        expect(saved()).toEqual([...others, folder].sort())
        // A folder that is not there removes nothing and is no error.
        expect(await removeAbandonedPartialFiles(join(downloadDir, 'missing'))).toEqual([])
    })

    it('clears them before a download, and never the partial file of a download under way', async () => {
        const { service, camera, downloadDir, saved } = fixture()
        litter(downloadDir)
        let swept: string[] | undefined
        let duringDownload: string[] = []
        camera.downloadMedia.mockImplementation(async (_id: string, options: Signal = {}) =>
            deliver(
                new Uint8Array(8),
                {
                    ...options,
                    onProgress: async () => {
                        duringDownload = partials(downloadDir)
                        swept ??= await removeAbandonedPartialFiles(downloadDir)
                    },
                },
                4
            )
        )
        await service.downloadFile(entry('C0002.MP4', { kind: 'clip', sizeBytes: 8 }))
        // The abandoned file was gone before the first part arrived; the one being written was left alone.
        expect(duringDownload).not.toContain(abandoned)
        expect(duringDownload).toContainEqual(expect.stringMatching(/^\.C0002\.MP4\.[0-9a-f]{8}\.part$/))
        expect(swept).toEqual([])
        expect(saved()).toEqual([...others, folder, 'C0002.MP4'].sort())
        expect(readFileSync(join(downloadDir, 'C0002.MP4')).byteLength).toBe(8)
    })
})

describe('previewing a card file', () => {
    it('does not read a clip over the limit into memory, and still previews one at the limit', async () => {
        const { service, camera } = fixture()
        const long = entry('C0001.MP4', { kind: 'clip', sizeBytes: CARD_PREVIEW_MAX_BYTES + 1 })
        expect(await service.previewFile(long)).toEqual({ kind: 'tooLarge', mimeType: '', data: new Uint8Array() })
        expect(camera.downloadMedia).not.toHaveBeenCalled()
        expect(service.storageSessionActive).toBe(false)

        const short = entry('C0002.MP4', { kind: 'clip', sizeBytes: CARD_PREVIEW_MAX_BYTES })
        expect(await service.previewFile(short)).toMatchObject({ kind: 'video', mimeType: 'video/mp4' })
        expect(camera.downloadMedia).toHaveBeenCalledTimes(1)
        // A photo the camera serves a large JPEG of needs no download whatever the file's size.
        const raw = entry('DSC0001.ARW', { sizeBytes: CARD_PREVIEW_MAX_BYTES + 1, previews: ['thumbnail', 'preview'] })
        expect(await service.previewFile(raw)).toMatchObject({ kind: 'image', mimeType: 'image/jpeg' })
        expect(camera.downloadMedia).toHaveBeenCalledTimes(1)
    })
})

describe('card thumbnails', () => {
    const withThumbnail = entry('IMG_0001.CR3', { previews: ['thumbnail'] })

    it('reads a thumbnail for any file the camera lists one for, once, and keeps it', async () => {
        const { service, camera } = fixture()
        const [first, second] = await Promise.all([service.thumbnail(withThumbnail), service.thumbnail(withThumbnail)])
        expect([...first!]).toEqual([0xff, 0xd8, 0xff, 0xd9])
        expect(second).toBe(first)
        expect(await service.thumbnail(withThumbnail)).toBe(first)
        expect(camera.getMediaPreview).toHaveBeenCalledTimes(1)
        expect(camera.getMediaPreview).toHaveBeenCalledWith('id-IMG_0001.CR3', 'thumbnail')
    })

    it('answers null for a file with no thumbnail, without asking the camera', async () => {
        const { service, camera } = fixture()
        expect(await service.thumbnail(entry('C0001.XML'))).toBeNull()
        camera.getMediaPreview.mockRejectedValueOnce(new CameraUnsupportedError('getMediaPreview', 'No thumbnail'))
        expect(await service.thumbnail(withThumbnail)).toBeNull()
        expect(camera.getMediaPreview).toHaveBeenCalledTimes(1)
    })

    it('fails, so the window asks again, while a download owns the card or the camera is gone', async () => {
        const { service, camera } = fixture()
        service.storageSessionActive = true
        await expect(service.thumbnail(withThumbnail)).rejects.toThrow('reading its card')
        service.storageSessionActive = false
        service.connected = false
        await expect(service.thumbnail(withThumbnail)).rejects.toThrow('No camera connected')
        expect(camera.getMediaPreview).not.toHaveBeenCalled()
        service.connected = true
        expect(await service.thumbnail(withThumbnail)).not.toBeNull()
    })
})
