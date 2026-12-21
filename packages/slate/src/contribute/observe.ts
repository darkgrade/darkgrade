import { PTPError } from '@core/ptp-errors'
import { DISCLOSURE, SCHEMA, type CameraContext, type Contribution, type DiagnosticEntry } from '@contribute/schema'
import { CONTAINER_HEADER_BYTES, ContainerType, readContainerHeader } from '@ptp/container'

export function newContribution(camera: CameraContext, entries: DiagnosticEntry[], droppedEntries = 0): Contribution {
    return { schema: SCHEMA, disclosure: DISCLOSURE, id: crypto.randomUUID(), camera, entries, droppedEntries }
}

export function environmentDisabled() {
    const environment = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env
    return environment?.DARKGRADE_CONTRIBUTIONS === '0' || environment?.DO_NOT_TRACK === '1'
}

export interface CameraEvent {
    code: number
    transactionId: number
    parameters: number[]
}
/** Structural compatibility with Darkgrade Slate, without loading its USB/native dependencies. */
export interface CameraTransport<Device = unknown, Kind extends string = string> {
    connect(device?: Device): Promise<void>
    disconnect(): Promise<void>
    send(bytes: Uint8Array, session: number, transaction: number): Promise<void>
    receive(length: number, session: number, transaction: number): Promise<Uint8Array>
    classRequestReset(): Promise<void>
    resetPort?(): Promise<void>
    isConnected(): boolean
    isLittleEndian(): boolean
    getType(): Kind
    on?(listener: (event: CameraEvent) => void): void
    off?(listener: (event: CameraEvent) => void): void
}

/** Read only a complete normalized PTP container header. Never retain payloads or parameters. */
const containerKinds: Partial<Record<number, DiagnosticEntry['kind']>> = {
    [ContainerType.COMMAND]: 'command',
    [ContainerType.DATA]: 'data',
    [ContainerType.RESPONSE]: 'response',
    [ContainerType.EVENT]: 'event',
}
function header(bytes: Uint8Array): Pick<DiagnosticEntry, 'kind' | 'code' | 'transactionId'> {
    if (bytes.byteLength < CONTAINER_HEADER_BYTES) return { kind: 'unknown' }
    const { length, type, code, transactionId } = readContainerHeader(bytes)
    if (length !== bytes.byteLength) return { kind: 'unknown' }
    const kind = containerKinds[type]
    return kind ? { kind, code, transactionId } : { kind: 'unknown' }
}

const STANDARD_OPERATION_NAMES: Readonly<Record<number, string>> = {
    0x1001: 'get_device_info',
    0x1004: 'get_storage_ids',
    0x1005: 'get_storage_info',
    0x1007: 'get_object_handles',
    0x1008: 'get_object_info',
    0x1009: 'get_object',
    0x101b: 'get_partial_object',
}
const SONY_OPERATION_NAMES: Readonly<Record<number, string>> = {
    0x9211: 'sony_partial_object',
    0x9212: 'sony_transfer_mode',
    0x923c: 'sony_card_index',
    0x923e: 'sony_card_preview',
}

// Failed reads have no response header. Keep a fixed label for the camera operation that
// was in flight, without recording its property, mode, object identifier or arguments.
function failedOperationName(manufacturer: string, code: number) {
    if (/^nikon\b/i.test(manufacturer)) {
        if (code === 0x943a) return 'nikon_get_device_prop_desc_ex'
        if (code === 0x944c) return 'nikon_get_command_feature'
        if (code === 0x90c2) return 'nikon_change_camera_mode'
        if (code === 0x9428) return 'nikon_live_view_frame'
    }
    if (/^canon\b/i.test(manufacturer)) {
        if (code === 0x9114) return 'canon_set_remote_mode'
        if (code === 0x9116) return 'canon_get_event'
    }
}

/** Fixed labels only: inspect Sony's reserved live-view handle without retaining object IDs or other parameters. */
function operationName(bytes: Uint8Array, manufacturer: string): string | undefined {
    const fields = header(bytes)
    if (fields.kind !== 'command') return
    if (/^sony(?:\b|$)/i.test(manufacturer)) {
        if (
            fields.code === 0x1009 &&
            bytes.byteLength === 16 &&
            new DataView(bytes.buffer, bytes.byteOffset + 12, 4).getUint32(0, true) === 0xffffc002
        )
            return 'sony_live_view_frame'
        return SONY_OPERATION_NAMES[fields.code ?? 0] ?? STANDARD_OPERATION_NAMES[fields.code ?? 0]
    }
    return STANDARD_OPERATION_NAMES[fields.code ?? 0]
}

