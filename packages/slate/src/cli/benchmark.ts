import type { DiscoveredCamera } from '@camera/driver'
import type { Camera } from '@camera/index'
import type { Terminal } from '@cli/terminal'
import { getVendorName } from '@ptp/definitions/vendor-ids'
import type { BenchmarkCheck, runBenchmark } from '@workflows/telemetry-benchmark'
import {
    cameraForDevice,
    camerasInOtherModes,
    describeDevice,
    namedCameraError,
    onProcessStopRequest,
    parseCameraId,
    selectBenchmarkCamera,
    usbId,
} from '@cli/camera-selection'
export type { DiscoveredCamera }

export const benchmarkUsage = 'benchmark [--camera VID:PID] [--no-photo] [--no-live-view] [--json]'

export interface BenchmarkArguments {
    camera?: { vendorId: number; productId: number }
    photo: boolean
    liveView: boolean
    json: boolean
}

/**
 * No flags runs everything. The published `--no-capture`/`--no-live` still mean `--no-photo`/`--no-live-view`,
 * and `--capture`/`--live` are accepted for older scripts and change nothing.
 */
export function parseBenchmarkArguments(args: readonly string[]): BenchmarkArguments {
    const flags = ['--capture', '--live', '--no-capture', '--no-live', '--no-photo', '--no-live-view', '--json']
    const parsed: Pick<BenchmarkArguments, 'camera'> = {}
    for (let index = 0; index < args.length; index++) {
        const value = args[index]
        const usage = new Error(`Usage: darkgrade telemetry ${benchmarkUsage}`)
        if (value === '--camera') {
            if (parsed.camera) throw usage
            try {
                parsed.camera = parseCameraId(args[++index] ?? '')
            } catch {
                throw usage
            }
        } else if (!flags.includes(value)) throw usage
    }
    const skipped = (flag: string, deprecated: string) => args.includes(flag) || args.includes(deprecated)
    return {
        ...parsed,
        photo: !skipped('--no-photo', '--no-capture'),
        liveView: !skipped('--no-live-view', '--no-live'),
        json: args.includes('--json'),
    }
}

type BenchmarkResult = Awaited<ReturnType<typeof runBenchmark>>
/** The diagnostics client's flush outcome: 'sent', 'empty', 'retry', 'rejected', 'disabled' or 'timeout'. */
type UploadResult = string

export function benchmarkSummary(
    device: DiscoveredCamera,
    result: BenchmarkResult,
    profilePath: string,
    uploads: readonly UploadResult[]
): string {
    const properties = result.checks.filter(check => check.name.startsWith('property-'))
    const outcome = (name: string, skipped: boolean) => {
        if (skipped) return 'skipped'
        const check = result.checks.find(item => item.name === name)
        return !check ? 'not run' : check.passed ? 'ok' : `failed (${check.error})`
    }
    const failed = result.checks.filter(check => !check.passed && !check.name.startsWith('property-'))
    const queued = uploads.includes('retry') || uploads.includes('timeout')
    const uploaded = uploads.includes('sent') ? 'uploaded'
        : uploads.includes('disabled') ? 'not uploaded (sharing is off)'
        : queued ? 'queued; will retry' : 'not uploaded'
    const identity = result.profile.identity
    return [
        `${result.passed ? 'Benchmark complete' : `Benchmark ${result.profile.status}`}: ${
            identity ? `${identity.manufacturer} ${identity.model}, firmware ${identity.firmware}` : describeDevice(device)
        }`,
        // A Sony is read as one inventory, with no check per property: no count to show.
        ...(properties.length ? [`  Properties read: ${properties.filter(check => check.passed).length}/${properties.length}`] : []),
        `  Photo:           ${outcome('photo-transfer', !result.checks.some(item => item.name === 'photo-transfer'))}`,
        `  Live view:       ${outcome('live-transfer', !result.checks.some(item => item.name === 'live-transfer'))}`,
        ...(failed.length ? [`  Failed checks:   ${failed.map(check => check.name).join(', ')}`] : []),
        `  Profile saved:   ${profilePath}`,
        `  Telemetry:       ${uploaded}`,
    ].join('\n')
}

export interface BenchmarkCommandDependencies {
    discover(): Promise<DiscoveredCamera[]>
    camerasInOtherModes(): Promise<DiscoveredCamera[]>
    createCamera(device: DiscoveredCamera): Promise<Camera>
    runBenchmark: typeof runBenchmark
    saveProfile(profile: BenchmarkResult['profile']): string
    flush(): Promise<UploadResult>
    print(line: string): void
    progress(line: string): void
    /** A transient status line, present only where the terminal can redraw one. */
    status?(text: string): void
    clearStatus?(): void
    /** Asks which of several cameras to use; absent where no question may be asked. */
    choose?(devices: readonly DiscoveredCamera[]): Promise<DiscoveredCamera | undefined>
}

