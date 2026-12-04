import { GenericCamera } from '@vendors/generic/generic-camera'
import { NikonCamera } from '@vendors/nikon/nikon-camera'
import { SonyCamera } from '@vendors/sony/sony-camera'
import { Logger } from '@core/logger'
import type { TransportInterface } from '@transport/interfaces/transport.interface'
import { buildContainer, ContainerType, parseContainer } from '@ptp/container'
import { describe, expect, it } from 'vitest'
import { ptpContainer } from '@tests/fixtures/ptp-wire'

/** Each driver's partial-object operation and the parameters it sends for chunks at offsets 0 (4 bytes) and 2 (3 bytes). */
const drivers = [
    { name: 'standard', driver: GenericCamera, operation: 0x101b, chunkRequests: [[7, 0, 4], [7, 2, 3]] },
    { name: 'Nikon', driver: NikonCamera, operation: 0x9431, chunkRequests: [[7, 0, 0, 4, 0], [7, 2, 0, 3, 0]] },
    { name: 'Sony', driver: SonyCamera, operation: 0x9211, chunkRequests: [[7, 0, 0, 4], [7, 2, 0, 3]] },
] as const

function fixture(driver: (typeof drivers)[number], chunks: Uint8Array[], responseCode = 0x2001) {
    const requests: number[][] = []
    const replies: Uint8Array[] = []
    const logger = new Logger({ captureConsole: false, renderInTerminal: false })
    const transport = {
        isLittleEndian: () => true,
        isConnected: () => true,
        async send(bytes: Uint8Array) {
            const request = parseContainer(bytes, ContainerType.COMMAND)
            expect(request.code).toBe(driver.operation)
            const view = new DataView(request.payload.buffer, request.payload.byteOffset, request.payload.byteLength)
            requests.push(Array.from({ length: view.byteLength / 4 }, (_, index) => view.getUint32(index * 4, true)))
            const chunk = chunks.shift()
            if (chunk) replies.push(buildContainer(ContainerType.DATA, driver.operation, request.transactionId, chunk))
            replies.push(ptpContainer(ContainerType.RESPONSE, responseCode, request.transactionId))
        },
        async receive() {
            const response = replies.shift()
            if (!response) throw new Error('No response supplied')
            return response
        },
    } as unknown as TransportInterface
    const camera = new driver.driver(transport, logger)
    camera.sessionId = 1
    // Exercise an already-prepared Sony session; mode preparation has separate wire coverage.
    Object.assign(camera, { defaultChunkSize: 4, contentTransferModeEnabled: true })
    return { camera, requests, logger }
}

