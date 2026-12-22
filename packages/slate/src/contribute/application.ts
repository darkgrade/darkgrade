import {
    BATCH_SCHEMA,
    MAXIMUM_BATCH_CAMERAS,
    NOTICE_VERSION,
    validateBatch,
    type DiagnosticBatch,
} from '@contribute/batch'
import { foldRepeatedCalls } from '@contribute/fold'
import { environmentDisabled, newContribution, observeTransport, type CameraTransport } from '@contribute/observe'
import { protocolPropertiesAdded20261202 } from '@contribute/protocol-properties'
import {
    busyReply,
    INSTALLATION_KEY,
    isLegacyArgumentText,
    installationIdOf,
    installationKey,
    MAXIMUM_BODY_BYTES,
    MAXIMUM_ENTRIES,
    redactMessage,
    validateContribution,
    type CameraContext,
    type Contribution,
    type DiagnosticEntry,
} from '@contribute/schema'
import { concatenateBytes } from '@ptp/datasets/codecs/byte-sequence'

export interface InstallationState {
    enabled: boolean
    noticeVersion: string
    installKey?: string
    collectorOrigin?: string
    withdrawalPending: boolean
    /** Generated locally before any network request. Never derived from hardware. */
    installationId?: string
    enrollmentKey?: string
    registrationPending?: boolean
}
/** The application must store credentials securely and serialize access across its own processes. */
export interface InstallationStore {
    read(): Promise<InstallationState | null>
    write(state: InstallationState): Promise<void>
    current?(): InstallationState | null
}
export interface ApplicationDiagnosticsOptions {
    endpoint: string
    store: InstallationStore
    localRecord?(camera: CameraContext, entry: DiagnosticEntry): void
    disabled?: () => boolean
    fetch?: typeof fetch
    flushIntervalMilliseconds?: number
    requestTimeoutMilliseconds?: number
}
type FlushResult = 'sent' | 'empty' | 'disabled' | 'retry' | 'rejected'
const STATE_KEYS = [
    ...['enabled', 'noticeVersion', 'installKey', 'collectorOrigin', 'withdrawalPending'],
    ...['installationId', 'enrollmentKey', 'registrationPending'],
]
export function validateInstallationState(state: unknown): asserts state is InstallationState {
    const value = state as InstallationState
    if (
        !value ||
        typeof value !== 'object' ||
        Array.isArray(value) ||
        Object.keys(value).some(key => !STATE_KEYS.includes(key)) ||
        typeof value.enabled !== 'boolean' ||
        typeof value.noticeVersion !== 'string' ||
        typeof value.withdrawalPending !== 'boolean' ||
        (value.installKey !== undefined && !INSTALLATION_KEY.test(value.installKey)) ||
        (value.registrationPending !== undefined && typeof value.registrationPending !== 'boolean') ||
        (value.enrollmentKey !== undefined && !INSTALLATION_KEY.test(value.enrollmentKey)) ||
        (value.installationId !== undefined &&
            !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value.installationId)) ||
        (value.collectorOrigin !== undefined && typeof value.collectorOrigin !== 'string')
    )
        throw new Error('Invalid diagnostics settings; restore preferences before enabling collection')
}
/** Protocol evidence an older collector validates; later types are Telemetry's request and response detail. */
const LEGACY_PROTOCOL_TYPES = new Set(['inventory', 'unknown', 'state-snapshot', 'property-write', 'descriptor', 'property-value', 'unrecognized-value', 'benchmark'])
/** An entry as an older collector accepts it, or undefined when it has nothing such a collector knows. */
function legacyEntry(entry: DiagnosticEntry): DiagnosticEntry | undefined {
    if (entry.kind === 'call' || entry.kind === 'attach') return
    if (entry.protocol && !LEGACY_PROTOCOL_TYPES.has(entry.protocol.type)) return
    const { callId: _callId, commandCode: _commandCode, resultCode: _resultCode, ...rest } = entry
    if (rest.protocol?.type !== 'property-write') return rest
    const { prior: _prior, priorAgeMilliseconds: _age, ...protocol } = rest.protocol
    return { ...rest, protocol }
}
/**
 * The batch as a collector older than public-call records, command codes and request evidence
 * accepts it, or undefined when it has none of them.
 */
