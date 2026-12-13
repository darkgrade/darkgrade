/**
 * Card, media, battery, clock, camera information and events on simulated Sony, Canon, Nikon and
 * generic PTP bodies. Replies are encoded with the real codecs (DeviceInfo, StorageInfo,
 * ObjectInfo, Sony property inventories and content lists, Canon and Nikon event records), and each
 * vendor covers a confirmed result, a refusal, an unsupported case and, for writes, an unknown
 * outcome.
 */
import { CameraOutcomeUnknownError, CameraRefusedError, CameraUnsupportedError } from '@camera/errors'
import { Camera } from '@camera/index'
import { PTPDisconnectedError, PTPTimeoutError } from '@core/ptp-errors'
import { readCameraObjectHandles } from '@vendors/generic/storage'
import type { CanonCamera } from '@vendors/canon/canon-camera'
import type { NikonCamera } from '@vendors/nikon/nikon-camera'
import type { SonyCamera } from '@vendors/sony/sony-camera'
import type { DeviceInfo } from '@ptp/datasets/device-info-dataset'
import { DevicePropDescCodec } from '@ptp/datasets/device-prop-desc-dataset'
import type { ObjectInfo } from '@ptp/datasets/object-info-dataset'
import { StorageInfoCodec } from '@ptp/datasets/storage-info-dataset'
import { CanonEventDataCodec } from '@vendors/canon/datasets/canon-event-data-dataset'
import { canonEvents, canonObjectAdded, canonValue } from '@tests/fixtures/canon-events'
import { SDIDevicePropInfoArrayCodec } from '@vendors/sony/datasets/sdi-ext-device-prop-info-dataset'
import type { Registry } from '@vendors/registry'
import type { OperationDefinition } from '@ptp/types/operation'
import type { PTPEvent, TransportInterface } from '@transport/interfaces/transport.interface'
import { TransportType } from '@transport/interfaces/transport-types'
import { decodeMediaId, encodeMediaId } from '@vendors/generic/media-id'
import { NikonEventDataCodec } from '@vendors/nikon/event-data'
import { SonyWifiCamera } from '@vendors/sony/sdk-camera'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { protocolSession } from '@camera/protocol-session'
import { concatenate, encodedDeviceInfo, encodedObjectInfo, syntheticJpeg } from '@tests/fixtures/camera-fixtures'
import { sonyContentList } from '@tests/fixtures/sony-content-list'

afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
})

type Send = (operation: OperationDefinition, parameters: Record<string, unknown>, data?: Uint8Array) => Promise<{ code: number; data?: unknown }>

function simulatedTransport(type = TransportType.USB) {
    let deliver: ((event: PTPEvent) => void) | undefined
    const transport = {
        isLittleEndian: () => true,
        isConnected: () => true,
        getType: () => type,
        on: (handler: (event: PTPEvent) => void) => {
            deliver = handler
        },
    } as unknown as TransportInterface
    return { transport, emit: (event: PTPEvent) => deliver?.(event) }
}

const deviceInfo = (
    registry: Registry,
    { manufacturer, model, firmware }: { manufacturer: string; model: string; firmware: string },
    devicePropertiesSupported: number[],
    operationsSupportedRaw: number[],
    eventsSupportedRaw: number[] = []
): DeviceInfo =>
    encodedDeviceInfo(registry, {
        operationsSupportedRaw, eventsSupportedRaw,
        devicePropertiesSupported,
        manufacturer,
        model,
        deviceVersion: firmware,
        serialNumber: '0001',
    })

interface CardFile {
    handle: number
    storageId: number
    name: string
    bytes: Uint8Array
    captureDate: string
    thumbnail?: Uint8Array
    /** What ObjectInfo reports, when it differs from the real length (0xffffffff over 4 GiB). */
    reportedSize?: number
    folder?: boolean
    /** The handle of the folder it is in. */
    parent?: number
}

function objectInfo(registry: Registry, file: CardFile): ObjectInfo {
    return encodedObjectInfo(registry, {
        storageID: file.storageId,
        objectFormat: file.folder ? 0x3001 : 0x3801,
        objectCompressedSize: file.reportedSize ?? file.bytes.length,
        parentObject: file.parent ?? 0,
        thumbFormat: file.thumbnail ? 0x3801 : 0,
        thumbCompressedSize: file.thumbnail?.length ?? 0,
        thumbPixWidth: file.thumbnail ? 160 : 0,
        thumbPixHeight: file.thumbnail ? 120 : 0,
        imagePixWidth: file.folder ? 0 : 6000,
        imagePixHeight: file.folder ? 0 : 4000,
        imageBitDepth: 24,
        associationType: file.folder ? 1 : 0,
        filename: file.name,
        captureDate: file.captureDate,
        modificationDate: file.captureDate,
    })
}

function storageInfo(registry: Registry, freeBytes: number, freeImages: number) {
    const codec = new StorageInfoCodec(registry)
    return codec.decode(
        codec.encode({
            storageType: 4,
            filesystemType: 2,
            accessCapability: 0,
            maxCapacity: 64_000_000_000n,
            freeSpaceInBytes: BigInt(freeBytes),
            freeSpaceInImages: freeImages,
            storageDescription: 'SD',
            volumeLabel: '',
        })
    ).value
}

/** A standard DevicePropDesc for one property, decoded by the real codec. */
function descriptor(registry: Registry, code: number, type: number, value: number | string, writable: boolean) {
    const encode = (current: number | string) =>
        type === 0xffff ? registry.codecs.string.encode(String(current)) : registry.codecs.uint8.encode(Number(current))
    const wire = concatenate([
        registry.codecs.uint16.encode(code),
        registry.codecs.uint16.encode(type),
        Uint8Array.of(writable ? 1 : 0),
        encode(value),
        encode(value),
        Uint8Array.of(0),
    ])
    return new DevicePropDescCodec(registry).decode(wire).value
}

const jpeg = (marker: number) => Uint8Array.of(0xff, 0xd8, marker, 0xff, 0xd9)

/** The card and clock of a standard PTP body; each vendor adds its own replies on top. */
function standardCard(
    registry: Registry,
    options: { identity: { manufacturer: string; model: string; firmware: string }; clock?: boolean; thumbnails?: boolean }
) {
    const files: CardFile[] = [
        { handle: 0x01, storageId: 0x00010001, name: 'DCIM', bytes: new Uint8Array(), captureDate: '', folder: true },
        { handle: 0x02, storageId: 0x00010001, name: '100CANON', bytes: new Uint8Array(), captureDate: '', folder: true, parent: 0x01 },
        { handle: 0x11, storageId: 0x00010001, name: 'IMG_0001.JPG', bytes: jpeg(1), captureDate: '20261124T091500', thumbnail: jpeg(0x51), parent: 0x02 },
        // The newest file, dated by a clock that reset (as the bench Z5 II's did), and with a handle below an older
        // clip's (a Nikon handle carries the file type in its top byte): its file number still says it is newest.
        { handle: 0x12, storageId: 0x00010001, name: 'IMG_0004.CR3', bytes: Uint8Array.of(1, 2, 3, 4, 5, 6, 7), captureDate: '20250101T000000', parent: 0x02 },
        { handle: 0x13, storageId: 0x00010001, name: 'MVI_0003.MP4', bytes: Uint8Array.of(9, 9, 9), captureDate: '20261124T091505', parent: 0x02 },
    ]
    const state = {
        // The second entry is an empty slot's placeholder.
        storageIds: [0x00010001, 0x00020000],
        clock: '20260101T000000',
        eventsSupportedRaw: [] as number[],
        clockApplies: true,
        clockWritable: true,
        clockResponse: 0x2001,
        refuseThumbnails: false,
        extraOperations: [] as number[],
        refuseDownloads: false,
        downloads: [] as number[],
    }
    const send: Send = async (operation, parameters, data) => {
        switch (operation.name) {
            case 'GetDeviceInfo':
                return {
                    code: 0x2001,
                    data: deviceInfo(
                        registry,
                        options.identity,
                        options.clock === false ? [0x5001] : [0x5001, 0x5011],
                        // GetDeviceInfo, the storage and object listing, GetObject, GetPartialObject; GetThumb optional.
                        [0x1001, 0x1004, 0x1005, 0x1007, 0x1008, 0x1009, 0x101b, ...(options.thumbnails === false ? [] : [0x100a]), ...state.extraOperations], state.eventsSupportedRaw
                    ),
                }
            case 'GetStorageIDs':
                return { code: 0x2001, data: state.storageIds }
            case 'GetStorageInfo':
                return { code: 0x2001, data: storageInfo(registry, 32_000_000_000, 1250) }
            case 'GetObjectHandles':
                return {
                    code: 0x2001,
                    data: files.filter(file => file.storageId === parameters.StorageID).map(file => file.handle),
                }
            case 'GetObjectInfo': {
                const file = files.find(candidate => candidate.handle === parameters.ObjectHandle)
                return file ? { code: 0x2001, data: objectInfo(registry, file) } : { code: 0x2009 }
            }
            case 'GetLargeThumb': return { code: state.refuseThumbnails ? 0x2019 : 0x2001, data: jpeg(0x52) }
            case 'GetThumb': {
                if (state.refuseThumbnails) return { code: 0x2019 }
                const file = files.find(candidate => candidate.handle === parameters.ObjectHandle)
                return file?.thumbnail ? { code: 0x2001, data: file.thumbnail } : { code: 0x2009 }
            }
            case 'GetPartialObject':
            case 'GetPartialObjectEx': {
                const file = files.find(candidate => candidate.handle === parameters.ObjectHandle)
                if (!file) return { code: 0x2009 }
                if (state.refuseDownloads) return { code: 0x2019 }
                state.downloads.push(file.handle)
                const offset = Number(parameters.Offset ?? parameters.OffsetLower)
                const length = Number(parameters.MaxBytes ?? parameters.MaxSizeLower)
                return { code: 0x2001, data: file.bytes.slice(offset, offset + length) }
            }
            case 'GetDevicePropDesc':
                if (parameters.DevicePropCode === 0x5011)
                    return { code: 0x2001, data: descriptor(registry, 0x5011, 0xffff, state.clock, state.clockWritable) }
                if (parameters.DevicePropCode === 0x5001)
                    return { code: 0x2001, data: descriptor(registry, 0x5001, 0x0002, 64, false) }
                return { code: 0x200a }
            case 'SetDevicePropValue':
                expect(parameters.DevicePropCode).toBe(0x5011)
                if (state.clockResponse !== 0x2001) return { code: state.clockResponse }
                if (state.clockApplies) state.clock = registry.codecs.string.decode(data!).value
                return { code: 0x2001 }
        }
        return { code: 0x2005 }
    }
    return { files, state, send }
}

/** A Sony live-view dataset: offset and size of the JPEG, no focal frames, then the JPEG at offset 24. */
function liveViewDataset(image: Uint8Array): Uint8Array {
    const header = new Uint8Array(24)
    const view = new DataView(header.buffer)
    view.setUint32(0, header.length, true)
    view.setUint32(4, image.length, true)
    return concatenate([header, image])
}

