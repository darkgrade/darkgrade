import { FilesPanel } from '@renderer/components/FilesPanel'
import { PreviewBody } from '@renderer/components/PreviewDialog'
import { downloadProgress } from '@renderer/lib/activity-store'
import {
    countLabel,
    describeDownload,
    downloadPercent,
    formatRemaining,
    keepListed,
    NO_SELECTION,
    searchFiles,
    selectFile,
    shownSelection,
    toggleShown,
    visibleRows,
} from '@renderer/lib/card-browser'
import { createThumbnailLoader } from '@renderer/lib/thumbnail-loader'
import type { CameraState, FileEntry } from '@shared/ipc'
import { createElement, type ComponentProps, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

// The section is drawn open, and stores answer with their value, so one static render shows what a person sees.
vi.mock('@renderer/components/InspectorSection', () => ({
    InspectorSection: ({ children }: { children: ReactNode }) => createElement('section', null, children),
}))
vi.mock('@renderer/lib/external-store', () => ({
    createStore: <Value>(initial: Value) => {
        let current = initial
        return {
            get: () => current,
            set: (next: Value) => (current = next),
            use: () => current,
            useSelect: () => current,
        }
    },
}))

function file(name: string, extra: Partial<FileEntry> = {}): FileEntry {
    return {
        id: `id-${name}`,
        slot: 1,
        filename: name,
        sizeBytes: 1_000_000,
        kind: /\.(mp4|mov)$/i.test(name) ? 'clip' : 'photo',
        captureDate: '2026-11-24T14:05:09',
        previews: ['thumbnail'],
        ...extra,
    }
}

const card = [
    file('C0007.MP4', { captureDate: '2026-12-01T09:30:00' }),
    file('DSC0006.ARW'),
    file('DSC0006.JPG'),
    file('IMG_0005.CR3'),
    file('DSC_0004.NEF'),
    file('DSC0003.HIF'),
    file('C0002M01.XML', { kind: 'other', previews: [] }),
    file('MVI_0001.MOV'),
]
const names = (files: readonly FileEntry[]): string[] => files.map(entry => entry.filename)
const ids = (files: readonly FileEntry[]): string[] => files.map(entry => entry.id)

describe('searching the card', () => {
    it('finds files by name, kind, format and date, keeping the camera’s newest-first order', () => {
        expect(searchFiles(card, '')).toBe(card)
        expect(names(searchFiles(card, 'dsc0006'))).toEqual(['DSC0006.ARW', 'DSC0006.JPG'])
        expect(names(searchFiles(card, 'clip'))).toEqual(['C0007.MP4', 'MVI_0001.MOV'])
        expect(names(searchFiles(card, 'video'))).toEqual(['C0007.MP4', 'MVI_0001.MOV'])
        expect(names(searchFiles(card, 'photo'))).toEqual([
            'DSC0006.ARW',
            'DSC0006.JPG',
            'IMG_0005.CR3',
            'DSC_0004.NEF',
            'DSC0003.HIF',
        ])
        // RAW is every brand's own format, and JPEG is .JPG.
        expect(names(searchFiles(card, 'RAW'))).toEqual(['DSC0006.ARW', 'IMG_0005.CR3', 'DSC_0004.NEF'])
        expect(names(searchFiles(card, 'jpeg'))).toEqual(['DSC0006.JPG'])
        expect(names(searchFiles(card, 'heif'))).toEqual(['DSC0003.HIF'])
        // A format finds its own files only: "mov" is not every clip.
        expect(names(searchFiles(card, 'mov'))).toEqual(['MVI_0001.MOV'])
        expect(names(searchFiles(card, '2026-12-01'))).toEqual(['C0007.MP4'])
        // A month and a day are one date, in this Mac's own words for it; the 24 in a name is not the 24th.
        const spoken = (month: number, day: number): string =>
            new Date(2026, month - 1, day).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
        const december = file('DSC0024.JPG', { captureDate: '2026-12-01T09:30:00' })
        expect(names(searchFiles([december, ...card], spoken(12, 1)))).toEqual(['DSC0024.JPG', 'C0007.MP4'])
        expect(names(searchFiles([december, ...card], `${spoken(11, 24)} raw`))).toEqual([
            'DSC0006.ARW',
            'IMG_0005.CR3',
            'DSC_0004.NEF',
        ])
        expect(names(searchFiles(card, 'dsc 0003'))).toEqual(['DSC0003.HIF'])
        // Every word must match.
        expect(names(searchFiles(card, 'raw dsc'))).toEqual(['DSC0006.ARW', 'DSC_0004.NEF'])
        expect(searchFiles(card, 'raw clip')).toEqual([])
    })

    it('counts what is shown against what is on the card', () => {
        expect(countLabel(1, 1)).toBe('1 file')
        expect(countLabel(128, 128)).toBe('128 files')
        expect(countLabel(12, 128)).toBe('12 of 128 files')
    })

    it('searches and draws a card of 5,000 files without drawing 5,000 rows', () => {
        const large = Array.from({ length: 5000 }, (_, index) =>
            file(`DSC${String(index).padStart(5, '0')}.${index % 3 ? 'JPG' : 'ARW'}`)
        )
        expect(names(searchFiles(large, 'raw 0499'))).toEqual(['DSC04992.ARW', 'DSC04995.ARW', 'DSC04998.ARW'])
        // Wherever the list is scrolled to, the rows in the page are the ones in view and a few either side.
        for (const scrollTop of [0, 44 * 2500, 44 * 5000]) {
            const rows = visibleRows(scrollTop, 320, 44, large.length)
            expect(rows.end - rows.start).toBeLessThanOrEqual(21)
            expect(rows.start).toBeLessThanOrEqual(Math.min(large.length, Math.floor(scrollTop / 44)))
            expect(rows.end).toBeGreaterThanOrEqual(Math.min(large.length, Math.ceil((scrollTop + 320) / 44)))
        }
        expect(visibleRows(0, 320, 44, 3)).toEqual({ start: 0, end: 3 })
        const markup = renderToStaticMarkup(createElement(FilesPanel, panel({ files: large })))
        expect(markup.match(/<li/g)!.length).toBeLessThan(25)
        expect(markup).toContain('5000 files')
    })
})

describe('selecting files', () => {
    const shown = ids(card)

    it('toggles one file, selects a range with shift, and all of what a search shows', () => {
        let selection = selectFile(NO_SELECTION, shown, shown[1], 'toggle')
        expect([...selection.ids]).toEqual([shown[1]])
        // Shift-click: everything from the last file clicked to this one, in either direction.
        selection = selectFile(selection, shown, shown[4], 'range')
        expect([...selection.ids].sort()).toEqual(shown.slice(1, 5).sort())
        selection = selectFile(selection, shown, shown[0], 'range')
        expect(selection.ids.size).toBe(5)
        // ⌘-click takes one out again and leaves the rest.
        selection = selectFile(selection, shown, shown[2], 'toggle')
        expect(selection.ids.has(shown[2])).toBe(false)
        expect(selection.ids.size).toBe(4)
        // A shift-click with nothing clicked before selects that one file.
        expect([...selectFile(NO_SELECTION, shown, shown[3], 'range').ids]).toEqual([shown[3]])
    })

    it('selects all of the current search, adds to an earlier selection, and deselects only those', () => {
        const raw = ids(searchFiles(card, 'raw'))
        let selection = selectFile(NO_SELECTION, shown, 'id-C0007.MP4', 'toggle')
        expect(shownSelection(selection, raw)).toBe('none')
        selection = toggleShown(selection, raw)
        expect(shownSelection(selection, raw)).toBe('all')
        expect(shownSelection(selection, shown)).toBe('some')
        expect([...selection.ids].sort()).toEqual(['id-C0007.MP4', ...raw].sort())
        selection = toggleShown(selection, raw)
        expect([...selection.ids]).toEqual(['id-C0007.MP4'])
    })

    it('forgets a selected file that left the card', () => {
        const selection = toggleShown(NO_SELECTION, shown)
        expect(keepListed(selection, card)).toBe(selection)
        expect([...keepListed(selection, card.slice(0, 2)).ids]).toEqual(shown.slice(0, 2))
    })
})

describe('a download in words', () => {
    const saved = (name: string) => ({ id: `id-${name}`, filename: name, savedPath: `/Pictures/${name}` })

    it('says how many files were saved, which one failed and why, and what to retry', () => {
        expect(
            describeDownload({ requested: 1, saved: [saved('A.JPG')], failed: [], notAttempted: [], cancelled: false })
        ).toEqual({ outcome: 'saved', title: 'Downloaded', description: 'A.JPG', missing: [] })
        expect(
            describeDownload({
                requested: 14,
                saved: Array.from({ length: 12 }, (_, index) => saved(`${index}.JPG`)),
                failed: [{ id: 'id-B.JPG', filename: 'B.JPG', error: 'B.JPG is no longer on the card' }],
                notAttempted: ['id-C.JPG'],
                cancelled: false,
            })
        ).toEqual({
            outcome: 'failed',
            title: '12 of 14 files downloaded',
            description: 'B.JPG is no longer on the card. 1 more file wasn’t downloaded.',
            missing: ['id-B.JPG', 'id-C.JPG'],
        })
        expect(
            describeDownload({
                requested: 1,
                saved: [],
                failed: [{ id: 'id-B.JPG', filename: 'B.JPG', error: 'The camera is busy' }],
                notAttempted: [],
                cancelled: false,
            })
        ).toMatchObject({ outcome: 'failed', title: 'Couldn’t download B.JPG', description: 'The camera is busy' })
        expect(
            describeDownload({
                requested: 2,
                saved: [saved('A.JPG')],
                failed: [
                    { id: 'id-B.JPG', filename: 'B.JPG', error: 'There is not enough space in the download folder' },
                ],
                notAttempted: [],
                cancelled: false,
            }).description
        ).toBe('B.JPG: There is not enough space in the download folder.')
        expect(
            describeDownload({
                requested: 5,
                saved: [saved('A.JPG'), saved('B.JPG')],
                failed: [],
                notAttempted: ['id-C', 'id-D', 'id-E'],
                cancelled: true,
            })
        ).toMatchObject({ outcome: 'cancelled', title: 'Download cancelled', description: '2 of 5 files were saved.' })
    })

    it('measures progress in bytes when sizes are known, in files when they are not', () => {
        const progress = { completed: 1, total: 4, receivedBytes: 50, fileBytes: 100 }
        expect(downloadPercent(progress)).toBe(37.5)
        expect(downloadPercent({ ...progress, batchReceivedBytes: 900, batchBytes: 1000 })).toBe(90)
        expect(formatRemaining(3)).toBe('a few seconds left')
        expect(formatRemaining(42)).toBe('about 45 seconds left')
        expect(formatRemaining(150)).toBe('about 3 min left')
        expect(formatRemaining(3900)).toBe('about 1 h 5 min left')
    })
})

describe('loading thumbnails', () => {
    /** A camera that answers each thumbnail only when the test lets it. */
    function loader() {
        const reads: { id: string; finish: (jpeg: Uint8Array | null) => void; fail: () => void }[] = []
        const revoked: string[] = []
        const thumbnails = createThumbnailLoader<{ id: string }>({
            read: entry =>
                new Promise((resolve, reject) =>
                    reads.push({ id: entry.id, finish: resolve, fail: () => reject(new Error('busy')) })
                ),
            createUrl: jpeg => `blob:${jpeg[0]}`,
            revokeUrl: url => void revoked.push(url),
            maxKept: 3,
        })
        const settle = (): Promise<void> => new Promise(resolve => setTimeout(resolve))
        return { thumbnails, reads, revoked, settle }
    }

    it('reads two at a time, the row asked for last first, and never a row that scrolled away', async () => {
        const { thumbnails, reads, settle } = loader()
        const shown: Record<string, unknown> = {}
        const withdraw = ['a', 'b', 'c', 'd', 'e'].map(id =>
            thumbnails.request({ id }, thumbnail => (shown[id] = thumbnail))
        )
        expect(reads.map(read => read.id)).toEqual(['a', 'b'])
        withdraw[2]() // c scrolled out of view before its turn
        reads[0].finish(new Uint8Array([1]))
        await settle()
        expect(shown).toEqual({ a: 'blob:1' })
        expect(reads.map(read => read.id)).toEqual(['a', 'b', 'e'])
        reads[1].finish(null) // the camera has no thumbnail of b
        reads[2].finish(new Uint8Array([5]))
        await settle()
        expect(reads.map(read => read.id)).toEqual(['a', 'b', 'e', 'd'])
        expect(shown).toEqual({ a: 'blob:1', b: null, e: 'blob:5' })
        // Kept for the session: asked again, nothing is read.
        expect(thumbnails.peek('a')).toBe('blob:1')
        expect(thumbnails.peek('b')).toBeNull()
        expect(thumbnails.peek('c')).toBeUndefined()
        thumbnails.request({ id: 'a' }, () => {})
        expect(reads).toHaveLength(4)
    })

    it('reads nothing while a download owns the card, and carries on afterwards', async () => {
        const { thumbnails, reads, settle } = loader()
        const shown: Record<string, unknown> = {}
        thumbnails.request({ id: 'a' }, thumbnail => (shown.a = thumbnail))
        thumbnails.setPaused(true)
        thumbnails.request({ id: 'b' }, thumbnail => (shown.b = thumbnail))
        // The read already sent is refused by the busy card: that is not held against the file.
        reads[0].fail()
        await settle()
        expect(reads).toHaveLength(1)
        thumbnails.setPaused(false)
        expect(reads.map(read => read.id)).toEqual(['a', 'a', 'b'])
        reads[1].finish(new Uint8Array([1]))
        reads[2].finish(new Uint8Array([2]))
        await settle()
        expect(shown).toEqual({ a: 'blob:1', b: 'blob:2' })
    })

    it('gives up on a file after two failed reads, until the next connection', async () => {
        const { thumbnails, reads, settle } = loader()
        thumbnails.request({ id: 'a' }, () => {})
        reads[0].fail()
        await settle()
        reads[1].fail()
        await settle()
        thumbnails.request({ id: 'a' }, () => {})
        expect(reads).toHaveLength(2)
        thumbnails.forgetFailures()
        thumbnails.request({ id: 'a' }, () => {})
        expect(reads).toHaveLength(3)
    })

    it('keeps a bounded number, letting go of the one shown longest ago', async () => {
        const { thumbnails, reads, revoked, settle } = loader()
        for (const [index, id] of ['a', 'b', 'c', 'd'].entries()) {
            thumbnails.request({ id }, () => {})
            reads[index].finish(new Uint8Array([index]))
            await settle()
            thumbnails.peek('a') // a stays on screen
        }
        expect(revoked).toEqual(['blob:1'])
        expect(thumbnails.peek('a')).toBe('blob:0')
        expect(thumbnails.peek('b')).toBeUndefined()
    })
})

const connected = {
    connected: true,
    recording: false,
    downloadDir: '/Users/me/Pictures/Darkgrade Studio',
} as CameraState

function panel(props: Partial<ComponentProps<typeof FilesPanel>>): ComponentProps<typeof FilesPanel> {
    return {
        cameraState: connected,
        files: null,
        updating: false,
        error: null,
        previewing: null,
        onPreview: () => {},
        onDownload: () => {},
        onRetryRead: () => {},
        onChooseDir: () => {},
        onRevealDir: () => {},
        ...props,
    }
}

describe('the Card section', () => {
    const render = (props: Partial<ComponentProps<typeof FilesPanel>>): string =>
        renderToStaticMarkup(createElement(FilesPanel, panel(props)))

    it('shows a failed card read with its reason and Retry, never “Reading the card…”', () => {
        expect(render({})).toContain('Reading the card…')
        const failed = render({ error: 'The camera refused to list its cards (0x2019)' })
        expect(failed).not.toContain('Reading the card…')
        expect(failed).toContain('Studio couldn’t read the card.')
        expect(failed).toContain('The camera refused to list its cards (0x2019)')
        expect(failed).toContain('Retry')
        // The retry is reading again.
        expect(render({ updating: true })).toContain('Reading the card…')
        // A list already shown stays, with the failed update said beside it.
        const stale = render({ files: card, error: 'Busy' })
        expect(stale).toContain('DSC0006.ARW')
        expect(stale).toContain('Studio couldn’t update this list.')
        expect(render({ files: [] })).toContain('The card is empty.')
    })

    it('lists every file with a checkbox, its preview and its download, and offers the whole card', () => {
        const markup = render({ files: card })
        expect(markup).toContain('aria-label="Files on the card"')
        expect(markup).toContain('aria-label="Search the card"')
        expect(markup).toContain('8 files')
        expect(markup).toContain('Download all')
        for (const label of ['Select C0007.MP4', 'Preview C0007.MP4', 'Download C0007.MP4', 'Select every file'])
            expect(markup).toContain(`aria-label="${label}"`)
        expect(markup).not.toContain('Cancel')
    })

    it('shows a running download with its bytes, the time left and Cancel, and holds the list', () => {
        downloadProgress.set({
            completed: 2,
            total: 8,
            currentFilename: 'IMG_0005.CR3',
            receivedBytes: 500_000,
            fileBytes: 1_000_000,
            batchReceivedBytes: 2_500_000,
            batchBytes: 8_000_000,
            secondsRemaining: 95,
        })
        try {
            const markup = render({ files: card })
            expect(markup).toContain('3 of 8 — IMG_0005.CR3')
            expect(markup).toContain('2.5 MB of 8.0 MB · about 2 min left')
            expect(markup).toContain('Cancel')
            expect(markup).toMatch(/<button[^>]*disabled=""[^>]*aria-label="Preview C0007.MP4"/)
        } finally {
            downloadProgress.set(null)
        }
    })
})

describe('the preview of a clip too large to read into memory', () => {
    it('says its size and why there is no preview, and offers Download', () => {
        const markup = renderToStaticMarkup(
            createElement(PreviewBody, {
                entry: file('C0007.MP4', { kind: 'clip', sizeBytes: 5_101_088_166 }),
                state: { status: 'ready', preview: { kind: 'tooLarge', mimeType: '', data: new Uint8Array() } },
                url: null,
                onRetry: vi.fn(),
                onDownload: vi.fn(),
            })
        )
        expect(markup).toContain('This file is 5.10 GB, too large to preview from the card.')
        expect(markup).toMatch(/<button[^>]*>.*Download<\/button>/)
        expect(markup).not.toContain('<video')
    })
})
