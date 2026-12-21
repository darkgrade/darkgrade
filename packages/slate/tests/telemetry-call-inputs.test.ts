import { instrumentCameraOperations } from '@core/telemetry'
import { foldRepeatedCalls } from '@contribute/fold'
import type { DiagnosticEntry } from '@contribute/schema'
import { surfaceOperations } from '@runtime/operations'
import { canonMovieRecordFromWire } from '@vendors/canon/datasets/canon-movie-record-dataset'
import { describe, expect, it } from 'vitest'

/*
 * call inputs of the new parity controls. The rule (AGENTS.md, "What clients record"):
 * a call keeps the values of listed choices and setting values. These drive the real wrapper
 * (`instrumentCameraOperations`) with the real generated operation table on a stand-in prototype.
 */

function instrumented() {
    const recorded: DiagnosticEntry[] = []
    class Stand {
        async downloadMedia(_id: string, options: { signal: AbortSignal }, failure?: Error) {
            if (failure) throw failure
            options.signal.throwIfAborted()
        }
        async setJpegQuality(_value: string) {
            return _value
        }
        async setVideoFormat(_value: string) {
            return _value
        }
        async setControl(_id: string, _value: string) {
            return _value
        }
        async setRawCompression(_value: string) {
            return _value
        }
    }
    const names = new Set(['downloadMedia', 'setJpegQuality', 'setVideoFormat', 'setControl', 'setRawCompression'])
    instrumentCameraOperations(
        Stand.prototype,
        surfaceOperations().filter(operation => names.has(operation.name)),
        () => ({ recordApiCall: entry => recorded.push({ ...entry, sessionId: SESSION, occurredAt: new Date().toISOString() }) })
    )
    return { camera: new Stand(), recorded }
}
const SESSION = '8b0c3c1e-2f33-4d8e-9a55-0d6b8f1f2a10'

describe('parity control inputs in call entries', () => {
    it("keeps Nikon's listed JPEG qualities with their star (Fine★ is a choice of setJpegQuality)", async () => {
        const choices = surfaceOperations().find(operation => operation.name === 'setJpegQuality')!.parameters[0]!.choices!
        expect(choices).toContain('Fine★')
        const { camera, recorded } = instrumented()
        await camera.setJpegQuality('Fine★')
        expect(recorded[0]!.call!.arguments).toEqual([{ name: 'value', type: 'choice', value: 'Fine★' }])
    })

    it('keeps a listed RAW compression (High efficiency★, a choice since before this branch)', async () => {
        const { camera, recorded } = instrumented()
        await camera.setRawCompression('High efficiency★')
        expect(recorded[0]!.call!.arguments).toEqual([{ name: 'value', type: 'choice', value: 'High efficiency★' }])
    })

    it("keeps Canon's movie record label as the setting value, including an R6 III option-16 record", async () => {
        // R6 Mark III 4K 29.97 with option 16, as read on darkgrade02 (canon-movie-record-dataset.ts).
        const label = canonMovieRecordFromWire([32, 3000, 5, 3, 1, 0, 16, 2997]).label
        expect(label).toBe('3840x2160 (option 16) 29.97 fps · MP4 · IPB (Standard)')
        const { camera, recorded } = instrumented()
        await camera.setVideoFormat(label)
        await camera.setControl('videoFormat', label)
        expect(recorded[0]!.call!.arguments).toEqual([{ name: 'value', type: 'text', value: label }])
        expect(recorded[1]!.call!.arguments).toEqual([
            { name: 'id', type: 'choice', value: 'videoFormat' },
            { name: 'value', type: 'text', value: label },
        ])
    })

    it('never folds calls with different inputs into one "identical" repeat', async () => {
        // Fold keys a call by its recorded arguments; an input recorded without its value makes
        // different writes look identical, and the 4th+ are counted as repeats of the first.
        const { camera, recorded } = instrumented()
        for (const value of ['Fine★', 'Normal★', 'Basic★', 'Fine★', 'Normal★']) await camera.setJpegQuality(value)
        const kept: DiagnosticEntry[] = []
        const folding = foldRepeatedCalls(entry => kept.push(entry))
        for (const entry of recorded) folding.record(entry)
        folding.flush()
        expect(kept.filter(entry => entry.repeated)).toEqual([])
        expect(kept).toHaveLength(5)
    })
})

it('identifies a cancelled download without recording the caller’s reason or masking a concurrent failure', async () => {
    const { camera, recorded } = instrumented()
    const signal = AbortSignal.abort(new Error('private user note'))
    await expect(camera.downloadMedia('clip', { signal })).rejects.toBe(signal.reason)
    expect(recorded[0]?.failed).toBe(true)
    expect(recorded[0]?.call?.error).toEqual({ type: 'DownloadCancelled' })

    const failure = new Error('transfer interrupted')
    await expect(camera.downloadMedia('clip', { signal }, failure)).rejects.toBe(failure)
    expect(recorded[1]?.call?.error).toEqual({ type: 'Error', message: 'transfer interrupted' })
})