/** Simulated Sony body: SDIO inventory with card, battery and mode properties, content list, transfer. */
function sonyCamera(advertisedEvents: number[] = []) {
    const { transport, emit } = simulatedTransport()
    const camera = new Camera({ vendorId: 0x054c, transport })
    const driver = protocolSession(camera).driver as SonyCamera
    driver.sessionId = 7
    const codecs = driver.registry.codecs
    const body = {
        slotOneStatus: 1,
        slotTwoStatus: 2,
        photosRemaining: 412,
        transfer: false,
        operatingMode: 1,
        /** Native RecordingState (0xD21D), or undefined when the body leaves it out of its inventory. */
        recording: 0 as number | undefined,
        /** DeviceOverheatingState (0xD251), or undefined when the body leaves it out. */
        overheating: undefined as number | undefined,
        inventoryResponse: 0x2001,
        controls: [] as string[],
        dateTimeResult: 1 as number | undefined,
        dateTimeResponse: 0x2001,
        previewResponse: 0x2001,
        previewMarkers: new Map<string, number>(),
        slot: 1,
        slotReply: undefined as number | undefined,
        storageIds: [0x00010001],
        unreadableHandle: 0,
        truncateLastContent: false,
        listResponse: 0x2001,
        /** Card-index reads answered CameraStatusError (0xA106) before the body answers again. */
        statusErrors: 0,
        transferModeChanges: [] as string[],
        downloads: [] as number[],
        dateTimeWrites: [] as string[],
        listQueries: [] as number[],
    }
    const bigClip = 0x1_2345_6789
    const card: CardFile[] = [
        { handle: 0x21, storageId: 0x00010001, name: 'DSC00001.ARW', bytes: Uint8Array.of(1, 2, 3, 4), captureDate: '' },
        { handle: 0x22, storageId: 0x00010001, name: 'C0001.MP4', bytes: Uint8Array.of(5, 6), captureDate: '', reportedSize: 0xffffffff },
    ]
    const contents = [
        { contentId: 3, createdLocalMs: Date.UTC(2026, 10, 24, 9, 0, 0), files: [{ fileId: 1, path: 'DCIM/100MSDCF/DSC00001.ARW', size: 4 }] },
        { contentId: 4, createdLocalMs: Date.UTC(2026, 10, 24, 9, 5, 0), files: [
            { fileId: 1, path: 'PRIVATE/M4ROOT/CLIP/C0001.MP4', size: bigClip, video: true },
            { fileId: 2, path: 'PRIVATE/M4ROOT/CLIP/C0001M01.XML', size: 900 },
        ] },
    ]
    const property = (code: number, type: 2 | 6, value: number) => {
        const encode = (raw: number) => (type === 2 ? codecs.uint8.encode(raw) : codecs.uint32.encode(raw))
        return concatenate([
            codecs.uint16.encode(code),
            codecs.uint16.encode(type),
            codecs.uint8.encode(0),
            codecs.uint8.encode(1),
            encode(value),
            encode(value),
            codecs.uint8.encode(0),
        ])
    }
    const inventory = () => {
        const properties = [
            property(0xd248, 2, body.slotOneStatus),
            property(0xd249, 6, body.photosRemaining),
            property(0xd24a, 6, 0),
            property(0xd256, 2, body.slotTwoStatus),
            property(0xd218, 2, 79),
            property(0xd03a, 2, 2),
            property(0xd038, 6, 95),
            property(0xd295, 2, body.transfer ? 1 : 0),
            property(0xd0bc, 2, body.operatingMode),
            ...(body.recording === undefined ? [] : [property(0xd21d, 2, body.recording)]),
            ...(body.overheating === undefined ? [] : [property(0xd251, 2, body.overheating)]),
        ]
        const wire = concatenate([codecs.uint32.encode(properties.length), codecs.uint32.encode(0), ...properties])
        return new SDIDevicePropInfoArrayCodec(driver.registry).decode(wire).value
    }
    const send: Send = async (operation, parameters, data) => {
        switch (operation.name) {
            case 'SDIO_GetAllExtDevicePropInfo':
                if (body.inventoryResponse !== 0x2001) return { code: body.inventoryResponse }
                return { code: 0x2001, data: inventory() }
            case 'GetDeviceInfo':
                return {
                    code: 0x2001,
                    data: deviceInfo(driver.registry, { manufacturer: 'Sony Corporation', model: 'ILCE-7M5', firmware: '1.00' }, [], [0x1001], advertisedEvents),
                }
            case 'SDIO_GetContentInfoList': {
                if (body.transfer) return { code: 0xa106 } // CameraStatusError in content-transfer mode (FX2)
                if (body.statusErrors > 0 && body.statusErrors--) return { code: 0xa106 }
                if (body.listResponse !== 0x2001) return { code: body.listResponse }
                expect(parameters.Extra1).toBe(body.slot)
                // Oldest first, from the creation time asked, at most ContentLimit contents.
                const since = Number(parameters.CreateTimeLower) + Number(parameters.CreateTimeUpper) * 2 ** 32
                body.listQueries.push(since)
                const page = contents
                    .filter(content => content.createdLocalMs >= since)
                    .sort((left, right) => left.createdLocalMs - right.createdLocalMs)
                    .slice(0, Number(parameters.ContentLimit))
                const wire = sonyContentList(body.slotReply ?? body.slot, page)
                // Lose the final record at its exact boundary, leaving the announced count unchanged.
                return { code: 0x2001, data: body.truncateLastContent ? wire.slice(0, sonyContentList(1, page.slice(0, -1)).length) : wire }
            }
            case 'SDIO_GetContentCompressedData': {
                if (body.transfer) return { code: 0xa106 } // CameraStatusError in content-transfer mode
                if (body.previewResponse !== 0x2001) return { code: body.previewResponse }
                const file = contents.find(content => content.contentId === parameters.ContentID)?.files.find(
                    file => file.fileId === (Number(parameters.SlotAndFileID) & 0xffff)
                )
                return file ? { code: 0x2001, data: jpeg(body.previewMarkers.get(file.path) ?? Number(parameters.Type)) } : { code: 0x2009 }
            }
            case 'SDIO_SetContentsTransferMode':
                body.transferModeChanges.push(String(parameters.TransferMode))
                body.transfer = parameters.TransferMode === 'ENABLE'
                // Reading the card switches the body to Playback, and leaving transfer mode does not undo it.
                if (body.transfer) body.operatingMode = 2
                return { code: 0x2001 }
            case 'SDIO_ControlDevice':
                body.controls.push(`0x${Number(parameters.sdiControlCode).toString(16)}`)
                return { code: 0x2001 }
            case 'GetObject':
                expect(parameters.ObjectHandle).toBe(0xffffc002)
                // In Playback, the body refuses live view.
                return body.operatingMode === 2 ? { code: 0x200f } : { code: 0x2001, data: liveViewDataset(jpeg(0x77)) }
            case 'GetStorageIDs':
                return { code: 0x2001, data: body.storageIds }
            case 'GetObjectHandles':
                expect(body.transfer).toBe(true)
                return { code: 0x2001, data: card.filter(file => file.storageId === parameters.StorageID).map(file => file.handle) }
            case 'GetObjectInfo': {
                if (body.unreadableHandle === parameters.ObjectHandle) return { code: 0x2009 }
                const file = card.find(candidate => candidate.handle === parameters.ObjectHandle)
                return file ? { code: 0x2001, data: objectInfo(driver.registry, file) } : { code: 0x2009 }
            }
            case 'SDIO_GetPartialLargeObject': {
                const file = card.find(candidate => candidate.handle === parameters.ObjectHandle)!
                body.downloads.push(file.handle)
                const offset = Number(parameters.OffsetLower)
                return { code: 0x2001, data: file.bytes.slice(offset, offset + Number(parameters.MaxBytes)) }
            }
            case 'SDIO_SetExtDevicePropValue': {
                body.dateTimeWrites.push(codecs.string.decode(data!).value)
                const result = body.dateTimeResult
                if (body.dateTimeResponse === 0x2001 && result !== undefined)
                    emit({ code: 0xc205, parameters: [result], transactionId: 0 })
                return { code: body.dateTimeResponse }
            }
        }
        throw new Error(`Unexpected Sony operation ${operation.name}`)
    }
    vi.spyOn(driver, 'send').mockImplementation(send as never)
    vi.spyOn(driver as unknown as { waitMs(milliseconds: number): Promise<void> }, 'waitMs').mockImplementation(
        () => new Promise(resolve => setTimeout(resolve, 0))
    )
    return { camera, driver, body, card, contents, bigClip, emit }
}

function canonCamera(options: { clock?: boolean; thumbnails?: boolean } = {}) {
    const { transport, emit } = simulatedTransport()
    const camera = new Camera({ vendorId: 0x04a9, transport, keepAlive: false })
    const driver = protocolSession(camera).driver as CanonCamera
    driver.sessionId = 3
    const card = standardCard(driver.registry, { identity: { manufacturer: 'Canon Inc.', model: 'Canon EOS R8', firmware: '3-1.5.0' }, ...options })
    let events: Uint8Array[] = []
    const send: Send = async (operation, parameters, data) => {
        if (operation.name === 'CanonGetEventData') {
            const records = events
            events = []
            return { code: 0x2001, data: canonEvents(driver.registry, records) }
        }
        return card.send(operation, parameters, data)
    }
    vi.spyOn(driver, 'send').mockImplementation(send as never)
    /** Queue EOS event records, as the camera sends them, for the next GetEvent. */
    const queueEvents = (records: Uint8Array[]) => {
        events = records
    }
    return { camera, driver, emit, queueEvents, ...card }
}

function nikonCamera() {
    const { transport, emit } = simulatedTransport()
    const camera = new Camera({ vendorId: 0x04b0, transport })
    const driver = protocolSession(camera).driver as NikonCamera
    driver.sessionId = 5
    const card = standardCard(driver.registry, { identity: { manufacturer: 'Nikon Corporation', model: 'Z 5_2', firmware: '1.10' } })
    const queue: { code: number; parameters: number[] }[][] = []
    let polls = 0
    const send: Send = async (operation, parameters, data) => {
        if (operation.name === 'GetEventEx') {
            polls++
            const codec = new NikonEventDataCodec(driver.registry)
            return { code: 0x2001, data: codec.decode(codec.encode(queue.shift() ?? [])).value }
        }
        return card.send(operation, parameters, data)
    }
    vi.spyOn(driver, 'send').mockImplementation(send as never)
    return { camera, driver, emit, queue, polls: () => polls, ...card }
}

function genericCamera(options: { clock?: boolean; thumbnails?: boolean } = {}) {
    const { transport, emit } = simulatedTransport(TransportType.IP)
    const camera = new Camera({ transport })
    const driver = protocolSession(camera).driver
    driver.sessionId = 9
    const card = standardCard(driver.registry, { identity: { manufacturer: 'Example Optics', model: 'Model 1', firmware: '2.0' }, ...options })
    vi.spyOn(driver, 'send').mockImplementation(card.send as never)
    return { camera, driver, emit, ...card }
}