function legacyBatch(batch: DiagnosticBatch): DiagnosticBatch | undefined {
    const contributions = batch.contributions.map(camera => ({
        ...camera,
        entries: camera.entries.flatMap(entry => legacyEntry(entry) ?? []),
    }))
    if (JSON.stringify(contributions) === JSON.stringify(batch.contributions)) return
    return { ...batch, contributions: contributions.filter(camera => camera.entries.length || camera.droppedEntries) }
}

/** Whether protocol evidence is about a property a collector from before 2026-12-02 does not know. */
const addedProperty = (vendorId: number, property: number) => protocolPropertiesAdded20261202[vendorId]?.includes(property) ?? false

/** An entry as a collector from before 2026-12-02 accepts it, or undefined when it is about a property that collector does not know. */
function entryBefore20261202(entry: DiagnosticEntry): DiagnosticEntry | undefined {
    const protocol = entry.protocol
    if (protocol && 'property' in protocol && protocol.type !== 'warning-status' && addedProperty(protocol.vendorId, protocol.property)) return
    if (protocol?.type === 'state-snapshot')
        return { ...entry, protocol: { ...protocol, settings: protocol.settings.filter(setting => !addedProperty(protocol.vendorId, setting.property)) } }
    if (entry.kind !== 'call' || !entry.call) return entry
    const { arguments: args, error } = entry.call
    return {
        ...entry,
        call: {
            ...entry.call,
            // Values that collector's argument rule refuses (Nikon's `Fine★`, long Canon record labels) are kept by type only.
            ...(args && { arguments: args.map(({ value, ...argument }) => ({ ...argument, ...(value !== undefined && (typeof value !== 'string' || isLegacyArgumentText(value)) && { value }) })) }),
            ...(error && { error: { ...error, ...(error.message !== undefined && { message: redactMessage(error.message, true) }) } }),
        },
    }
}

/** A collector without setup stages can still accept the rest of the batch. */
function withoutSetup(batch: DiagnosticBatch): DiagnosticBatch | undefined {
    if (!batch.contributions.some(camera => camera.entries.some(entry => entry.kind === 'setup'))) return
    const contributions = batch.contributions.map(camera => ({ ...camera, entries: camera.entries.filter(entry => entry.kind !== 'setup') }))
    return { ...batch, contributions: contributions.filter(camera => camera.entries.length || camera.droppedEntries) }
}

/**
 * The batch as a collector from before 2026-12-02 accepts it, or undefined when it has nothing that
 * collector refuses: evidence of the properties added then, wider argument text, and frame sizes in messages.
 */
function before20261202(batch: DiagnosticBatch): DiagnosticBatch | undefined {
    const contributions = batch.contributions.map(camera => ({ ...camera, entries: camera.entries.flatMap(entry => entryBefore20261202(entry) ?? []) }))
    if (JSON.stringify(contributions) === JSON.stringify(batch.contributions)) return
    return { ...batch, contributions: contributions.filter(camera => camera.entries.length || camera.droppedEntries) }
}

/** The batch without counted repeats (Slate 2026-12-01), or undefined when it has none: each summary stays a plain call. */
function withoutRepeats(batch: DiagnosticBatch): DiagnosticBatch | undefined {
    if (!batch.contributions.some(camera => camera.entries.some(entry => entry.repeated !== undefined))) return
    return {
        ...batch,
        contributions: batch.contributions.map(camera => ({
            ...camera,
            entries: camera.entries.map(({ repeated: _repeated, ...entry }) => entry),
        })),
    }
}

