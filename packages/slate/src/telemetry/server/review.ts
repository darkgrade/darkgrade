import type { Database } from '#telemetry-server/database'
import { changeMatrixGeneration } from '#telemetry-server/matrix-generation'
import { validateBatch } from '@darkgrade/slate/telemetry/batch'
import { busyReply, type DiagnosticEntry } from '@darkgrade/slate/telemetry/schema'
import { createHash } from 'node:crypto'
import type { ProtocolFinding } from '#telemetry-server/protocol-research'
import {cameraConnection} from '#telemetry-server/transport'

/** Matrix's strict importer (darkgrade/outpost private/apps/matrix/src/protocol-evidence.ts and
 * telemetry.ts) rejects a whole snapshot over one field or kind it does not know. So the export
 * passes only the evidence types it accepts, with only their fields (property-write's `prior` and
 * `priorAgeMilliseconds`, benchmark's `purpose` are left out), and only the entry kinds it lists:
 * `call` and `attach` entries, `unrecognized-value`, `focus-point`, `object-info`, `transfer` and
 * `warning-status` evidence stay Telemetry's. Teach Matrix a type before adding it here. */
const matrixProtocolFields: Record<string, readonly string[]> = {
    inventory: ['category', 'codes'],
    unknown: ['category', 'code', 'advertised'],
    'state-snapshot': ['workflow', 'phase', 'basis', 'settings'],
    'property-write': ['property', 'dataType', 'requested', 'transactionId', 'outcome', 'response'],
    descriptor: ['property', 'dataType', 'writable', 'current', 'default', 'values', 'minimum', 'maximum', 'step'],
    'property-value': ['property', 'dataType', 'current', 'values'],
    benchmark: ['status', 'checks', 'failures'],
}
const matrixKinds = new Set(['connect', 'disconnect', 'reset', 'command', 'response', 'data', 'event', 'unknown'])
function matrixProtocol(protocol: { type: string }) {
    const fields = Object.hasOwn(matrixProtocolFields, protocol.type) ? matrixProtocolFields[protocol.type] : undefined
    if (!fields) return undefined
    return Object.fromEntries(
        Object.entries(protocol).filter(([key]) => ['type', 'vendorId', 'benchmarkId', ...fields].includes(key))
    )
}

/** Deterministic validated diagnostics; a review label is independent of import eligibility. */
export function diagnosticPattern(
    recordId: string,
    record: Record<string, any>,
    reviewedAt: Date | null = null,
    credit: { name: string; publish: true } | null = null,
    findings: ProtocolFinding[] = []
) {
    if (createHash('sha256').update(record.payload).digest('hex') !== record.sha256)
        throw new Error('Diagnostic integrity check failed')
    const batch = JSON.parse(record.payload)
    validateBatch(batch)
    const patterns = batch.contributions.map(contribution => {
        const observed = new Map<
            string,
            {
                kind: string
                operation?: string
                direction: string
                code: number | null
                count: number
                errors: number
                bytes: number
                totalMilliseconds: number
            }
        >()
        // A summary of counted repeats (Slate's fold) stands for its work: each kind counted as if it had been recorded,
        // the summary entry itself not again.
        type Observed = Pick<DiagnosticEntry, 'kind' | 'direction' | 'operation' | 'code' | 'commandCode' | 'bytes' | 'durationMilliseconds' | 'failed' | 'protocol'> & { count: number }
        const entries: Observed[] = contribution.entries.flatMap((entry): Observed[] =>
            entry.repeated?.work
                ? entry.repeated.work.map(item => ({
                      kind: item.kind, direction: item.direction, operation: item.operation, code: item.code, commandCode: item.commandCode, count: item.count,
                      bytes: item.bytes, durationMilliseconds: item.durationMilliseconds, failed: false,
                  }))
                : [{ ...entry, count: 1 }]
        )
        for (const entry of entries) {
            // Public calls and attach records are Telemetry's debugging view; Matrix's pattern schema has neither kind.
            if (entry.protocol || !matrixKinds.has(entry.kind)) continue
            const key = `${entry.kind}/${entry.direction}/${entry.operation ?? 'ptp'}/${entry.code ?? 'none'}`
            const summary = observed.get(key) ?? {
                kind: entry.kind,
                ...(entry.operation && { operation: entry.operation }),
                direction: entry.direction,
                code: entry.code ?? null,
                count: 0,
                errors: 0,
                bytes: 0,
                totalMilliseconds: 0,
            }
            summary.count += entry.count
            summary.errors +=
                entry.count * Number(entry.failed || (entry.kind === 'response' && entry.code !== undefined && entry.code !== 0x2001 && !busyReply(entry, contribution.camera.manufacturer)))
            summary.bytes += entry.bytes
            summary.totalMilliseconds += entry.durationMilliseconds
            observed.set(key, summary)
        }
        const setup = contribution.entries.flatMap(entry => entry.setup ? [{
            ...entry.setup, attemptId: entry.sessionId, occurredAt: entry.occurredAt, durationMilliseconds: entry.durationMilliseconds,
        }] : [])
        const protocol = contribution.entries.flatMap(entry => {
            const evidence = entry.protocol && matrixProtocol(entry.protocol)
            return evidence ? [evidence] : []
        })
        return {
            camera: cameraConnection(contribution.camera,contribution.entries),
            droppedEntries: contribution.droppedEntries,
            observed: [...observed.values()],
            ...(setup.length && { setup }),
            ...(protocol.length && { protocol }),
        }
    })
    const pattern = {
        schema: reviewedAt ? 'darkgrade.reviewed-pattern/v1' : 'darkgrade.diagnostic-pattern/v1',
        evidence: 'diagnostic-pattern',
        hardwarePass: false,
        installId: record.installId,
        sourceRecord: recordId,
        sourceHash: record.sha256,
        noticeVersion: record.noticeVersion,
        reviewedAt,
        source: '@darkgrade/contribute', // Stable pattern/v1 identifier used by existing Matrix installations.
        credit,
        patterns,
        ...(findings.length && { findings }),
    }
    return pattern
}

