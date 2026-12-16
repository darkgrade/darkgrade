import { CameraRefusedError } from '@camera/errors'
import { Camera } from '@camera/index'
import { DeviceInfoCodec } from '@ptp/datasets/device-info-dataset'
import { ObjectInfoCodec } from '@ptp/datasets/object-info-dataset'
import { GetObjectHandles } from '@ptp/definitions/operation-definitions'
import { encodedDeviceInfo, encodedObjectInfo } from '@tests/fixtures/camera-fixtures'
import { answeringTransport, ptpContainer } from '@tests/fixtures/ptp-wire'
import { createPTPRegistry } from '@vendors/registry'
import { describe, expect, it } from 'vitest'

const storage = 0x20001,
    otherCard = 0x10001
const original = {
    handle: 17,
    storage,
    name: 'IMG_0001.JPG',
    bytes: [1, 2, 3],
    thumb: 0x51,
    folder: false,
    captureDate: '20261201T090000.1',
    width: 6000,
    height: 4000,
}
const namesake = { ...original, handle: 34, bytes: [4, 5, 6], thumb: 0x52 }
const replacement = { ...original, name: 'IMG_0002.JPG', bytes: [7, 8, 9], thumb: 0x53 }
const reissued = {
    ...original,
    captureDate: '20261209T100000.2',
    width: 3000,
    height: 2000,
    bytes: [0xa1, 0xa2, 0xa3],
    thumb: 0x54,
}
const jpeg = (marker: number) => [0xff, 0xd8, marker, 0xff, 0xd9]

/** Only the USB transport is simulated. Both metadata and payload are taken from the addressed file. */
async function listedCard(...initial: (typeof original)[]) {
    const registry = createPTPRegistry(true)
    const ids = GetObjectHandles.dataCodec(registry)
    const storages = new Set([otherCard, storage])
    const files = new Map([original, ...initial].map(file => [file.handle, file]))
    const movedDuringRead = new Map<number, number>()
    const refusals = new Map<number, number>() // opcode → handle
    const { transport, sent } = answeringTransport(({ code, parameters: [address, offset, length], transactionId }) => {
        if (address !== undefined && refusals.get(code) === address)
            return [ptpContainer(3, code === 0x101b ? 0x2007 : 0x200f, transactionId)]
        const file = files.get(address!)
        let data: Uint8Array | undefined
        switch (code) {
            case 0x1001:
                data = new DeviceInfoCodec(registry).encode(
                    encodedDeviceInfo(registry, {
                        operationsSupportedRaw: [0x1001, 0x1004, 0x1007, 0x1008, 0x100a, 0x101b],
                    })
                )
                break
            case 0x1004:
                data = ids.encode([...storages])
                break
            case 0x1007:
                data = ids.encode([...files.values()].filter(f => f.storage === address).map(f => f.handle))
                break
            case 0x1008:
                if (file)
                    data = new ObjectInfoCodec(registry).encode(
                        encodedObjectInfo(registry, {
                            filename: file.name,
                            storageID: movedDuringRead.get(file.handle) ?? file.storage,
                            captureDate: file.captureDate,
                            imagePixWidth: file.width,
                            imagePixHeight: file.height,
                            objectCompressedSize: file.bytes.length,
                            objectFormat: file.folder ? 0x3001 : 0x3801,
                            associationType: file.folder ? 1 : 0,
                            thumbCompressedSize: file.folder ? 0 : jpeg(file.thumb).length,
                        })
                    )
                break
            case 0x100a:
                if (file && !file.folder) data = Uint8Array.from(jpeg(file.thumb))
                break
            case 0x101b:
                if (file && !file.folder) data = Uint8Array.from(file.bytes.slice(offset, offset! + length!))
                break
            default:
                throw Error(`Unexpected PTP command 0x${code.toString(16)}`)
        }
        if (!data) return [ptpContainer(3, 0x2009, transactionId)] // InvalidObjectHandle
        const actualBytes = code === 0x101b ? registry.codecs.uint32.encode(data.length) : undefined
        return [ptpContainer(2, code, transactionId, data), ptpContainer(3, 0x2001, transactionId, actualBytes)]
    })
    const camera = new Camera({ transport })
    const item = (await camera.listMedia()).find(item => item.slot === 2 && item.name === original.name)!
    expect(item).toMatchObject({ sizeBytes: 3, previews: ['thumbnail'] })
    sent.length = 0
    const commands = () => sent.map(({ code, parameters }) => [code, ...parameters])
    const fetches = () => commands().filter(([code]) => [0x1009, 0x100a, 0x101b].includes(code!))
    return { camera, files, storages, movedDuringRead, refusals, id: item.id, commands, fetches }
}

