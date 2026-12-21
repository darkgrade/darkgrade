import type { DiagnosticEntry } from '@contribute/schema'

/** Repeats of a run recorded in full before the rest are counted instead. */
export const FULL_REPEATS = 3
/** The longest a run's counted repeats wait before their summary entry is recorded. */
export const FOLD_WINDOW_MILLISECONDS = 30_000
/** Entries held for one call while it runs; a call with more is recorded in full. */
const MAXIMUM_HELD_ENTRIES = 64
/** Background transactions held at once (a command waiting for its response). */
const MAXIMUM_HELD_TRANSACTIONS = 16
const OK = 0x2001

// Only a successful frame call and a later OK from the same operation establish a recovered retry.
// An ordinary Sony card read also uses GetObject and can return the same AccessDenied code.
function markFrameRetries(work: DiagnosticEntry[], busy: (entry: DiagnosticEntry) => boolean) {
    for (const [index, reply] of work.entries()) {
        if (reply.kind !== 'response' || reply.failed) continue
        if (reply.code !== 0xa00b && !(reply.code === 0x200f && reply.operation === 'sony_live_view_frame')) continue
        if (!busy({ ...reply, operation: 'live_view_retry' })) continue
        const answered = work.slice(index + 1).some(next =>
            next.kind === 'response' && !next.failed && next.code === OK && next.commandCode === reply.commandCode &&
            next.operation === reply.operation && next.sessionId === reply.sessionId
        )
        if (answered) work[index] = { ...reply, operation: 'live_view_retry' }
    }
}

/** One kind of counted work: what a summary stands for, so an export can count it as if it were recorded. */
export interface RepeatedWork {
    kind: DiagnosticEntry['kind']
    direction: DiagnosticEntry['direction']
    operation?: string
    code?: number
    commandCode?: number
    count: number
    bytes: number
    durationMilliseconds: number
}
/** Kinds of work one summary carries; a run that would need more is recorded in full. */
export const MAXIMUM_REPEATED_WORK = 16
const workKey = (entry: DiagnosticEntry) => JSON.stringify([entry.kind, entry.direction, entry.operation, entry.code, entry.commandCode])

interface Run {
    key: string
    seen: number
    work: Map<string, RepeatedWork>
    template?: DiagnosticEntry
    times: number
    entries: number
    bytes: number
    busy: number
    durationMilliseconds: number
    firstAt?: string
    lastAt?: string
    timer?: ReturnType<typeof setTimeout>
}

/**
 * Counts repeating work instead of recording each repeat. Live view asks for a frame ten or more times a
 * second (a call with its command, data and response), and Canon polls GetEvent about eleven times a second
 * outside any call: an EOS 80D in Studio produced about 78 entries and 48 kB a second (2026-12-01).
 *
 * - A public call repeats when the same operation, surface and inputs end OK with only OK work under it.
 *   A busy reply the driver retried (`busy`) does not end the run: it is counted in the summary.
 * - A transaction outside any call repeats when the same command answers OK with the same data size (an empty
 *   Canon GetEvent poll is 20 bytes; one carrying events is not, and is recorded in full).
 *
 * A run's first `FULL_REPEATS` are recorded as they were; the rest are counted into one summary entry (the last
 * call or command, with `repeated`), recorded when the run ends, after `FOLD_WINDOW_MILLISECONDS`, on
 * `checkpoint` or on `flush`. Anything else (a failure, another response, an event, other inputs) ends the run
 * and is recorded in full.
 */
