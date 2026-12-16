import { afterEach, describe, expect, it, vi } from 'vitest'

// Each release in the fixture waits out the real half-press dwell.
vi.setConfig({ testTimeout: 20_000 })
import { SonyCamera } from '@vendors/sony/sony-camera'
import { Camera } from '@camera/index'
import { protocolSession } from '@camera/protocol-session'

const SIZE = 0xd268
const FORMAT = 0xd253

/** A Sony body whose inventory lists PC Save Image Size as the bench FX2 does (1 = original, 2 = 2M; at 2). */
function fixture({ format = 'JPEG', size = { raw: 2, enabled: true, getSet: 1, offered: [1, 2] } as { raw: number; enabled: boolean; getSet: number; offered: number[] } | null } = {}) {
    const facade = new Camera({ vendorId: 0x054c, transport: { isLittleEndian: () => true } as any })
    const camera = protocolSession(facade).driver as SonyCamera
    vi.spyOn(protocolSession(facade), 'getSonyPropertyStates').mockResolvedValue([])
    Object.assign(camera, { liveViewPostViewEnabled: true })
    const cache = (camera as any).propertyCache as Map<number, any>
    const body = { format, sizeRaw: size?.raw ?? 2, refuseSize: false, gone: false }
    const list = () => {
        cache.set(0x500a, { vendorExtensions: { enabled: true } })
        cache.set(FORMAT, { currentValueDecoded: body.format, vendorExtensions: { enabled: true } })
        if (size)
            cache.set(SIZE, {
                currentValueRaw: body.sizeRaw,
                sonyGetSetFlag: size.getSet,
                vendorExtensions: { enabled: size.enabled, enumValuesGetSet: { raw: size.offered, decoded: size.offered.map(value => (value === 1 ? 'ORIGINAL' : 'REDUCED')) } },
            })
    }
    list()
    camera.refreshPropertyStates = vi.fn(async () => (list(), []))
    const sent: string[] = []
    let destinationRaw = 0x0010
    camera.get = vi.fn(async property => {
        list()
        if (property.name === 'FocusMode') return 'Manual'
        if (property.name === 'PcSaveImageSize') return body.sizeRaw === 1 ? 'ORIGINAL' : 'REDUCED'
        if (property.name === 'StillFileFormat') return body.format
        return 'CAMERA_DEVICE'
    }) as any
    camera.set = vi.fn(async (property, value) => {
        if (property.name === 'PcSaveImageSize' && body.refuseSize) throw new Error('refused')
        sent.push(`${property.name}:${value}`)
        if (property.name === 'PcSaveImageSize') body.sizeRaw = value === 'ORIGINAL' ? 1 : 2
        if (property.name === 'StillImageSaveDestination') {
            const codec = camera.registry.properties.StillImageSaveDestination.codec(camera.registry)
            destinationRaw = new DataView(codec.encode(value as any).buffer).getUint16(0, true)
        }
        if (property.name === 'ShutterReleaseButton' && value === 'DOWN') {
            if (destinationRaw & 1) (camera as any).handleEvent({ code: 0xc201, parameters: [7], transactionId: 1 })
            ;(camera as any).handleEvent({ code: 0xc206, parameters: [], transactionId: 1 })
        }
    }) as any
    const written: Array<{ code: number; data: number[] }> = []
    camera.send = vi.fn(async (operation, parameters, data) => {
        if (operation.name === 'SDIO_SetExtDevicePropValue') {
            written.push({ code: parameters.DevicePropCode, data: [...data] })
            if (parameters.DevicePropCode === SIZE) body.sizeRaw = data[0]
            return { code: body.gone ? 0x2002 : 0x2001 }
        }
        return operation.name === 'GetObjectInfo'
            ? { code: 0x2001, data: { objectCompressedSize: 4 } }
            : { code: 0x2001, data: Uint8Array.of(0xff, 0xd8, 0xff, 0xd9) }
    }) as any
    const photo = (fullSizeCopy = true) => camera.captureImage({ autofocus: false, fullSizeCopy })
    const sizeWrites = () => sent.filter(line => line.startsWith('PcSaveImageSize:'))
    const restore = (atDisconnect = false) => (camera as any).restoreCopySize(atDisconnect) as Promise<void>
    return { camera, body, sent, written, photo, sizeWrites, restore }
}

