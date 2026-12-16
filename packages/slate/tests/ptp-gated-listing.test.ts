import { Camera } from '@camera/index'
import { DeviceInfoCodec } from '@ptp/datasets/device-info-dataset'
import { ObjectInfoCodec } from '@ptp/datasets/object-info-dataset'
import { GetObjectHandles } from '@ptp/definitions/operation-definitions'
import { encodedDeviceInfo, encodedObjectInfo } from '@tests/fixtures/camera-fixtures'
import { answeringTransport, ptpContainer } from '@tests/fixtures/ptp-wire'
import { createPTPRegistry } from '@vendors/registry'
import { afterEach, describe, expect, it } from 'vitest'

type Gate = (progress: { read: number; total: number }) => boolean | Promise<boolean>
const hooks = globalThis as { __darkgradeCardListGate?: Gate }
const storage = 0x10001

/** A card of `handles` (a folder at 1, photos above it) behind a simulated USB transport; `infos()` are the ObjectInfo reads sent. */
function card(handles: number[]) {
    const registry = createPTPRegistry(true)
    const ids = GetObjectHandles.dataCodec(registry)
    const files = new Set(handles)
    const refused = new Set<number>()
    const { transport, sent } = answeringTransport(({ code, parameters: [address], transactionId }) => {
        let data: Uint8Array | undefined
        if (code === 0x1001)
            data = new DeviceInfoCodec(registry).encode(encodedDeviceInfo(registry, { operationsSupportedRaw: [0x1001, 0x1004, 0x1007, 0x1008, 0x100a] }))
        else if (code === 0x1004) data = ids.encode([storage])
        else if (code === 0x1007) data = ids.encode([...files])
        else if (code === 0x1008 && files.has(address!) && !refused.has(address!))
            data = new ObjectInfoCodec(registry).encode(
                encodedObjectInfo(registry, {
                    filename: address === 1 ? '100TEST' : `IMG_${String(address).padStart(4, '0')}.JPG`,
                    storageID: storage,
                    captureDate: '20261201T090000.1',
                    objectCompressedSize: 3,
                    objectFormat: address === 1 ? 0x3001 : 0x3801,
                    associationType: address === 1 ? 1 : 0,
                    thumbCompressedSize: address === 1 ? 0 : 5,
                })
            )
        else if (code !== 0x1008) throw Error(`Unexpected PTP command 0x${code.toString(16)}`)
        if (!data) return [ptpContainer(3, 0x2009, transactionId)]
        return [ptpContainer(2, code, transactionId, data), ptpContainer(3, 0x2001, transactionId)]
    })
    const camera = new Camera({ transport })
    const infos = () => sent.filter(({ code }) => code === 0x1008).map(({ parameters }) => parameters[0])
    const names = async () => (await camera.listMedia()).map(item => Number(item.name.slice(4, 8)))
    return { camera, files, refused, infos, names }
}

/** A gate that lets `count` files through and then says no; `asked` is what it was told. */
function letting(count: number) {
    const asked: { read: number; total: number }[] = []
    hooks.__darkgradeCardListGate = progress => (asked.push(progress), count-- > 0)
    return asked
}

describe('a card listing a host reads in pieces', () => {
    afterEach(() => delete hooks.__darkgradeCardListGate)

    it('reads the newest handles first, and returns what is known, without a throw, once the gate says no', async () => {
        const { names, infos } = card([1, 11, 12, 13, 14, 15])
        const asked = letting(2)
        expect(await names()).toEqual([15, 14])
        expect(infos()).toEqual([15, 14])
        expect(asked).toEqual([{ read: 0, total: 6 }, { read: 1, total: 6 }, { read: 2, total: 6 }])
    })

    it('reads on from there at the next listing, and ends whole with nothing read twice', async () => {
        const { names, infos } = card([1, 11, 12, 13, 14, 15])
        letting(2)
        await names()
        letting(2)
        expect(await names()).toEqual([15, 14, 13, 12])
        const asked = letting(2)
        // The last file and the folder: the gate is asked for each and never says no, so the host knows the card is whole.
        expect(await names()).toEqual([15, 14, 13, 12, 11])
        expect(asked).toEqual([{ read: 4, total: 6 }, { read: 5, total: 6 }])
        expect(infos()).toEqual([15, 14, 13, 12, 11, 1])
        // Whole and known: a later gated listing asks the gate nothing and reads nothing.
        const again = letting(0)
        expect(await names()).toEqual([15, 14, 13, 12, 11])
        expect(again).toEqual([])
        expect(infos()).toHaveLength(6)
    })

    it('gives the files in the order an ungated listing gives them, however the reading was cut', async () => {
        const gated = card([1, 11, 12, 13, 14, 15])
        for (let piece = 0; piece < 4; piece++) {
            letting(2)
            await gated.camera.listMedia()
        }
        delete hooks.__darkgradeCardListGate
        const whole = card([1, 11, 12, 13, 14, 15])
        expect((await gated.camera.listMedia()).map(item => item.id)).toEqual((await whole.camera.listMedia()).map(item => item.id))
        // Ungated reads in the camera's own order, as it always did.
        expect(whole.infos()).toEqual([1, 11, 12, 13, 14, 15])
    })

    it('drops a file deleted on the camera between two pieces', async () => {
        const { names, files } = card([1, 11, 12, 13, 14, 15])
        letting(2)
        expect(await names()).toEqual([15, 14])
        files.delete(15)
        letting(1)
        expect(await names()).toEqual([14, 13])
    })

    it('lets a gate that throws end the listing with its error, and keeps what was read', async () => {
        const { camera, names, infos } = card([1, 11, 12, 13, 14, 15])
        let allowed = 2
        hooks.__darkgradeCardListGate = () => {
            if (allowed-- > 0) return true
            throw new Error('the host is closing')
        }
        await expect(camera.listMedia()).rejects.toThrow('the host is closing')
        letting(0)
        expect(await names()).toEqual([15, 14])
        expect(infos()).toEqual([15, 14])
    })

    it('still refuses a listing it cannot verify, and reads that file again at the next one', async () => {
        const { camera, names, refused, infos } = card([1, 11, 12])
        refused.add(12)
        letting(5)
        await expect(camera.listMedia()).rejects.toThrow('Could not verify the complete card listing')
        refused.clear()
        letting(5)
        expect(await names()).toEqual([12, 11])
        expect(infos()).toEqual([12, 12, 11, 1])
    })
})
