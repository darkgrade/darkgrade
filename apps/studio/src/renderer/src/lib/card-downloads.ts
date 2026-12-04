import { toast } from '@kevinschaich/components'
import { downloadProgress } from '@renderer/lib/activity-store'
import { describeDownload, type DownloadReport } from '@renderer/lib/card-browser'
import { createStore } from '@renderer/lib/external-store'
import type { FileEntry } from '@shared/ipc'

/** A download that left files on the card: what happened, and the files to ask for again. */
export interface DownloadNotice {
    report: DownloadReport
    missing: FileEntry[]
}

/** Shown in the Card section until it is dismissed or retried. */
export const downloadNotice = createStore<DownloadNotice | null>(null)

/** Cancel was pressed and the camera has not let go of the file yet. */
export const downloadCancelling = createStore(false)

/**
 * Downloads card files (one, the selected ones or all of them) and says how it ended. However it ends,
 * including a camera unplugged part-way or a request that never reached it, the progress is taken down.
 */
export async function downloadFiles(entries: readonly FileEntry[]): Promise<void> {
    if (entries.length === 0 || downloadProgress.get() !== null) return
    downloadNotice.set(null)
    // Shown from the click, so nothing else starts while the camera pauses live view for the transfer.
    downloadProgress.set({
        completed: 0,
        total: entries.length,
        currentFilename: entries[0].filename,
        receivedBytes: 0,
        fileBytes: entries[0].sizeBytes,
    })
    let report: DownloadReport
    let lastSavedPath: string | null = null
    try {
        const result = await window.studio.downloadFiles([...entries])
        if (result.ok) {
            report = describeDownload(result.data)
            lastSavedPath = result.data.saved.at(-1)?.savedPath ?? null
        } else {
            report = {
                outcome: 'failed',
                title: entries.length === 1 ? `Couldn’t download ${entries[0].filename}` : 'The download didn’t start',
                description: result.error,
                missing: entries.map(entry => entry.id),
            }
        }
    } finally {
        downloadProgress.set(null)
        downloadCancelling.set(false)
    }
    const missing = new Set(report.missing)
    if (report.outcome === 'failed')
        downloadNotice.set({ report, missing: entries.filter(entry => missing.has(entry.id)) })
    toast.add({
        title: report.title,
        description: report.description,
        ...(report.outcome === 'failed' && { type: 'error' }),
        ...(report.outcome === 'saved' &&
            lastSavedPath !== null && {
                actionProps: {
                    children: 'Show in Finder',
                    onClick: () => void window.studio.revealPath(lastSavedPath),
                },
            }),
    })
}

/** Stops the download under way; the file being read is dropped and the files already saved stay. */
export function cancelDownload(): void {
    if (downloadProgress.get() === null || downloadCancelling.get()) return
    downloadCancelling.set(true)
    void window.studio.cancelDownload()
}
