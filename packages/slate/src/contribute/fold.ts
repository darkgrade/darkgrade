import type { DiagnosticEntry } from '@contribute/schema'

/** Calls of a run recorded in full before the rest are counted instead. */
export const FULL_REPEATS = 3
/** The longest a run's counted calls wait before their summary entry is recorded. */
export const FOLD_WINDOW_MILLISECONDS = 30_000
/** Entries held for one call while it runs; a call with more is recorded in full. */
const MAXIMUM_HELD_ENTRIES = 64
const OK = 0x2001

interface Run {
    key: string
    seen: number
    template?: DiagnosticEntry
    calls: number
    entries: number
    bytes: number
    durationMilliseconds: number
    firstAt?: string
    lastAt?: string
    timer?: ReturnType<typeof setTimeout>
}

/**
 * Counts a repeating public call instead of recording each one: live view asks for a frame ten or more
 * times a second, and each call with its command, data and response was four entries (about 78 a second
 * and 48 kB/s from an EOS 80D in Studio, 2026-12-01). A run is the same operation, surface and inputs
 * ending OK with only OK work under it. Its first `FULL_REPEATS` calls are recorded as they were; after
 * that each call and the entries under it are counted into one summary `call` entry carrying `repeated`,
 * recorded when the run ends, after `FOLD_WINDOW_MILLISECONDS`, or on `flush`. Anything else (a failure,
 * a non-OK response, an event, different inputs) ends the run and is recorded in full.
 */
export function foldRepeatedCalls(record: (entry: DiagnosticEntry) => void) {
    /** Entries of calls still running, by call id. */
    const held = new Map<string, DiagnosticEntry[]>()
    /** Calls already known to be recorded in full (too much work, or a failure under them). */
    const inFull = new Set<string>()
    let run: Run | undefined

    const summarize = () => {
        const ended = run
        if (!ended) return
        if (ended.timer) clearTimeout(ended.timer)
        ended.timer = undefined
        if (!ended.calls || !ended.template) return
        record({
            ...ended.template,
            occurredAt: ended.lastAt ?? ended.template.occurredAt,
            bytes: 0,
            durationMilliseconds: Math.min(3_600_000, ended.durationMilliseconds),
            repeated: { calls: ended.calls, entries: ended.entries, bytes: ended.bytes, firstAt: ended.firstAt ?? ended.lastAt ?? '' },
        })
        ended.calls = ended.entries = ended.bytes = ended.durationMilliseconds = 0
        ended.firstAt = ended.lastAt = undefined
    }
    const end = () => {
        summarize()
        run = undefined
    }
    const clean = (entries: readonly DiagnosticEntry[]) =>
        entries.every(
            entry =>
                !entry.failed &&
                entry.kind !== 'event' &&
                entry.resultCode === undefined &&
                (entry.kind !== 'response' || entry.code === OK)
        )
    const keyOf = (entry: DiagnosticEntry) =>
        JSON.stringify([entry.call?.operation, entry.call?.surface, entry.call?.arguments ?? [], entry.sessionId])

    const finishCall = (entry: DiagnosticEntry & { callId: string }) => {
        const entries = held.get(entry.callId) ?? []
        held.delete(entry.callId)
        const foldable = !inFull.delete(entry.callId) && entry.call?.outcome === 'ok' && clean(entries)
        const key = keyOf(entry)
        if (!foldable || run?.key !== key) {
            end()
            if (foldable) run = { key, seen: 0, calls: 0, entries: 0, bytes: 0, durationMilliseconds: 0 }
        }
        if (!foldable || !run || ++run.seen <= FULL_REPEATS) {
            for (const work of entries) record(work)
            record(entry)
            if (run && foldable) run.template = entry
            return
        }
        run.calls++
        run.entries += entries.length + 1
        run.bytes += entries.reduce((sum, work) => sum + work.bytes, 0)
        run.durationMilliseconds += entry.durationMilliseconds
        run.firstAt ??= entry.occurredAt
        run.lastAt = entry.occurredAt
        run.template = entry
        if (!run.timer) {
            run.timer = setTimeout(summarize, FOLD_WINDOW_MILLISECONDS)
            ;(run.timer as { unref?: () => void }).unref?.()
        }
    }

    return {
        record(entry: DiagnosticEntry) {
            if (entry.kind === 'call' && entry.callId) return finishCall(entry as DiagnosticEntry & { callId: string })
            // Work outside any call (Canon's event polling between frames, a camera event) is recorded as it comes
            // and breaks no run: it is not the run's work.
            if (!entry.callId) return record(entry)
            if (inFull.has(entry.callId)) return record(entry)
            const entries = held.get(entry.callId) ?? []
            if (entries.length >= MAXIMUM_HELD_ENTRIES || entry.failed) {
                // Too much or failed work: this call is recorded in full, in order.
                held.delete(entry.callId)
                if (inFull.size >= 1024) inFull.clear()
                inFull.add(entry.callId)
                end()
                for (const work of entries) record(work)
                return record(entry)
            }
            entries.push(entry)
            held.set(entry.callId, entries)
        },
        /** Records the counted calls so far and keeps the run going, as before an upload. */
        checkpoint: summarize,
        /** Records everything still held and the current run's summary and ends the run, as on detach. */
        flush() {
            end()
            for (const entries of held.values()) for (const work of entries) record(work)
            held.clear()
            inFull.clear()
        },
    }
}
