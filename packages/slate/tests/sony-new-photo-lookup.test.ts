import { describe, expect, it, vi } from 'vitest'
import { PtpObjectIndex } from '@vendors/generic/ptp-object-index'

/** A card of `count` files in one folder, handles rising with each capture, behind standard PTP. */
function card(count: number) {
    const STORAGE = 0x00010001
    const FOLDER = 0x40000001
    const handles = [FOLDER, ...Array.from({ length: count }, (_, index) => 0x40000010 + index * 8)]
    const asked: number[] = []
    const unreadable = new Set<number>()
    const info = (handle: number) =>
        handle === FOLDER
            ? { storageID: STORAGE, objectFormat: 0x3001, associationType: 1, filename: '100MSDCF', parentObject: 0, objectCompressedSize: 0, thumbCompressedSize: 0, imagePixWidth: 0, imagePixHeight: 0, captureDate: '' }
            : { storageID: STORAGE, objectFormat: 0x3801, associationType: 0, filename: `DSC${String(handles.indexOf(handle)).padStart(5, '0')}.JPG`, parentObject: FOLDER,
                objectCompressedSize: 1000 + handles.indexOf(handle), thumbCompressedSize: 0, imagePixWidth: 0, imagePixHeight: 0, captureDate: '20261215T195041' }
    const driver = {
        sessionGeneration: 1,
        send: vi.fn(async (operation: { name: string }, parameters: any = {}) => {
            if (operation.name === 'GetDeviceInfo') return { code: 0x2001, data: { operationsSupportedRaw: [] } }
            if (operation.name === 'GetObjectHandles') return { code: 0x2001, data: handles }
            if (operation.name === 'GetObjectInfo') {
                asked.push(parameters.ObjectHandle)
                return unreadable.has(parameters.ObjectHandle) ? { code: 0x2009 } : { code: 0x2001, data: info(parameters.ObjectHandle) }
            }
            return { code: 0x2001 }
        }),
    }
    return { index: new PtpObjectIndex(driver as any), asked, unreadable, handles, STORAGE, FOLDER, name: (handle: number) => info(handle).filename }
}

describe('the file a camera has just made, found without listing the card', () => {
    it('reads the newest handle and its folder, not every file on the card', async () => {
        const { index, asked, handles, STORAGE, FOLDER, name } = card(540)
        const newest = handles.at(-1)!
        const found = await index.newest('downloadMedia', [STORAGE], indexed => indexed.info.filename === name(newest))
        expect(found?.objectHandle).toBe(newest)
        expect(asked).toEqual([newest, FOLDER])
        expect(index.folderName(found!)).toBe('100MSDCF')
    })

    it('passes over newer files that are not the one asked for', async () => {
        const { index, asked, handles, STORAGE, name } = card(540)
        const third = handles.at(-3)!
        const found = await index.newest('downloadMedia', [STORAGE], indexed => indexed.info.filename === name(third))
        expect(found?.objectHandle).toBe(third)
        expect(asked.slice(0, 3)).toEqual([handles.at(-1), handles.at(-2), third])
    })

    it('gives up after a few reads when the file is not among the newest, so the caller reads the whole card', async () => {
        const { index, asked, handles, STORAGE, name } = card(540)
        await expect(index.newest('downloadMedia', [STORAGE], indexed => indexed.info.filename === name(handles[5]!))).resolves.toBeUndefined()
        expect(asked).toHaveLength(8)
    })

    it('gives up at a handle the camera will not describe', async () => {
        const { index, asked, handles, unreadable, STORAGE, name } = card(540)
        unreadable.add(handles.at(-1)!)
        await expect(index.newest('downloadMedia', [STORAGE], indexed => indexed.info.filename === name(handles.at(-2)!))).resolves.toBeUndefined()
        expect(asked).toHaveLength(1)
    })
})
