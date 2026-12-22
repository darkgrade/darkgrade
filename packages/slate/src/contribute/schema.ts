import { validateProtocol, type ProtocolEvidence } from '@contribute/protocol'
export const SCHEMA = 'darkgrade.diagnostics/v1'
export const DISCLOSURE = 'protocol-metadata-only/v1'
export const MAXIMUM_ENTRIES = 1000
export const MAXIMUM_BODY_BYTES = 256 * 1024

/** Retry warnings shared by client folding and Matrix export. Keep telemetry_event_busy in sync. */
export function busyReply(entry: Pick<DiagnosticEntry, 'kind' | 'code' | 'operation' | 'commandCode'>, manufacturer: string) {
    const { kind, code, operation, commandCode } = entry
    if (kind !== 'response' || code === undefined) return false
    if (code === 0x2019 || (code === 0xa102 && /^canon/i.test(manufacturer))) return true
    if (code >= 0xa200 && code <= 0xa202 && /^nikon/i.test(manufacturer)) return true
    if (operation !== 'live_view_retry') return false
    return (code === 0x200f && commandCode === 0x1009 && /^sony/i.test(manufacturer)) ||
        (code === 0xa00b && commandCode === 0x9428 && /^nikon/i.test(manufacturer))
}

export const SETUP_STAGES = ['pairing', 'wake', 'network-join', 'discovery', 'authentication', 'open'] as const
export interface SetupStage {
    method: 'bluetooth' | 'usb' | 'manual'
    stage: (typeof SETUP_STAGES)[number]
    outcome: 'ok' | 'error' | 'skipped' | 'unobserved'
}

export interface DiagnosticEntry {
    setup?: SetupStage
    protocol?: ProtocolEvidence
    operation?: string
    occurredAt?: string
    sessionId?: string
    transactionId?: number
    /** The public Camera call this entry belongs to: the `call` entry itself and the protocol work under it. */
    callId?: string
    /** Only on a `call` entry: which public operation was asked for, through which surface, and how it ended. */
    call?: ApiCall
    /**
     * `attach`: observation began on a connection that was already open, so the connection's
     * earlier work is not in this session.
     */
    kind: 'connect' | 'disconnect' | 'reset' | 'command' | 'response' | 'data' | 'event' | 'unknown' | 'call' | 'attach' | 'setup'
    direction: 'out' | 'in' | 'lifecycle'
    code?: number
    /** On `data` and `response` entries: the operation code of the command in the same transaction. */
    commandCode?: number
    /**
     * On an OK `response` to a command that carries the camera's own result (Canon's release, Nikon's
     * navigation service): that result, so a release the camera refused inside an OK is told apart.
     */
    resultCode?: number
    /**
     * On an OK `call` entry or a `command` entry: the identical calls or background transactions after a run's
     * first ones, counted instead of recorded (`contribute/fold.ts`): how many times, how many entries they would
     * have been, the bytes their work moved, the busy replies retried among them, and when the first happened.
     * The entry's duration is theirs together.
     */
    repeated?: Repeated
    bytes: number
    durationMilliseconds: number
    failed: boolean
}

export interface Repeated {
    times: number
    entries: number
    bytes: number
    busy?: number
    firstAt: string
    /** The counted work by kind (at most 16), so an export can count it as if each entry had been recorded. */
    work?: {
        kind: DiagnosticEntry['kind']
        direction: DiagnosticEntry['direction']
        operation?: string
        code?: number
        commandCode?: number
        count: number
        bytes: number
        durationMilliseconds: number
    }[]
}

/** One input of a public call. Values are kept only for switches, numbers, listed choices and setting values. */
export interface ApiCallArgument {
    name: string
    type: 'switch' | 'number' | 'choice' | 'text' | 'time' | 'object'
    value?: boolean | number | string
}
/** A failed call's typed error. `operation` is the method or setting id the error names. */
export interface ApiCallError {
    type: string
    operation?: string
    /** Slate's message with paths, addresses and long identifiers removed. */
    message?: string
    /** The PTP response code the camera answered, when the error came from one. */
    response?: number
    /** The class of the underlying transport or protocol error (`PTPTimeoutError`). */
    cause?: string
}
export const API_CALL_SURFACES = ['library', 'mcp', 'cli', 'studio'] as const
export const API_CALL_OUTCOMES = ['ok', 'unsupported', 'refused', 'outcome-unknown', 'invalid-input', 'error'] as const
/**
 * A public Camera operation as the caller asked for it: the operation table's name
 * (`setShutterSpeed`) with its MCP tool and CLI command, where it came from, and how it ended.
 * `attribution` says how its protocol entries were linked: by the call's own async context, or
 * (hosts without one) because it was the only call running.
 */
