import type { CameraRecordingState } from '@camera/controls'
import { CameraConfirmationError } from '@camera/confirmation'
import {
    parseCameraId,
    parseRecordingDuration,
    runStartRecordingCommand,
    type RecordingCamera,
    type StartRecordingDependencies,
} from '@cli/recording'
import { createTerminal } from '@cli/terminal'
import { streams } from '@tests/fixtures/terminal-streams'
import { afterEach, describe, expect, it, vi } from 'vitest'

afterEach(() => vi.useRealTimers())

const sony = { vendorId: 0x054c, productId: 0x0f56, model: 'ILCE-7M5' }

/** A camera that records when told to; the CLI only uses the generic recording operations. */
function harness() {
    let state: CameraRecordingState = 'idle'
    const calls: string[] = []
    const camera = {
        connect: vi.fn(async () => {
            calls.push('connect')
        }),
        disconnect: vi.fn(async () => {
            calls.push('disconnect')
        }),
        startRecording: vi.fn(async () => {
            calls.push('start')
            state = 'recording'
        }),
        stopRecording: vi.fn(async () => {
            calls.push('stop')
            state = 'idle'
            return { mediaId: '2', name: 'C0002.MP4', sizeBytes: 12_000_000 }
        }),
        getRecordingState: vi.fn(async () => state),
    } satisfies RecordingCamera
    const printed: string[] = []
    const progress: string[] = []
    let stop: () => void = () => {}
    const dependencies: StartRecordingDependencies = {
        discover: async () => [sony],
        createCamera: async () => camera,
        print: line => printed.push(line),
        progress: line => progress.push(line),
        onStopRequest(request) {
            stop = request
            return () => (stop = () => {})
        },
    }
    return { camera, calls, printed, progress, dependencies, interrupt: () => stop(), setState: (next: CameraRecordingState) => (state = next) }
}