/** `--camera` wins; DARKGRADE_CAMERA names the device for scripts and shells that always use one body. */
function cameraFromEnvironment(value: string | undefined): BenchmarkArguments['camera'] {
    if (!value) return undefined
    try {
        return parseCameraId(value)
    } catch {
        throw new Error('DARKGRADE_CAMERA must be a USB id such as 054c:0e78')
    }
}

async function defaultDependencies(terminal?: Terminal): Promise<BenchmarkCommandDependencies> {
    const progress = terminal?.progress()
    const { Camera } = await import('@camera/index')
    const { runBenchmark } = await import('@workflows/telemetry-benchmark')
    const { nodeDiagnostics, saveDiagnosticProfile } = await import('@contribute/settings')
    return {
        discover: () => Camera.discover(),
        camerasInOtherModes,
        createCamera: device =>
            cameraForDevice(device, {
                transactionPolicy: { timeoutMilliseconds: 10_000, deviceBusyRetries: 1 },
                // This command runs the full inventory itself.
                firstContact: false,
            }),
        runBenchmark,
        saveProfile: saveDiagnosticProfile,
        flush: async () => (await nodeDiagnostics()).flush(),
        print: line => (terminal ? terminal.print(line) : console.log(line)),
        progress: line => (progress ? progress.note(line) : console.error(line)),
        ...(terminal?.animated && progress && { status: text => progress.update(text), clearStatus: () => progress.stop() }),
        ...(terminal?.interactive && {
            choose: devices =>
                terminal.select(
                    'Several cameras are attached. Which one?',
                    devices.map(device => ({ label: device.model ?? getVendorName(device.vendorId), hint: usbId(device), value: device }))
                ),
        }),
    }
}

/** `darkgrade telemetry benchmark`: find the attached camera and run every check on it. */
export async function runBenchmarkCommand(
    args: readonly string[],
    injected?: BenchmarkCommandDependencies,
    terminal?: Terminal
): Promise<number> {
    const options = parseBenchmarkArguments(args)
    const requested = options.camera ?? cameraFromEnvironment(process.env.DARKGRADE_CAMERA)
    const dependencies = injected ?? (await defaultDependencies(terminal))
    let device: DiscoveredCamera
    if (requested) device = requested
    else {
        dependencies.status?.('Looking for a camera…')
        const devices = await dependencies.discover()
        const selection = selectBenchmarkCamera(devices, devices.length ? [] : await dependencies.camerasInOtherModes())
        dependencies.clearStatus?.()
        if ('device' in selection) device = selection.device
        else if (devices.length > 1 && dependencies.choose) {
            const chosen = await dependencies.choose(devices)
            if (!chosen) {
                dependencies.progress('Cancelled. No camera was opened.')
                return 1
            }
            device = chosen
        } else {
            dependencies.progress(selection.message)
            return 1
        }
        if (!dependencies.status) dependencies.progress(`Benchmarking ${describeDevice(device)}…`)
    }
    dependencies.status?.(`Connecting to ${describeDevice(device)}…`)
    const started = Date.now()
    let completed = 0
    const reportCheck = (check: BenchmarkCheck) => {
        completed++
        if (!dependencies.status) return dependencies.progress(`${check.passed ? '✓' : '!'} ${check.name}`)
        // Unreadable properties are counted in the summary; other failures are worth a line of their own.
        if (!check.passed && !check.name.startsWith('property-')) dependencies.progress(`! ${check.name}`)
        const seconds = Math.round((Date.now() - started) / 1000)
        dependencies.status(`Benchmarking ${describeDevice(device)} · ${completed} checks · ${seconds}s · ${check.name}`)
    }
    const camera = await dependencies.createCamera(device)
    const cancellation = new AbortController()
    const cancel = () => cancellation.abort()
    const stopListening = onProcessStopRequest(cancel)
    const deadline = setTimeout(cancel, 200_000)
    const uploads: UploadResult[] = []
    const flush = async () => {
        const upload = await dependencies.flush()
        uploads.push(upload)
        return upload
    }
    try {
        await camera.connect().catch(error => namedCameraError(requested, error, dependencies.discover))
        const result = await dependencies.runBenchmark(camera, {
            photo: options.photo,
            liveView: options.liveView,
            maximumProperties: 512,
            signal: cancellation.signal,
            flushEvidence: flush,
            onProgress: reportCheck,
        })
        const profilePath = dependencies.saveProfile(result.profile)
        dependencies.status?.('Saving the profile…')
        const upload = await flush()
        dependencies.clearStatus?.()
        dependencies.print(
            options.json ? JSON.stringify({ ...result, profilePath, upload }) : benchmarkSummary(device, result, profilePath, uploads)
        )
        return result.passed ? 0 : 1
    } finally {
        dependencies.clearStatus?.()
        try {
            await camera.disconnect()
        } finally {
            clearTimeout(deadline)
            stopListening()
        }
    }
}
