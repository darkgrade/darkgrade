import { ZOOM_SAFETY_STOP_MILLISECONDS } from '@camera/driver'
import { CameraOutcomeUnknownError, CameraRefusedError } from '@camera/errors'
import { PTPResponseError } from '@core/ptp-errors'
import { HeldZoom } from '@vendors/generic/held-zoom'
import { afterEach, expect, it, vi } from 'vitest'

afterEach(() => vi.useRealTimers())

it.each([new PTPResponseError(0x2019), new Error('response timeout')])('does not forget possible motion after an unconfirmed Stop: %s', async failure => {
    vi.useFakeTimers()
    let stopError: Error | undefined = failure
    const calls: string[] = []
    const lens = new HeldZoom(async command => {
        calls.push(command === 'stop' ? 'stop' : command.direction)
        if (command === 'stop' && stopError) throw stopError
    })
    await lens.start('startZoom', 'in', 'slow')
    await expect(lens.stop()).rejects.toBeInstanceOf(failure instanceof PTPResponseError ? CameraRefusedError : CameraOutcomeUnknownError)
    expect(lens.zooming).toBe(true)
    // The user's second stop must not report a refused command as a successful idle no-op.
    stopError = new PTPResponseError(0x2019)
    const admit = vi.fn()
    await expect(lens.stop(admit)).rejects.toBeInstanceOf(CameraRefusedError)
    expect(admit).not.toHaveBeenCalled()
    stopError = undefined
    await lens.stop(admit)
    expect(lens.zooming).toBe(false)
    expect(calls).toEqual(['in', 'stop', 'stop', 'stop'])
    await vi.advanceTimersByTimeAsync(ZOOM_SAFETY_STOP_MILLISECONDS + 1)
    expect(calls).toHaveLength(4) // no automatic retry of an ambiguous stop
})

it('keeps a safety stop for the first direction when a replacement start is refused', async () => {
    vi.useFakeTimers()
    const calls: string[] = []
    const lens = new HeldZoom(async cmd => {
        calls.push(cmd === 'stop' ? 'stop' : cmd.direction)
        if (cmd !== 'stop' && cmd.direction === 'out') throw new PTPResponseError(0x2019)
    })
    await lens.start('startZoom', 'in', 'slow')
    const elapsed = Math.floor(ZOOM_SAFETY_STOP_MILLISECONDS / 2)
    await vi.advanceTimersByTimeAsync(elapsed)
    await expect(lens.start('startZoom', 'out', 'slow')).rejects.toBeInstanceOf(CameraRefusedError)
    await vi.advanceTimersByTimeAsync(ZOOM_SAFETY_STOP_MILLISECONDS - elapsed + 1)
    expect(calls).toEqual(['in', 'out', 'stop'])
    expect(lens.zooming).toBe(false)
})

it('an old stop acknowledgement cannot clear a newer start, nor can a late start revive a stopped movement', async () => {
    vi.useFakeTimers()
    let finishStart!: () => void, finishStop!: () => void
    const lens = new HeldZoom(async cmd => {
        if (cmd === 'stop') return new Promise<void>(r => { finishStop = r })
        if (cmd.direction === 'in') return new Promise<void>(r => { finishStart = r })
    })
    const first = lens.start('startZoom', 'in', 'slow')
    const stop = lens.stop()
    await Promise.resolve()
    await lens.start('startZoom', 'out', 'slow')
    finishStop(); await stop
    finishStart(); await first
    expect(lens.zooming).toBe(true)
    const final = lens.stop(); finishStop(); await final
    expect(lens.zooming).toBe(false)
})