describe('media ids', () => {
    it('round-trip names with separators and refuse anything else', () => {
        const object = { source: 'object', storageId: 0x10001, objectHandle: 0x2a, name: 'A:B%C.JPG', sizeBytes: 12 } as const
        expect(decodeMediaId('listMedia', encodeMediaId(object))).toEqual(object)
        const observed = { ...object, captureDate: '20261201T090000.1+0100', widthPixels: 6000, heightPixels: 4000 }
        expect(decodeMediaId('listMedia', encodeMediaId(observed))).toEqual(observed)
        const content = { source: 'sony-content', slot: 2, contentId: 9, fileId: 1, name: 'C0001.MP4', sizeBytes: 0x1_0000_0000 } as const
        expect(decodeMediaId('listMedia', encodeMediaId(content))).toEqual(content)
        for (const id of ['', 'ptp:1:2', 'sony:3:1:1:1:x', 'ptp:zz:1::a', 'other:1:2:3:4',
            'ptp:1:2:3:%ZZ:6000:4000:x', 'ptp:1:2:3::0:4000:x', 'ptp:1:2:3::6000:bad:x', 'ptp:1:2:3::::x'])
            expect(() => decodeMediaId('downloadMedia', id)).toThrow(CameraRefusedError)
    })
})

describe('card and media on a simulated generic PTP body', () => {
    it('reads card space from StorageInfo, leaving out the empty slot', async () => {
        const { camera } = genericCamera()
        expect(await camera.getCardStatus()).toEqual([
            { slot: 1, state: 'ready', writable: true, capacityBytes: 64_000_000_000, freeBytes: 32_000_000_000, photosRemaining: 1250 },
        ])
    })

    it('numbers card slots in the order the camera lists them: a single-slot EOS card is slot 1', async () => {
        const { camera, state } = genericCamera()
        state.storageIds = [0x00020001] // The R8 Mark II's only card, in Canon's SD numbering
        expect((await camera.getCardStatus()).map(card => card.slot)).toEqual([1])
        state.storageIds = [0x00010000, 0x00020001] // An empty first slot and a card in the second
        expect((await camera.getCardStatus()).map(card => card.slot)).toEqual([2])
    })

    it('lists files newest first by the camera numbering, not its clock, without folders, reads each object once per session, and finds them again by id', async () => {
        const { camera, driver } = genericCamera()
        const items = await camera.listMedia()
        expect(items.map(item => [item.name, item.kind, item.capturedAt])).toEqual([
            ['IMG_0004.CR3', 'photo', '2025-01-01T00:00:00'],
            ['MVI_0003.MP4', 'clip', '2026-11-24T09:15:05'],
            ['IMG_0001.JPG', 'photo', '2026-11-24T09:15:00'],
        ])
        expect(items[2]).toMatchObject({ slot: 1, sizeBytes: 5, widthPixels: 6000, heightPixels: 4000, previews: ['thumbnail'] })
        expect(items[0]!.previews).toEqual([])
        const infoReads = () => vi.mocked(driver.send).mock.calls.filter(([operation]) => operation.name === 'GetObjectInfo').length
        const before = infoReads()
        await camera.listMedia()
        expect(infoReads()).toBe(before)
        expect(await camera.getMediaPreview(items[2]!.id, 'thumbnail')).toEqual(jpeg(0x51))
    })

    it('lists a new folder first, and merges names outside the DCF numbering by capture time', async () => {
        const { camera, driver, files } = genericCamera()
        // A new session: the CR3 is now dated by a set clock.
        driver.sessionId = 10
        files.find(file => file.name === 'IMG_0004.CR3')!.captureDate = '20261124T091510'
        files.push(
            // A Canon custom clip name, numbered apart from the photos.
            { handle: 0x90, storageId: 0x00010001, name: 'A_0002C045A261124_091502AB_CANON.MP4', bytes: Uint8Array.of(7), captureDate: '20261124T091502', parent: 0x02 },
            // After file 9999 the camera starts a new folder at 0001.
            { handle: 0x03, storageId: 0x00010001, name: '101CANON', bytes: new Uint8Array(), captureDate: '', folder: true, parent: 0x01 },
            { handle: 0x04, storageId: 0x00010001, name: 'IMG_0001.HIF', bytes: Uint8Array.of(8), captureDate: '20261124T091520', parent: 0x03 }
        )
        expect((await camera.listMedia()).map(item => item.name)).toEqual([
            'IMG_0001.HIF',
            'IMG_0004.CR3',
            'MVI_0003.MP4',
            'A_0002C045A261124_091502AB_CANON.MP4',
            'IMG_0001.JPG',
        ])
    })

    it('downloads with progress, and finds a file again after a new session renumbers it', async () => {
        const { camera, driver, files, state } = genericCamera()
        const [raw] = await camera.listMedia()
        const progress: number[] = []
        expect(await camera.downloadMedia(raw!.id, { onProgress: received => progress.push(received) })).toEqual(
            Uint8Array.of(1, 2, 3, 4, 5, 6, 7)
        )
        expect(progress.at(-1)).toBe(7)
        // A reconnect numbers the same file differently.
        driver.sessionId = 10
        files.find(file => file.name === 'IMG_0004.CR3')!.handle = 0x42
        expect(await camera.downloadMedia(raw!.id)).toEqual(Uint8Array.of(1, 2, 3, 4, 5, 6, 7))
        expect(state.downloads.at(-1)).toBe(0x42)
    })

    it('streams a download to onChunk, returns nothing, and reports a failed handler with its cause', async () => {
        const { camera, state } = genericCamera()
        const [raw] = await camera.listMedia()
        const received: number[] = []
        const offsets: number[] = []
        const progress: number[] = []
        const result = await camera.downloadMedia(raw!.id, {
            onProgress: bytes => progress.push(bytes),
            onChunk: async (chunk, offsetBytes) => {
                offsets.push(offsetBytes)
                received.push(...chunk)
            },
        })
        expect(result.byteLength).toBe(0)
        expect(received).toEqual([1, 2, 3, 4, 5, 6, 7])
        expect(offsets[0]).toBe(0)
        expect(progress.at(-1)).toBe(7)
        const downloads = state.downloads.length
        const full = new Error('disk full')
        const failure = await camera.downloadMedia(raw!.id, { onChunk: () => { throw full } }).catch((error: unknown) => error)
        expect(failure).toMatchObject({ message: expect.stringContaining('disk full'), cause: full })
        // An unstreamed download afterwards is whole, as before.
        expect(await camera.downloadMedia(raw!.id)).toEqual(Uint8Array.of(1, 2, 3, 4, 5, 6, 7))
        expect(state.downloads.length).toBeGreaterThan(downloads)
    })

    it('refuses an unknown or vanished file and a camera refusal; reports what the camera cannot do', async () => {
        const { camera, files, state } = genericCamera({ thumbnails: false })
        const [raw] = await camera.listMedia()
        await expect(camera.downloadMedia('not-an-id')).rejects.toBeInstanceOf(CameraRefusedError)
        await expect(camera.getMediaPreview(raw!.id, 'preview')).rejects.toBeInstanceOf(CameraUnsupportedError)
        await expect(camera.getMediaPreview(raw!.id, 'thumbnail')).rejects.toBeInstanceOf(CameraUnsupportedError)
        expect((await camera.getCapabilities()).operations?.getMediaPreview).toEqual({
            supported: false,
            reason: 'This camera does not offer thumbnails of its card files',
        })
        files.splice(files.findIndex(file => file.name === 'IMG_0004.CR3'), 1)
        await expect(camera.downloadMedia(raw!.id)).rejects.toThrow('IMG_0004.CR3 is no longer on the card')
        expect(state.downloads).toEqual([])
    })

    it('invalidates battery and card readings separately and detaches every handler with off', () => {
        const { camera, emit } = genericCamera()
        const battery = vi.fn(), card = vi.fn()
        camera.on('batteryChanged', battery); camera.on('cardChanged', card)
        emit({ code: 0x4006, parameters: [0x5007], transactionId: 0 })
        expect(battery).not.toHaveBeenCalled(); expect(card).not.toHaveBeenCalled()
        emit({ code: 0x4006, parameters: [0x5001], transactionId: 0 })
        emit({ code: 0x4005, parameters: [1], transactionId: 0 })
        expect(battery).toHaveBeenCalledOnce(); expect(card).toHaveBeenCalledOnce()
        camera.off('batteryChanged'); camera.off('cardChanged')
        emit({ code: 0x4006, parameters: [0x5001], transactionId: 0 })
        emit({ code: 0x4004, parameters: [1], transactionId: 0 })
        expect(battery).toHaveBeenCalledOnce(); expect(card).toHaveBeenCalledOnce()
    })

    it('delivers settingsChanged and mediaAdded from the standard events until off()', async () => {
        const { camera, emit } = genericCamera()
        const settings = vi.fn()
        const media = vi.fn()
        camera.on('settingsChanged', settings)
        camera.on('mediaAdded', media)
        emit({ code: 0x4006, parameters: [0x5007], transactionId: 0 })
        emit({ code: 0x4002, parameters: [0x11], transactionId: 0 })
        emit({ code: 0x4004, parameters: [0x10001], transactionId: 0 })
        expect(settings).toHaveBeenCalledOnce()
        expect(media).toHaveBeenCalledOnce()
        camera.off('settingsChanged', settings)
        camera.off('mediaAdded', media)
        emit({ code: 0x4006, parameters: [0x5007], transactionId: 0 })
        emit({ code: 0x4002, parameters: [0x12], transactionId: 0 })
        expect(settings).toHaveBeenCalledOnce()
        expect(media).toHaveBeenCalledOnce()
    })
})

