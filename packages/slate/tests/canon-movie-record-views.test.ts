/**
 * Canon EOS R movie record (0xD29E) views and the GetEvent framing of its choices.
 * Fixture shape copied from canon-af-aspect-controls.test.ts (real CanonEventDataCodec, real record codec).
 */
import { CameraRefusedError } from '@camera/errors'
import { Camera } from '@camera/index'
import { protocolSession } from '@camera/protocol-session'
import type { OperationDefinition } from '@ptp/types/operation'
import { deviceInfo, fakeTransport } from '@tests/fixtures/camera-fixtures'
import { canonEvents, canonValue } from '@tests/fixtures/canon-events'
import type { CanonCamera } from '@vendors/canon/canon-camera'
import { CanonEventDataCodec } from '@vendors/canon/datasets/canon-event-data-dataset'
import { afterEach, describe, expect, it, vi } from 'vitest'

afterEach(() => vi.restoreAllMocks())

const RECORD = 0xd29e,
    FIXED_MOVIE = 0xd1c2
const words = (...fields: number[]) => {
    const view = new DataView(new ArrayBuffer(fields.length * 4))
    fields.forEach((field, index) => view.setUint32(index * 4, field, true))
    return new Uint8Array(view.buffer)
}
const concat = (...parts: Uint8Array[]) => {
    const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
    let offset = 0
    for (const part of parts) out.set(part, (offset += part.length) - part.length)
    return out
}
/** [32, nominal x100, size, container 3, 1, compression, option, exact x100]. */
const record = (nominal: number, size: number, exact: number, compression = 0, option = 0) => [32, nominal, size, 3, 1, compression, option, exact]

function canonRecordBody(current: number[], choices: number[][], fixedMovie = 1) {
    const camera = new Camera({ vendorId: 0x04a9, transport: fakeTransport(), keepAlive: false })
    const driver = protocolSession(camera).driver as CanonCamera
    Reflect.set(driver, 'supportedOperations', new Set([0x1001]))
    let value = current
    const writes: number[][] = []
    const send = async (operation: OperationDefinition, _parameters: unknown, data?: Uint8Array) => {
        if (operation.name === 'GetDeviceInfo') return { code: 0x2001, data: deviceInfo(camera, [], [0x1001, 0x9110, 0x9116]) }
        if (operation.name === 'CanonSetPropValue') {
            const view = new DataView(data!.buffer, data!.byteOffset, data!.byteLength)
            value = Array.from({ length: 8 }, (_, index) => view.getUint32(8 + index * 4, true))
            writes.push(value)
            return { code: 0x2001 }
        }
        const valueEvent = concat(words(12 + 32, 0xc189, RECORD), words(...value))
        const choicesEvent = concat(words(20 + choices.length * 32, 0xc18a, RECORD, 3, choices.length), ...choices.map(choice => words(...choice)))
        return { code: 0x2001, data: canonEvents(driver.registry, [canonValue(FIXED_MOVIE, fixedMovie), valueEvent, choicesEvent]) }
    }
    vi.spyOn(driver as unknown as { sendTransaction: typeof send }, 'sendTransaction').mockImplementation(send)
    return { camera, driver, writes }
}

describe('Canon movie record views keep the parts Slate cannot name', () => {
    it('does not offer a frame rate that belongs to a different (unnamed) frame size', async () => {
        // Current size code 4 is unnamed; size code 6 (also unnamed) at 25p is a different frame size.
        const current = record(3000, 4, 2997)
        const otherSize = record(2500, 6, 2500)
        const { camera, writes } = canonRecordBody(current, [current, otherSize])
        const { controls } = await camera.getCapabilities()
        expect(controls.frameRate?.allowedValues).toEqual(['29.97p'])
        await expect(camera.setFrameRate('25p')).rejects.toBeInstanceOf(CameraRefusedError)
        expect(writes).toEqual([])
    })

    it('does not offer a frame size that belongs to a different (unnamed) frame rate', async () => {
        // 48.00p and 47.95p pass the record validator but have no names; changing the size must not change the rate.
        const current = record(4800, 5, 4800)
        const otherRate = record(4800, 0, 4795)
        const { camera, writes } = canonRecordBody(current, [current, otherRate])
        const { controls } = await camera.getCapabilities()
        expect(controls.videoQuality?.allowedValues).toEqual(['3840x2160'])
        await expect(camera.setVideoQuality('1920x1080')).rejects.toBeInstanceOf(CameraRefusedError)
        expect(writes).toEqual([])
    })

    it('keeps the compression when the frame rate changes (two compressions Slate reads as "unknown")', async () => {
        // MP4 compression codes 1 and 2 (e.g. ALL-I and IPB Light) both read as 'unknown'.
        const allI2997 = record(3000, 5, 2997, 1),
            light5994 = record(6000, 5, 5994, 2),
            allI5994 = record(6000, 5, 5994, 1)
        const { camera, writes } = canonRecordBody(allI2997, [light5994, allI5994, allI2997])
        expect(await camera.setFrameRate('59.94p')).toBe('59.94p')
        expect(writes).toEqual([allI5994])
    })

    it('keeps the whole-record videoFormat writable when two records differ only in an unnamed compression', async () => {
        const allI2997 = record(3000, 5, 2997, 1),
            light2997 = record(3000, 5, 2997, 2)
        const { camera } = canonRecordBody(allI2997, [allI2997, light2997])
        const { controls } = await camera.getCapabilities()
        // Both labels read "3840x2160 29.97 fps · MP4 · unknown": two different records, one name.
        expect(new Set(controls.videoFormat?.allowedValues).size).toBe(controls.videoFormat?.allowedValues?.length)
        expect(controls.videoFormat?.writable).toBe(true)
    })
})

describe('Canon GetEvent framing of 0xD29E choices', () => {
    it('reads a 0xD29E word list whose first value is 32 as words, without failing the event read', () => {
        // The comment on movieRecordPropertyCodes promises: "a body that uses the code differently never
        // fails the whole event read". A plain word list [32, 1, ..., 9] is framed as a 32-byte record
        // followed by words, and runs past the event.
        const choices = [32, 1, 2, 3, 4, 5, 6, 7, 8, 9]
        const camera = new Camera({ vendorId: 0x04a9, transport: fakeTransport(), keepAlive: false })
        const registry = (protocolSession(camera).driver as CanonCamera).registry
        const event = concat(words(20 + choices.length * 4, 0xc18a, RECORD, 3, choices.length), words(...choices))
        const wire = concat(event, Uint8Array.of(8, 0, 0, 0, 0, 0, 0, 0))
        const decoded = new CanonEventDataCodec(registry).decode(wire).value
        expect(decoded[0]?.allowedValues).toEqual(choices)
    })
})
