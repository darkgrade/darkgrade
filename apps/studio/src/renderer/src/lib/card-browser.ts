import { formatBytes } from '@shared/format'
import type { DownloadSummary, FileEntry } from '@shared/ipc'

// The Card section's own logic: what a search finds, what a click selects, which rows are drawn, and how a
// finished download is put into words. Nothing here touches the window or the camera.

const RAW_EXTENSIONS = new Set([
    '3fr',
    'arw',
    'cr2',
    'cr3',
    'crw',
    'dng',
    'nef',
    'nrw',
    'orf',
    'pef',
    'raf',
    'rw2',
    'sr2',
    'srw',
])
const JPEG_EXTENSIONS = new Set(['jpg', 'jpeg'])
const HEIF_EXTENSIONS = new Set(['heic', 'heif', 'hif'])

/** The words a search can use for each kind of file, beside its name. */
const KIND_WORDS: Record<FileEntry['kind'], string> = {
    photo: 'photo picture image still',
    clip: 'clip video',
    other: 'other',
}

function extension(filename: string): string {
    const dot = filename.lastIndexOf('.')
    return dot > 0 ? filename.slice(dot + 1).toLowerCase() : ''
}

/** A file's format as people say it: RAW, JPEG, HEIF, or its extension (MP4, MOV, XML). */
export function fileFormat(filename: string): string {
    const type = extension(filename)
    if (RAW_EXTENSIONS.has(type)) return 'RAW'
    if (JPEG_EXTENSIONS.has(type)) return 'JPEG'
    if (HEIF_EXTENSIONS.has(type)) return 'HEIF'
    return type.toUpperCase()
}

/** A date as people type it, in this Mac's language: "nov 24 2026 november 24 2026" (or "24 nov 2026 …"). */
function spokenDate(date: Date): string {
    return (['short', 'long'] as const)
        .map(month => date.toLocaleDateString(undefined, { year: 'numeric', month, day: 'numeric' }))
        .join(' ')
        .replace(/[,.]/g, '')
        .toLowerCase()
}

/** Month names, short and long, to tell "nov 24" (a date) from "dsc 24" (two parts of a name). */
const MONTH_NAMES = Array.from({ length: 12 }, (_, month) =>
    spokenDate(new Date(2024, month, 1)).replace(/[\d\s]+/g, ' ')
)
    .join(' ')
    .split(' ')
    .filter(Boolean)

/** The day a file was taken as a search reads it: the camera's own date, and the date in words. No time of day. */
function searchDate(raw: string): string {
    const match = /^(\d{4})-?(\d{2})-?(\d{2})/.exec(raw)
    if (!match) return ''
    const [, year, month, day] = match
    return `${year}-${month}-${day} ${spokenDate(new Date(Number(year), Number(month) - 1, Number(day)))}`
}

const searchTexts = new WeakMap<FileEntry, string>()

/** Everything a search can match in one file, built once per file: name, kind, format and date. */
function searchText(entry: FileEntry): string {
    let text = searchTexts.get(entry)
    if (text === undefined) {
        const format = fileFormat(entry.filename)
        text = [
            entry.filename,
            KIND_WORDS[entry.kind],
            format,
            format === 'JPEG' ? 'jpg' : '',
            format === 'HEIF' ? 'heic' : '',
            searchDate(entry.captureDate),
        ]
            .join(' ')
            .toLowerCase()
        searchTexts.set(entry, text)
    }
    return text
}

/**
 * The files every word of the search is found in, in the list's own order (the camera's newest first). A word
 * matches part of a name, a kind (photo, clip, video), a format (raw, jpeg, mov) or the day it was taken
 * (2026-11-24, nov 24).
 */
export function searchFiles(files: readonly FileEntry[], query: string): readonly FileEntry[] {
    const words: string[] = []
    for (const word of query.toLowerCase().split(/\s+/).filter(Boolean)) {
        const previous = words.at(-1)
        // A month beside a day is one date ("nov 24", "24 nov"), not a month and any 24 in a name.
        if (previous !== undefined && (isDayOfMonth(previous, word) || isDayOfMonth(word, previous)))
            words[words.length - 1] = `${previous} ${word}`
        else words.push(word)
    }
    if (words.length === 0) return files
    return files.filter(entry => {
        const text = searchText(entry)
        return words.every(word => text.includes(word))
    })
}

function isDayOfMonth(month: string, day: string): boolean {
    return /^\d{1,2}$/.test(day) && month.length >= 3 && MONTH_NAMES.some(name => name.startsWith(month))
}

/** The files ticked for download, and the one a shift-click measures its range from. */
export interface Selection {
    ids: ReadonlySet<string>
    anchor: string | null
}

export const NO_SELECTION: Selection = { ids: new Set(), anchor: null }

/**
 * A click on one file of the list as shown. `toggle` (the checkbox, or a ⌘-click) flips it; `range` (a
 * shift-click) adds every file from the last one clicked to this one, as Finder does.
 */
export function selectFile(
    selection: Selection,
    shownIds: readonly string[],
    id: string,
    mode: 'toggle' | 'range'
): Selection {
    const ids = new Set(selection.ids)
    const from = mode === 'range' && selection.anchor !== null ? shownIds.indexOf(selection.anchor) : -1
    const to = shownIds.indexOf(id)
    if (from === -1 || to === -1) {
        if (ids.has(id) && mode === 'toggle') ids.delete(id)
        else ids.add(id)
        return { ids, anchor: id }
    }
    for (let index = Math.min(from, to); index <= Math.max(from, to); index++) ids.add(shownIds[index])
    return { ids, anchor: selection.anchor }
}