export interface ApiCall {
    operation: string
    tool: string
    command: string
    surface: (typeof API_CALL_SURFACES)[number]
    outcome: (typeof API_CALL_OUTCOMES)[number]
    attribution: 'async-context' | 'only-active-call'
    arguments?: ApiCallArgument[]
    error?: ApiCallError
}

export interface CameraContext {
    /** Versioned hash of the camera's manufacturer/model/serial. Never the installation identity or raw serial. */
    hardwareFingerprint?: string
    manufacturer: string
    model: string
    firmware: string
    revision: string
    dirty: boolean
    transport: 'usb' | 'ptp-ip' | 'wifi' | 'unknown' | 'sony-sdk'
    backend?: 'ptp' | 'vendor-api' | 'unknown'
    evidence: 'hardware' | 'synthetic'
}

export interface Contribution {
    schema: typeof SCHEMA
    disclosure: typeof DISCLOSURE
    id: string
    camera: CameraContext
    entries: DiagnosticEntry[]
    droppedEntries: number
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
export const isContributionId = (value: unknown): value is string => typeof value === 'string' && uuid.test(value)

/** An installation's credential, `dgi_<installation id>.<secret>`: the id (group 1) and its 43-character base64url secret (group 2). */
export const INSTALLATION_KEY = /^dgi_([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})\.([A-Za-z0-9_-]{43})$/
/** How long an emailed confirmation link works. */
export const CONTACT_CONFIRMATION_MILLISECONDS = 2 * 60 * 60_000
/** The same, in hours, for help and messages. */
export const CONTACT_CONFIRMATION_HOURS = CONTACT_CONFIRMATION_MILLISECONDS / 3_600_000

/** The credential for an installation id and its secret. */
export const installationKey = (installationId: string, secret: string) => `dgi_${installationId}.${secret}`
/** The installation id a credential carries. */
export const installationIdOf = (key: string) => key.slice('dgi_'.length, 'dgi_'.length + 36)
const integer = (value: unknown, maximum: number): value is number =>
    Number.isSafeInteger(value) && Number(value) >= 0 && Number(value) <= maximum
const keys = (value: unknown, allowed: string[]): value is Record<string, unknown> =>
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).every(key => allowed.includes(key))
const label = (value: unknown, maximum: number) =>
    typeof value === 'string' && value.length > 0 && value.length <= maximum && /^[\w .()+/-]+$/.test(value)

/**
 * A setting value as Slate spells it (`1/250`, `F2.8`, `IPB (Standard)`, Nikon's `Fine★`, a Canon movie
 * record's label), never a path. Before 2026-12-02 this allowed no `★` and 48 characters (`isLegacyArgumentText`).
 */