/** Operator review uses database credentials, never the public installation-key API. */
export async function reviewDiagnostic(database: Database, recordId: string, now = new Date()) {
    if (!/^[a-f0-9-]{36}_[a-f0-9-]{36}$/.test(recordId)) throw new Error('Invalid diagnostic record ID')
    return database.transaction(async transaction => {
        const record = await transaction.get(`diagnostics/${recordId}`)
        if (!record || !(record.expiresAt instanceof Date) || +record.expiresAt <= +now)
            throw new Error('Diagnostic is missing or expired')
        const install = await transaction.get(`installations/${record.installId}`)
        if (!install || install.revoked) throw new Error('Contributor withdrew')
        const contact = await transaction.get(`contacts/${record.installId}`)
        const pattern = diagnosticPattern(
            recordId,
            record,
            now,
            contact?.confirmedAt && contact?.credit?.publish === true ? contact.credit : null
        )
        // Credit is resolved from the current verified contact at export, not copied permanently.
        transaction.set(`reviewedPatterns/${recordId}`, { ...pattern, credit: null, expiresAt: record.expiresAt })
        changeMatrixGeneration(transaction)
        return pattern
    })
}

/** Replace a downstream snapshot wholesale. Consumers must not append stale, withdrawn rows. */
export async function exportReviewedPatterns(database: Database, now = new Date()) {
    const records: Record<string, any>[] = []
    let bytes = 1024
    let expiresAt = +now + 24 * 3_600_000
    let after: string | undefined
    for (;;) {
        const page = await database.list('reviewedPatterns', undefined, undefined, after)
        for (const row of page) {
            const current = await database.transaction(async transaction => {
                const pattern = await transaction.get(row.path)
                if (!pattern) return undefined
                const install = await transaction.get(`installations/${pattern.installId}`)
                if (!install || install.revoked) return undefined
                const original = await transaction.get(`diagnostics/${pattern.sourceRecord}`)
                if (!original || !(original.expiresAt instanceof Date) || +original.expiresAt <= +now) return undefined
                expiresAt = Math.min(expiresAt, +original.expiresAt)
                const contact = await transaction.get(`contacts/${pattern.installId}`)
                const { expiresAt: _expiry, ...publicPattern } = pattern
                return {
                    ...publicPattern,
                    credit: contact?.confirmedAt && contact?.credit?.publish === true ? contact.credit : null,
                }
            })
            if (current) {
                bytes += Buffer.byteLength(JSON.stringify(current))
                if (bytes > 32 * 1024 * 1024 || records.length >= 10_000)
                    throw new Error(
                        'Reviewed snapshot exceeds Matrix import limits; partitioning support is required before exporting this corpus'
                    )
                records.push(current)
            }
        }
        if (page.length < 100) break
        after = page.at(-1)!.path
    }
    return {
        schema: 'darkgrade.matrix-diagnostics/v1',
        generatedAt: now.toISOString(),
        expiresAt: new Date(expiresAt).toISOString(),
        replace: true,
        hardwarePass: false,
        records,
    }
}
