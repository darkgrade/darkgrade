import { Button, Checkbox, Input, Progress, Spinner } from '@kevinschaich/components'
import { CardThumbnail, cardThumbnails } from '@renderer/components/CardThumbnail'
import { InspectorSection } from '@renderer/components/InspectorSection'
import { downloadProgress } from '@renderer/lib/activity-store'
import {
    countLabel,
    downloadPercent,
    formatRemaining,
    formatSize,
    keepListed,
    NO_SELECTION,
    searchFiles,
    selectFile,
    shownSelection,
    toggleShown,
    visibleRows,
    type Selection,
} from '@renderer/lib/card-browser'
import { cancelDownload, downloadCancelling, downloadNotice } from '@renderer/lib/card-downloads'
import { formatCaptureDate, shortenHomePath } from '@shared/format'
import type { CameraState, DownloadProgress, FileEntry } from '@shared/ipc'
import { Download, FolderOpen, Search, X } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'

/** Every row is this tall, so the list can draw only the rows in view however many files the card holds. */
const ROW_HEIGHT = 44

const NO_FILES: readonly FileEntry[] = []

interface FilesPanelProps {
    cameraState: CameraState
    files: FileEntry[] | null
    updating: boolean
    /** Why the last read of the card failed, until the next one starts. */
    error: string | null
    previewing: FileEntry | null
    onPreview: (entry: FileEntry) => void
    /** One file, the selected ones, or all of them. */
    onDownload: (entries: readonly FileEntry[]) => void
    onRetryRead: () => void
    onChooseDir: () => void
    onRevealDir: () => void
}

/** What the section says instead of a list: no camera, the first read, a read that failed, or an empty card. */
function CardStatus(props: FilesPanelProps): React.JSX.Element {
    if (!props.cameraState.connected) return <p className="text-muted-foreground">Connect a camera to see its card.</p>
    // The card is not listed during a take; the list is read when recording stops.
    if (props.files === null && props.error === null && props.cameraState.recording)
        return <p className="text-muted-foreground">The card’s files appear when recording stops.</p>
    if (props.updating || (props.files === null && props.error === null)) {
        return (
            <p className="flex items-center gap-2 text-muted-foreground" role="status">
                <Spinner className="size-3" /> Reading the card…
            </p>
        )
    }
    if (props.error !== null) {
        return (
            <div className="flex flex-col items-start gap-1.5" role="alert">
                <p className="text-muted-foreground">Studio couldn’t read the card.</p>
                <p className="text-[11px] break-words text-muted-foreground">{props.error}</p>
                <Button variant="secondary" size="xs" onClick={props.onRetryRead}>
                    Retry
                </Button>
            </div>
        )
    }
    return <p className="text-muted-foreground">The card is empty. New photos and clips appear here.</p>
}

/** The download under way: how far it is, which file, how long is left, and Cancel. */
function DownloadStatus({ progress }: { progress: DownloadProgress }): React.JSX.Element {
    const cancelling = downloadCancelling.use()
    const several = progress.total > 1
    // Several files are counted together when every size is known; one file, or unknown sizes, by the file.
    const [received, size] =
        several && progress.batchBytes
            ? [progress.batchReceivedBytes ?? 0, progress.batchBytes]
            : [progress.receivedBytes, progress.fileBytes]
    return (
        <div className="flex flex-col gap-1" role="status">
            <Progress value={downloadPercent(progress)} aria-label="Download progress" />
            <div className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground tabular-nums">
                    {several ? `${progress.completed + 1} of ${progress.total} — ` : 'Downloading '}
                    {progress.currentFilename}
                </span>
                <Button variant="ghost" size="xs" disabled={cancelling} onClick={cancelDownload}>
                    {cancelling ? 'Cancelling…' : 'Cancel'}
                </Button>
            </div>
            {size > 0 && (
                <span className="truncate text-[11px] text-muted-foreground tabular-nums">
                    {formatSize(received)} of {formatSize(size)}
                    {progress.secondsRemaining != null && ` · ${formatRemaining(progress.secondsRemaining)}`}
                </span>
            )}
        </div>
    )
}