export const isSafeArgumentText = (value: unknown): value is string =>
    typeof value === 'string' &&
    /^[A-Za-z0-9 .,:;()+\-/·'"×%★]{1,80}$/.test(value) &&
    !/^[/\\]|\/\/|(?:\/[^/]*){2,}/.test(value)
/** Argument text as a collector from before 2026-12-02 accepts it. */
export const isLegacyArgumentText = (value: unknown): value is string =>
    isSafeArgumentText(value) && /^[A-Za-z0-9 .,:;()+\-/·'"×%]{1,48}$/.test(value)
const pathLike = /(?:[A-Za-z]:)?(?:[\\/][^\s\\/'"`]+){2,}/
const emailLike = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/
const identifierLike = /(?=[A-Za-z0-9]*(?:\d[A-Za-z0-9]*){4})\b[A-Za-z0-9]{7,}\b/
/** A frame size (`3840x2160`): a setting, not an identifier. */
const frameSizeLike = /^\d{3,5}x\d{3,5}$/
/**
 * Removes paths, addresses and long identifiers (serials, object ids) from an error message. Hex codes
 * stay, and frame sizes do too except in the `legacy` form an older collector checks (before 2026-12-02).
 */
export function redactMessage(message: string, legacy = false): string {
    if (/^\s*\{.*"(?:id|name)"\s*:/s.test(message)) return '[media]'
    const safe = message
        .replace(/\bptp:[^\s"']+/gi, '[media]')
        .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b(?::\d+)?/g, '[host]')
        .replace(/\[[\da-f:]+(?:%[\w.-]+)?\](?::\d+)?|(?:[\da-f]{0,4}:){2,}[\da-f]{0,5}(?:%[\w.-]+)?/gi, '[host]')
        .replace(/\b(ENOTFOUND|EAI_AGAIN|EHOSTDOWN|ECONNREFUSED|ENETUNREACH|EHOSTUNREACH) [\w.-]+(?::\d+)?/g, '$1 [host]')
    return storedMessage(safe, legacy)
}

// Stored v1 contributions must remain readable when client-side redaction gets stricter.
function storedMessage(message: string, legacy = false): string {
    return message
        .replace(/\s+/g, ' ')
        .trim()
        .replace(new RegExp(emailLike, 'g'), '[email]')
        .replace(new RegExp(pathLike, 'g'), '[path]')
        .replace(new RegExp(identifierLike, 'g'), (match: string) =>
            /^0x[0-9a-f]{4,8}$/i.test(match) || (!legacy && frameSizeLike.test(match)) ? match : '[id]'
        )
        .replace(/[^\x20-\x7e·–—…]/g, '?')
        .slice(0, 200)
}
const className = (value: unknown) => typeof value === 'string' && /^[A-Z][A-Za-z]{2,47}$/.test(value)
function validateApiCall(value: unknown): asserts value is ApiCall {
    if (
        !keys(value, ['operation', 'tool', 'command', 'surface', 'outcome', 'attribution', 'arguments', 'error']) ||
        typeof value.operation !== 'string' ||
        !/^[a-z][A-Za-z]{1,47}$/.test(value.operation) ||
        typeof value.tool !== 'string' ||
        !/^camera_[a-z_]{1,60}$/.test(value.tool) ||
        typeof value.command !== 'string' ||
        !/^darkgrade cameras?(?: [a-z-]{1,60})?$/.test(value.command) ||
        !API_CALL_SURFACES.includes(value.surface as ApiCall['surface']) ||
        !API_CALL_OUTCOMES.includes(value.outcome as ApiCall['outcome']) ||
        !['async-context', 'only-active-call'].includes(String(value.attribution))
    )
        throw new Error('Invalid API call')
    if (value.arguments !== undefined) {
        if (!Array.isArray(value.arguments) || value.arguments.length > 8) throw new Error('Invalid API call arguments')
        for (const argument of value.arguments)
            if (
                !keys(argument, ['name', 'type', 'value']) ||
                typeof argument.name !== 'string' ||
                !/^[a-zA-Z]{1,48}$/.test(argument.name) ||
                !['switch', 'number', 'choice', 'text', 'time', 'object'].includes(String(argument.type)) ||
                (argument.value !== undefined &&
                    !(argument.type === 'switch' && typeof argument.value === 'boolean') &&
                    !(
                        argument.type === 'number' &&
                        typeof argument.value === 'number' &&
                        Number.isFinite(argument.value)
                    ) &&
                    !(['choice', 'text'].includes(String(argument.type)) && isSafeArgumentText(argument.value)))
            )
                throw new Error('Invalid API call argument')
    }
    const error = value.error
    if (error === undefined) {
        if (value.outcome !== 'ok') throw new Error('A failed API call needs its error')
        return
    }
    if (
        value.outcome === 'ok' ||
        !keys(error, ['type', 'operation', 'message', 'response', 'cause']) ||
        !className(error.type) ||
        (error.cause !== undefined && !className(error.cause)) ||
        (error.operation !== undefined &&
            (typeof error.operation !== 'string' || !/^[a-zA-Z]{1,48}$/.test(error.operation))) ||
        (error.response !== undefined && !integer(error.response, 0xffff)) ||
        (error.message !== undefined &&
            (typeof error.message !== 'string' ||
                error.message !== storedMessage(error.message) ||
                pathLike.test(error.message) ||
                emailLike.test(error.message)))
    )
        throw new Error('Invalid API call error')
}

/** Reject extra fields instead of silently accepting images, serials, paths or free-form logs. */
export function validateContribution(value: unknown): asserts value is Contribution {
    if (
        !keys(value, ['schema', 'disclosure', 'id', 'camera', 'entries', 'droppedEntries']) ||
        value.schema !== SCHEMA ||
        value.disclosure !== DISCLOSURE ||
        !isContributionId(value.id)
    )
        throw new Error('Invalid contribution envelope')
    const camera = value.camera
    if (
        !keys(camera, [
            'manufacturer',
            'model',
            'firmware',
            'revision',
            'dirty',
            'transport',
            'evidence',
            'hardwareFingerprint',
            'backend',
        ]) ||
        (camera.hardwareFingerprint !== undefined &&
            (typeof camera.hardwareFingerprint !== 'string' ||
                !/^camera-v1:[a-f0-9]{64}$/.test(camera.hardwareFingerprint) ||
                camera.evidence !== 'hardware')) ||
        !label(camera.manufacturer, 32) ||
        !label(camera.model, 80) ||
        !label(camera.firmware, 40) ||
        typeof camera.revision !== 'string' ||
        !/^[a-f0-9]{7,40}$/.test(camera.revision) ||
        typeof camera.dirty !== 'boolean' ||
        !['usb', 'ptp-ip', 'wifi', 'unknown', 'sony-sdk'].includes(String(camera.transport)) ||
        (camera.backend !== undefined && !['ptp', 'vendor-api', 'unknown'].includes(String(camera.backend))) ||
        !['hardware', 'synthetic'].includes(String(camera.evidence))
    )
        throw new Error('Invalid camera context')
    if (
        !Array.isArray(value.entries) ||
        value.entries.length > MAXIMUM_ENTRIES ||
        !integer(value.droppedEntries, Number.MAX_SAFE_INTEGER)
    )
        throw new Error('Invalid diagnostic count')
    const setupOnly = value.entries[0]?.kind === 'setup'
    for (const entry of value.entries) {
        if (
            !keys(entry, [
                'kind',
                'direction',
                'code',
                'bytes',
                'protocol',
                'durationMilliseconds',
                'failed',
                'occurredAt',
                'sessionId',
                'transactionId',
                'operation',
                'callId',
                'call',
                'setup',
                'commandCode',
                'resultCode',
                'repeated',
            ]) ||
            typeof entry.kind !== 'string' ||
            ![
                'connect',
                'disconnect',
                'reset',
                'command',
                'response',
                'data',
                'event',
                'unknown',
                'call',
                'attach',
                'setup',
            ].includes(entry.kind) ||
            (entry.commandCode !== undefined &&
                (!integer(entry.commandCode, 65535) || !['data', 'response'].includes(String(entry.kind)))) ||
            (entry.resultCode !== undefined &&
                (!integer(entry.resultCode, 2 ** 32 - 1) || entry.kind !== 'response' || entry.commandCode === undefined)) ||
            (entry.kind === 'attach' && (entry.direction !== 'lifecycle' || entry.code !== undefined)) ||
            (entry.callId !== undefined && !isContributionId(entry.callId)) ||
            (entry.kind === 'setup') !== setupOnly ||
            setupOnly !== (entry.setup !== undefined) ||
            (entry.kind === 'call') !== (entry.call !== undefined) ||
            (entry.kind === 'call' && (entry.callId === undefined || entry.direction !== 'lifecycle')) ||
            !['out', 'in', 'lifecycle'].includes(String(entry.direction)) ||
            (entry.code !== undefined && !integer(entry.code, 65535)) ||
            !integer(entry.bytes, 2 ** 32 - 1) ||
            !integer(entry.durationMilliseconds, 3_600_000) ||
            typeof entry.failed !== 'boolean' ||
            (entry.operation !== undefined &&
                (typeof entry.operation !== 'string' || !/^[a-z_]{1,40}$/.test(entry.operation))) ||
            (entry.sessionId !== undefined && !isContributionId(entry.sessionId)) ||
            (entry.transactionId !== undefined && !integer(entry.transactionId, 2 ** 32 - 1)) ||
            (entry.occurredAt !== undefined &&
                (typeof entry.occurredAt !== 'string' ||
                    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(entry.occurredAt) ||
                    !Number.isFinite(Date.parse(entry.occurredAt))))
        )
            throw new Error('Invalid diagnostic entry')
        if (entry.kind === 'setup') {
            const { setup } = entry
            if (
                !keys(entry, ['kind', 'direction', 'bytes', 'failed', 'sessionId', 'occurredAt', 'durationMilliseconds', 'setup']) ||
                entry.direction !== 'lifecycle' || entry.bytes !== 0 || !entry.sessionId || !entry.occurredAt ||
                !keys(setup, ['method', 'stage', 'outcome']) ||
                !['bluetooth', 'manual', 'usb'].some(value => value === setup.method) ||
                !SETUP_STAGES.some(value => value === setup.stage) ||
                !['ok', 'error', 'skipped', 'unobserved'].some(value => value === setup.outcome) ||
                entry.failed !== (setup.outcome === 'error') ||
                !['Sony', 'Nikon', 'Canon', 'Fujifilm'].some(make => make === camera.manufacturer) ||
                camera.transport !== 'unknown' || camera.backend !== 'unknown' ||
                (camera.evidence !== 'hardware' && camera.evidence !== 'synthetic') ||
                camera.hardwareFingerprint !== undefined || camera.model !== 'Unknown' || camera.firmware !== 'unknown'
            ) throw new Error('Invalid wireless setup entry')
        }
        if (entry.repeated !== undefined) validateRepeated(entry)
        if (entry.protocol !== undefined) validateProtocol(entry.protocol)
        if (entry.call !== undefined) {
            validateApiCall(entry.call)
            if (entry.failed !== (entry.call.outcome !== 'ok')) throw new Error('Invalid API call outcome')
        }
    }
}

const timestamp = (value: unknown) =>
    typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) && Number.isFinite(Date.parse(value))
function validateRepeated(entry: Record<string, unknown>) {
    const repeated = entry.repeated
    if (
        !['call', 'command'].includes(String(entry.kind)) ||
        entry.failed ||
        !keys(repeated, ['times', 'entries', 'bytes', 'busy', 'firstAt', 'work']) ||
        (repeated.work !== undefined &&
            (!Array.isArray(repeated.work) ||
                repeated.work.length > 16 ||
                !repeated.work.every(
                    item =>
                        keys(item, ['kind', 'direction', 'operation', 'code', 'commandCode', 'count', 'bytes', 'durationMilliseconds']) &&
                        ['connect', 'disconnect', 'reset', 'command', 'response', 'data', 'event', 'unknown', 'call', 'attach'].includes(String(item.kind)) &&
                        ['out', 'in', 'lifecycle'].includes(String(item.direction)) &&
                        (item.operation === undefined || (typeof item.operation === 'string' && /^[a-z_]{1,40}$/.test(item.operation))) &&
                        (item.code === undefined || integer(item.code, 65535)) &&
                        (item.commandCode === undefined || integer(item.commandCode, 65535)) &&
                        integer(item.count, 10_000_000) && Number(item.count) >= 1 &&
                        integer(item.bytes, Number.MAX_SAFE_INTEGER) &&
                        integer(item.durationMilliseconds, 3_600_000)
                ) ||
                repeated.work.reduce((sum: number, item: { count: number }) => sum + item.count, 0) !== repeated.entries)) ||
        !integer(repeated.times, 10_000_000) ||
        repeated.times < 1 ||
        !integer(repeated.entries, 2 ** 32 - 1) ||
        repeated.entries < repeated.times ||
        !integer(repeated.bytes, Number.MAX_SAFE_INTEGER) ||
        (repeated.busy !== undefined && (!integer(repeated.busy, 2 ** 32 - 1) || repeated.busy < 1)) ||
        !timestamp(repeated.firstAt)
    )
        throw new Error('Invalid repeated calls')
}

/** Stable across reconnects, firmware updates and installations; absent when no reliable body serial exists. */
export async function cameraHardwareFingerprint(info: {
    manufacturer: string
    model: string
    serialNumber?: string
}): Promise<string | undefined> {
    const serial = info.serialNumber?.replace(/\0+$/, '').trim()
    if (!serial || serial.length > 256 || /[\x00-\x1f\x7f]/.test(serial) || /^(unknown|none|n\/a|0+|f+)$/i.test(serial))
        return
    const manufacturer = info.manufacturer.trim().toLowerCase().replace(/\s+/g, ' ')
    const model = info.model.trim().toLowerCase().replace(/\s+/g, ' ')
    if (!manufacturer || !model || manufacturer === 'unknown' || model === 'unknown') return
    const bytes = new TextEncoder().encode(JSON.stringify(['darkgrade.camera/v1', manufacturer, model, serial]))
    const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes)
    return 'camera-v1:' + Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, '0')).join('')
}