/**
 * Commands whose OK response carries the camera's own result in its first parameter, by
 * manufacturer: Canon's RemoteReleaseOn (0x9128) answers OK with its AF/shutter result (1: it could
 * not focus; EDSDK's TAKE_PICTURE list), Nikon's navigation service (0x94FD) with its inner response.
 * Fixed status codes only: no other response parameter is ever read.
 */
const RESULT_COMMANDS: readonly { manufacturer: RegExp; commands: ReadonlySet<number> }[] = [
    { manufacturer: /^canon(?:\b|$)/i, commands: new Set([0x9128]) },
    { manufacturer: /^nikon(?:\b|$)/i, commands: new Set([0x94fd]) },
]

/** The result an OK response to such a command carries, when the container has one. */
function responseResult(bytes: Uint8Array, command: number, manufacturer: string): number | undefined {
    if (!RESULT_COMMANDS.some(entry => entry.manufacturer.test(manufacturer) && entry.commands.has(command))) return
    const fields = header(bytes)
    if (fields.kind !== 'response' || fields.code !== 0x2001 || bytes.byteLength < CONTAINER_HEADER_BYTES + 4) return
    return new DataView(bytes.buffer, bytes.byteOffset + CONTAINER_HEADER_BYTES, 4).getUint32(0, true)
}

/**
 * The diagnostics session of each connection, so an observer replacing another on the same transport
 * keeps it. `started` is false until the session's first entry: a connect, or the attach marker of
 * observation that began on a connection already open.
 */
const connectionSessions = new WeakMap<object, { id: string; started: boolean }>()

