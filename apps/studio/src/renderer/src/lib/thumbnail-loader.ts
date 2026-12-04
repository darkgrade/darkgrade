/**
 * Loads card thumbnails a few at a time, newest request first, and keeps them for the session.
 *
 * Every thumbnail is one read on the camera's queue, where live view frames and downloads wait their turn too:
 * at most `concurrency` reads are ever in flight, a row that scrolled away before its turn is never read, and
 * nothing is read while paused (a download or a preview owns the card).
 */
export interface ThumbnailLoaderOptions<Entry extends { id: string }> {
    /** Reads one thumbnail: its JPEG, or null when the camera has none of this file. Rejects when the read failed. */
    read: (entry: Entry) => Promise<Uint8Array | null>
    /** Turns a JPEG into something an <img> can show, and gives it back when it is dropped. */
    createUrl: (jpeg: Uint8Array) => string
    revokeUrl: (url: string) => void
    concurrency?: number
    /** Reads of one file that may fail before its placeholder stays for the session. */
    maxAttempts?: number
    /** Thumbnails kept; the least recently shown goes first. */
    maxKept?: number
}

/** A loaded thumbnail's URL; null when the file has none; undefined while it is not loaded. */
export type Thumbnail = string | null | undefined

interface Waiting<Entry> {
    entry: Entry
    listeners: Set<(thumbnail: Thumbnail) => void>
}

export function createThumbnailLoader<Entry extends { id: string }>(options: ThumbnailLoaderOptions<Entry>) {
    const { read, createUrl, revokeUrl, concurrency = 2, maxAttempts = 2, maxKept = 2000 } = options
    const kept = new Map<string, string | null>()
    const failures = new Map<string, number>()
    /** Files asked for and not yet read; the last one asked for is read first. */
    const waiting = new Map<string, Waiting<Entry>>()
    const reading = new Map<string, Waiting<Entry>>()
    let paused = false

    const keep = (id: string, thumbnail: string | null): void => {
        kept.delete(id)
        kept.set(id, thumbnail)
        for (const [oldest, url] of kept) {
            if (kept.size <= maxKept) break
            kept.delete(oldest)
            if (url) revokeUrl(url)
        }
    }

    const drain = (): void => {
        while (!paused && reading.size < concurrency && waiting.size > 0) {
            const [id, request] = [...waiting].at(-1)!
            waiting.delete(id)
            reading.set(id, request)
            void read(request.entry)
                .then(
                    jpeg => {
                        const thumbnail = jpeg ? createUrl(jpeg) : null
                        keep(id, thumbnail)
                        request.listeners.forEach(listener => listener(thumbnail))
                    },
                    () => {
                        // A read refused because the card became busy is not the file's fault: it is asked again.
                        if (!paused) failures.set(id, (failures.get(id) ?? 0) + 1)
                        const again = (failures.get(id) ?? 0) < maxAttempts && request.listeners.size > 0
                        if (again && !waiting.has(id)) waiting.set(id, request)
                    }
                )
                .finally(() => {
                    reading.delete(id)
                    drain()
                })
        }
    }

    return {
        /** What is known of a file's thumbnail without reading anything. */
        peek(id: string): Thumbnail {
            const thumbnail = kept.get(id)
            // Shown again: it is the last to be dropped.
            if (thumbnail !== undefined) keep(id, thumbnail)
            return thumbnail
        },

        /**
         * Asks for a file's thumbnail; `onLoaded` hears it once it is read. Returns a function that withdraws the
         * request: a file nobody waits for any more is not read.
         */
        request(entry: Entry, onLoaded: (thumbnail: Thumbnail) => void): () => void {
            const known = kept.get(entry.id)
            if (known !== undefined) onLoaded(known)
            if (known !== undefined || (failures.get(entry.id) ?? 0) >= maxAttempts) return () => {}
            const request = waiting.get(entry.id) ?? reading.get(entry.id) ?? { entry, listeners: new Set() }
            request.listeners.add(onLoaded)
            if (!reading.has(entry.id)) {
                waiting.delete(entry.id)
                waiting.set(entry.id, request)
            }
            drain()
            return () => {
                request.listeners.delete(onLoaded)
                if (request.listeners.size === 0 && waiting.get(entry.id) === request) waiting.delete(entry.id)
            }
        },

        /** While paused nothing new is read; reads already sent finish. */
        setPaused(next: boolean): void {
            paused = next
            drain()
        },

        /** A new connection: files whose thumbnail failed before are tried again. */
        forgetFailures(): void {
            failures.clear()
        },
    }
}