/** A host that remembers held settings, as Studio does in its preferences. */
function host(remembered: Record<number, string | number> = {}) {
    const memory = new Map<number, string | number>(Object.entries(remembered).map(([code, value]) => [Number(code), value]))
    ;(globalThis as any).__darkgradeHeldSettings = {
        read: (code: number) => memory.get(code),
        write: (code: number, value: string | number | undefined) => (value === undefined ? memory.delete(code) : memory.set(code, value)),
    }
    return memory
}
afterEach(() => delete (globalThis as any).__darkgradeHeldSettings)

const before = (sent: string[], first: string, second: string) => sent.indexOf(first) >= 0 && sent.indexOf(first) < sent.indexOf(second)

describe("Sony: the computer's copy of a photo saved to both is the photo itself", () => {
    it.each(['JPEG', 'RAW'])('asks a body set to %s for the original before the first release, once for the session, and puts the setting back when the session ends', async format => {
        const { photo, sent, sizeWrites, restore, body } = fixture({ format })
        await photo()
        expect(before(sent, 'PcSaveImageSize:ORIGINAL', 'ShutterReleaseButton:DOWN')).toBe(true)
        // The destination is put back after the release; the copy size is held for the session.
        expect(sent.at(-1)).toBe('StillImageSaveDestination:CAMERA_DEVICE')
        await photo()
        await photo()
        expect(sizeWrites()).toEqual(['PcSaveImageSize:ORIGINAL'])
        await restore()
        expect(sizeWrites()).toEqual(['PcSaveImageSize:ORIGINAL', 'PcSaveImageSize:REDUCED'])
        expect(body.sizeRaw).toBe(2)
        // Put back once: a second end of session writes nothing.
        await restore()
        expect(sizeWrites()).toHaveLength(2)
    })

    it('holds the original again when the person set the reduced copy back on the body during the session', async () => {
        const { photo, sizeWrites, restore, body } = fixture()
        await photo()
        body.sizeRaw = 2
        await photo()
        expect(sizeWrites()).toEqual(['PcSaveImageSize:ORIGINAL', 'PcSaveImageSize:ORIGINAL'])
        await restore()
        expect(body.sizeRaw).toBe(2)
    })

    it('takes a RAW+JPEG photo exactly as before: the setting is never written', async () => {
        const { photo, sizeWrites, restore } = fixture({ format: 'RAW+JPEG' })
        await photo()
        await restore()
        expect(sizeWrites()).toEqual([])
    })

    it('puts the setting back before a RAW+JPEG release when an earlier JPEG photo of the session changed it', async () => {
        const { photo, sent, sizeWrites, body } = fixture()
        await photo()
        sent.length = 0
        body.format = 'RAW+JPEG'
        await photo()
        expect(before(sent, 'PcSaveImageSize:REDUCED', 'ShutterReleaseButton:DOWN')).toBe(true)
        expect(sizeWrites()).toEqual(['PcSaveImageSize:REDUCED'])
    })

    it.each([
        ['does not list the setting', null],
        ['lists it disabled', { raw: 2, enabled: false, getSet: 1, offered: [1, 2] }],
        ['lists it read-only', { raw: 2, enabled: true, getSet: 0, offered: [1, 2] }],
        ['does not offer the original', { raw: 2, enabled: true, getSet: 1, offered: [2] }],
        ['is already on the original', { raw: 1, enabled: true, getSet: 1, offered: [1, 2] }],
    ] as const)('writes nothing on a body that %s', async (_case, size) => {
        const { photo, sizeWrites, restore, camera } = fixture({ size: size && { ...size, offered: [...size.offered] } })
        await photo()
        await restore()
        expect(sizeWrites()).toEqual([])
        expect((camera.get as any).mock.calls.some(([property]: any[]) => property.name === 'PcSaveImageSize')).toBe(false)
    })

    it('leaves the setting alone for a caller that does not want the photo on the computer', async () => {
        const { photo, sizeWrites } = fixture()
        await photo(false)
        expect(sizeWrites()).toEqual([])
    })

    it('writes the setting back at disconnect with one write that is not waited for', async () => {
        const { camera, photo, written, sizeWrites, restore, body } = fixture()
        await photo()
        const reads = (camera.refreshPropertyStates as any).mock.calls.length
        await restore(true)
        expect(written).toEqual([{ code: SIZE, data: [2] }])
        expect(body.sizeRaw).toBe(2)
        // No confirmed set and no wait on the inventory: nothing that could hold a quit.
        expect(sizeWrites()).toEqual(['PcSaveImageSize:ORIGINAL'])
        expect((camera.refreshPropertyStates as any).mock.calls.length).toBe(reads)
        await restore(true)
        expect(written).toHaveLength(1)
    })

    it('tells the host the person’s value before changing the body, and has it forgotten once the value is back', async () => {
        const memory = host()
        const { photo, restore, camera } = fixture()
        const order: string[] = []
        const set = (camera.set as any).getMockImplementation()
        camera.set = vi.fn(async (property, value) => {
            if (property.name === 'PcSaveImageSize') order.push(`${value} with ${memory.get(SIZE) ?? 'nothing'} remembered`)
            return set(property, value)
        }) as any
        await photo()
        expect(order).toEqual(['ORIGINAL with REDUCED remembered'])
        expect(memory.get(SIZE)).toBe('REDUCED')
        await restore(true)
        expect(memory.has(SIZE)).toBe(false)
    })

    it('puts a body back at connect when a session that never disconnected left it on the original', async () => {
        const memory = host({ [SIZE]: 'REDUCED' })
        const { camera, sizeWrites, body } = fixture({ size: { raw: 1, enabled: true, getSet: 1, offered: [1, 2] } })
        await (camera as any).restoreLeftCopySize()
        expect(sizeWrites()).toEqual(['PcSaveImageSize:REDUCED'])
        expect(body.sizeRaw).toBe(2)
        expect(memory.has(SIZE)).toBe(false)
    })

    it('forgets a remembered value without writing when the person has set the body since', async () => {
        const memory = host({ [SIZE]: 'REDUCED' })
        const { camera, sizeWrites } = fixture()
        await (camera as any).restoreLeftCopySize()
        expect(sizeWrites()).toEqual([])
        expect(memory.has(SIZE)).toBe(false)
    })

    it('keeps the value remembered when the body refuses the write at connect, and connects all the same', async () => {
        const memory = host({ [SIZE]: 'REDUCED' })
        const { camera, body } = fixture({ size: { raw: 1, enabled: true, getSet: 1, offered: [1, 2] } })
        body.refuseSize = true
        await expect((camera as any).restoreLeftCopySize()).resolves.toBeUndefined()
        expect(memory.get(SIZE)).toBe('REDUCED')
    })

    it('leaves the setting to the session that holds it when the session is reopened mid-way', async () => {
        const memory = host()
        const { camera, photo, sizeWrites } = fixture()
        await photo()
        await (camera as any).restoreLeftCopySize()
        expect(sizeWrites()).toEqual(['PcSaveImageSize:ORIGINAL'])
        expect(memory.get(SIZE)).toBe('REDUCED')
    })

    it('works as before on a host with no memory, or one whose memory throws', async () => {
        ;(globalThis as any).__darkgradeHeldSettings = { read: () => { throw new Error('disk') }, write: () => { throw new Error('disk') } }
        const { camera, photo, sizeWrites, restore } = fixture()
        await (camera as any).restoreLeftCopySize()
        await photo()
        await restore(true)
        expect(sizeWrites()).toEqual(['PcSaveImageSize:ORIGINAL'])
    })

    it('still takes the photo when the body refuses the setting', async () => {
        const { photo, body, sent, sizeWrites, restore } = fixture()
        body.refuseSize = true
        await expect(photo()).resolves.toMatchObject({ data: Uint8Array.of(0xff, 0xd8, 0xff, 0xd9) })
        expect(sent).toContain('ShutterReleaseButton:DOWN')
        await restore()
        expect(sizeWrites()).toEqual([])
    })
})