describe('clock on an EOS body without the standard DateTime', () => {
    /** Publishes EOS UTCTime (0xD17C) in its event data; a CanonSetPropValue of it sets the clock. */
    function eos(options: { publishes?: boolean; response?: number; applies?: boolean } = {}) {
        const fixture = canonCamera({ clock: false })
        const { driver } = fixture
        const clock = { seconds: Date.UTC(2025, 0, 1) / 1000, writes: [] as number[] }
        const base = vi.mocked(driver.send).getMockImplementation()!
        vi.mocked(driver.send).mockImplementation((async (operation: OperationDefinition, parameters: Record<string, unknown>, data?: Uint8Array) => {
            if (operation.name === 'CanonGetEventData')
                return { code: 0x2001, data: canonEvents(driver.registry, options.publishes === false ? [] : [canonValue(0xd17c, clock.seconds)]) }
            if (operation.name === 'CanonSetPropValue') {
                const view = new DataView(data!.buffer, data!.byteOffset, data!.byteLength)
                expect(view.getUint32(4, true)).toBe(0xd17c)
                clock.writes.push(view.getUint32(8, true))
                if (options.response) return { code: options.response }
                if (options.applies !== false) clock.seconds = view.getUint32(8, true)
                return { code: 0x2001 }
            }
            return base(operation, parameters, data)
        }) as never)
        return { ...fixture, clock }
    }

    it('writes UTCTime once, in seconds since 1970 UTC, and confirms the clock the body publishes', async () => {
        const { camera, clock } = eos()
        expect((await camera.getCapabilities()).operations?.setClock).toEqual({ supported: true })
        const moment = new Date(Date.UTC(2026, 10, 25, 16, 0, 0))
        await camera.setClock(moment)
        expect(clock.writes).toEqual([moment.getTime() / 1000])
    })

    it('is unsupported on a body that publishes no clock, sending nothing', async () => {
        const { camera, clock } = eos({ publishes: false })
        expect((await camera.getCapabilities()).operations?.setClock).toMatchObject({ supported: false })
        await expect(camera.setClock(new Date())).rejects.toBeInstanceOf(CameraUnsupportedError)
        expect(clock.writes).toEqual([])
    })

    it('reports a refused write as refused and an unpublished one as unknown, each sent once', async () => {
        const refused = eos({ response: 0x2005 })
        await expect(refused.camera.setClock(new Date())).rejects.toBeInstanceOf(CameraRefusedError)
        expect(refused.clock.writes).toHaveLength(1)
        vi.useFakeTimers()
        const ignored = eos({ applies: false })
        const outcome = ignored.camera.setClock(new Date(Date.UTC(2026, 10, 25))).catch(error => error)
        await vi.advanceTimersByTimeAsync(5000)
        expect(await outcome).toBeInstanceOf(CameraOutcomeUnknownError)
        expect(ignored.clock.writes).toHaveLength(1)
    })
})

describe('clock on standard PTP bodies', () => {
    it.each([
        ['Canon', canonCamera],
        ['Nikon', nikonCamera],
        ['generic', genericCamera],
    ] as const)('sets DateTime once on a %s body and confirms it from the readback', async (_vendor, simulate) => {
        const { camera, driver, state } = simulate()
        const moment = new Date(2026, 10, 24, 14, 5, 9)
        await camera.setClock(moment)
        expect(state.clock).toBe('20261124T140509')
        expect(vi.mocked(driver.send).mock.calls.filter(([operation]) => operation.name === 'SetDevicePropValue')).toHaveLength(1)
    })

    it.each([
        ['Canon', canonCamera],
        ['Nikon', nikonCamera],
        ['generic', genericCamera],
    ] as const)('reports a %s refusal of the new time as refused, written once', async (_vendor, simulate) => {
        const { camera, driver, state } = simulate()
        state.clockResponse = 0x2019
        await expect(camera.setClock(new Date(2026, 10, 24, 14, 5, 9))).rejects.toBeInstanceOf(CameraRefusedError)
        expect(state.clock).toBe('20260101T000000')
        expect(vi.mocked(driver.send).mock.calls.filter(([operation]) => operation.name === 'SetDevicePropValue')).toHaveLength(1)
    })

    it('reports an unknown outcome, without writing again, when the readback does not show the new time', async () => {
        const { camera, driver, state } = genericCamera()
        state.clockApplies = false
        await expect(camera.setClock(new Date(2026, 10, 24, 14, 5, 9))).rejects.toBeInstanceOf(CameraOutcomeUnknownError)
        expect(vi.mocked(driver.send).mock.calls.filter(([operation]) => operation.name === 'SetDevicePropValue')).toHaveLength(1)
    })

    it('is unsupported when DateTime is not advertised or is read-only, and sends nothing', async () => {
        const unadvertised = genericCamera({ clock: false })
        await expect(unadvertised.camera.setClock()).rejects.toBeInstanceOf(CameraUnsupportedError)
        expect((await unadvertised.camera.getCapabilities()).operations?.setClock?.supported).toBe(false)
        const readOnly = genericCamera()
        readOnly.state.clockWritable = false
        await expect(readOnly.camera.setClock()).rejects.toThrow('read-only')
        for (const { driver } of [unadvertised, readOnly])
            expect(vi.mocked(driver.send).mock.calls.some(([operation]) => operation.name === 'SetDevicePropValue')).toBe(false)
    })

    it('refuses an invalid date before sending anything', async () => {
        const { camera, driver } = genericCamera()
        await expect(camera.setClock(new Date(Number.NaN))).rejects.toBeInstanceOf(CameraRefusedError)
        expect(driver.send).not.toHaveBeenCalled()
    })
})

describe('battery', () => {
    it('reads the standard BatteryLevel on a generic body', async () => {
        const { camera } = genericCamera()
        expect(await camera.getBattery()).toEqual({ percent: 64, powerSource: 'unknown' })
    })

    it('falls back to the Canon EOS level when BatteryLevel is not readable', async () => {
        const { camera, driver, send } = canonCamera()
        vi.mocked(driver.send).mockImplementation((async (operation: OperationDefinition, parameters: Record<string, unknown>, data?: Uint8Array) =>
            operation.name === 'GetDevicePropDesc' && parameters.DevicePropCode === 0x5001
                ? { code: 0x2005 }
                : operation.name === 'CanonGetEventData'
                  ? {
                        code: 0x2001,
                        data: new CanonEventDataCodec(driver.registry).decode(
                            Uint8Array.of(16, 0, 0, 0, 0x89, 0xc1, 0, 0, 0x11, 0xd1, 0, 0, 2, 0, 0, 0, 8, 0, 0, 0, 0, 0, 0, 0)
                        ).value,
                    }
                  : send(operation, parameters, data)) as never)
        await driver.refreshEventProperties()
        expect(await camera.getBattery()).toEqual({ level: 'full', powerSource: 'unknown' })
    })

    it('is unsupported when the camera reports nothing', async () => {
        const { camera, driver, send } = genericCamera()
        vi.mocked(driver.send).mockImplementation((async (operation: OperationDefinition, parameters: Record<string, unknown>, data?: Uint8Array) =>
            operation.name === 'GetDevicePropDesc' ? { code: 0x200a } : send(operation, parameters, data)) as never)
        await expect(camera.getBattery()).rejects.toBeInstanceOf(CameraUnsupportedError)
    })

    it.each([
        ['a timeout', new PTPTimeoutError('response', 5000)],
        ['a lost transport', new PTPDisconnectedError('USB device disconnected')],
    ])('reports %s as an unknown outcome that keeps the protocol error, and sends nothing again', async (_case, failure) => {
        const battery = sonyCamera()
        vi.mocked(battery.driver.send).mockRejectedValue(failure)
        const unread = await battery.camera.getBattery().catch(error => error)
        expect(unread).toBeInstanceOf(CameraOutcomeUnknownError)
        expect(unread).toMatchObject({ operation: 'getBattery', cause: failure })
        expect(battery.driver.send).toHaveBeenCalledTimes(1)

        const clock = genericCamera()
        vi.mocked(clock.driver.send).mockImplementation((async (operation: OperationDefinition, parameters: Record<string, unknown>, data?: Uint8Array) => {
            if (operation.name === 'SetDevicePropValue') throw failure
            return clock.send(operation, parameters, data)
        }) as never)
        const unset = await clock.camera.setClock(new Date(2026, 10, 24, 14, 5, 9)).catch(error => error)
        expect(unset).toBeInstanceOf(CameraOutcomeUnknownError)
        expect(unset).toMatchObject({ operation: 'setClock', cause: failure })
        expect(vi.mocked(clock.driver.send).mock.calls.filter(([operation]) => operation.name === 'SetDevicePropValue')).toHaveLength(1)
    })
})

