import { expect, test } from 'vitest'
import { checkReceipt, observation } from '../src/observe-status.ts'
const mock = (state: string, calls: string[]) =>
    ({
        connect: async (opts: any) => {
            calls.push(JSON.stringify(opts))
        },
        getInfo: async () => {
            calls.push('info')
            return { model: 'Test', serialNumber: 'ptp', connection: 'usb' }
        },
        getRecordingState: async () => {
            calls.push('read')
            return state
        },
        disconnect: async () => {
            calls.push('closed')
        },
    }) as any
for (const state of ['idle', 'recording', 'unknown', 'stopping'])
    test(`reads ${state} without changing it`, async () => {
        const calls: string[] = []
        expect((await observation(mock(state, calls), 'ptp', () => {})).state).toBe(state)
        expect(calls).toEqual(['{"observeOnly":true}', 'info', 'read', 'closed'])
    })
test('wrong camera is closed without reading state', async () => {
    const calls: string[] = []
    await expect(observation(mock('idle', calls), 'wrong', () => {})).rejects.toThrow('mismatch')
    expect(calls).not.toContain('read')
    expect(calls.at(-1)).toBe('closed')
})
test('no exit-code-only, stale or incomplete observations', () => {
    const raw =
        'CAMERA_OBSERVATION ' +
        JSON.stringify({
            nonce: 'ok',
            selector: 'cam',
            serialNumber: 'ptp',
            state: 'unknown',
            closed: true,
            observedAt: 'now',
        })
    expect(() => checkReceipt(0, '', 'ok', 'cam', 'ptp')).toThrow()
    expect(() => checkReceipt(null, raw, 'ok', 'cam', 'ptp')).toThrow()
    expect(() => checkReceipt(0, raw, 'old', 'cam', 'ptp')).toThrow()
    expect(checkReceipt(0, raw, 'ok', 'cam', 'ptp').state).toBe('unknown')
})
test('a pending USB close cannot mask the initial session-open failure or produce a recording state', async () => {
    const calls: string[] = [], reader = mock('idle', calls)
    reader.connect = async () => { throw Error('OpenSession timed out') }
    reader.disconnect = async () => { throw Error('request still pending') }
    await expect(observation(reader, 'ptp', () => {})).rejects.toThrow(/OpenSession timed out.*request still pending/)
    expect(calls).toEqual([])
})
