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

function body(answers: number[], fileAnswers: number[] = [0x2001]) {
    const asked: string[] = []
    const driver = {
        sessionGeneration: 1,
        send: async (operation: { name: string }) => {
            asked.push(operation.name)
            if (operation.name === 'GetDeviceInfo') return { code: 0x2001, data: { operationsSupportedRaw: [] } }
            if (operation.name === 'GetStorageIDs') return { code: 0x2001, data: [0x00010001] }
            if (operation.name === 'GetObjectHandles') {
                const code = answers.length > 1 ? answers.shift()! : answers[0]!
                return code === 0x2001 ? { code, data: [7] } : { code }
            }
            const code = fileAnswers.length > 1 ? fileAnswers.shift()! : fileAnswers[0]!
            if (code !== 0x2001) return { code }
            return {
                code,
                data: { storageID: 0x00010001, filename: 'IMG_0007.CR3', objectCompressedSize: 12, associationType: 0, objectFormat: 0xb108 },
            }
        },
    }
    const listings = () => asked.filter(name => name === 'GetObjectHandles').length
    const fileReads = () => asked.filter(name => name === 'GetObjectInfo').length
    return { index: new PtpObjectIndex(driver as never), listings, fileReads }
}

/** The media id of the one file on the simulated card. */
const file = { source: 'object', storageId: 0x00010001, objectHandle: 7, name: 'IMG_0007.CR3', sizeBytes: 12 } as const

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

    it('a host that has read through its gate is not made to wait by a later listing without one', async () => {
        const hooks = globalThis as { __darkgradeCardListGate?: unknown }
        hooks.__darkgradeCardListGate = () => true
        const { index, listings } = body([0x2001, 0xa107])
        await index.list('listMedia')
        delete hooks.__darkgradeCardListGate
        await expect(index.list('listMedia')).rejects.toThrow('0xa107')
        expect(listings()).toBe(2)
    })
})

describe('a media id looked up while the card index is not ready', () => {
    it.each([0xa107, 0x2019])('asks for the file again after 0x%s and never reads the rest of the card', async code => {
        vi.useFakeTimers()
        const { index, listings, fileReads } = body([0x2001], [code, code, 0x2001])
        const found = index.resolve('getMediaPreview', file)
        await vi.advanceTimersByTimeAsync(600)
        expect((await found).item.name).toBe('IMG_0007.CR3')
        expect(fileReads()).toBe(3)
        expect(listings()).toBe(0)
    })

    it('says the camera is busy after three seconds, and still reads no other file', async () => {
        vi.useFakeTimers()
        const { index, listings, fileReads } = body([0x2001], [0xa107])
        const refused = expect(index.resolve('getMediaPreview', file)).rejects.toThrow('0xa107')
        await vi.advanceTimersByTimeAsync(3500)
        await refused
        expect(fileReads()).toBeGreaterThan(5)
        expect(listings()).toBe(0)
    })

    it('answers a host that has read through its gate at once: one read, refused as busy', async () => {
        const hooks = globalThis as { __darkgradeCardListGate?: unknown }
        hooks.__darkgradeCardListGate = () => true
        const { index, listings, fileReads } = body([0x2001], [0x2001, 0xa107])
        await index.list('listMedia')
        delete hooks.__darkgradeCardListGate
        await expect(index.resolve('getMediaPreview', file)).rejects.toBeInstanceOf(CameraRefusedError)
        expect(fileReads()).toBe(2)
        expect(listings()).toBe(1)
    })

    it('a handle the camera will not describe for another reason is still looked for on its card', async () => {
        const { index, listings } = body([0x2001], [0x2009])
        await expect(index.resolve('getMediaPreview', file)).rejects.toBeInstanceOf(CameraRefusedError)
        expect(listings()).toBe(1)
    })
})