/** The batch without the camera results inside OK responses (Slate 2026-11-26), or undefined when it has none. */
function withoutResultCodes(batch: DiagnosticBatch): DiagnosticBatch | undefined {
    if (!batch.contributions.some(camera => camera.entries.some(entry => entry.resultCode !== undefined))) return
    return {
        ...batch,
        contributions: batch.contributions.map(camera => ({
            ...camera,
            entries: camera.entries.map(({ resultCode: _resultCode, ...entry }) => entry),
        })),
    }
}
/**
 * The steps down for an older collector, newest field first: each gives the batch as a collector
 * before that field accepts it, or undefined when the batch has nothing it would remove. A collector
 * that rejects only the newest field keeps everything older (command codes, calls, request evidence).
 */
const STEPS_DOWN: readonly ((batch: DiagnosticBatch) => DiagnosticBatch | undefined)[] = [withoutSetup, before20261202, withoutRepeats, withoutResultCodes, legacyBatch]
/** The batch with the first `steps` steps down applied. */
function steppedDown(batch: DiagnosticBatch, steps: number): DiagnosticBatch {
    return STEPS_DOWN.slice(0, steps).reduce((lowered, step) => step(lowered) ?? lowered, batch)
}

/** Create once per application process and observe every camera through this shared queue. */
export async function createApplicationDiagnostics(options: ApplicationDiagnosticsOptions) {
    const url = new URL(options.endpoint)
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.pathname !== '/')
        throw new Error('A credential-free HTTPS collector origin is required')
    const interval = options.flushIntervalMilliseconds ?? 30_000
    const timeout = options.requestTimeoutMilliseconds ?? 10_000
    const within = (value: number, minimum: number, maximum: number) =>
        Number.isSafeInteger(value) && value >= minimum && value <= maximum
    if (!within(interval, 1000, 3_600_000) || !within(timeout, 1, 60_000)) throw new Error('Invalid diagnostics timing')
    const request = options.fetch ?? fetch
    const saved = await options.store.read()
    if (saved !== null) validateInstallationState(saved)
    let state: InstallationState = saved
        ? structuredClone(saved)
        : { enabled: true, noticeVersion: '', withdrawalPending: false }
    if ((state.installKey || state.registrationPending) && state.collectorOrigin !== url.origin)
        throw new Error('Installation credential belongs to another collector')
    state.collectorOrigin = url.origin
    let closed = false,
        epoch = 0,
        count = 0,
        queueBytes = 0,
        dropped = 0,
        retryAt = 0
    let storageError = false,
        // How many steps down this collector needed, remembered for the process.
        collectorSteps = 0,
        lastError: string | null = null
    const queue = new Map<string, Contribution>()
    let pending: DiagnosticBatch | undefined
    /** Each observed connection's counted repeats, recorded into the queue before every upload. */
    const foldings = new Set<ReturnType<typeof foldRepeatedCalls>>()
    let inFlight: Promise<FlushResult> | undefined
    let withdrawal: Promise<void> | undefined
    let writes = Promise.resolve()
    const requests = new Set<AbortController>()
    const adoptSaved = (latest: InstallationState, overrides: Partial<InstallationState> = {}) => {
        if ((latest.installKey || latest.registrationPending) && latest.collectorOrigin !== url.origin)
            throw new Error('Collector changed')
        state = { ...latest, collectorOrigin: url.origin, ...overrides }
    }
    const persist = (value = state) => {
        const snapshot = structuredClone(value)
        const write = writes.catch(() => {}).then(() => options.store.write(snapshot))
        writes = write.catch(error => {
            storageError = true
            state.enabled = false
            lastError = 'Saving diagnostics preferences failed'
            throw error
        })
        return writes
    }
    const enabled = () => {
        try {
            const latest = options.store.current?.()
            return (
                !closed &&
                !storageError &&
                state.enabled &&
                !state.withdrawalPending &&
                !environmentDisabled() &&
                (latest?.enabled ?? true) &&
                !(latest?.withdrawalPending ?? false) &&
                !(options.disabled?.() ?? false)
            )
        } catch {
            return false
        }
    }
    const clear = () => {
        queue.clear()
        count = 0
        queueBytes = 0
        pending = undefined
        dropped = 0
    }
    const cancel = () => {
        for (const controller of requests) controller.abort()
        clear()
    }
    const call = async (path: string, method: string, body?: unknown, key?: string) => {
        const controller = new AbortController()
        requests.add(controller)
        const timer = setTimeout(() => controller.abort(), timeout)
        try {
            const response = await request(`${url.origin}${path}`, {
                method,
                headers: {
                    ...(body !== undefined && { 'content-type': 'application/json' }),
                    ...(key && { authorization: `Bearer ${key}` }),
                },
                ...(body !== undefined && { body: JSON.stringify(body) }),
                signal: controller.signal,
                redirect: 'error',
                credentials: 'omit',
            })
            const reader = response.body?.getReader()
            if (!reader) throw new Error('Empty telemetry response')
            const chunks: Uint8Array[] = []
            let length = 0
            try {
                for (;;) {
                    const item = await reader.read()
                    if (item.done) break
                    length += item.value.length
                    if (length > 32_768) throw new Error('Oversized telemetry response')
                    chunks.push(item.value)
                }
            } finally {
                await reader.cancel().catch(() => {})
                reader.releaseLock()
            }
            const text = new TextDecoder('utf-8', { fatal: true }).decode(concatenateBytes(chunks))
            let data: any
            try {
                data = JSON.parse(text)
            } catch {
                throw new Error('Invalid telemetry response')
            }
            return { response, data }
        } finally {
            clearTimeout(timer)
            requests.delete(controller)
        }
    }
    const enroll = async (generation: number) => {
        if (state.installKey) return state.installKey
        if (!state.enrollmentKey) {
            state.installationId ??= crypto.randomUUID()
            const bytes = crypto.getRandomValues(new Uint8Array(32))
            const secret = btoa(String.fromCharCode(...bytes))
                .replaceAll('+', '-')
                .replaceAll('/', '_')
                .replace(/=+$/, '')
            state.enrollmentKey = installationKey(state.installationId, secret)
            await persist()
        }
        state.registrationPending = true
        await persist()
        const { response, data } = await call('/v2/installations', 'POST', {
            noticeVersion: NOTICE_VERSION,
            installKey: state.enrollmentKey,
        })
        if (
            !response.ok ||
            !INSTALLATION_KEY.test(data.installKey) ||
            data.installKey !== state.enrollmentKey ||
            data.noticeVersion !== NOTICE_VERSION
        )
            throw new Error('Diagnostics enrollment unavailable')
        if (generation !== epoch || !enabled()) return undefined
        state.installKey = data.installKey
        state.installationId = installationIdOf(data.installKey)
        delete state.enrollmentKey
        state.registrationPending = false
        await persist() // Never upload with an identity the application cannot retain for withdrawal.
        if (generation !== epoch || !enabled()) return undefined
        return state.installKey
    }
    const send = async (): Promise<FlushResult> => {
        if (options.store.current) {
            try {
                const latest = await options.store.read()
                if (latest) {
                    validateInstallationState(latest)
                    const sameInstallation = latest.installationId === state.installationId
                    adoptSaved(latest)
                    if (!sameInstallation) {
                        epoch++
                        clear()
                    }
                }
            } catch {
                storageError = true
                state.enabled = false
                lastError = 'Telemetry settings could not be reloaded'
            }
        }
        if (!enabled()) {
            clear()
            return 'disabled'
        }
        for (const folding of foldings) folding.checkpoint()
        if (!pending && !count) return 'empty'
        if (Date.now() < retryAt) return 'retry'
        const generation = epoch
        if (!pending) {
            pending = { schema: BATCH_SCHEMA, id: crypto.randomUUID(), contributions: [...queue.values()] }
            queue.clear()
            count = 0
            queueBytes = 0
        }
        pending = steppedDown(pending, collectorSteps)
        if (!pending.contributions.length) {
            pending = undefined
            return 'empty'
        }
        const batch = pending
        try {
            validateBatch(batch)
            if (new TextEncoder().encode(JSON.stringify(batch)).length > MAXIMUM_BODY_BYTES)
                throw new Error('Diagnostic batch too large')
        } catch {
            pending = undefined
            return 'rejected'
        }
        try {
            const key = await enroll(generation)
            if (!key || generation !== epoch || !enabled()) return 'disabled'
            const { response, data } = await call('/v2/batches', 'POST', batch, key)
            if (generation !== epoch || !enabled()) return 'disabled'
            if ([401, 403, 410].includes(response.status)) {
                state.enabled = false
                clear()
                lastError = 'Diagnostics enrollment is no longer active'
                await persist()
                return 'disabled'
            }
            if ([400, 404, 405, 409, 413, 415, 422].includes(response.status)) {
                // An older collector rejects the whole batch: send it again one step down (the newest
                // field first), and leave out from now on only what this collector needed left out.
                while (collectorSteps < STEPS_DOWN.length) {
                    const lowered = STEPS_DOWN[collectorSteps++](batch)
                    if (lowered) {
                        pending = lowered
                        return send()
                    }
                }
                pending = undefined
                lastError = 'Collector rejected this diagnostic batch'
                return 'rejected'
            }
            if (!response.ok) {
                const seconds = Number(response.headers.get('retry-after'))
                retryAt =
                    Date.now() + (Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, 86_400) * 1000 : 60_000)
                lastError =
                    response.status === 429 && data?.error === 'Daily batch limit reached'
                        ? 'Daily diagnostics upload limit reached'
                        : 'Upload will retry'
                return 'retry'
            }
            pending = undefined
            lastError = null
            return 'sent'
        } catch {
            lastError = storageError ? lastError : 'Upload will retry'
            retryAt = Date.now() + 60_000
            return enabled() && generation === epoch ? 'retry' : 'disabled'
        }
    }
    const flush = () =>
        (inFlight ??= send().finally(() => {
            inFlight = undefined
        }))
    const retryWithdrawal = () =>
        (withdrawal ??= (async () => {
            if (!state.withdrawalPending || closed) return
            await writes.catch(() => {})
            const key = state.installKey ?? (state.registrationPending ? state.enrollmentKey : undefined)
            if (!key) {
                const next = { ...state, withdrawalPending: false }
                await persist(next)
                state = next
                lastError = null
                return
            }
            const { response, data } = await call('/v2/installation', 'DELETE', undefined, key)
            if (!response.ok || data.revoked !== true)
                throw new Error(
                    `Deletion didn't finish (${typeof data?.error === 'string' ? data.error : `HTTP ${response.status}`}); it retries every ${Math.round(interval / 1000)} seconds`
                )
            const next = { ...state, withdrawalPending: data.deletionPending !== false }
            if (!next.withdrawalPending) {
                delete next.installKey
                delete next.enrollmentKey
                next.registrationPending = false
            }
            await persist(next)
            state = next
            lastError = state.withdrawalPending ? 'Deletion pending; the service will retry' : null
        })()
            .catch(error => {
                lastError = error instanceof Error ? error.message : 'Deletion must be retried'
                throw error
            })
            .finally(() => {
                withdrawal = undefined
            }))
    const timer = setInterval(() => {
        if (state.withdrawalPending) void retryWithdrawal().catch(() => {})
        else void flush().catch(() => {})
    }, interval)
    ;(timer as unknown as { unref?: () => void }).unref?.()
    if (state.withdrawalPending) void retryWithdrawal().catch(() => {})
    const contactCall = async (method: string, body?: unknown) => {
        if (method === 'POST' && !enabled()) throw new Error('Turn on sharing to link an email')
        // Explicit contact enrollment need not wait for the first camera operation.
        if (method === 'POST' && !state.installKey) await enroll(epoch)
        if (closed || !state.installKey || state.withdrawalPending || (method === 'POST' && !enabled()))
            throw new Error('Turn on sharing to link an email')
        const { response, data } = await call('/v2/contact', method, body, state.installKey)
        if (!response.ok)
            throw new Error(
                typeof data?.error === 'string' ? data.error : `Email request failed (HTTP ${response.status})`
            )
        return data
    }
    const append = (camera: CameraContext, entry: DiagnosticEntry) => {
        // A failed connection can have exactly the same unknown camera context as setup.
        // Keep protocol observations out of the setup contribution even in that case.
        const group = (entry.kind === 'setup' ? 'setup:' : '') + JSON.stringify(camera)
        if (entry.kind === 'setup' && !enabled()) {
            clear()
            return
        }
        try {
            options.localRecord?.(camera, entry)
        } catch {
            /* Local diagnostics cannot break camera control. */
        }
        if (!enabled()) {
            // A preference changed in another process must also discard previously queued
            // sharing data, even if sharing is restored before the next interval.
            clear()
            return
        }
        const entryBytes = new TextEncoder().encode(JSON.stringify(entry)).length + 1
        const groupBytes = queue.has(group) ? 0 : new TextEncoder().encode(group).length + 512
        if (
            count >= MAXIMUM_ENTRIES ||
            queueBytes + entryBytes + groupBytes > MAXIMUM_BODY_BYTES - 1024 ||
            (!queue.has(group) && queue.size >= MAXIMUM_BATCH_CAMERAS)
        ) {
            dropped = Math.min(Number.MAX_SAFE_INTEGER, dropped + 1)
            const previous = queue.get(group)
            if (previous) previous.droppedEntries = Math.min(Number.MAX_SAFE_INTEGER, previous.droppedEntries + 1)
            return
        }
        let contribution = queue.get(group)
        if (!contribution) {
            contribution = newContribution(camera, [])
            queue.set(group, contribution)
        }
        contribution.entries.push(entry)
        count++
        queueBytes += entryBytes + groupBytes
        // Flush a busy camera session before the interval fills the bounded batch.
        // Never await cloud I/O from a camera operation.
        if (count >= 800 || queueBytes >= MAXIMUM_BODY_BYTES * 0.8) void flush().catch(() => {})
    }
    const adopt = (unidentified: CameraContext, camera: CameraContext, sessionId: string) => {
        const source = queue.get(JSON.stringify(unidentified))
        if (!source) return
        const group = JSON.stringify(camera)
        if (!queue.has(group) && queue.size >= MAXIMUM_BATCH_CAMERAS) return
        const moved = source.entries.filter(entry => entry.sessionId === sessionId)
        if (!moved.length) return
        source.entries = source.entries.filter(entry => entry.sessionId !== sessionId)
        if (!source.entries.length && !source.droppedEntries) queue.delete(JSON.stringify(unidentified))
        let target = queue.get(group)
        if (!target) {
            target = newContribution(structuredClone(camera), [])
            queue.set(group, target)
            queueBytes += new TextEncoder().encode(group).length + 512
        }
        target.entries.unshift(...moved)
    }
    return {
        enabled,
        /** Discard an in-flight attempt even if sharing is turned back on before it finishes. */
        sharingGuard() {
            const generation = epoch
            return () => generation === epoch && enabled()
        },
        status: () => ({
            enabled: enabled(),
            sharingEnabled: options.store.current?.()?.enabled ?? state.enabled,
            installationId: state.installationId ?? (state.installKey && installationIdOf(state.installKey)) ?? null,
            enrolled: !!state.installKey,
            withdrawalPending: state.withdrawalPending,
            queuedEntries:
                count + (pending?.contributions.reduce((sum, camera) => sum + camera.entries.length, 0) ?? 0),
            droppedEntries: dropped,
            error: lastError,
        }),
        record(camera: CameraContext, entry: DiagnosticEntry) {
            if (closed || storageError) return
            validateContribution(newContribution(camera, [entry]))
            append(structuredClone(camera), structuredClone(entry))
        },
        observe<Device, Kind extends string>(
            source: CameraTransport<Device, Kind>,
            context: CameraContext,
            options: { callId?: () => string | undefined } = {}
        ) {
            const checked = (value: CameraContext) => {
                const camera = structuredClone(value)
                validateContribution(newContribution(camera, []))
                return camera
            }
            let camera = checked(context)
            const folding = foldRepeatedCalls(entry => append(camera, entry), entry => busyReply(entry, camera.manufacturer))
            foldings.add(folding)
            const observer = observeTransport(
                source,
                () => !closed && !storageError,
                folding.record,
                () => epoch,
                () => camera,
                options.callId
            )
            return {
                ...observer,
                record: (entry: DiagnosticEntry) => {
                    validateContribution(newContribution(camera, [entry]))
                    observer.record(entry)
                },
                detach: () => {
                    observer.detach()
                    folding.flush()
                    foldings.delete(folding)
                },
                identify: (context: CameraContext) => {
                    const previous = camera
                    camera = checked(context)
                    // A connection's first commands precede its identity read. Once this same
                    // session identifies the camera, its still-queued entries take that identity.
                    if (previous.model === 'Unknown' && camera.model !== 'Unknown')
                        adopt(previous, camera, observer.session())
                },
            }
        },
        flush,
        async setConsent(value: boolean) {
            if (typeof value !== 'boolean') throw new Error('Diagnostics preference must be boolean')
            if (options.store.current) {
                await writes.catch(() => {})
                const latest = await options.store.read()
                if (latest) adoptSaved(latest)
            }
            if (value && state.withdrawalPending) throw new Error('Finish withdrawal before enrolling again')
            const generation = ++epoch
            state.enabled = false
            cancel()
            const next = { ...state, enabled: value }
            if (value && !next.installKey && !next.enrollmentKey) next.installationId = crypto.randomUUID()
            await persist(next)
            if (generation !== epoch || closed) return
            state = next
            storageError = false
            lastError = null
        },
        async withdraw() {
            if (state.withdrawalPending) return retryWithdrawal()
            epoch++
            state.enabled = false
            state.withdrawalPending = true
            cancel()
            if (options.store.current) {
                await writes.catch(() => {})
                let latest: InstallationState | null = null
                try {
                    latest = await options.store.read()
                } catch {
                    /* Keep the in-memory key if disk state is damaged. */
                }
                if (latest) adoptSaved(latest, { enabled: false, withdrawalPending: true })
            }
            // A local storage failure must not prevent revoking the server-side credential.
            let failure: unknown
            try {
                await persist()
            } catch (error) {
                failure = error
            }
            await retryWithdrawal()
            if (failure) throw failure
        },
        retryWithdrawal,
        requestContact: (email: string, credit?: { name: string; publish: true }) =>
            contactCall('POST', { email, ...(credit && { credit }) }),
        removeContact: () => contactCall('DELETE'),
        async contactStatus() {
            if (!state.installKey || closed) return null
            const { response, data } = await call('/v2/installation', 'GET', undefined, state.installKey)
            if (!response.ok)
                throw new Error(
                    typeof data?.error === 'string' ? data.error : `Email status unavailable (HTTP ${response.status})`
                )
            return data.contact as {
                email: string
                verified: boolean
                pendingEmail?: string
                credit: { name: string; publish: true } | null
            } | null
        },
        close() {
            closed = true
            epoch++
            cancel()
            clearInterval(timer)
        },
    }
}