interface CardListProps {
    entries: readonly FileEntry[]
    selection: Selection
    previewing: FileEntry | null
    /** While a download runs the card is busy: rows show, and nothing can be opened or started. */
    busy: boolean
    /** Changes when the search does, to start the list from its top again. */
    resetKey: string
    onPreview: (entry: FileEntry) => void
    onSelect: (id: string, mode: 'toggle' | 'range') => void
    onSelectAll: () => void
    onClearSelection: () => void
    onDownload: (entry: FileEntry) => void
}

/**
 * The files as rows. Only the rows in view (and a few either side) are in the page, so a card with thousands of
 * files scrolls like one with ten. A click previews; the checkbox or a ⌘-click selects, a shift-click selects the
 * range, ⌘A selects everything shown and Escape clears.
 */
function CardList(props: CardListProps): React.JSX.Element {
    const { entries, selection } = props
    const listRef = useRef<HTMLUListElement>(null)
    // Whether shift was held when a checkbox was pressed: its change event does not say.
    const shiftHeld = useRef(false)
    const [rows, setRows] = useState(() => visibleRows(0, 0, ROW_HEIGHT, entries.length))

    const measure = useCallback(() => {
        const list = listRef.current
        const next = visibleRows(list?.scrollTop ?? 0, list?.clientHeight ?? 0, ROW_HEIGHT, entries.length)
        setRows(previous => (previous.start === next.start && previous.end === next.end ? previous : next))
    }, [entries.length])

    useLayoutEffect(() => {
        if (listRef.current) listRef.current.scrollTop = 0
    }, [props.resetKey])
    useLayoutEffect(measure, [measure, props.resetKey])

    const onKeyDown = (event: React.KeyboardEvent<HTMLUListElement>): void => {
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'a') {
            event.preventDefault()
            props.onSelectAll()
        } else if (event.key === 'Escape' && selection.ids.size > 0) {
            event.stopPropagation()
            props.onClearSelection()
        } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            const row = (event.target as HTMLElement).closest('li')
            const next = event.key === 'ArrowDown' ? row?.nextElementSibling : row?.previousElementSibling
            const target = next?.querySelector<HTMLElement>('[data-card-row]')
            if (!target) return
            event.preventDefault()
            target.focus()
        }
    }

    const end = Math.min(rows.end, entries.length)
    return (
        <ul
            ref={listRef}
            className="-mx-2 flex max-h-80 flex-col overflow-y-auto select-none"
            aria-label="Files on the card"
            onScroll={measure}
            onKeyDown={onKeyDown}
        >
            {/* The rows not drawn, above and below, as empty space of their height. */}
            {rows.start > 0 && (
                <li role="presentation" className="shrink-0" style={{ height: rows.start * ROW_HEIGHT }} />
            )}
            {entries.slice(rows.start, end).map(entry => {
                const selected = selection.ids.has(entry.id)
                const highlighted = selected || props.previewing?.id === entry.id
                return (
                    <li key={entry.id} className="group relative flex h-11 shrink-0 items-center">
                        <Checkbox
                            className="ml-2 size-3.5 after:-inset-x-1.5"
                            checked={selected}
                            disabled={props.busy}
                            onPointerDown={event => (shiftHeld.current = event.shiftKey)}
                            onKeyDown={event => {
                                shiftHeld.current = false
                                // Return on a checkbox is not the shutter.
                                if (event.key === 'Enter') event.stopPropagation()
                            }}
                            onCheckedChange={() => props.onSelect(entry.id, shiftHeld.current ? 'range' : 'toggle')}
                            aria-label={`Select ${entry.filename}`}
                        />
                        <button
                            type="button"
                            data-card-row
                            className={`ml-1 flex h-10 min-w-0 flex-1 items-center gap-2.5 rounded-md px-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default ${highlighted ? 'bg-primary/15' : 'hover:bg-foreground/6'}`}
                            disabled={props.busy}
                            onClick={event => {
                                if (event.shiftKey) props.onSelect(entry.id, 'range')
                                else if (event.metaKey || event.ctrlKey) props.onSelect(entry.id, 'toggle')
                                else props.onPreview(entry)
                            }}
                            aria-label={`Preview ${entry.filename}`}
                        >
                            <CardThumbnail entry={entry} video={entry.kind === 'clip'} />
                            <span className="flex min-w-0 flex-1 flex-col">
                                <span className="truncate font-medium">{entry.filename}</span>
                                <span className="truncate text-[11px] text-muted-foreground">
                                    {formatCaptureDate(entry.captureDate)}
                                </span>
                            </span>
                            {entry.sizeBytes > 0 && (
                                <span className="text-[11px] text-muted-foreground tabular-nums group-focus-within:invisible group-hover:invisible">
                                    {formatSize(entry.sizeBytes)}
                                </span>
                            )}
                        </button>
                        <Button
                            variant="ghost"
                            size="icon-xs"
                            className="invisible absolute top-1/2 right-2 -translate-y-1/2 group-focus-within:visible group-hover:visible"
                            disabled={props.busy}
                            onClick={() => props.onDownload(entry)}
                            aria-label={`Download ${entry.filename}`}
                        >
                            <Download />
                        </Button>
                    </li>
                )
            })}
            {end < entries.length && (
                <li role="presentation" className="shrink-0" style={{ height: (entries.length - end) * ROW_HEIGHT }} />
            )}
        </ul>
    )
}