/** Whether every file shown is selected, some are, or none. */
export function shownSelection(selection: Selection, shownIds: readonly string[]): 'all' | 'some' | 'none' {
    const count = shownIds.reduce((sum, id) => sum + (selection.ids.has(id) ? 1 : 0), 0)
    if (count === 0) return 'none'
    return count === shownIds.length ? 'all' : 'some'
}

/** Select all of what the search shows, or, when all of it already is, take those out again. */
export function toggleShown(selection: Selection, shownIds: readonly string[]): Selection {
    const ids = new Set(selection.ids)
    const remove = shownSelection(selection, shownIds) === 'all'
    for (const id of shownIds) {
        if (remove) ids.delete(id)
        else ids.add(id)
    }
    return { ids, anchor: null }
}

/** The selection without files that are no longer on the card; the same object when nothing left. */
export function keepListed(selection: Selection, files: readonly FileEntry[]): Selection {
    if (selection.ids.size === 0) return selection
    const listed = new Set(files.map(entry => entry.id))
    const ids = new Set([...selection.ids].filter(id => listed.has(id)))
    if (ids.size === selection.ids.size) return selection
    return { ids, anchor: selection.anchor !== null && listed.has(selection.anchor) ? selection.anchor : null }
}

/** Rows drawn above and below the ones in view, so a scroll or an arrow key lands on a row that exists. */
const OVERSCAN_ROWS = 6
/** The list's height before it has been measured (its maximum). */
const UNMEASURED_VIEWPORT = 320

/** The rows to draw for a scroll position: the ones in view and a few either side, whatever the card holds. */
export function visibleRows(
    scrollTop: number,
    viewportHeight: number,
    rowHeight: number,
    count: number
): { start: number; end: number } {
    const height = viewportHeight > 0 ? viewportHeight : UNMEASURED_VIEWPORT
    const first = Math.floor(Math.max(0, scrollTop) / rowHeight)
    const start = Math.max(0, Math.min(count, first) - OVERSCAN_ROWS)
    const end = Math.min(count, first + Math.ceil(height / rowHeight) + OVERSCAN_ROWS)
    return { start, end: Math.max(start, end) }
}

/** "128 files", or "12 of 128 files" while a search narrows the list. */
export function countLabel(shown: number, total: number): string {
    const files = total === 1 ? '1 file' : `${total} files`
    return shown === total ? files : `${shown} of ${files}`
}

/** Time left in a download, to the precision an average speed deserves. */
export function formatRemaining(seconds: number): string {
    if (seconds < 5) return 'a few seconds left'
    if (seconds < 60) return `about ${Math.ceil(seconds / 5) * 5} seconds left`
    const minutes = Math.round(seconds / 60)
    if (minutes < 60) return `about ${minutes} min left`
    return `about ${Math.floor(minutes / 60)} h ${minutes % 60} min left`
}

/** How far a download is, 0–100: by bytes when every size is known, else by files with the current one's share. */
export function downloadPercent(progress: {
    completed: number
    total: number
    receivedBytes: number
    fileBytes: number
    batchReceivedBytes?: number
    batchBytes?: number
}): number {
    if (progress.batchBytes && progress.batchReceivedBytes !== undefined)
        return Math.min(100, (progress.batchReceivedBytes / progress.batchBytes) * 100)
    const currentShare = progress.fileBytes > 0 ? progress.receivedBytes / progress.fileBytes : 0
    return Math.min(100, ((progress.completed + currentShare) / Math.max(1, progress.total)) * 100)
}

export interface DownloadReport {
    /** `saved`: everything asked for is on this Mac. `cancelled`: stopped on request. `failed`: something is missing. */
    outcome: 'saved' | 'cancelled' | 'failed'
    title: string
    description: string
    /** Ids of the files that are not on this Mac yet, for Retry. */
    missing: string[]
}

/** A finished download in words: how many files were saved, and which one failed and why. */
export function describeDownload(summary: DownloadSummary): DownloadReport {
    const saved = summary.saved.length
    const missing = [...summary.failed.map(file => file.id), ...summary.notAttempted]
    const savedCount = `${saved} of ${summary.requested} files ${saved === 1 ? 'was' : 'were'} saved`
    const [failure] = summary.failed
    if (failure) {
        const others = missing.length - 1
        const rest = others === 0 ? '' : ` ${others} more ${others === 1 ? 'file wasn’t' : 'files weren’t'} downloaded.`
        return {
            outcome: 'failed',
            title:
                summary.requested === 1
                    ? `Couldn’t download ${failure.filename}`
                    : `${saved} of ${summary.requested} files downloaded`,
            description:
                summary.requested === 1
                    ? failure.error
                    : // Slate's own reasons often name the file already.
                      `${failure.error.includes(failure.filename) ? '' : `${failure.filename}: `}${failure.error.replace(/\.$/, '')}.${rest}`,
            missing,
        }
    }
    if (summary.cancelled && missing.length > 0)
        return {
            outcome: 'cancelled',
            title: 'Download cancelled',
            description: summary.requested === 1 || saved === 0 ? 'Nothing was saved.' : `${savedCount}.`,
            missing,
        }
    return {
        outcome: 'saved',
        title: saved === 1 ? 'Downloaded' : `Downloaded ${saved} files`,
        description: saved === 1 ? summary.saved[0].filename : '',
        missing: [],
    }
}

/** A file or transfer size as Finder shows it: KB and MB with one decimal, GB and TB with two. */
export function formatSize(bytes: number): string {
    if (bytes >= 1e12) return `${(bytes / 1e12).toFixed(2)} TB`
    return bytes >= 1e9 ? `${(bytes / 1e9).toFixed(2)} GB` : formatBytes(bytes)
}