describe('darkgrade camera start-recording', () => {
    it('reads durations people type and refuses ones it cannot honour', () => {
        expect(parseRecordingDuration('10s')).toBe(10_000)
        expect(parseRecordingDuration('1.5s')).toBe(1500)
        expect(parseRecordingDuration('2m')).toBe(120_000)
        expect(parseRecordingDuration('30')).toBe(30_000)
        for (const invalid of ['0s', '500ms', 'ten', '25h', '-1s']) expect(() => parseRecordingDuration(invalid)).toThrow()
        expect(parseCameraId('054C:0F56')).toEqual({ vendorId: 0x054c, productId: 0x0f56 })
        expect(parseCameraId('054c:0f56:S01:23')).toEqual({ vendorId: 0x054c, productId: 0x0f56, serialNumber: 'S01:23' })
        expect(() => parseCameraId('sony')).toThrow()
    })

    it('records in the foreground for --duration, then stops once and prints the clip', async () => {
        vi.useFakeTimers()
        const run = harness()
        const result = runStartRecordingCommand({ durationMilliseconds: 10_000, json: false }, run.dependencies)
        await vi.advanceTimersByTimeAsync(9_000)
        expect(run.calls).toEqual(['connect', 'start'])
        await vi.advanceTimersByTimeAsync(1_000)
        expect(await result).toBe(0)
        expect(run.calls).toEqual(['connect', 'start', 'stop', 'disconnect'])
        expect(run.printed).toEqual(['Stopped. C0002.MP4 (12.0 MB) is on the card.'])
        expect(run.progress).toEqual(['Starting to record on Sony ILCE-7M5 (054c:0f56)…', 'Recording for 10s. Ctrl-C stops sooner.', 'Stopping…'])
    })

    it('prints only the result with --quiet, and still warns when Record was not confirmed', async () => {
        const quiet = createTerminal({ noColor: true, noInput: true, noProgress: true, quiet: true }, streams().value)
        const run = harness()
        const result = runStartRecordingCommand({ json: false }, run.dependencies, quiet)
        await vi.waitFor(() => expect(run.calls).toEqual(['connect', 'start']))
        run.interrupt()
        expect(await result).toBe(0)
        expect(run.printed).toEqual(['Stopped. C0002.MP4 (12.0 MB) is on the card.'])
        expect(run.progress).toEqual([])
        const unconfirmed = harness()
        unconfirmed.camera.startRecording.mockImplementation(async () => {
            unconfirmed.setState('unknown')
            throw new CameraConfirmationError('record_start', 'recording', 'unknown')
        })
        expect(await runStartRecordingCommand({ json: false }, unconfirmed.dependencies, quiet)).toBe(1)
        expect(unconfirmed.progress).toEqual([expect.stringMatching(/^Record was not confirmed/)])
    })

    it('gives the connection help when the camera --camera names is not in PTP mode', async () => {
        const run = harness()
        run.camera.connect.mockRejectedValue(new Error('PTP interface not found'))
        run.dependencies.discover = async () => []
        await expect(runStartRecordingCommand({ camera: { vendorId: 0x054c, productId: 0x0f56 }, json: false }, run.dependencies)).rejects.toThrow(
            /^Camera 054c:0f56 is not attached in PTP mode \(PTP interface not found\)\.\nConnect the camera/
        )
        expect(run.camera.startRecording).not.toHaveBeenCalled()
    })

    it('stops on Ctrl-C and prints JSON when asked', async () => {
        const run = harness()
        const result = runStartRecordingCommand({ json: true }, run.dependencies)
        await vi.waitFor(() => expect(run.calls).toEqual(['connect', 'start']))
        run.interrupt()
        expect(await result).toBe(0)
        expect(JSON.parse(run.printed[0]!)).toEqual({ stopped: true, clip: { mediaId: '2', name: 'C0002.MP4', sizeBytes: 12_000_000 } })
    })

    it('keeps the session open, and says so, when Stop cannot be confirmed', async () => {
        const run = harness()
        run.camera.stopRecording.mockRejectedValue(new CameraConfirmationError('record_stop', 'idle', 'recording'))
        const result = runStartRecordingCommand({ json: false }, run.dependencies)
        await vi.waitFor(() => expect(run.calls).toEqual(['connect', 'start']))
        run.interrupt()
        expect(await result).toBe(1)
        expect(run.camera.disconnect).not.toHaveBeenCalled()
        expect(run.printed[0]).toMatch(/Stop was not confirmed.*reports recording/)
    })

    it.each([
        { flag: 'no --duration', options: { json: true }, printed: /^\{"stopped":true,"clip":\{.*"name":"C0002\.MP4".*\},"startConfirmed":false/ },
        { flag: '--duration', options: { durationMilliseconds: 60_000, json: false }, printed: /C0002\.MP4.*Record was not confirmed/ },
    ])('sends Stop at once after a Record the camera may have acted on, with $flag, and exits nonzero', async ({ options, printed }) => {
        vi.useFakeTimers()
        const run = harness()
        run.camera.startRecording.mockImplementation(async () => {
            run.calls.push('start')
            run.setState('unknown')
            throw new CameraConfirmationError('record_start', 'recording', 'unknown')
        })
        const result = runStartRecordingCommand(options, run.dependencies)
        await vi.advanceTimersByTimeAsync(10)
        expect(await result).toBe(1)
        expect(run.calls).toEqual(['connect', 'start', 'stop', 'disconnect'])
        expect(run.progress.some(line => line.startsWith('Recording'))).toBe(false)
        expect(run.printed[0]).toMatch(printed)
    })

    it('reports a refused Record and closes the session without sending Stop', async () => {
        const run = harness()
        run.camera.startRecording.mockRejectedValue(new Error('No movie recording time remains'))
        await expect(runStartRecordingCommand({ json: false }, run.dependencies)).rejects.toThrow('No movie recording time')
        expect(run.camera.stopRecording).not.toHaveBeenCalled()
        expect(run.camera.disconnect).toHaveBeenCalledOnce()
    })
})