export function foldRepeatedCalls(record: (entry: DiagnosticEntry) => void, busy: (entry: DiagnosticEntry) => boolean = () => false) {
    /** Entries of calls still running, by call id. */
    const held = new Map<string, DiagnosticEntry[]>()
    /** Calls already known to be recorded in full (too much work, or a failure under them). */
    const inFull = new Set<string>()
    /** Transactions outside any call still waiting for their response, by transaction id. */
    const transactions = new Map<number, DiagnosticEntry[]>()
    const runs: { call?: Run; background?: Run } = {}

    const summarize = (run: Run | undefined) => {
        if (!run) return
        if (run.timer) clearTimeout(run.timer)
        run.timer = undefined
        if (!run.times || !run.template) return
        record({
            ...run.template,
            occurredAt: run.lastAt ?? run.template.occurredAt,
            bytes: 0,
            durationMilliseconds: Math.min(3_600_000, run.durationMilliseconds),
            repeated: {
                times: run.times,
                entries: run.entries,
                bytes: run.bytes,
                ...(run.busy && { busy: run.busy }),
                firstAt: run.firstAt ?? run.lastAt ?? '',
                work: [...run.work.values()],
            },
        })
        run.times = run.entries = run.bytes = run.busy = run.durationMilliseconds = 0
        run.firstAt = run.lastAt = undefined
        run.work = new Map()
    }
    const end = (which: 'call' | 'background') => {
        summarize(runs[which])
        runs[which] = undefined
    }
    /** Records `work` in full, or counts it into the run of `which` with `key`; `summary` stands for it. */
    const repeat = (which: 'call' | 'background', key: string | undefined, work: DiagnosticEntry[], summary: DiagnosticEntry) => {
        let run = runs[which]
        if (key === undefined || run?.key !== key) {
            end(which)
            run = runs[which] =
                key === undefined ? undefined : { key, seen: 0, work: new Map(), times: 0, entries: 0, bytes: 0, busy: 0, durationMilliseconds: 0 }
        }
        const added = new Set(work.map(workKey).filter(name => !run?.work.has(name)))
        if (run && run.seen >= FULL_REPEATS && run.work.size + added.size > MAXIMUM_REPEATED_WORK) {
            // Too many kinds of work to stand for: end the run and keep this repeat as it was.
            end(which)
            run = undefined
        }
        if (!run || ++run.seen <= FULL_REPEATS) {
            for (const entry of work) record(entry)
            if (run) run.template = summary
            return
        }
        for (const entry of work) {
            const name = workKey(entry)
            const counted = run.work.get(name) ?? {
                kind: entry.kind,
                direction: entry.direction,
                ...(entry.operation !== undefined && { operation: entry.operation }),
                ...(entry.code !== undefined && { code: entry.code }),
                ...(entry.commandCode !== undefined && { commandCode: entry.commandCode }),
                count: 0,
                bytes: 0,
                durationMilliseconds: 0,
            }
            counted.count++
            counted.bytes += entry.bytes
            counted.durationMilliseconds = Math.min(3_600_000, counted.durationMilliseconds + entry.durationMilliseconds)
            run.work.set(name, counted)
        }
        run.times++
        run.entries += work.length
        run.bytes += work.reduce((sum, entry) => sum + entry.bytes, 0)
        run.busy += work.filter(busy).length
        run.durationMilliseconds += summary.durationMilliseconds
        run.firstAt ??= summary.occurredAt
        run.lastAt = summary.occurredAt
        run.template = summary
        if (!run.timer) {
            const counting = run
            run.timer = setTimeout(() => summarize(counting), FOLD_WINDOW_MILLISECONDS)
            ;(run.timer as { unref?: () => void }).unref?.()
        }
    }
    const okWork = (entries: readonly DiagnosticEntry[]) =>
        entries.every(
            entry =>
                !entry.failed &&
                entry.kind !== 'event' &&
                entry.resultCode === undefined &&
                (entry.kind !== 'response' || entry.code === OK || busy(entry))
        )

    const finishCall = (entry: DiagnosticEntry & { callId: string }) => {
        const work = held.get(entry.callId) ?? []
        held.delete(entry.callId)
        const succeeded = !inFull.delete(entry.callId) && !entry.failed && entry.call?.outcome === 'ok'
        if (succeeded && entry.call?.operation === 'getLiveViewFrame') markFrameRetries(work, busy)
        const foldable = succeeded && okWork(work)
        const key = foldable
            ? JSON.stringify([entry.call?.operation, entry.call?.surface, entry.call?.arguments ?? [], entry.sessionId])
            : undefined
        repeat('call', key, [...work, entry], entry)
    }
    const finishTransaction = (entries: DiagnosticEntry[]) => {
        const command = entries.find(entry => entry.kind === 'command')
        const response = entries.at(-1)!
        const foldable =
            command !== undefined && response.code === OK && entries.every(entry => !entry.failed && entry.resultCode === undefined)
        const key = foldable
            ? JSON.stringify([command.code, entries.filter(entry => entry.kind === 'data').map(entry => entry.bytes), response.sessionId])
            : undefined
        repeat('background', key, entries, command ?? response)
    }
    const background = (entry: DiagnosticEntry) => {
        const transactionId = entry.transactionId
        if (transactionId === undefined || entry.kind === 'event') return record(entry)
        if (entry.protocol !== undefined || entry.failed) {
            // Evidence of what a request asked for, or a failure: never a repeat. Its transaction is recorded as it was.
            const waiting = transactions.get(transactionId) ?? []
            transactions.delete(transactionId)
            if (waiting.length || entry.failed) end('background')
            for (const work of waiting) record(work)
            return record(entry)
        }
        const previous = transactions.get(transactionId)
        if (previous && (entry.kind === 'command' || previous.length >= MAXIMUM_HELD_ENTRIES)) {
            // A new command under a held transaction's id (or a transaction too long to be a poll): the held one is
            // over without the response a repeat needs, so it is recorded as it was.
            transactions.delete(transactionId)
            end('background')
            for (const work of previous) record(work)
        }
        const entries = transactions.get(transactionId) ?? []
        entries.push(entry)
        transactions.set(transactionId, entries)
        if (entry.kind === 'response') {
            transactions.delete(transactionId)
            return finishTransaction(entries)
        }
        if (transactions.size > MAXIMUM_HELD_TRANSACTIONS) {
            // A command that never had its response: record the oldest as it was.
            const [oldest, waiting] = transactions.entries().next().value!
            transactions.delete(oldest)
            end('background')
            for (const work of waiting) record(work)
        }
    }

    return {
        record(entry: DiagnosticEntry) {
            if (entry.kind === 'call' && entry.callId) return finishCall(entry as DiagnosticEntry & { callId: string })
            if (!entry.callId) return background(entry)
            if (inFull.has(entry.callId)) return record(entry)
            const entries = held.get(entry.callId) ?? []
            if (entries.length >= MAXIMUM_HELD_ENTRIES || entry.failed) {
                // Too much or failed work: this call is recorded in full, in order.
                held.delete(entry.callId)
                if (inFull.size >= 1024) inFull.clear()
                inFull.add(entry.callId)
                end('call')
                for (const work of entries) record(work)
                return record(entry)
            }
            entries.push(entry)
            held.set(entry.callId, entries)
        },
        /**
         * Records what has been counted so far and keeps the runs going, as before an upload. A background command
         * still waiting for its response is recorded as it is: an upload never waits on the camera.
         */
        checkpoint() {
            summarize(runs.call)
            summarize(runs.background)
            if (transactions.size) end('background')
            for (const entries of transactions.values()) for (const work of entries) record(work)
            transactions.clear()
        },
        /** Records everything still held and the runs' summaries and ends the runs, as on detach. */
        flush() {
            end('call')
            end('background')
            for (const entries of held.values()) for (const work of entries) record(work)
            for (const entries of transactions.values()) for (const work of entries) record(work)
            held.clear()
            transactions.clear()
            inFull.clear()
        },
    }
}
