import { SETUP_STAGES, type CameraContext, type DiagnosticEntry, type SetupStage } from '@contribute/schema'
import { diagnosticsClient, slateBuildMetadata } from '@core/telemetry'
import { vendorEntry } from '@vendors/vendors'

type Stage = SetupStage['stage']
type HostStage = Exclude<Stage, 'open'>
type Observe = (stage: Stage, outcome: SetupStage['outcome'], elapsed: number, method?: SetupStage['method']) => void

/** Pass the same attempt to the wireless helpers. Wrap only work the host does itself. */
export interface WifiSetup {
    run<T>(stage: HostStage, action: () => Promise<T>): Promise<T>
    skip(stage: HostStage): void
}

const observers = new WeakMap<WifiSetup, Observe>()
const hostStep = (stage: Stage) => stage !== 'open' && SETUP_STAGES.includes(stage)

/** Only a connector checking a selected serial can report a successful open. */
export async function wifiStage<T>(
    setup: WifiSetup | undefined,
    stage: Stage,
    action: () => Promise<T>,
    method?: SetupStage['method'],
    success: 'ok' | 'unobserved' = 'ok'
): Promise<T> {
    const observe = setup && observers.get(setup)
    if (!observe) return action()
    const start = performance.now()
    try {
        const result = await action()
        const empty = stage === 'discovery' && Array.isArray(result) && !result.length
        observe(stage, empty ? 'error' : success, performance.now() - start, method)
        return result
    } catch (error) {
        observe(stage, 'error', performance.now() - start, method)
        throw error
    }
}

/** Follow one wireless setup attempt across the app and Slate helpers. */
export async function withWifiSetup<T>(
    options: { vendorId: number; method: SetupStage['method']; evidence: CameraContext['evidence'] },
    run: (setup: WifiSetup) => Promise<T>
): Promise<T> {
    const setup: WifiSetup = {
        run: (stage, action) => hostStep(stage) ? wifiStage(setup, stage, action) : action(),
        skip: stage => { if (hostStep(stage)) observers.get(setup)?.(stage, 'skipped', 0) },
    }
    let finish: (() => void) | undefined
    try {
        const manufacturer = vendorEntry(options.vendorId)?.make
        const client = manufacturer && await diagnosticsClient()
        const sharing = client && client.sharingGuard()
        const build = sharing && sharing() && await slateBuildMetadata()
        if (manufacturer && client && sharing && build) {
            const sessionId = crypto.randomUUID()
            const entries = new Map<Stage, DiagnosticEntry>()
            const camera: CameraContext = {
                ...build, manufacturer, model: 'Unknown', firmware: 'unknown',
                transport: 'unknown', backend: 'unknown', evidence: options.evidence,
            }
            const observe: Observe = (stage, outcome, elapsed, method = options.method) => {
                if (!sharing()) {
                    observers.delete(setup)
                    entries.clear()
                    return
                }
                if (outcome === 'skipped' && entries.has(stage)) return
                entries.set(stage, {
                    sessionId, kind: 'setup', direction: 'lifecycle', bytes: 0, occurredAt: new Date().toISOString(),
                    durationMilliseconds: Math.min(3_600_000, Math.round(elapsed)), failed: outcome === 'error',
                    setup: { method, stage, outcome },
                })
            }
            observers.set(setup, observe)
            finish = () => {
                if (!observers.has(setup) || !sharing()) return
                for (const stage of SETUP_STAGES) if (!entries.has(stage)) observe(stage, 'unobserved', 0)
                for (const entry of entries.values()) client.record(camera, entry)
            }
        }
    } catch { /* Diagnostics are optional. */ }
    try {
        return await run(setup)
    } finally {
        try { finish?.() } catch { /* Keep the setup result or original error. */ }
        observers.delete(setup)
    }
}