describe.each(drivers)('$name object download', driver => {
    it('assembles short chunks using actual received offsets and the vendor wire shape', async () => {
        const { camera, requests, logger } = fixture(driver, [Uint8Array.of(1, 2), Uint8Array.of(3, 4, 5)])
        const progress: number[][] = []
        expect(await camera.getObject(7, 5, (received, total) => progress.push([received, total]))).toEqual(
            Uint8Array.of(1, 2, 3, 4, 5)
        )
        expect(progress).toEqual([[2, 5], [5, 5]])
        expect(requests).toEqual(driver.chunkRequests)
        expect(logger.getActiveTransfer(7)).toBeUndefined()
    })
    it('rejects invalid sizes before sending any camera command', async () => {
        const { camera, requests } = fixture(driver, [])
        for (const size of [-1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1])
            await expect(camera.getObject(7, size)).rejects.toThrow('safe integer')
        expect(requests).toEqual([])
        expect(await camera.getObject(7, 0)).toEqual(new Uint8Array())
    })
    it('stops on cancellation between chunks, sends nothing once cancelled and allows a later download', async () => {
        const { camera, requests, logger } = fixture(driver, [Uint8Array.of(1, 2), Uint8Array.of(3)])
        const controller = new AbortController()
        await expect(camera.getObject(7, 5, () => controller.abort('cancelled'), controller.signal)).rejects.toBe(
            'cancelled'
        )
        expect(requests).toHaveLength(1)
        expect(logger.getActiveTransfer(7)).toBeUndefined()
        const transfer = logger.getOrderedTransactions().flatMap(group => group.logs).find(log => log.type === 'ptp_transfer')
        expect(transfer).toMatchObject({ level: 'error', responsePhase: { code: 0x2007 } })
        const cancelled = new AbortController()
        cancelled.abort('cancelled')
        await expect(camera.getObject(9, 5, undefined, cancelled.signal)).rejects.toBe('cancelled')
        expect(requests).toHaveLength(1)
        expect(await camera.getObject(8, 1)).toEqual(Uint8Array.of(3))
        expect(requests).toHaveLength(2)
    })
    it('streams chunks in file order with their offsets and keeps none of them', async () => {
        const { camera, requests, logger } = fixture(driver, [Uint8Array.of(1, 2), Uint8Array.of(3, 4, 5)])
        const received: [number[], number][] = []
        const progress: number[] = []
        const result = await camera.getObject(7, 5, bytes => progress.push(bytes), undefined, (chunk, offset) => {
            // Progress counts only bytes the handler has already taken.
            expect(progress.at(-1) ?? 0).toBe(offset)
            received.push([Array.from(chunk), offset])
        })
        expect(result.byteLength).toBe(0)
        expect(result.buffer.byteLength).toBe(0)
        expect(received).toEqual([[[1, 2], 0], [[3, 4, 5], 2]])
        expect(progress).toEqual([2, 5])
        // The same commands as an unstreamed download.
        expect(requests).toEqual(driver.chunkRequests)
        expect(logger.getActiveTransfer(7)).toBeUndefined()
    })
    it('asks for the next chunk only once the handler has finished with the last', async () => {
        const { camera, requests } = fixture(driver, [Uint8Array.of(1, 2), Uint8Array.of(3, 4, 5)])
        let release = () => {}
        const written = new Promise<void>(resolve => (release = resolve))
        let entered = () => {}
        const firstChunk = new Promise<void>(resolve => (entered = resolve))
        const offsets: number[] = []
        const download = camera.getObject(7, 5, undefined, undefined, async (_chunk, offset) => {
            offsets.push(offset)
            if (offset > 0) return
            entered()
            await written
        })
        await firstChunk
        // Several turns of the event loop later the camera has still been asked for one chunk only.
        for (let turn = 0; turn < 5; turn++) await new Promise(resolve => setImmediate(resolve))
        expect(requests).toHaveLength(1)
        release()
        await download
        expect(requests).toHaveLength(2)
        expect(offsets).toEqual([0, 2])
    })
    it('stops a stream on cancel without another command and downloads again afterwards', async () => {
        const { camera, requests, logger } = fixture(driver, [Uint8Array.of(1, 2), Uint8Array.of(3)])
        const controller = new AbortController()
        const offsets: number[] = []
        await expect(
            camera.getObject(7, 5, undefined, controller.signal, (_chunk, offset) => {
                offsets.push(offset)
                controller.abort('cancelled')
            })
        ).rejects.toBe('cancelled')
        expect(offsets).toEqual([0])
        expect(requests).toHaveLength(1)
        expect(logger.getActiveTransfer(7)).toBeUndefined()
        expect(await camera.getObject(8, 1)).toEqual(Uint8Array.of(3))
        expect(requests).toHaveLength(2)
    })
    it('stops when the handler fails, with its error as the cause, and sends nothing more', async () => {
        const { camera, requests, logger } = fixture(driver, [Uint8Array.of(1, 2), Uint8Array.of(3)])
        const diskFull = Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' })
        const progress: number[] = []
        const failure = await camera
            .getObject(7, 5, bytes => progress.push(bytes), undefined, async () => { throw diskFull })
            .catch((error: unknown) => error)
        expect(failure).toBeInstanceOf(Error)
        expect((failure as Error).message).toContain('chunk handler failed: ENOSPC')
        expect((failure as Error).cause).toBe(diskFull)
        // The chunk that was not taken is never counted as received.
        expect(progress).toEqual([])
        expect(requests).toHaveLength(1)
        expect(logger.getActiveTransfer(7)).toBeUndefined()
        // The session carries on: the next download is a fresh command.
        expect(await camera.getObject(8, 1)).toEqual(Uint8Array.of(3))
        expect(requests).toHaveLength(2)
    })
    it('rejects empty replies and camera refusals without inventing successful progress', async () => {
        const { camera, requests } = fixture(driver, [new Uint8Array()])
        await expect(camera.getObject(7, 5)).rejects.toThrow('empty')
        expect(requests).toHaveLength(1)
        const refusal = fixture(driver, [], 0x200f)
        await expect(refusal.camera.getObject(7, 5)).rejects.toThrow('200f')
        expect(refusal.requests).toHaveLength(1)
    })
})
