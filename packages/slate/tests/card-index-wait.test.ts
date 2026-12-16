/**
 * A card listing asked while the body's card index is not ready: a Canon EOS R6 Mark III answers
 * GetObjectHandles with 0xA107 while it finalizes a file (telemetry, 2026-12-10), and any body may
 * answer DeviceBusy. The listing asks again for a bounded time, then reports the camera's own code.
 */
import { CameraRefusedError } from '@camera/errors'
import { PtpObjectIndex } from '@vendors/generic/ptp-object-index'
import { afterEach, describe, expect, it, vi } from 'vitest'

afterEach(() => {
    vi.useRealTimers()
    delete (globalThis as { __darkgradeCardListGate?: unknown }).__darkgradeCardListGate
})

function body(answers: number[]) {
    const asked: string[] = []
    const driver = {
        sessionId: 1,
        send: async (operation: { name: string }) => {
            asked.push(operation.name)
            if (operation.name === 'GetDeviceInfo') return { code: 0x2001, data: { operationsSupportedRaw: [] } }
            if (operation.name === 'GetStorageIDs') return { code: 0x2001, data: [0x00010001] }
            if (operation.name === 'GetObjectHandles') {
                const code = answers.length > 1 ? answers.shift()! : answers[0]!
                return code === 0x2001 ? { code, data: [7] } : { code }
            }
            return {
                code: 0x2001,
                data: { storageID: 0x00010001, filename: 'IMG_0007.CR3', objectCompressedSize: 12, associationType: 0, objectFormat: 0xb108 },
            }
        },
    }
    const listings = () => asked.filter(name => name === 'GetObjectHandles').length
    return { index: new PtpObjectIndex(driver as never), listings }
}

describe('a card listing while the card index is not ready', () => {
    it.each([0xa107, 0x2019])('asks again after 0x%s and lists the card once it answers', async code => {
        vi.useFakeTimers()
        const { index, listings } = body([code, code, 0x2001])
        const listed = index.list('listMedia')
        await vi.advanceTimersByTimeAsync(600)
        expect((await listed).map(object => object.item.name)).toEqual(['IMG_0007.CR3'])
        expect(listings()).toBe(3)
    })

    it('gives up after three seconds with the camera’s own code, and never waits on another refusal', async () => {
        vi.useFakeTimers()
        const stuck = body([0xa107])
        const refused = expect(stuck.index.list('listMedia')).rejects.toThrow('0xa107')
        await vi.advanceTimersByTimeAsync(3500)
        await refused
        expect(stuck.listings()).toBeGreaterThan(5)
        const denied = body([0x200f])
        await expect(denied.index.list('listMedia')).rejects.toBeInstanceOf(CameraRefusedError)
        expect(denied.listings()).toBe(1)
    })

    it('does not wait for a host that reads the card in pieces through its gate: that listing is refused at once', async () => {
        ;(globalThis as { __darkgradeCardListGate?: unknown }).__darkgradeCardListGate = () => true
        const { index, listings } = body([0xa107, 0x2001])
        await expect(index.list('listMedia')).rejects.toThrow('0xa107')
        expect(listings()).toBe(1)
        // The host's next piece asks again, and by then the index answers.
        expect((await index.list('listMedia')).map(object => object.item.name)).toEqual(['IMG_0007.CR3'])
    })
})