describe('a simulated Sony body', () => {
    it.each([
        [0, 'normal'],
        [1, 'warm'],
        [2, 'hot'],
    ] as const)('reads DeviceOverheatingState %i fresh as %s', async (state, level) => {
        const { camera, driver, body } = sonyCamera()
        body.overheating = state
        await expect(camera.getOverheating()).resolves.toEqual({ level })
        expect(vi.mocked(driver.send).mock.calls.some(([operation]) => operation.name === 'SDIO_GetAllExtDevicePropInfo')).toBe(true)
    })

    it('is unsupported when the body does not report DeviceOverheatingState', async () => {
        const { camera } = sonyCamera()
        await expect(camera.getOverheating()).rejects.toBeInstanceOf(CameraUnsupportedError)
    })

    it('reads each slot from its property snapshot, never PTP storage capacity', async () => {
        const { camera, driver } = sonyCamera()
        expect(await camera.getCardStatus()).toEqual([
            { slot: 1, state: 'ready', photosRemaining: 412 },
            { slot: 2, state: 'absent' },
        ])
        expect(vi.mocked(driver.send).mock.calls.some(([operation]) => operation.name === 'GetStorageInfo')).toBe(false)
    })

    it('lists its card index newest first without entering content-transfer mode', async () => {
        const { camera, body, bigClip } = sonyCamera()
        const items = await camera.listMedia()
        expect(items.map(item => [item.name, item.kind, item.capturedAt, item.sizeBytes])).toEqual([
            ['C0001.MP4', 'clip', '2026-11-24T09:05:00', bigClip],
            ['C0001M01.XML', 'other', '2026-11-24T09:05:00', 900],
            ['DSC00001.ARW', 'photo', '2026-11-24T09:00:00', 4],
        ])
        expect(items[0]).toMatchObject({ widthPixels: 3840, heightPixels: 2160, previews: ['thumbnail', 'preview'] })
        expect(items[1]!.previews).toEqual([])
        expect(body.transferModeChanges).toEqual([])
        expect(await camera.getMediaPreview(items[2]!.id, 'thumbnail')).toEqual(jpeg(1))
        expect(await camera.getMediaPreview(items[2]!.id, 'preview')).toEqual(jpeg(2))
        await expect(camera.getMediaPreview(items[1]!.id)).rejects.toBeInstanceOf(CameraUnsupportedError)
        body.previewResponse = 0x2009
        await expect(camera.getMediaPreview(items[2]!.id)).rejects.toBeInstanceOf(CameraRefusedError)
    })

    it('pages a card index of more than 1000 contents, so the newest file is listed', async () => {
        const { camera, body, contents } = sonyCamera()
        const start = Date.UTC(2026, 0, 1)
        // 2,100 older photos, one a second; two share each second at the page boundary.
        for (let index = 0; index < 2100; index++)
            contents.push({
                contentId: 100 + index,
                createdLocalMs: start + Math.floor(index / 2) * 1000,
                files: [{ fileId: 1, path: `DCIM/100MSDCF/DSC${String(index).padStart(5, '0')}.JPG`, size: 10 }],
            })
        contents.push({ contentId: 5000, createdLocalMs: Date.UTC(2026, 10, 25), files: [{ fileId: 1, path: 'DCIM/101MSDCF/DSC09999.JPG', size: 11 }] })
        const items = await camera.listMedia()
        expect(items[0]?.name).toBe('DSC09999.JPG')
        expect(new Set(items.map(item => item.id)).size).toBe(items.length)
        expect(items).toHaveLength(2100 + 3 + 1)
        expect(body.listQueries.length).toBeGreaterThan(2)
        expect(body.listQueries[0]).toBe(0)
    })

    it('reports a body without a card index as unsupported and a refusal as refused', async () => {
        const unsupported = sonyCamera()
        unsupported.body.listResponse = 0x2005
        await expect(unsupported.camera.listMedia()).rejects.toBeInstanceOf(CameraUnsupportedError)
        const refused = sonyCamera()
        refused.body.listResponse = 0x2019
        await expect(refused.camera.listMedia()).rejects.toBeInstanceOf(CameraRefusedError)
    })

    it('downloads by name in content-transfer mode, using the card index size past 4 GiB', async () => {
        const { camera, driver, body } = sonyCamera()
        const items = await camera.listMedia()
        const photo = items.find(item => item.name === 'DSC00001.ARW')!
        expect(await camera.downloadMedia(photo.id)).toEqual(Uint8Array.of(1, 2, 3, 4))
        expect(body.transferModeChanges).toEqual(['ENABLE'])
        const clip = items.find(item => item.name === 'C0001.MP4')!
        const getObject = vi.spyOn(driver, 'getObject').mockResolvedValue(Uint8Array.of(5, 6))
        await camera.downloadMedia(clip.id)
        expect(getObject).toHaveBeenCalledWith(0x22, 0x1_2345_6789, undefined, undefined)
        // A preview right after a download leaves content-transfer mode first, as the camera needs.
        expect(await camera.getMediaPreview(photo.id, 'thumbnail')).toEqual(jpeg(1))
        expect(body.transferModeChanges).toEqual(['ENABLE', 'DISABLE', 'ENABLE', 'DISABLE'])
    })

    it('leaves content-transfer mode before listing the card index after a download, as the FX2 needs', async () => {
        const { camera, driver, body } = sonyCamera()
        const photo = (await camera.listMedia()).find(item => item.name === 'DSC00001.ARW')!
        await camera.downloadMedia(photo.id)
        // A new session's preview checks the id against the card index first.
        driver.sessionId = 8
        expect(await camera.getMediaPreview(photo.id, 'thumbnail')).toEqual(jpeg(1))
        expect(body.transferModeChanges).toEqual(['ENABLE', 'DISABLE'])
        await camera.downloadMedia(photo.id)
        expect((await camera.listMedia()).map(item => item.name)).toContain('DSC00001.ARW')
        expect(body.transferModeChanges).toEqual(['ENABLE', 'DISABLE', 'ENABLE', 'DISABLE'])
    })

    it('asks a card-index read once more after CameraStatusError, and refuses naming it when it stays', async () => {
        const { camera, body } = sonyCamera()
        body.statusErrors = 1
        expect(await camera.listMedia()).toHaveLength(3)
        expect(body.listQueries).toHaveLength(1)
        body.statusErrors = 2
        const refused = await camera.listMedia().catch(error => error)
        expect(refused).toBeInstanceOf(CameraRefusedError)
        expect(refused.message).toContain('CameraStatusError (0xa106)')
        expect(body.statusErrors).toBe(0)
    })

    it('reopens once on the live-view frame after a download that left the body in playback', async () => {
        const { camera, driver, body } = sonyCamera()
        const reopen = vi.spyOn(driver, 'reopenSession').mockImplementation(async () => {
            body.operatingMode = 1
        })
        const photo = (await camera.listMedia()).find(item => item.name === 'DSC00001.ARW')!
        await camera.downloadMedia(photo.id)
        expect(body.operatingMode).toBe(2)
        expect((await protocolSession(camera).driver.captureLiveView({ includeInfo: false })).data).toEqual(jpeg(0x77))
        expect(reopen).toHaveBeenCalledOnce()
        await protocolSession(camera).driver.captureLiveView({ includeInfo: false })
        expect(reopen).toHaveBeenCalledOnce()
    })

    it.each([
        ['missing', undefined],
        ['recording', 1],
        ['recording failed', 2],
        ['waiting for interval recording', 3],
    ] as const)('keeps the session when the native recording state is %s', async (_state, recording) => {
        const { camera, driver, body } = sonyCamera()
        const reopen = vi.spyOn(driver, 'reopenSession').mockResolvedValue(undefined)
        const photo = (await camera.listMedia()).find(item => item.name === 'DSC00001.ARW')!
        await camera.downloadMedia(photo.id)
        body.recording = recording
        await expect(protocolSession(camera).driver.captureLiveView({ includeInfo: false })).rejects.toMatchObject({ code: 0x200f })
        expect(reopen).not.toHaveBeenCalled()
    })

    it('never reopens while a caller holds an object-handle baseline from this session', async () => {
        const { camera, driver, body } = sonyCamera()
        const reopen = vi.spyOn(driver, 'reopenSession').mockResolvedValue(undefined)
        const photo = (await camera.listMedia()).find(item => item.name === 'DSC00001.ARW')!
        await camera.downloadMedia(photo.id)
        // A recording or capture workflow reads the handles it compares against later.
        expect(await readCameraObjectHandles(driver)).toEqual(new Set([0x21, 0x22]))
        expect(body.operatingMode).toBe(2)
        await expect(protocolSession(camera).driver.captureLiveView({ includeInfo: false })).rejects.toMatchObject({ code: 0x200f })
        expect(reopen).not.toHaveBeenCalled()
    })

    it('handles a live-view refusal itself: one return to shooting, with no capture or record command', async () => {
        const { camera, driver, body } = sonyCamera()
        const reopen = vi.spyOn(driver, 'reopenSession').mockImplementation(async () => {
            body.operatingMode = 1
        })
        // Left in Playback by something other than Slate's own media reads.
        body.operatingMode = 2
        expect((await protocolSession(camera).driver.captureLiveView({ includeInfo: false })).data).toEqual(jpeg(0x77))
        expect(reopen).toHaveBeenCalledOnce()
        const { ShutterReleaseButton, ShutterHalfReleaseButton, MovieRecButton } = driver.registry.properties
        for (const control of [ShutterReleaseButton, ShutterHalfReleaseButton, MovieRecButton])
            expect(body.controls).not.toContain(`0x${control.code.toString(16)}`)
    })

    it('re-arms shooting on the next live-view frame after a recording stops, without reopening', async () => {
        const { camera, driver, body } = sonyCamera()
        const reopen = vi.spyOn(driver, 'reopenSession').mockResolvedValue(undefined)
        await driver.sendStopRecording()
        expect((await protocolSession(camera).driver.captureLiveView({ includeInfo: false })).data).toEqual(jpeg(0x77))
        expect(body.transferModeChanges).toEqual(['DISABLE'])
        expect(reopen).not.toHaveBeenCalled()
    })

    it('reuses a fresh property snapshot for the card status, and refuses when the camera refuses its inventory', async () => {
        const { camera, driver } = sonyCamera()
        const inventoryReads = () =>
            vi.mocked(driver.send).mock.calls.filter(([operation]) => operation.name === 'SDIO_GetAllExtDevicePropInfo').length
        await protocolSession(camera).getSonyPropertyStates()
        const before = inventoryReads()
        expect(await camera.getCardStatus()).toHaveLength(2)
        expect(inventoryReads()).toBe(before)
        const refused = sonyCamera()
        refused.body.inventoryResponse = 0x2019
        await expect(refused.camera.getCardStatus()).rejects.toBeInstanceOf(CameraRefusedError)
    })

    it('checks a preview id against the card index in a new session, finding the file by name or refusing', async () => {
        const { camera, driver, contents } = sonyCamera()
        const photo = (await camera.listMedia()).find(item => item.name === 'DSC00001.ARW')!
        const previewRequests = () =>
            vi.mocked(driver.send).mock.calls.filter(([operation]) => operation.name === 'SDIO_GetContentCompressedData')
        // A new session, after the body deleted a file and renumbered its index.
        driver.sessionId = 8
        contents[0]!.files[0] = { fileId: 1, path: 'DCIM/100MSDCF/DSC00002.ARW', size: 6 }
        contents.push({ contentId: 5, createdLocalMs: Date.UTC(2026, 10, 24, 9, 0, 0), files: [{ fileId: 1, path: 'DCIM/100MSDCF/DSC00001.ARW', size: 4 }] })
        expect(await camera.getMediaPreview(photo.id, 'thumbnail')).toEqual(jpeg(1))
        expect(previewRequests().at(-1)?.[1]).toMatchObject({ ContentID: 5 })
        contents.pop()
        driver.sessionId = 9
        const sent = previewRequests().length
        await expect(camera.getMediaPreview(photo.id)).rejects.toThrow('DSC00001.ARW is no longer on the card')
        expect(previewRequests()).toHaveLength(sent)
    })

    describe('Sony content identity', () => {
        const otherFolder = 'DCIM/101MSDCF/DSC00001.ARW'
        const otherBytes = Uint8Array.of(0xa1, 0xa2, 0xa3, 0xa4)

        async function selectedPhoto() {
            const fixture = sonyCamera()
            const { camera, driver, contents, body } = fixture
            const { id } = (await camera.listMedia()).find(item => item.name === 'DSC00001.ARW')!
            const original = contents[0]!, file = original.files[0]!
            body.previewMarkers.set(file.path, 0x11)
            body.previewMarkers.set(otherFolder, 0xe1)
            const send = vi.mocked(driver.send)
            send.mockClear()
            return { ...fixture, id, original, file, commands: () => send.mock.calls.map(([op]) => op.name) }
        }

        it('reads the renumbered original, not the namesake occupying its old content/file number in this session', async () => {
            const { camera, id, original, file, contents, driver } = await selectedPhoto()
            original.files = [{ ...file, path: otherFolder }]
            contents.push({ ...original, contentId: 9, files: [{ ...file, fileId: 7 }] })
            expect(await camera.getMediaPreview(id)).toEqual(jpeg(0x11))
            const previews = vi.mocked(driver.send).mock.calls.filter(([op]) => op.name === 'SDIO_GetContentCompressedData')
            expect(previews.map(([, parameters]) => parameters)).toEqual([{ ContentID: 9, SlotAndFileID: 0x01000007, Type: 1 }])
        })

        it.each(['getMediaPreview', 'downloadMedia'] as const)('%s refuses a sole same-size replacement in another folder', async operation => {
            const { camera, id, file, card, commands } = await selectedPhoto()
            file.path = otherFolder
            card[0]!.bytes = otherBytes
            await expect(camera[operation](id)).rejects.toBeInstanceOf(CameraRefusedError)
            expect(commands()).toEqual(['SDIO_GetContentInfoList'])
        })

        it.each(['getMediaPreview', 'downloadMedia'] as const)('%s refuses ambiguous legacy basename/size even if the old number is among the matches', async operation => {
            const { camera, driver, contents, original, file, commands } = await selectedPhoto()
            driver.sessionId = 8
            contents.push({ ...original, contentId: 9, files: [{ ...file, path: otherFolder }] })
            await expect(camera[operation]('sony:1:3:1:4:DSC00001.ARW')).rejects.toBeInstanceOf(CameraRefusedError)
            expect(commands()).toEqual(['SDIO_GetContentInfoList'])
        })

        it('refuses a replacement at the same path with a different creation time', async () => {
            const { camera, id, original, commands } = await selectedPhoto()
            original.createdLocalMs++
            await expect(camera.getMediaPreview(id)).rejects.toBeInstanceOf(CameraRefusedError)
            expect(commands()).toEqual(['SDIO_GetContentInfoList'])
        })

        it('refuses before transfer mode when large namesakes collapse to the same ObjectInfo size', async () => {
            const { camera, contents, driver, body, bigClip } = sonyCamera()
            const payload = vi.spyOn(driver, 'getObject').mockResolvedValue(Uint8Array.of(5, 6))
            const clip = (await camera.listMedia()).find(item => item.name === 'C0001.MP4')!
            contents.push({ contentId: 6, createdLocalMs: 12345, files: [{ fileId: 1, path: 'OTHER/C0001.MP4', size: bigClip + 1 }] })
            await expect(camera.downloadMedia(clip.id)).rejects.toBeInstanceOf(CameraRefusedError)
            expect(body.transferModeChanges).toEqual([])
            expect(payload).not.toHaveBeenCalled()
        })

        it('does not stream the first same-size PTP namesake from a complete scan', async () => {
            const { camera, id, card, body, commands } = await selectedPhoto()
            card.unshift({ ...card[0]!, handle: 0x33, bytes: otherBytes })
            const onChunk = vi.fn(), onProgress = vi.fn()
            await expect(camera.downloadMedia(id, { onChunk, onProgress })).rejects.toBeInstanceOf(CameraRefusedError)
            expect(body.downloads).toEqual([])
            expect(onChunk).not.toHaveBeenCalled(); expect(onProgress).not.toHaveBeenCalled()
            expect(commands().filter(name => name === 'GetObjectHandles')).toHaveLength(1)
            expect(body.transferModeChanges).toEqual(['ENABLE']) // required to enumerate; never toggle to retry
            expect(body.controls).toEqual([])
        })

        it.each(['reused', 'unreadable'] as const)('does not use warm ObjectInfo when a sibling handle is %s', async change => {
            const { camera, id, card, body, commands, driver } = await selectedPhoto()
            const sibling = { ...card[0]!, handle: 0x33, name: 'OLD.ARW', bytes: otherBytes }
            card.push(sibling)
            expect(await camera.downloadMedia(id)).toEqual(Uint8Array.of(1, 2, 3, 4))
            sibling.name = card[0]!.name
            if (change === 'unreadable') body.unreadableHandle = sibling.handle
            vi.mocked(driver.send).mockClear()
            await expect(camera.downloadMedia(id)).rejects.toBeInstanceOf(CameraRefusedError)
            expect(body.downloads).toEqual([0x21])
            expect(commands().filter(name => name === 'GetObjectHandles')).toHaveLength(1)
            expect(commands().filter(name => name === 'GetObjectInfo')).toHaveLength(card.length)
        })

        it('reads the freshly renumbered download handle on the selected slot only', async () => {
            const { camera, id, card, body, driver } = await selectedPhoto()
            const original = { ...card[0]! }
            expect(await camera.downloadMedia(id)).toEqual(original.bytes)
            body.storageIds.unshift(0x00020001, 0x00030000)
            card.unshift({ ...original, storageId: 0x00020001, handle: 0x44, bytes: otherBytes })
            card[1]!.name = 'OTHER.ARW'; card[1]!.bytes = otherBytes
            card.push({ ...original, handle: 0x35 })
            expect(await camera.downloadMedia(id)).toEqual(original.bytes)
            expect(body.downloads).toEqual([0x21, 0x35])
            const enumerated = vi.mocked(driver.send).mock.calls.filter(([op]) => op.name === 'GetObjectHandles')
            expect(enumerated.map(([, parameters]) => parameters)).toEqual([{ StorageID: original.storageId }, { StorageID: original.storageId }])
        })

        it.each(['different', 'unlisted'])('refuses a name/size match with a %s PTP parent', async reason => {
            const { camera, id, card, body } = await selectedPhoto()
            card[0]!.parent = 0x55
            if (reason === 'different') card.push({ ...card[0]!, handle: 0x55, folder: true, name: '101MSDCF' })
            await expect(camera.downloadMedia(id)).rejects.toBeInstanceOf(CameraRefusedError)
            expect(body.downloads).toEqual([])
        })

        it.each(['match', 'other-second', 'other-date', 'nested', 'legacy'])('checks the complete Sony virtual date folder evidence: %s', async variant => {
            const { camera, id, card, body } = await selectedPhoto()
            const file = card[0]!
            file.parent = 0x55
            file.captureDate = variant === 'other-second' ? '20261124T090001' : '20261124T090000'
            card.push({ ...file, handle: 0x55, folder: true, parent: variant === 'nested' ? 0x56 : 0, name: variant === 'other-date' ? '2026-11-23' : '2026-11-24' })
            if (variant === 'match') expect(await camera.downloadMedia(id)).toEqual(file.bytes)
            else {await expect(camera.downloadMedia(variant === 'legacy' ? 'sony:1:3:1:4:DSC00001.ARW' : id)).rejects.toBeInstanceOf(CameraRefusedError);expect(body.downloads).toEqual([])}
        })

        it('preserves unique legacy transfers on slot two and never falls back to slot one', async () => {
            const { camera, body, card } = sonyCamera()
            const id = 'sony:2:7:9:4:DSC00001.ARW'
            body.slot = 2
            body.storageIds = [0x00010001, 0x00020001]
            card.push({ ...card[0]!, handle: 0x42, storageId: 0x00020001, bytes: otherBytes })
            expect(await camera.downloadMedia(id)).toEqual(otherBytes)
            body.storageIds[1] = 0x00020000
            await expect(camera.downloadMedia(id)).rejects.toBeInstanceOf(CameraRefusedError)
            expect(body.downloads).toEqual([0x42])
        })

        it.each(['verification', 'preview'] as const)('does not retry a refused %s request', async stage => {
            const { camera, id, body, commands } = await selectedPhoto()
            if (stage === 'verification') body.statusErrors = 1
            else body.previewResponse = 0xa106
            await expect(camera.getMediaPreview(id)).rejects.toBeInstanceOf(CameraRefusedError)
            expect(commands()).toEqual(['SDIO_GetContentInfoList', ...(stage === 'preview' ? ['SDIO_GetContentCompressedData'] : [])])
        })

        it.each(['wrong slot', 'truncated', 'stalled page'] as const)('does not resolve against an unverified content inventory: %s', async reason => {
            const { camera, id, body, contents, original, commands } = await selectedPhoto()
            if (reason === 'wrong slot') body.slotReply = 2
            if (reason === 'truncated') body.truncateLastContent = true
            if (reason === 'stalled page') for (let i = 0; i < 1000; i++)
                contents.push({ ...original, contentId: 10 + i, files: [] })
            await expect(camera.getMediaPreview(id)).rejects.toBeInstanceOf(CameraRefusedError)
            expect(commands()).toEqual(Array(reason === 'stalled page' ? 2 : 1).fill('SDIO_GetContentInfoList'))
        })
    })

    it('reads the battery from the same snapshot', async () => {
        const { camera } = sonyCamera()
        expect(await camera.getBattery()).toEqual({ percent: 79, minutesRemaining: 95, powerSource: 'battery' })
    })

    it('sets the clock once and waits for the camera to confirm it', async () => {
        const { camera, body } = sonyCamera()
        const moment = new Date(2026, 10, 24, 14, 5, 9, 456)
        await camera.setClock(moment)
        // Local wall time, tenths of a second and the UTC offset, as Sony expects.
        const offsetMinutes = -moment.getTimezoneOffset()
        const offset = `${offsetMinutes >= 0 ? '+' : '-'}${String(Math.floor(Math.abs(offsetMinutes) / 60)).padStart(2, '0')}${String(Math.abs(offsetMinutes) % 60).padStart(2, '0')}`
        expect(body.dateTimeWrites).toEqual([`20261124T140509.4${offset}`])
    })

    it('reports a refused clock and an unconfirmed one, each written once', async () => {
        const refused = sonyCamera()
        refused.body.dateTimeResult = 3
        await expect(refused.camera.setClock()).rejects.toBeInstanceOf(CameraRefusedError)
        const rejected = sonyCamera()
        rejected.body.dateTimeResponse = 0x2019
        await expect(rejected.camera.setClock()).rejects.toBeInstanceOf(CameraRefusedError)
        const unconfirmed = sonyCamera()
        unconfirmed.body.dateTimeResult = undefined
        let now = Date.now()
        vi.spyOn(Date, 'now').mockImplementation(() => (now += 1000))
        await expect(unconfirmed.camera.setClock()).rejects.toBeInstanceOf(CameraOutcomeUnknownError)
        for (const { body } of [refused, rejected, unconfirmed]) expect(body.dateTimeWrites).toHaveLength(1)
    })

    it.each(['before write returns','delayed','missing','refused'] as const)('settles an advertised Sony movie result: %s', async timing => {
        vi.useFakeTimers()
        const {camera, driver, emit}=sonyCamera([0xc224]); await camera.getInfo()
        const event=()=>emit({code:0xc224,parameters:[1],transactionId:0})
        const write=vi.spyOn(driver,'set').mockImplementation(async()=>{
            if(timing==='before write returns') event()
            if(timing==='refused') throw new Error('refused movie button')
        })
        const off=vi.spyOn(driver,'off')
        const timers=vi.spyOn(globalThis,"setTimeout"), cleared=vi.spyOn(globalThis,"clearTimeout")
        let done=false
        const command=driver.sendStartRecording().then(()=>{done=true})
        if(timing==='refused') await expect(command).rejects.toThrow('refused movie button')
        else {
            await vi.advanceTimersByTimeAsync(0)
            expect(done).toBe(timing==='before write returns')
            if(timing==='delayed') { await vi.advanceTimersByTimeAsync(260); expect(done).toBe(false); event() }
            if(timing==='missing') { await vi.advanceTimersByTimeAsync(1499);expect(done).toBe(false);await vi.advanceTimersByTimeAsync(1) }
            await command
        }
        expect(write).toHaveBeenCalledTimes(1);expect(off).toHaveBeenCalledWith(driver.registry.events.SDIE_MovieRecOperationResults,expect.any(Function))
        const at=timers.mock.calls.findIndex(([_,ms])=>ms===1500)
        if(timing!=="refused") {expect(at).toBeGreaterThanOrEqual(0);expect(cleared).toHaveBeenCalledWith(timers.mock.results[at]?.value)}
    })

    it('does not retire an FX2 take on a general property hint when its session offers movie-result events', async () => {
        const { camera, driver, emit } = sonyCamera([0xc203, 0xc224])
        const recording = vi.fn(), settings = vi.fn()
        camera.on('recordingChanged', recording); camera.on('settingsChanged', settings)
        const broad = () => emit({code:0xc203,parameters:[0],transactionId:0})
        const result = () => emit({code:0xc224,parameters:[1],transactionId:0})
        broad(); expect(recording).toHaveBeenCalledTimes(1) // unknown session inventory
        await camera.getInfo(); broad(); broad(); expect(settings).toHaveBeenCalledTimes(3)
        expect(recording).toHaveBeenCalledTimes(1)
        result(); result(); expect(recording).toHaveBeenCalledTimes(3) // not a boolean: both transitions wake the reader
        driver.sessionId = 8; broad(); expect(recording).toHaveBeenCalledTimes(4)
        // Internal Sony reopen does its own identity read, not Camera.getInfo().
        await (driver as unknown as {readIdentityForDiagnostics(): Promise<void>}).readIdentityForDiagnostics()
        broad(); expect(recording).toHaveBeenCalledTimes(4)
        camera.off('recordingChanged', recording); broad(); result(); expect(recording).toHaveBeenCalledTimes(4)
    })

    it('delivers settingsChanged and mediaAdded from its own event codes until off()', async () => {
        const { camera, emit } = sonyCamera()
        const settings = vi.fn()
        const media = vi.fn()
        camera.on('settingsChanged', settings)
        camera.on('mediaAdded', media)
        const battery = vi.fn(), card = vi.fn(), recording = vi.fn()
        camera.on('batteryChanged', battery); camera.on('cardChanged', card); camera.on('recordingChanged', recording)
        emit({ code: 0xc203, parameters: [0], transactionId: 0 })
        expect(battery).toHaveBeenCalledOnce(); expect(card).toHaveBeenCalledOnce(); expect(recording).toHaveBeenCalledOnce()
        emit({ code: 0xc224, parameters: [0], transactionId: 0 }); expect(recording).toHaveBeenCalledTimes(2)
        emit({ code: 0xc201, parameters: [0x21], transactionId: 0 })
        emit({ code: 0x4002, parameters: [0x22], transactionId: 0 })
        // A card save announces itself through the card index (slot 1, event type 1).
        emit({ code: 0xc234, parameters: [1, 1], transactionId: 0 })
        emit({ code: 0xc234, parameters: [1, 2], transactionId: 0 })
        expect(settings).toHaveBeenCalledOnce()
        expect(media).toHaveBeenCalledTimes(3)
        camera.off('mediaAdded', media)
        emit({ code: 0xc201, parameters: [0x23], transactionId: 0 })
        emit({ code: 0xc234, parameters: [1, 1], transactionId: 0 })
        expect(media).toHaveBeenCalledTimes(3)
    })
})