export function FilesPanel(props: FilesPanelProps): React.JSX.Element {
    const connected = props.cameraState.connected
    const progress = downloadProgress.use()
    const notice = downloadNotice.use()
    const downloading = progress !== null
    const files = props.files ?? NO_FILES
    const [query, setQuery] = useState('')
    const [selection, setSelection] = useState<Selection>(NO_SELECTION)

    const shown = useMemo(() => searchFiles(files, query), [files, query])
    const shownIds = useMemo(() => shown.map(entry => entry.id), [shown])
    // In the card's order, whatever the search shows now: a selection can be gathered over several searches.
    const selected = useMemo(() => files.filter(entry => selection.ids.has(entry.id)), [files, selection])
    const searching = query.trim() !== ''

    // A file deleted on the camera leaves the selection with the list.
    useEffect(() => setSelection(previous => keepListed(previous, files)), [files])
    // A new connection may serve thumbnails the last one refused.
    useEffect(() => {
        if (connected) cardThumbnails.forgetFailures()
    }, [connected])
    // A download or a preview owns the card: thumbnails wait, and carry on where they were afterwards.
    const cardInUse = downloading || props.previewing !== null
    useEffect(() => cardThumbnails.setPaused(cardInUse), [cardInUse])

    const selectedBytes = selected.reduce((sum, entry) => sum + entry.sizeBytes, 0)
    const allShown = shownSelection(selection, shownIds)

    return (
        <InspectorSection title="Card" collapsible>
            {connected && files.length > 0 && (
                <>
                    <div className="relative">
                        <Search
                            className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground"
                            aria-hidden
                        />
                        <Input
                            className="h-7 pr-7 pl-7 text-[12px]"
                            value={query}
                            onChange={event => setQuery(event.target.value)}
                            onKeyDown={event => {
                                if (event.key !== 'Escape' || query === '') return
                                event.stopPropagation()
                                setQuery('')
                            }}
                            placeholder="Search by name, type or date"
                            aria-label="Search the card"
                            spellCheck={false}
                        />
                        {query !== '' && (
                            <Button
                                variant="ghost"
                                size="icon-xs"
                                className="absolute top-1/2 right-0.5 -translate-y-1/2"
                                onClick={() => setQuery('')}
                                aria-label="Clear search"
                            >
                                <X />
                            </Button>
                        )}
                    </div>
                    <div className="flex items-center gap-2">
                        <Checkbox
                            className="size-3.5 after:-inset-x-1.5"
                            checked={allShown === 'all'}
                            disabled={downloading || shown.length === 0}
                            onCheckedChange={() => setSelection(previous => toggleShown(previous, shownIds))}
                            onKeyDown={event => event.key === 'Enter' && event.stopPropagation()}
                            aria-label={searching ? 'Select every file found' : 'Select every file'}
                        />
                        <span
                            className="flex min-w-0 flex-1 items-center gap-1.5 text-[11px] text-muted-foreground tabular-nums"
                            role="status"
                        >
                            {props.updating && <Spinner className="size-3 shrink-0" />}
                            <span className="truncate">
                                {countLabel(shown.length, files.length)}
                                {props.updating && ' · Updating'}
                            </span>
                        </span>
                        <Button
                            variant="ghost"
                            size="xs"
                            disabled={downloading || shown.length === 0}
                            onClick={() => props.onDownload(shown)}
                        >
                            {searching ? 'Download results' : 'Download all'}
                        </Button>
                    </div>
                    {selected.length > 0 && (
                        <div className="flex items-center gap-1">
                            <span className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground tabular-nums">
                                {selected.length} selected
                                {selectedBytes > 0 && ` · ${formatSize(selectedBytes)}`}
                            </span>
                            <Button variant="ghost" size="xs" onClick={() => setSelection(NO_SELECTION)}>
                                Clear
                            </Button>
                            <Button
                                variant="secondary"
                                size="xs"
                                disabled={downloading}
                                onClick={() => props.onDownload(selected)}
                                aria-label="Download selected files"
                            >
                                Download
                            </Button>
                        </div>
                    )}
                </>
            )}

            {connected && files.length > 0 && props.error !== null && !props.updating && (
                <div className="flex items-center gap-2 text-[11px] text-muted-foreground" role="alert">
                    <span className="min-w-0 flex-1 truncate" title={props.error}>
                        Studio couldn’t update this list.
                    </span>
                    <Button variant="ghost" size="xs" onClick={props.onRetryRead}>
                        Retry
                    </Button>
                </div>
            )}

            {progress && <DownloadStatus progress={progress} />}

            {notice && !downloading && (
                <div className="flex flex-col gap-1 rounded-md bg-destructive/10 px-2 py-1.5 text-[11px]" role="alert">
                    <span className="font-medium">{notice.report.title}</span>
                    <span className="break-words text-muted-foreground">{notice.report.description}</span>
                    <div className="-ml-2 flex items-center gap-1">
                        {connected && (
                            <Button variant="ghost" size="xs" onClick={() => props.onDownload(notice.missing)}>
                                {notice.missing.length === 1 ? 'Retry' : `Retry ${notice.missing.length} files`}
                            </Button>
                        )}
                        <Button variant="ghost" size="xs" onClick={() => downloadNotice.set(null)}>
                            Dismiss
                        </Button>
                    </div>
                </div>
            )}

            {!connected || files.length === 0 ? (
                <CardStatus {...props} />
            ) : shown.length === 0 ? (
                <p className="text-muted-foreground">No files match “{query.trim()}”.</p>
            ) : (
                <CardList
                    entries={shown}
                    selection={selection}
                    previewing={props.previewing}
                    busy={downloading}
                    resetKey={query}
                    onPreview={props.onPreview}
                    onSelect={(id, mode) => setSelection(previous => selectFile(previous, shownIds, id, mode))}
                    onSelectAll={() =>
                        setSelection(previous =>
                            shownSelection(previous, shownIds) === 'all' ? previous : toggleShown(previous, shownIds)
                        )
                    }
                    onClearSelection={() => setSelection(NO_SELECTION)}
                    onDownload={entry => props.onDownload([entry])}
                />
            )}

            <div className="flex items-center gap-1 text-[11px] text-muted-foreground">
                <span className="min-w-0 flex-1 truncate" title={props.cameraState.downloadDir}>
                    Downloads to {shortenHomePath(props.cameraState.downloadDir)}
                </span>
                <Button variant="ghost" size="xs" onClick={props.onChooseDir}>
                    Change…
                </Button>
                <Button variant="ghost" size="icon-xs" onClick={props.onRevealDir} aria-label="Show in Finder">
                    <FolderOpen />
                </Button>
            </div>
        </InspectorSection>
    )
}