export function observeTransport<Device, Kind extends string>(
    source: CameraTransport<Device, Kind>,
    enabled: () => boolean,
    record: (entry: DiagnosticEntry) => void,
    generation: () => number,
    camera: () => Pick<CameraContext, 'manufacturer'> = () => ({ manufacturer: 'Unknown' }),
    /** The public call this work is part of, if the host knows one (see `ApiCall`). */
    callId: () => string | undefined = () => undefined
) {
    let detached = false
    let connection = connectionSessions.get(source) ?? { id: crypto.randomUUID(), started: !connected(source) }
    connectionSessions.set(source, connection)
    const listeners = new Set<(event: CameraEvent) => void>()
    /** Each command still waiting for its response, by transaction: its code and, when allowlisted, its name. */
    const pending = new Map<number, { code: number; operation?: string; generation: number; callId?: string }>()
    const caller = () => {
        try { return callId() } catch { return undefined }
    }
    const save = (entry: DiagnosticEntry, owner?: { callId?: string }) => {
        if (detached || !enabled()) return
        // Observation that began on a connection no observer saw open says so before its first entry,
        // rather than leaving a session that seems to start mid-connection.
        const attached = !connection.started && entry.kind !== 'connect'
        connection.started = true
        if (attached) save({ kind: 'attach', direction: 'lifecycle', bytes: 0, durationMilliseconds: 0, failed: false })
        try {
            const call = entry.callId ?? (owner ? owner.callId : caller())
            record({ ...entry, ...(call && { callId: call }), occurredAt: new Date().toISOString(), sessionId: connection.id })
        } catch {
            /* Diagnostics must not break camera cleanup. */
        }
    }
    const operation = async <Result>(
        direction: DiagnosticEntry['direction'],
        kind: DiagnosticEntry['kind'],
        run: () => Promise<Result>,
        { bytes, name, expectedTransaction }: { bytes?: Uint8Array; name?: string; expectedTransaction?: number } = {}
    ): Promise<Result> => {
        const started = performance.now()
        const epoch = generation()
        const collecting = !detached && enabled()
        const fields = collecting && bytes ? header(bytes) : { kind }
        const command = bytes !== undefined && fields.kind === 'command' && fields.transactionId !== undefined
        const request = expectedTransaction === undefined ? undefined : pending.get(expectedTransaction)
        // A frame request can still be in flight when Stop begins. Keep the caller from send through reply.
        const sender = command ? { callId: caller() } : undefined
        if (command) pending.delete(fields.transactionId!)
        try {
            const result = await run()
            if (collecting && epoch === generation()) {
                const completed = result instanceof Uint8Array ? header(result) : fields
                const answered = pending.get(completed.transactionId ?? -1)
                const owner = answered?.generation === epoch ? answered : undefined
                const label = command ? operationName(bytes!, camera().manufacturer) : owner?.operation
                if (command) {
                    if (pending.size >= 128) pending.delete(pending.keys().next().value!)
                    pending.set(fields.transactionId!, { ...sender, code: fields.code!, ...(label && { operation: label }), generation: epoch })
                }
                const answers = !command && owner && (completed.kind === 'data' || completed.kind === 'response')
                const resultCode =
                    answers && result instanceof Uint8Array ? responseResult(result, owner.code, camera().manufacturer) : undefined
                save({
                    ...fields,
                    ...((name ?? label) ? { operation: name ?? label } : {}),
                    ...(result instanceof Uint8Array && header(result)),
                    ...(answers && { commandCode: owner.code }),
                    ...(resultCode !== undefined && { resultCode }),
                    direction,
                    bytes: bytes?.byteLength ?? (result instanceof Uint8Array ? result.byteLength : 0),
                    durationMilliseconds: Math.min(3_600_000, Math.round(performance.now() - started)),
                    failed: false,
                }, sender ?? (answers ? owner : undefined))
                if (completed.kind === 'response' && completed.transactionId !== undefined)
                    pending.delete(completed.transactionId)
            }
            return result
        } catch (error) {
            if (collecting && epoch === generation()) {
                // A failed read has no container. Keep the requested transaction and its known label.
                const owner = request?.generation === epoch ? request : undefined
                const code = command ? fields.code : owner?.code
                const label = name ?? owner?.operation ?? (code === undefined ? undefined : failedOperationName(camera().manufacturer, code))
                save({
                    ...fields,
                    ...(expectedTransaction !== undefined && { transactionId: expectedTransaction }),
                    ...(label && { operation: label }),
                    direction,
                    bytes: bytes?.byteLength ?? (error instanceof PTPError ? error.receivedBytes ?? 0 : 0),
                    durationMilliseconds: Math.min(3_600_000, Math.round(performance.now() - started)),
                    failed: true,
                }, sender ?? owner)
            }
            throw error
        }
    }
    const onEvent = (event: CameraEvent) => {
        save({ kind: 'event', direction: 'in', code: event.code, bytes: 0, durationMilliseconds: 0, failed: false })
        for (const listener of listeners) listener(event)
    }
    source.on?.(onEvent)
    const transport: CameraTransport<Device, Kind> = {
        connect: device =>
            operation('lifecycle', 'connect', () => {
                connection = { id: crypto.randomUUID(), started: true }
                connectionSessions.set(source, connection)
                pending.clear()
                source.on?.(onEvent)
                return source.connect(device)
            }),
        disconnect: () =>
            operation('lifecycle', 'disconnect', async () => {
                try {
                    await source.disconnect()
                } finally {
                    pending.clear()
                }
            }),
        classRequestReset: () =>
            operation('lifecycle', 'reset', async () => {
                try {
                    await source.classRequestReset()
                } finally {
                    source.on?.(onEvent)
                }
            }),
        ...(source.resetPort && { resetPort: () => operation('lifecycle', 'reset', () => source.resetPort!()) }),
        send: (bytes, session, transaction) =>
            operation('out', 'unknown', () => source.send(bytes, session, transaction), { bytes }),
        receive: (length, session, transaction) =>
            operation('in', 'unknown', () => source.receive(length, session, transaction), { expectedTransaction: transaction }),
        isConnected: () => source.isConnected(),
        isLittleEndian: () => source.isLittleEndian(),
        getType: () => source.getType(),
        on: listener => void listeners.add(listener),
        off: listener => void listeners.delete(listener),
    }
    return {
        transport,
        session: () => connection.id,
        record: save,
        operation: <Result>(name: string, work: () => Promise<Result>) =>
            /^[a-z_]{1,40}$/.test(name) ? operation('lifecycle', 'command', work, { name }) : work(),
        detach: () => {
            detached = true
            source.off?.(onEvent)
            listeners.clear()
            pending.clear()
        },
    }
}

function connected(source: { isConnected?: () => boolean }) {
    try {
        return source.isConnected?.() === true
    } catch {
        return false
    }
}