describe('Canon events', () => {
    it('invalidates the listing for EOS object and store records, not a new shots-remaining estimate', async () => {
        const { camera, driver, queueEvents } = canonCamera()
        const inventory = vi.fn()
        camera.on('mediaInventoryChanged', inventory)
        const word = driver.registry.codecs.uint32
        const record = (code: number) => concatenate([word.encode(12), word.encode(code), word.encode(1)])
        const status = vi.fn(); camera.on('cardChanged', status)
        queueEvents([canonValue(0xd11b, 40), canonValue(0xd11b, 39), record(0xc184), record(0xc185)])
        await driver.refreshEventProperties(); expect(inventory).not.toHaveBeenCalled()
        expect(status).toHaveBeenCalledTimes(3)
        for (const code of [0xc181, 0xc1a7, 0xc1b6, 0xc182, 0xc187, 0xc188, 0xc1a8, 0xc1b7, 0xc192, 0xc193]) {
            queueEvents([record(code)])
            await driver.refreshEventProperties(); expect(inventory, code.toString(16)).toHaveBeenCalledOnce()
            inventory.mockClear()
        }
    })

    it('invalidates EOS status when its observed value changes, not on repeated reads', async () => {
        const { camera, driver, queueEvents } = canonCamera()
        const spy = vi.fn()
        for (const name of ['recordingChanged', 'batteryChanged', 'cardChanged'] as const) camera.on(name, () => spy(name))
        for (const state of [0, 1, 1]) {
            queueEvents([canonValue(0xd1b8, state ? 4 : 0), canonValue(0xd111, state), canonValue(0xd11b, 10 - state)])
            await driver.refreshEventProperties()
        }
        expect(spy.mock.calls.flat()).toEqual(['recordingChanged', 'batteryChanged', 'cardChanged'])
    })

    it('invalidates lens capabilities when zoom becomes usable or unavailable, not on every motor step', async () => {
        const { camera, driver, queueEvents } = canonCamera()
        const settings = vi.fn()
        camera.on('settingsChanged', settings)
        const missing = canonValue(0xd055, 0).slice(0, 12)
        new DataView(missing.buffer).setUint32(0, 12, true)
        for (const [record, count] of [[missing, 0], [canonValue(0xd055, 0), 1], [canonValue(0xd055, 411), 1], [missing, 2], [missing, 2]] as const) {
            queueEvents([record]); await driver.refreshEventProperties()
            expect(settings).toHaveBeenCalledTimes(count)
        }
    })

    it('refreshes the inspector once for a batch that changes the lens, not for a repeated name', async () => {
        const { camera, driver, queueEvents } = canonCamera()
        const settings = vi.fn()
        camera.on('settingsChanged', settings)
        const lens = canonValue(0xd1d8, 0x00464552), position = canonValue(0xd055, 0)
        queueEvents([lens, position]); await driver.refreshEventProperties()
        expect(settings).toHaveBeenCalledOnce()
        queueEvents([lens, position]); await driver.refreshEventProperties()
        expect(settings).toHaveBeenCalledOnce()
        queueEvents([canonValue(0xd1d8, 0)]); await driver.refreshEventProperties()
        expect(settings).toHaveBeenCalledTimes(2)
        const current = () => driver.listUnknownPropertyStates().find(p => p.code === 0xd055)?.rawValue
        expect(current()).toBeUndefined() // No motor state transfers to a replacement lens.
        queueEvents([position, lens]); await driver.refreshEventProperties()
        expect(current()).toBeUndefined() // A position preceding the replacement name is ambiguous.
        queueEvents([lens, position]); await driver.refreshEventProperties()
        expect(current()).toBe(0) // Only a subsequent scalar position re-arms the new lens.
    })

    it('maps EOS property and new-object records to the public events', async () => {
        const { camera, driver, queueEvents } = canonCamera()
        const settings = vi.fn()
        const media = vi.fn()
        camera.on('settingsChanged', settings)
        camera.on('mediaAdded', media)
        // The first record of a setting after connect is its baseline, not a change.
        queueEvents([canonValue(0xd101, 4)])
        await driver.refreshEventProperties()
        queueEvents([canonValue(0xd101, 5), canonObjectAdded(0x11, 'IMG_0001.JPG', 1024)])
        await driver.refreshEventProperties()
        expect(settings).toHaveBeenCalledOnce()
        expect(media).toHaveBeenCalledOnce()
        camera.off('settingsChanged')
        queueEvents([canonValue(0xd101, 6)])
        await driver.refreshEventProperties()
        expect(settings).toHaveBeenCalledOnce()
    })
})