describe('PTP media identity on the wire', () => {
    it('reads an unknown ObjectInfo on the next explicit inventory, without re-reading known files', async () => {
        const { camera, files, refusals, commands } = await listedCard()
        files.set(34, { ...namesake, name: 'IMG_0034.JPG' })
        refusals.set(0x1008, 34)
        await expect(camera.listMedia()).rejects.toThrow('Could not verify the complete card listing')
        refusals.clear()
        expect((await camera.listMedia()).map(item => item.name)).toContain('IMG_0034.JPG')
        expect(commands().filter(([op]) => op === 0x1008)).toEqual([[0x1008, 34], [0x1008, 34]])
    })

    it('retires a known folder observed absent before a photo reuses its handle', async () => {
        const { camera, files, commands } = await listedCard({ ...namesake, folder: true, name: '101TEST' })
        await camera.listMedia()
        expect(commands().filter(([op]) => op === 0x1008)).toEqual([])
        files.delete(34)
        await camera.listMedia()
        files.set(34, { ...replacement, handle: 34 })
        expect((await camera.listMedia()).map(item => item.name)).toContain(replacement.name)
        expect(commands().filter(([op]) => op === 0x1008)).toEqual([[0x1008, 34]])
    })

    it('does not paint a cached file from another storage when the same address is reissued', async () => {
        const { camera, files } = await listedCard()
        files.set(17, { ...replacement, storage: otherCard })
        expect(await camera.listMedia()).toMatchObject([{ name: replacement.name, slot: 1 }])
    })

    it('retires an absent storage and updates the listed slot when the inventory changes', async () => {
        const { camera, files, storages, commands } = await listedCard(namesake)
        storages.delete(otherCard)
        expect((await camera.listMedia()).map(item => item.slot)).toEqual([1, 1])
        expect(commands().filter(([op]) => op === 0x1008)).toEqual([])
        storages.delete(storage)
        expect(await camera.listMedia()).toEqual([])
        files.set(17, replacement)
        storages.add(storage)
        expect((await camera.listMedia()).map(item => item.name)).toContain(replacement.name)
    })

    it('does not issue an ID when ObjectInfo disagrees with the enumerated storage', async () => {
        const { camera, files, movedDuringRead } = await listedCard()
        files.set(34, { ...replacement, handle: 34 })
        movedDuringRead.set(34, otherCard)
        await expect(camera.listMedia()).rejects.toThrow('Could not verify the complete card listing')
        movedDuringRead.clear()
        expect((await camera.listMedia()).map(item => item.name)).toContain(replacement.name)
    })

    it.each(['getMediaPreview', 'downloadMedia'] as const)(
        '%s rebinds a reused handle to the unique file on the original storage',
        async operation => {
            const { camera, files, id, fetches, commands } = await listedCard()
            files.set(17, replacement)
            files.set(51, { ...original, handle: 51 })
            const bytes = await camera[operation](id)
            expect({ fetches: fetches(), bytes: [...bytes] }).toEqual(
                operation === 'downloadMedia'
                    ? { fetches: [[0x101b, 51, 0, 3]], bytes: original.bytes }
                    : { fetches: [[0x100a, 51]], bytes: jpeg(original.thumb) }
            )
            expect(commands().slice(0, -1)).toEqual([[0x1008, 17], [0x1004], [0x1007, storage, 0, 0], [0x1008, 51]])
        }
    )

    it.each(['getMediaPreview', 'downloadMedia'] as const)(
        '%s checks the selected observation without a host relist',
        async operation => {
            const { camera, files, id, fetches } = await listedCard()
            files.set(17, reissued)
            await expect(camera[operation](id)).rejects.toBeInstanceOf(CameraRefusedError)
            expect(fetches()).toEqual([])
            const [current] = await camera.listMedia()
            expect(current).toMatchObject({
                name: original.name,
                sizeBytes: 3,
                capturedAt: '2026-12-09T10:00:00',
                widthPixels: 3000,
                heightPixels: 2000,
            })
            expect(current!.id).not.toBe(id)
            expect([...(await camera[operation](current!.id))]).toEqual(
                operation === 'downloadMedia' ? reissued.bytes : jpeg(reissued.thumb)
            )
        }
    )

    it.each([
        ['capture date alone', { captureDate: '20261201T090000.2' }],
        ['width alone', { width: 3000 }],
        ['height alone', { height: 2000 }],
        ['date no longer reported', { captureDate: '' }],
        ['dimensions no longer reported', { width: 0, height: 0 }],
    ] as const)('does not silently drop a listed constraint: %s', async (_reason, change) => {
        const { camera, files, id, fetches } = await listedCard()
        files.set(17, { ...original, ...change, bytes: reissued.bytes })
        await expect(camera.downloadMedia(id)).rejects.toBeInstanceOf(CameraRefusedError)
        expect(fetches()).toEqual([])
    })

    it('rebinds to the unique full observation among same-card namesakes', async () => {
        const { camera, files, id, fetches } = await listedCard()
        files.set(17, reissued)
        files.set(34, { ...namesake, width: 3000 })
        files.set(51, { ...original, handle: 51 })
        expect([...(await camera.downloadMedia(id))]).toEqual(original.bytes)
        expect(fetches()).toEqual([[0x101b, 51, 0, 3]])
    })

    it('cannot prove a rebind unique when a plausible sibling stops reporting its date', async () => {
        const { camera, files, id, fetches } = await listedCard()
        files.delete(17)
        files.set(51, { ...original, handle: 51 })
        files.set(34, { ...namesake, captureDate: '' })
        await expect(camera.getMediaPreview(id)).rejects.toBeInstanceOf(CameraRefusedError)
        expect(fetches()).toEqual([])
    })

    it('requires only fields observed at issuance, even when later ObjectInfo is richer', async () => {
        const { camera, files, id, fetches } = await listedCard({ ...original, captureDate: '', width: 0 })
        files.set(17, original)
        await camera.downloadMedia(id)
        expect(fetches()).toEqual([[0x101b, 17, 0, 3]])
        files.set(17, { ...original, height: 0 })
        await expect(camera.downloadMedia(id)).rejects.toBeInstanceOf(CameraRefusedError)
        expect(fetches()).toHaveLength(1)
    })

    it('retains historical name/optional-size lookup, not a fabricated prior observation', async () => {
        const { camera, files, fetches } = await listedCard()
        const prefix = 'ptp:20001:11:'
        files.set(17, reissued)
        expect([...(await camera.downloadMedia(prefix + '3:IMG_0001.JPG'))]).toEqual(reissued.bytes)
        files.delete(17)
        files.set(51, { ...reissued, handle: 51, bytes: [4, 5] })
        await expect(camera.downloadMedia(prefix + '3:IMG_0001.JPG')).rejects.toBeInstanceOf(CameraRefusedError)
        expect([...(await camera.downloadMedia(prefix + ':IMG_0001.JPG'))]).toEqual([4, 5])
        expect(fetches()).toEqual([
            [0x101b, 17, 0, 3],
            [0x101b, 51, 0, 2],
        ])
    })

    it('does not take the first namesake on another storage when handles are renumbered', async () => {
        const { camera, files, id, fetches } = await listedCard({ ...namesake, storage: otherCard })
        files.delete(17)
        files.set(51, { ...original, handle: 51 })
        const bytes = await camera.downloadMedia(id)
        expect({ fetches: fetches(), bytes: [...bytes] }).toEqual({
            fetches: [[0x101b, 51, 0, 3]],
            bytes: original.bytes,
        })
    })

    it('keeps a freshly matching original even with a namesake on the same storage', async () => {
        const { camera, id, commands } = await listedCard(namesake)
        expect([...(await camera.downloadMedia(id))]).toEqual(original.bytes)
        expect(commands()).toEqual([
            [0x1008, 17],
            [0x101b, 17, 0, 3],
        ])
    })

    it('checks sibling handles afresh before declaring the fallback unique', async () => {
        const { camera, files, id, fetches } = await listedCard({ ...namesake, name: 'OLD.JPG' })
        files.delete(17)
        files.set(34, namesake)
        files.set(51, { ...original, handle: 51 })
        await expect(camera.getMediaPreview(id)).rejects.toMatchObject({
            name: 'CameraRefusedError',
            message: expect.stringContaining('More than one file matches IMG_0001.JPG'),
        })
        expect(fetches()).toEqual([])
    })

    it.each([
        ['different size', { ...original, bytes: [7, 8, 9, 10] }],
        ['folder', { ...original, folder: true }],
        ['same handle and metadata on another card', { ...original, storage: otherCard, bytes: namesake.bytes }],
        ['vanished original with only a foreign namesake', undefined],
    ] satisfies [string, typeof original | undefined][])(
        'refuses: %s, without issuing any payload command',
        async (_reason, occupant) => {
            const { camera, files, id, fetches } = await listedCard()
            if (!occupant) files.set(34, { ...namesake, storage: otherCard })
            files.delete(17)
            if (occupant) files.set(17, occupant)
            await expect(camera.downloadMedia(id)).rejects.toBeInstanceOf(CameraRefusedError)
            expect(fetches()).toEqual([])
        }
    )

    it('refuses an incomplete scan even after finding one match', async () => {
        const { camera, files, id, fetches, refusals } = await listedCard()
        files.delete(17)
        files.set(51, { ...original, handle: 51 })
        files.set(34, namesake)
        refusals.set(0x1008, 34)
        await expect(camera.downloadMedia(id)).rejects.toBeInstanceOf(CameraRefusedError)
        expect(fetches()).toEqual([])
    })

    it('does not rebind or retry on IncompleteTransfer', async () => {
        const { camera, id, commands, refusals } = await listedCard(namesake)
        refusals.set(0x101b, 17)
        await expect(camera.downloadMedia(id)).rejects.toBeInstanceOf(CameraRefusedError)
        expect(commands()).toEqual([
            [0x1008, 17],
            [0x101b, 17, 0, 3],
        ])
    })
})