it.each(['NEF', 'JPG', 'jpeg'])('opens an advertised Nikon %s preview without downloading the original or substituting the row thumbnail', async ext => {
    const name = `DSC_0001.${ext}`
    const { camera, driver, state, files } = nikonCamera()
    files.find(f => f.handle === 0x11)!.name = name
    const find = async () => (await camera.listMedia()).find(f => f.name === name)!
    const small = await find(); expect(small.previews).toEqual(['thumbnail'])
    await expect(camera.getMediaPreview(small.id,'preview')).rejects.toBeInstanceOf(CameraUnsupportedError)
    state.extraOperations.push(0x90c4); driver.sessionId = 6
    const item = await find(); expect(item.previews).toEqual(['thumbnail','preview'])
    expect(await camera.getMediaPreview(item.id,'thumbnail')).toEqual(jpeg(0x51))
    expect(await camera.getMediaPreview(item.id,'preview')).toEqual(jpeg(0x52))
    state.refuseThumbnails = true
    await expect(camera.getMediaPreview(item.id,'preview')).rejects.toBeInstanceOf(CameraRefusedError)
    files.find(f => f.handle === 0x11)!.name='different.NEF'
    await expect(camera.getMediaPreview(item.id,'preview')).rejects.toBeInstanceOf(CameraRefusedError)
    expect(vi.mocked(driver.send).mock.calls.filter(([op])=>op.name==='GetLargeThumb').map(([,args])=>args)).toEqual([{ObjectHandle:0x11},{ObjectHandle:0x11}])
    expect(state.downloads).toEqual([])
})

describe('getInfo', () => {
    it.each([
        ['generic PTP', genericCamera, { manufacturer: 'Example Optics', model: 'Model 1', name: 'Example Optics Model 1', firmware: '2.0', serialNumber: '0001', connection: 'ip' }],
        ['Sony', sonyCamera, { manufacturer: 'Sony', model: 'ILCE-7M5', name: 'Sony ILCE-7M5', firmware: '1.00', serialNumber: '0001', lensMount: 'E', connection: 'usb' }],
        ['Canon EOS R', canonCamera, { manufacturer: 'Canon', model: 'Canon EOS R8', name: 'Canon EOS R8', firmware: '3-1.5.0', serialNumber: '0001', lensMount: 'RF', connection: 'usb' }],
        ['Nikon Z', nikonCamera, { manufacturer: 'Nikon', model: 'Z 5_2', name: 'Nikon Z 5_2', firmware: '1.10', serialNumber: '0001', lensMount: 'Z', connection: 'usb' }],
    ] as const)('reports make, model, firmware, connection and only a known lens mount on %s', async (_body, simulate, info) => {
        expect(await simulate().camera.getInfo()).toEqual(info)
    })
})

describe.each([
    ['generic PTP', genericCamera],
    ['Canon', canonCamera],
    ['Nikon', nikonCamera],
] as const)('%s thumbnails and downloads', (_vendor, simulate) => {
    it('returns the thumbnail and the file, each requested once', async () => {
        const { camera, driver, state } = simulate()
        const items = await camera.listMedia()
        const jpegItem = items.find(item => item.name === 'IMG_0001.JPG')!
        expect(await camera.getMediaPreview(jpegItem.id, 'thumbnail')).toEqual(jpeg(0x51))
        expect(vi.mocked(driver.send).mock.calls.filter(([operation]) => operation.name === 'GetThumb')).toHaveLength(1)
        expect(await camera.downloadMedia(jpegItem.id)).toEqual(jpeg(1))
        expect(state.downloads).toEqual([0x11])
    })

    it('returns a padded thumbnail through its end marker, and never one without it', async () => {
        const { camera, driver, files } = simulate()
        const jpegItem = (await camera.listMedia()).find(item => item.name === 'IMG_0001.JPG')!
        const file = files.find(candidate => candidate.handle === 0x11)!
        // R6 Mark III fw 3-1.0.1 (darkgrade02, 2026-11-25): 10,752 bytes, FF D9 at 10,265, 473 zeros, a 12-byte trailer.
        const thumbnail = syntheticJpeg(10_267)
        const trailer = Uint8Array.of(0xa1, 0x4f, 0xa0, 0x20, 0x30, 0x8c, 0x44, 0x15, 0x8c, 0x6e, 0xeb, 0x38)
        file.thumbnail = concatenate([thumbnail, new Uint8Array(473), trailer])
        expect(file.thumbnail).toHaveLength(10_752)
        expect(await camera.getMediaPreview(jpegItem.id, 'thumbnail')).toEqual(thumbnail)
        // Cut inside its scan, then filled the same way: no end marker.
        file.thumbnail = concatenate([thumbnail.slice(0, 9_000), new Uint8Array(1_739), trailer])
        const outcome = await camera.getMediaPreview(jpegItem.id, 'thumbnail').catch(error => error)
        expect(outcome).toBeInstanceOf(CameraOutcomeUnknownError)
        expect(outcome.message).toContain('without a JPEG end marker')
        expect(vi.mocked(driver.send).mock.calls.filter(([operation]) => operation.name === 'GetThumb')).toHaveLength(2)
    })

    it('reports a refused thumbnail and a refused download as refused, without asking again', async () => {
        const { camera, driver, state } = simulate()
        const jpegItem = (await camera.listMedia()).find(item => item.name === 'IMG_0001.JPG')!
        state.refuseThumbnails = true
        await expect(camera.getMediaPreview(jpegItem.id)).rejects.toBeInstanceOf(CameraRefusedError)
        expect(vi.mocked(driver.send).mock.calls.filter(([operation]) => operation.name === 'GetThumb')).toHaveLength(1)
        state.refuseDownloads = true
        const downloadRequests = () =>
            vi.mocked(driver.send).mock.calls.filter(([operation]) => /^GetPartialObject/.test(operation.name)).length
        await expect(camera.downloadMedia(jpegItem.id)).rejects.toBeInstanceOf(CameraRefusedError)
        expect(downloadRequests()).toBe(1)
        expect(state.downloads).toEqual([])
    })
})

describe('Nikon originals over 4 GiB', () => {
    const bigFile = (files: CardFile[]) => {
        const file: CardFile = {
            handle: 0x14,
            storageId: 0x00010001,
            name: 'DSC_0004.MOV',
            bytes: Uint8Array.of(7, 7),
            captureDate: '20261124T091520',
            reportedSize: 0xffffffff,
        }
        files.push(file)
        return file
    }

    it('downloads with the size from Nikon GetObjectSize, a UINT64 for the exact handle', async () => {
        const { camera, driver, files, send } = nikonCamera()
        bigFile(files)
        const fullSize = 0x1_2345_6789n
        vi.mocked(driver.send).mockImplementation((async (operation: OperationDefinition, parameters: Record<string, unknown>, data?: Uint8Array) => {
            if (operation.name !== 'GetObjectSize') return send(operation, parameters, data)
            expect(parameters.ObjectHandle).toBe(0x14)
            const codec = driver.registry.codecs.uint64
            return { code: 0x2001, data: codec.decode(codec.encode(fullSize)).value }
        }) as never)
        const clip = (await camera.listMedia()).find(item => item.name === 'DSC_0004.MOV')!
        const getObject = vi.spyOn(driver, 'getObject').mockResolvedValue(Uint8Array.of(7, 7))
        await camera.downloadMedia(clip.id)
        expect(getObject).toHaveBeenCalledWith(0x14, Number(fullSize), undefined, undefined)
    })

    it('refuses the download when the camera does not confirm the full size, and transfers nothing', async () => {
        const { camera, driver, files, send, state } = nikonCamera()
        bigFile(files)
        vi.mocked(driver.send).mockImplementation((async (operation: OperationDefinition, parameters: Record<string, unknown>, data?: Uint8Array) =>
            operation.name === 'GetObjectSize' ? { code: 0x2019 } : send(operation, parameters, data)) as never)
        const clip = (await camera.listMedia()).find(item => item.name === 'DSC_0004.MOV')!
        const refusal = camera.downloadMedia(clip.id)
        await expect(refusal).rejects.toBeInstanceOf(CameraRefusedError)
        await expect(refusal).rejects.toThrow('did not confirm the full 64-bit original size')
        expect(state.downloads).toEqual([])
        expect(vi.mocked(driver.send).mock.calls.filter(([operation]) => operation.name === 'GetObjectSize')).toHaveLength(1)
    })
})

describe('Nikon event pump', () => {
    it('distinguishes Nikon GetEventEx storage estimates, card objects, and memory-only captures', async () => {
        const { camera, driver, state, queue } = nikonCamera()
        const inventory = vi.fn(), status = vi.fn()
        camera.on('mediaInventoryChanged', inventory); camera.on('cardChanged', status)
        const poll = async (code: number, parameters: number[]) => {
            queue.push([{ code, parameters }]); await driver.pollEvents()
        }
        try {
            await poll(0x400c, [1]); expect(inventory).toHaveBeenCalledOnce() // no DeviceInfo evidence yet
            inventory.mockClear(); status.mockClear()
            state.eventsSupportedRaw = [0x4002, 0x4003, 0x4004, 0x4005, 0x4007]
            await camera.getInfo()
            await poll(0x400c, [1]); await poll(0x400a, [1]); expect(status).toHaveBeenCalledTimes(2)
            await poll(0xc101, [1]); await poll(0xc102, []); await poll(0xc108, [1, 0]) // external recorder
            expect(inventory).not.toHaveBeenCalled()
            for (const code of [...state.eventsSupportedRaw, 0x400d, 0x400e, 0xc108, 0xc105]) {
                await poll(code, [0, 0]); expect(inventory, code.toString(16)).toHaveBeenCalledOnce(); inventory.mockClear()
            }
        } finally { camera.off('mediaInventoryChanged'); camera.off('cardChanged') }
    })

    it('polls only while a listener exists and delivers the queued events', async () => {
        vi.useFakeTimers()
        const { camera, queue, polls } = nikonCamera()
        await vi.advanceTimersByTimeAsync(2_000)
        expect(polls()).toBe(0)
        const media = vi.fn()
        const settings = vi.fn()
        camera.on('mediaAdded', media)
        camera.on('settingsChanged', settings)
        queue.push([{ code: 0x4002, parameters: [0x11] }, { code: 0x4006, parameters: [0x5007] }])
        await vi.advanceTimersByTimeAsync(600)
        expect(media).toHaveBeenCalledOnce()
        expect(settings).toHaveBeenCalledOnce()
        camera.off('mediaAdded', media)
        camera.off('settingsChanged', settings)
        const stopped = polls()
        await vi.advanceTimersByTimeAsync(2_000)
        expect(polls()).toBe(stopped)
    })

    it('keeps a memory capture\'s object when another poll drains the queue first', async () => {
        const { driver } = nikonCamera()
        const codec = new NikonEventDataCodec(driver.registry)
        const events = (queued: { code: number; parameters: number[] }[]) => codec.decode(codec.encode(queued)).value
        const memoryObject: CardFile = { handle: 0xffff0001, storageId: 0, name: 'MEM.JPG', bytes: jpeg(7), captureDate: '' }
        vi.spyOn(driver, 'get').mockImplementation((async (property: { name: string }) =>
            property.name === 'LiveViewSelector' ? 'PHOTO' : 'OFF') as never)
        let pending: { code: number; parameters: number[] }[] = []
        let drainedByAnotherPoll = false
        vi.mocked(driver.send).mockImplementation((async (operation: OperationDefinition, parameters: Record<string, unknown>) => {
            switch (operation.name) {
                case 'GetDeviceInfo':
                    return { code: 0x2001, data: deviceInfo(driver.registry, { manufacturer: 'Nikon', model: 'Z 5_2', firmware: '1' }, [], [0x9207]) }
                case 'InitiateCaptureRecInMedia':
                    pending = [{ code: 0xc101, parameters: [memoryObject.handle] }]
                    // A listener's pump reads the queue before the capture's own poll does.
                    await driver.pollEvents()
                    drainedByAnotherPoll = true
                    return { code: 0x2001 }
                case 'GetEventEx': {
                    const queued = pending
                    pending = []
                    return { code: 0x2001, data: events(queued) }
                }
                case 'GetObjectInfo':
                    expect(parameters.ObjectHandle).toBe(memoryObject.handle)
                    return { code: 0x2001, data: objectInfo(driver.registry, memoryObject) }
                case 'GetPartialObjectEx':
                    return { code: 0x2001, data: memoryObject.bytes }
            }
            return { code: 0x2001 }
        }) as never)
        const result = await driver.captureImage({ destination: 'memory', autofocus: false })
        expect(drainedByAnotherPoll).toBe(true)
        expect(result.data).toEqual(jpeg(7))
    })
})

describe('named events across a reconnect', () => {
    it('ends named listeners when the session closes', async () => {
        const { camera, driver, emit } = sonyCamera()
        const media = vi.fn()
        camera.on('mediaAdded', media)
        vi.spyOn(driver, 'disconnect').mockImplementation(async () => {
            driver.sessionId = null
        })
        await camera.disconnect()
        emit({ code: 0xc201, parameters: [1], transactionId: 0 })
        expect(media).not.toHaveBeenCalled()
    })
})

describe('a Sony Wi-Fi SDK session', () => {
    it('reads overheating from the SDK DeviceOverheatingState, and is unsupported without it', async () => {
        const session = (properties: object[]): SonyWifiCamera => {
            const camera = new SonyWifiCamera({ request: async () => ({ properties }), close: async () => {} })
            Object.assign(camera, { connected: true })
            return camera
        }
        const hot = session([{ code: 1888, type: 1, value: 2, writable: false }])
        expect(await hot.getOverheating()).toEqual({ level: 'hot' })
        expect(await session([{ code: 1888, type: 1, value: 1, writable: false }]).getOverheating()).toEqual({ level: 'warm' })
        await expect(session([]).getOverheating()).rejects.toBeInstanceOf(CameraUnsupportedError)
    })

    it('reads battery and card slots from the SDK properties', async () => {
        const properties = [
            { code: 1794, type: 3, value: 55, writable: false },
            { code: 1847, type: 3, value: 120, writable: false },
            { code: 1800, type: 3, value: 0, writable: false },
            { code: 1801, type: 3, value: 300, writable: false },
            { code: 1802, type: 3, value: 0, writable: false },
            { code: 1805, type: 3, value: 1, writable: false },
        ]
        const camera = new SonyWifiCamera({ request: async () => ({ properties }), close: async () => {} })
        Object.assign(camera, { connected: true })
        expect(await camera.getBattery()).toEqual({ percent: 55, minutesRemaining: 120, powerSource: 'unknown' })
        expect(await camera.getCardStatus()).toEqual([
            { slot: 1, state: 'ready', photosRemaining: 300 },
            { slot: 2, state: 'absent' },
        ])
    })
})
