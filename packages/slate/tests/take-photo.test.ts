/**
 * takePhoto end to end on simulated Sony, Canon, Nikon and standard PTP bodies. Object
 * information and device information are encoded and decoded with the real codecs, Sony's card
 * index uses the ContentInfoList layout its parser reads, and events arrive with their wire codes.
 * Each vendor covers a confirmed photo (card and computer) whose media id downloads the same file,
 * a refused release, an unsupported request and a release the camera never confirms, which is
 * never repeated.
 */
import type { CanonCamera } from '@vendors/canon/canon-camera'
import { CameraOutcomeUnknownError, CameraRefusedError, CameraUnsupportedError } from '@camera/errors'
import { Camera } from '@camera/index'
import type { NikonCamera } from '@vendors/nikon/nikon-camera'
import type { SonyCamera } from '@vendors/sony/sony-camera'
import type { OperationDefinition } from '@ptp/types/operation'
import { canonEvents, canonObjectAdded, canonValue } from '@tests/fixtures/canon-events'
import { sonyContentList, type SimulatedSonyContent } from '@tests/fixtures/sony-content-list'
import { decodeMediaId, encodeMediaId, type MediaReference } from '@vendors/generic/media-id'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { protocolSession } from '@camera/protocol-session'
import { encodedDeviceInfo, encodedObjectInfo, fakeTransport } from '@tests/fixtures/camera-fixtures'

afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
})

const transport = () => fakeTransport({ getType: () => 'usb' })

const jpeg = Uint8Array.of(0xff, 0xd8, 0xff, 0xd9)
const CARD_STORAGE = 0x00010001

/** An ObjectInfo reply exactly as the codec decodes it from the wire. */
const objectInfo = (camera: Camera, filename: string, size = jpeg.length, associationType = 0) =>
    encodedObjectInfo(protocolSession(camera).driver.registry, {
        storageID: CARD_STORAGE,
        objectFormat: associationType ? 0x3001 : 0x3801,
        objectCompressedSize: size,
        associationType,
        filename,
        captureDate: '20261124T120000',
        modificationDate: '20261124T120000',
    })

/** A DeviceInfo reply exactly as the codec decodes it: GetObjectInfo, GetObject and GetThumb. */
const deviceInfo = (camera: Camera, eventsSupportedRaw: number[] = [], operationsSupportedRaw = [0x1008, 0x1009, 0x100a]) =>
    encodedDeviceInfo(camera, { operationsSupportedRaw, eventsSupportedRaw })
/** The operations the simulated Sony body answers: its card's objects, content-transfer mode and the card index. */
const sonyOperations = [0x1004, 0x1007, 0x1008, 0x1009, 0x100a, 0x9211, 0x9212, 0x923c]

/** Delivers an event the way the transport does (the driver's event handler is internal). */
function emit(driver: object, event: { code: number; parameters: number[] }) {
    const handleEvent: (event: { code: number; parameters: number[]; transactionId: number }) => void =
        Reflect.get(driver, 'handleEvent')
    handleEvent.call(driver, { ...event, transactionId: 0 })
}

type Send = (operation: OperationDefinition, parameters: Record<string, unknown>, data?: Uint8Array) => Promise<unknown>

/** What a simulated body's photo should come back as, and the card bytes its media id downloads. */
interface Expected {
    reference: MediaReference
    sizeBytes: number
    card: Uint8Array
    computer: Uint8Array
}

const objectReference = (objectHandle: number, name: string): MediaReference => ({
    source: 'object',
    storageId: CARD_STORAGE,
    objectHandle,
    name,
    sizeBytes: jpeg.length,
    captureDate: '20261124T120000',
})

/**
 * Sony: two-stage release through the driver's button properties; the body adds 0xFFFFC001 for
 * the host, a smaller PC copy than the card file, which its card index lists as content 7. An
 * older file of the same name (the camera's numbering wrapped) is content 2.
 */
function sonyBody() {
    const camera = new Camera({ vendorId: 0x054c, transport: transport() })
    const driver = protocolSession(camera).driver as SonyCamera
    driver.sessionId = 1
    const hostCopy = jpeg
    const cardFile = Uint8Array.of(0xff, 0xd8, 1, 2, 3, 0xff, 0xd9)
    const olderFile = Uint8Array.of(0xff, 0xd8, 9, 0xff, 0xd9)
    const body = {
        delivers: true,
        focuses: true,
        presses: 0,
        transfer: false,
        cardIndex: 'lists' as 'lists' | 'unsupported' | 'never',
        /** StillImageSaveDestination: the card only, the computer only, or both. */
        destination: 'CAMERA_DEVICE',
        /** Save destinations written, in order. */
        destinations: [] as string[],
        movieMode: false,
        restoresMovieMode: true,
        exposureProgram: 'Movie Manual',
        /** Property reads after the release for which the body reports its exposure program disabled. */
        programBusyReads: 0,
        programEnabled: true,
        /** Exposure programs written, in order. */
        modeChanges: [] as string[],
        /**
         * When set, the camera clock: each press saves a new content numbered one higher at this
         * time, and the card index lists only contents created from the time asked, by that clock.
         */
        clockUtcMs: undefined as number | undefined,
        /** RAW only: the card holds the ARW alone, and the host copy is still a JPEG preview of it. */
        rawOnly: false,
        shots: [] as SimulatedSonyContent[],
        /** The creation time each card-index read asked from. */
        listQueries: [] as number[],
    }
    const resumeShooting = vi.spyOn(driver, 'resumeShooting').mockResolvedValue()
    // The save destination reads as writable again once the body has finished with the shot.
    const propertyCache: Map<number, unknown> = Reflect.get(driver, 'propertyCache')
    vi.spyOn(driver, 'refreshPropertyStates').mockImplementation(async () => {
        propertyCache.set(driver.registry.properties.StillImageSaveDestination.code, { vendorExtensions: { enabled: true } })
        if (!body.movieMode) return []
        body.programEnabled = body.presses === 0 || body.programBusyReads === 0
        if (!body.programEnabled) body.programBusyReads--
        propertyCache.set(0x500e, { vendorExtensions: { enabled: body.programEnabled } })
        return [{ code: 0x500e, value: body.exposureProgram, rawValue: 0x8050, allowedValues: ['Manual', 'Movie Manual'] }] as never
    })
    // Live view is the driver's own business here; the release sequence is under test.
    Object.assign(driver, { startLiveView: async () => undefined, stopLiveView: async () => undefined })
    vi.spyOn(driver, 'get').mockImplementation(async property => {
        if (property.name === 'FocusIndication') return (body.focuses ? 'AF_S_FOCUSED' : 'AF_S_NOT_FOCUSED') as never
        if (property.name === 'ContentTransferEnable') return (body.transfer ? 'ENABLE' : 'DISABLE') as never
        return body.destination as never
    })
    vi.spyOn(driver, 'set').mockImplementation(async (property, value) => {
        if (property.name === 'StillImageSaveDestination') {
            body.destination = String(value)
            body.destinations.push(body.destination)
        }
        if (property.name === 'ExposureProgramMode') {
            if (!body.programEnabled) throw new Error('ExposureProgramMode is currently disabled (availability flag 2)')
            body.modeChanges.push(String(value))
            if (value === 'Movie Manual' && !body.restoresMovieMode) throw new Error('Sony answered 0x2019 restoring Movie Manual')
            body.exposureProgram = String(value)
        }
        if (property.name !== 'ShutterReleaseButton' || value !== 'DOWN') return
        body.presses++
        if (body.clockUtcMs !== undefined)
            body.shots.push({ contentId: 7 + body.shots.length, createdLocalMs: body.clockUtcMs, files: [{ fileId: 1, path: 'DCIM/101MSDCF/DSC00001.JPG', size: cardFile.length }] })
        // The body disables its exposure program from the release while it writes the card.
        body.programEnabled = body.programBusyReads === 0
        if (!body.delivers) return
        // SDIE_CapturedEvent, then the host copy's SDIE_ObjectAdded unless the card is the only destination.
        emit(driver, { code: 0xc206, parameters: [] })
        if (body.destination !== 'CAMERA_DEVICE') emit(driver, { code: 0xc201, parameters: [0xffffc001] })
        // The card index announces the saved file (SDIE_ContentInfoListChanged, slot 1, type 1).
        if (body.cardIndex === 'lists' && body.destination !== 'HOST_DEVICE') emit(driver, { code: 0xc234, parameters: [1, 1] })
    })
    const card = new Map([
        [0x30, olderFile],
        [0x31, cardFile],
    ])
    const send: Send = async (operation, parameters) => {
        switch (operation.name) {
            case 'GetDeviceInfo':
                return { code: 0x2001, data: deviceInfo(camera, body.cardIndex === 'unsupported' ? [] : [0xc234], sonyOperations) }
            case 'SDIO_GetContentInfoList': {
                if (body.cardIndex === 'unsupported') return { code: 0x2005 }
                const since = Number(parameters.CreateTimeLower) + Number(parameters.CreateTimeUpper) * 2 ** 32
                body.listQueries.push(since)
                if (body.clockUtcMs !== undefined) {
                    // Ordered by creation time, as an FX2 orders it, not by content id.
                    const page = body.shots.filter(shot => shot.createdLocalMs >= since).sort((a, b) => a.createdLocalMs - b.createdLocalMs)
                    return { code: 0x2001, data: sonyContentList(1, page) }
                }
                const older = { contentId: 2, createdLocalMs: Date.UTC(2026, 0, 1), files: [{ fileId: 1, path: 'DCIM/100MSDCF/DSC00001.JPG', size: olderFile.length }] }
                const taken = {
                    contentId: 7,
                    createdLocalMs: Date.UTC(2026, 10, 24, 12),
                    files: [
                        { fileId: 1, path: 'DCIM/101MSDCF/DSC00001.ARW', size: body.rawOnly ? cardFile.length : 24 },
                        ...(body.rawOnly ? [] : [{ fileId: 2, path: 'DCIM/101MSDCF/DSC00001.JPG', size: cardFile.length }]),
                    ],
                }
                const listed = body.presses > 0 && body.cardIndex === 'lists' ? [taken, older] : [older]
                return { code: 0x2001, data: sonyContentList(1, listed) }
            }
            case 'SDIO_SetContentsTransferMode':
                body.transfer = parameters.TransferMode === 'ENABLE'
                return { code: 0x2001 }
            case 'GetStorageIDs':
                return { code: 0x2001, data: [CARD_STORAGE] }
            case 'GetObjectHandles':
                return { code: 0x2001, data: [...card.keys()] }
            case 'GetObjectInfo': {
                if (parameters.ObjectHandle === 0xffffc001) return { code: 0x2001, data: objectInfo(camera, 'DSC00001.JPG', hostCopy.length) }
                const file = card.get(Number(parameters.ObjectHandle))
                const cardName = body.rawOnly && file === cardFile ? 'DSC00001.ARW' : 'DSC00001.JPG'
                return file ? { code: 0x2001, data: objectInfo(camera, cardName, file.length) } : { code: 0x2009 }
            }
            case 'GetObject':
                return { code: 0x2001, data: hostCopy }
            case 'SDIO_GetPartialLargeObject': {
                const file = card.get(Number(parameters.ObjectHandle))
                if (!file) return { code: 0x2009 }
                const offset = Number(parameters.OffsetLower)
                return { code: 0x2001, data: file.slice(offset, offset + Number(parameters.MaxBytes)) }
            }
        }
        return { code: 0x2001 }
    }
    vi.spyOn(driver, 'send').mockImplementation(send as never)
    const expected: Expected = {
        reference: { source: 'sony-content', slot: 1, contentId: 7, fileId: 2, name: 'DSC00001.JPG', sizeBytes: cardFile.length,
            observation: { path: 'DCIM/101MSDCF/DSC00001.JPG', createdUtcMs: Date.UTC(2026, 10, 24, 12) } },
        sizeBytes: cardFile.length,
        card: cardFile,
        // The host transfer is a reduced copy; the computer gets the card file.
        computer: cardFile,
    }
    return {
        camera,
        body,
        resumeShooting,
        expected,
        presses: () => body.presses,
        refuse: () => (body.focuses = false),
        lose: () => (body.delivers = false),
    }
}

/** Canon: RemoteReleaseOn presses, confirmed by the ObjectAddedEx record GetEvent returns. */
function canonBody() {
    const camera = new Camera({ vendorId: 0x04a9, transport: transport(), keepAlive: false })
    const driver = protocolSession(camera).driver as CanonCamera
    driver.sessionId = 1
    const body = {
        queued: [] as Uint8Array[],
        refuses: false,
        writes: true,
        presses: 0,
        focusPresses: [] as string[],
        /** FixedMovie as the body reports it; undefined when the body reports none. */
        movie: undefined as boolean | undefined,
        /** Movie select switches, in order. */
        modeChanges: [] as string[],
    }
    vi.spyOn(driver, 'leaveMovieMode').mockImplementation(async () => {
        body.modeChanges.push('photo')
        body.movie = false
    })
    vi.spyOn(driver, 'enterMovieMode').mockImplementation(async () => {
        body.modeChanges.push('video')
        body.movie = true
    })
    vi.spyOn(driver, 'getObject').mockResolvedValue(jpeg)
    const send: Send = async (operation, parameters) => {
        if (operation.name === 'GetDeviceInfo') return { code: 0x2001, data: deviceInfo(camera) }
        if (operation.name === 'GetStorageIDs') return { code: 0x2001, data: [CARD_STORAGE] }
        if (operation.name === 'CanonGetEventData') {
            const fixedMovie = body.movie === undefined ? [] : [canonValue(0xd1c2, body.movie ? 1 : 0)]
            return { code: 0x2001, data: canonEvents(driver.registry, [...fixedMovie, ...body.queued.splice(0)]) }
        }
        if (operation.name === 'CanonRemoteReleaseOn' && parameters.ReleaseMode === 'SHUTTER') {
            expect(body.movie).not.toBe(true)
            body.presses++
            body.focusPresses.push(String(parameters.AFMode))
            // DeviceBusy at an AF full press: the body could not lock focus.
            if (body.refuses) return { code: 0x2019 }
            if (body.writes) body.queued.push(canonObjectAdded(2, 'IMG_0002.JPG', jpeg.length, CARD_STORAGE))
        }
        if (operation.name === 'GetObjectInfo') return { code: 0x2001, data: objectInfo(camera, 'IMG_0002.JPG') }
        return { code: 0x2001, parameters: [] }
    }
    vi.spyOn(driver, 'send').mockImplementation(send as never)
    const expected: Expected = { reference: objectReference(2, 'IMG_0002.JPG'), sizeBytes: jpeg.length, card: jpeg, computer: jpeg }
    return {
        camera,
        body,
        expected,
        presses: () => body.presses,
        refuse: () => (body.refuses = true),
        lose: () => (body.writes = false),
    }
}

/**
 * Nikon: InitiateCapture (or, with `recInMedia`, InitiateCaptureRecInMedia 0x9207 and its AfMode),
 * then ObjectAdded queued for GetEventEx once the file is on the card.
 */
function nikonBody(options: { recInMedia?: boolean; rawCompressions?: number[] } = {}) {
    const camera = new Camera({ vendorId: 0x04b0, transport: transport() })
    const driver = protocolSession(camera).driver as NikonCamera
    driver.sessionId = 1
    const body = {
        queued: [] as { code: number; parameters: number[] }[],
        // Files each release writes, announced one event poll after another.
        writes: [[0x00010100, 0x00010101]] as number[][],
        refuses: false,
        presses: 0,
        /** Releases the body answers with DeviceBusy (0x2019) before it takes one. */
        busyReleases: 0,
        /** Every InitiateCaptureRecInMedia sent, taken or not. */
        releases: 0,
        /** What DeviceReady answers after a release, one per poll, before OK. */
        readyAnswers: [] as number[],
        bufferReports: [] as string[][],
        outOfFocus: false,
        afModes: [] as number[],
        /** InitiateCaptureRecInMedia targets: 0 the card, 1 SDRAM. */
        targets: [] as number[],
        /** NikonRawCompression (0xD016): 0 lossless, 3 high efficiency star, 4 high efficiency. */
        compression: 3,
        compressions: [] as number[],
        /** The RAW compression each release was made with. */
        releasedWith: [] as number[],
    }
    const compressionNames: Record<number, string> = { 0: 'Lossless', 3: 'High efficiency★', 4: 'High efficiency' }
    const names = new Map([
        [0x00010101, 'DSC_0001.JPG'],
        [0x00010102, 'DSC_0001.NEF'],
    ])
    vi.spyOn(driver, 'get').mockImplementation(async property => {
        if (property.name === 'MovieRecProhibitionCondition' && body.presses) return (body.bufferReports.shift() ?? []) as never
        return (property.name === 'LiveViewSelector'
            ? 'PHOTO'
            : property.name === 'LiveViewStatus'
              ? 'ON'
              : property.name === 'NikonRawCompression'
                ? compressionNames[body.compression]
                : 'OFF') as never
    })
    vi.spyOn(driver, 'getVendorPropertyCodes').mockResolvedValue(options.rawCompressions ? [0xd016] : [])
    vi.spyOn(driver, 'set').mockImplementation(async (property, value) => {
        if (property.name !== 'NikonRawCompression') return
        body.compression = Number(Object.keys(compressionNames).find(raw => compressionNames[Number(raw)] === value))
        body.compressions.push(body.compression)
    })
    vi.spyOn(driver, 'getObject').mockResolvedValue(jpeg)
    let pending: number[][] = []
    const send: Send = async (operation, parameters) => {
        if (operation.name === 'GetDeviceInfo')
            return {
                code: 0x2001,
                data: encodedDeviceInfo(camera, {
                    operationsSupportedRaw: [0x1008, 0x1009, 0x100a, ...(options.recInMedia ? [0x9207] : [])],
                }),
            }
        if (operation.name === 'GetDevicePropDescEx' && parameters.DevicePropCode === 0xd016 && options.rawCompressions)
            return {
                code: 0x2001,
                data: {
                    formFlag: 2,
                    getSet: 'GET_SET',
                    currentValueRaw: body.compression,
                    supportedValuesRaw: options.rawCompressions,
                    supportedValuesDecoded: options.rawCompressions.map(raw => compressionNames[raw]),
                },
            }
        if (operation.name === 'InitiateCaptureRecInMedia') {
            body.releases++
            if (body.busyReleases > 0 && body.busyReleases--) return { code: 0x2019 }
            body.presses++
            body.afModes.push(Number(parameters.AfMode))
            body.targets.push(Number(parameters.Target))
            body.releasedWith.push(body.compression)
            if (body.outOfFocus) return { code: 0xa002 }
            // SDRAM: ObjectAddedInSdram for the camera's memory object, never a card file.
            if (Number(parameters.Target) === 1) body.queued.push({ code: 0xc101, parameters: [0xffff0001] })
            else pending = body.writes.map(poll => [...poll])
        }
        if (operation.name === 'InitiateCapture') {
            if (options.recInMedia) return { code: 0x2002 } // The bench Z5 II
            body.presses++
            body.releasedWith.push(body.compression)
            if (body.refuses) return { code: 0x2019 }
            pending = body.writes.map(poll => [...poll])
        }
        if (operation.name === 'GetPartialObjectEx') return { code: 0x2001, data: jpeg }
        if (operation.name === 'GetEventEx') {
            // A new folder may be announced too; it is never taken for the photo.
            const announced = (pending.shift() ?? []).map(handle => ({ code: 0x4002, parameters: [handle] }))
            return { code: 0x2001, data: [...body.queued.splice(0), ...announced] }
        }
        if (operation.name === 'GetObjectInfo') {
            const handle = Number(parameters.ObjectHandle)
            if (handle === 0x00010100) return { code: 0x2001, data: objectInfo(camera, '100NCZ_5', 0, 1) }
            if (handle === 0xffff0001) return { code: 0x2001, data: objectInfo(camera, 'DSC_0002.JPG') }
            const name = names.get(handle)
            return name ? { code: 0x2001, data: objectInfo(camera, name) } : { code: 0x2009 }
        }
        if (operation.name === 'DeviceReady' && body.presses > 0 && body.readyAnswers.length) return { code: body.readyAnswers.shift()! }
        return { code: 0x2001 }
    }
    vi.spyOn(driver, 'send').mockImplementation(send as never)
    const expected: Expected = { reference: objectReference(0x00010101, 'DSC_0001.JPG'), sizeBytes: jpeg.length, card: jpeg, computer: jpeg }
    return {
        camera,
        body,
        expected,
        presses: () => body.presses,
        refuse: () => (body.refuses = true),
        lose: () => (body.writes = []),
    }
}

/** Standard PTP: InitiateCapture, confirmed by an ObjectAdded event on the interrupt pipe. */
function standardBody() {
    const camera = new Camera({ transport: transport() })
    const driver = protocolSession(camera).driver
    driver.sessionId = 1
    const body = { refuses: false, writes: true, presses: 0 }
    vi.spyOn(driver, 'getObject').mockResolvedValue(jpeg)
    const send: Send = async operation => {
        if (operation.name === 'GetDeviceInfo') return { code: 0x2001, data: deviceInfo(camera) }
        if (operation.name === 'InitiateCapture') {
            body.presses++
            if (body.refuses) return { code: 0x2019 }
            if (body.writes) setTimeout(() => emit(driver, { code: 0x4002, parameters: [7] }), 0)
        }
        if (operation.name === 'GetObjectInfo') return { code: 0x2001, data: objectInfo(camera, 'P0000001.JPG') }
        if (operation.name === 'GetObject') return { code: 0x2001, data: jpeg }
        return { code: 0x2001 }
    }
    vi.spyOn(driver, 'send').mockImplementation(send as never)
    const expected: Expected = { reference: objectReference(7, 'P0000001.JPG'), sizeBytes: jpeg.length, card: jpeg, computer: jpeg }
    return {
        camera,
        body,
        expected,
        presses: () => body.presses,
        refuse: () => (body.refuses = true),
        lose: () => (body.writes = false),
    }
}

const vendors = [
    ['Sony', sonyBody, 'DSC00001.JPG'],
    ['Canon', canonBody, 'IMG_0002.JPG'],
    ['Nikon', nikonBody, 'DSC_0001.JPG'],
    ['standard PTP', standardBody, 'P0000001.JPG'],
] as const

describe.each(vendors)('takePhoto on a simulated %s body', (_vendor, simulate, name) => {
    it('resolves to the new card file, named with the id listMedia gives it, once', async () => {
        const { camera, presses, expected } = simulate()
        const photo = await camera.takePhoto()
        expect(photo).toEqual({ destination: 'card', mediaId: encodeMediaId(expected.reference), name, sizeBytes: expected.sizeBytes })
        expect(decodeMediaId('downloadMedia', photo.mediaId!)).toEqual(expected.reference)
        expect(presses()).toBe(1)
    })

    it('returns a media id that downloadMedia reads the card file with', async () => {
        const { camera, presses, expected } = simulate()
        const photo = await camera.takePhoto()
        await expect(camera.downloadMedia(photo.mediaId!)).resolves.toEqual(expected.card)
        expect(presses()).toBe(1)
    })

    it('returns the bytes for the computer and keeps the card file', async () => {
        const { camera, presses, expected } = simulate()
        const photo = await camera.takePhoto({ destination: 'computer' })
        expect(photo).toEqual({
            destination: 'computer',
            mediaId: encodeMediaId(expected.reference),
            name,
            sizeBytes: expected.sizeBytes,
            data: expected.computer,
        })
        expect(presses()).toBe(1)
    })

    it('reports a release the camera refuses as refused', async () => {
        const { camera, refuse } = simulate()
        refuse()
        const refused = await camera.takePhoto().catch(error => error)
        expect(refused).toBeInstanceOf(CameraRefusedError)
        expect(refused).toMatchObject({ operation: 'takePhoto' })
    }, 15000)

    it('reports an unconfirmed release as unknown and never presses again', async () => {
        vi.useFakeTimers()
        const { camera, presses, lose } = simulate()
        lose()
        const outcome = camera.takePhoto().catch(error => error)
        await vi.advanceTimersByTimeAsync(20000)
        const unknown = await outcome
        expect(unknown).toBeInstanceOf(CameraOutcomeUnknownError)
        expect(unknown).toMatchObject({ operation: 'takePhoto' })
        expect(presses()).toBe(1)
    })

    it('is refused while the camera reports a recording, so Stop never waits behind it', async () => {
        const { camera, presses } = simulate()
        vi.spyOn(camera, 'getRecordingState').mockResolvedValue('recording')
        const refused = await camera.takePhoto().catch(error => error)
        expect(refused).toBeInstanceOf(CameraRefusedError)
        expect(refused.message).toContain('recording')
        expect(presses()).toBe(0)
    })

    it('is refused when the recorder cannot be read, and taken when the camera has none', async () => {
        const { camera, presses } = simulate()
        const read = vi.spyOn(camera, 'getRecordingState').mockRejectedValue(new Error('Transaction timed out'))
        const refused = await camera.takePhoto().catch(error => error)
        expect(refused).toBeInstanceOf(CameraRefusedError)
        expect(refused.message).toContain('recording state could not be read')
        expect(presses()).toBe(0)
        read.mockRejectedValue(new CameraUnsupportedError('getRecordingState', 'getRecordingState is not supported by this camera'))
        await expect(camera.takePhoto()).resolves.toMatchObject({ destination: 'card' })
        expect(presses()).toBe(1)
    })
})

describe('takePhoto outcomes around the release', () => {
    it('refuses a Canon AF release that cannot lock focus and never releases again without focus', async () => {
        const { camera, body, refuse } = canonBody()
        refuse()
        const refused = await camera.takePhoto().catch(error => error)
        expect(refused).toBeInstanceOf(CameraRefusedError)
        expect(refused.message).toContain('could not lock focus')
        expect(body.focusPresses).toEqual(['AF'])
    })

    it('reports a failure before the shutter as refused, never as a plain error', async () => {
        const { camera, presses, resumeShooting } = sonyBody()
        resumeShooting.mockRejectedValueOnce(new Error('USB transfer stalled'))
        const refused = await camera.takePhoto().catch(error => error)
        expect(refused).toBeInstanceOf(CameraRefusedError)
        expect(refused.message).toContain('USB transfer stalled')
        expect(presses()).toBe(0)
    })

    it('reports a mode restoration that fails after a confirmed photo as unknown, never refused', async () => {
        const { camera, body, presses } = sonyBody()
        body.movieMode = true
        body.restoresMovieMode = false
        const unknown = await camera.takePhoto().catch(error => error)
        expect(unknown).toBeInstanceOf(CameraOutcomeUnknownError)
        expect(unknown.message).toContain('The photo was taken')
        expect(presses()).toBe(1)
    })

    it.each([
        ['Sony', 'confirmed', sonyBody, ['Manual', 'Movie Manual']],
        ['Sony', 'refused', sonyBody, ['Manual', 'Movie Manual']],
        ['Canon', 'confirmed', canonBody, ['photo', 'video']],
        ['Canon', 'refused', canonBody, ['photo', 'video']],
    ] as const)('%s leaves movie mode for the release and restores it after a %s photo', async (vendor, outcome, simulate, changes) => {
        const { camera, body, refuse } = simulate()
        if ('exposureProgram' in body) body.movieMode = true
        else body.movie = true
        if (outcome === 'refused') refuse()
        const result = await camera.takePhoto().catch(error => error)
        if (outcome === 'refused') expect(result).toBeInstanceOf(CameraRefusedError)
        else expect(result).toMatchObject({ destination: 'card', name: vendor === 'Sony' ? 'DSC00001.JPG' : 'IMG_0002.JPG' })
        expect(body.modeChanges).toEqual(changes)
    }, 15000)

    // darkgrade02's FX2, 2026-11-30: a card-only photo from a movie program (DSC00349.JPG) failed its restore with
    // "ExposureProgramMode is currently disabled (availability flag 2)" while the body was still writing the card.
    it('waits for a Sony exposure program the body disables after a card-only photo before restoring the movie program', async () => {
        const { camera, body, presses } = sonyBody()
        body.movieMode = true
        body.programBusyReads = 3
        await expect(camera.takePhoto({ destination: 'card', download: false })).resolves.toMatchObject({ destination: 'card' })
        expect(presses()).toBe(1)
        expect(body.modeChanges).toEqual(['Manual', 'Movie Manual'])
        expect(body.exposureProgram).toBe('Movie Manual')
    })

    it.each([
        ['has no transfer mode to leave, so it is never switched or read', false, []],
        ['leaves transfer mode before the release when the body lists it', true, ['DISABLE']],
    ])('a Sony body whose inventory %s', async (_case, listed, switches) => {
        const { camera, resumeShooting } = sonyBody()
        resumeShooting.mockRestore()
        const driver = protocolSession(camera).driver as SonyCamera
        const propertyCache: Map<number, unknown> = Reflect.get(driver, 'propertyCache')
        propertyCache.set(driver.registry.properties.StillImageSaveDestination.code, { vendorExtensions: { enabled: true } })
        if (listed) propertyCache.set(driver.registry.properties.ContentTransferEnable.code, { vendorExtensions: { enabled: true } })
        await expect(camera.takePhoto()).resolves.toMatchObject({ destination: 'card' })
        const sent = vi.mocked(driver.send).mock.calls.filter(([operation]) => operation.name === 'SDIO_SetContentsTransferMode')
        expect(sent.map(([, parameters]) => Reflect.get(parameters, 'TransferMode'))).toEqual(switches)
        const reads = vi.mocked(driver.get).mock.calls.filter(([property]) => property.name === 'ContentTransferEnable')
        expect(reads).toHaveLength(switches.length)
    })

    it('returns a Sony photo without a media id when the body offers no card index', async () => {
        const { camera, body, presses } = sonyBody()
        body.cardIndex = 'unsupported'
        const photo = await camera.takePhoto()
        expect(photo).toEqual({ destination: 'card', name: 'DSC00001.JPG', sizeBytes: jpeg.length })
        expect(presses()).toBe(1)
    })

    it('reads the Sony card index once, after the camera announces the photo, and never lists handles', async () => {
        const { camera } = sonyBody()
        const send = vi.mocked(protocolSession(camera).driver.send)
        const photo = await camera.takePhoto()
        expect(photo.mediaId).toBeDefined()
        const names = send.mock.calls.map(([operation]) => operation.name)
        expect(names.filter(name => name === 'SDIO_GetContentInfoList')).toHaveLength(1)
        expect(names).not.toContain('GetObjectHandles')
    })

    it('finds a Sony photo its camera clock dates before the last one, after the clock was set back', async () => {
        // FX2 (darkgrade02, 2026-11-25): contents 620-623 at 18:07, then the clock set back and 624 at 17:21.
        const { camera, body } = sonyBody()
        body.clockUtcMs = Date.UTC(2026, 10, 25, 18, 7)
        const first = await camera.takePhoto()
        body.clockUtcMs = Date.UTC(2026, 10, 25, 17, 21)
        body.listQueries.length = 0
        const second = await camera.takePhoto()
        expect(second.mediaId).not.toBe(first.mediaId)
        expect((await camera.listMedia())[0]?.id).toBe(second.mediaId)
        // From the last photo's time, then the whole index once, since nothing newer was listed.
        expect(body.listQueries.slice(0, 2)).toEqual([Date.UTC(2026, 10, 25, 18, 7) - 2_000, 0])
        // Later lookups start from the newest-numbered content's time: one read again.
        body.clockUtcMs = Date.UTC(2026, 10, 25, 17, 22)
        body.listQueries.length = 0
        const third = await camera.takePhoto()
        expect((await camera.listMedia())[0]?.id).toBe(third.mediaId)
        expect(body.listQueries[0]).toBe(Date.UTC(2026, 10, 25, 17, 21) - 2_000)
        expect(body.listQueries).toHaveLength(2) // the lookup, then listMedia
    })

    it('finds a RAW-only Sony photo by its stem: the host copy is a JPEG preview of the card ARW', async () => {
        // An a6700 in RAW sent DSC00451.JPG to the computer and saved DSC00451.ARW (darkgrade01, 2026-12-02).
        const { camera, body } = sonyBody()
        body.rawOnly = true
        const photo = await camera.takePhoto({ destination: 'computer' })
        expect(photo.name).toBe('DSC00001.ARW')
        expect(photo.mediaId).toBe((await camera.listMedia())[0]?.id)
        expect(photo.sizeBytes).toBe((await camera.listMedia())[0]?.sizeBytes)
    })

    it('reports a Sony photo its card index never lists as unknown, pressing once', async () => {
        vi.useFakeTimers()
        const { camera, body, presses } = sonyBody()
        body.cardIndex = 'never'
        const outcome = camera.takePhoto().catch(error => error)
        await vi.advanceTimersByTimeAsync(15000)
        const unknown = await outcome
        expect(unknown).toBeInstanceOf(CameraOutcomeUnknownError)
        expect(unknown.message).toContain('did not list the new file in its card index')
        expect(presses()).toBe(1)
    })

    it('takes the JPEG of a Nikon RAW+JPEG pair announced in separate polls', async () => {
        const { camera, body } = nikonBody()
        body.writes = [[0x00010102], [], [0x00010101]]
        const photo = await camera.takePhoto()
        expect(photo.name).toBe('DSC_0001.JPG')
        expect(decodeMediaId('downloadMedia', photo.mediaId!)).toMatchObject({ objectHandle: 0x00010101 })
    })

    it('focuses through InitiateCaptureRecInMedia where the Nikon has it, and refuses when it cannot focus', async () => {
        const { camera, body } = nikonBody({ recInMedia: true })
        expect((await camera.takePhoto()).name).toBe('DSC_0001.JPG')
        expect(body.afModes).toEqual([0xfffffffe])
        body.outOfFocus = true
        const refused = await camera.takePhoto().catch(error => error)
        expect(refused).toBeInstanceOf(CameraRefusedError)
        expect(refused.message).toContain('could not focus')
        expect(body.presses).toBe(2)
    })

    it('sends a Nikon release again while the body answers DeviceBusy, and reports the refusal when it stays busy', async () => {
        // A Z6 III answered the release with DeviceBusy after DeviceReady said OK (telemetry, 2026-12-10).
        const { camera, body } = nikonBody({ recInMedia: true })
        body.busyReleases = 2
        expect((await camera.takePhoto()).name).toBe('DSC_0001.JPG')
        expect([body.releases, body.presses]).toEqual([3, 1])
        body.busyReleases = 10
        const refused = await camera.takePhoto().catch(error => error)
        expect(refused).toBeInstanceOf(CameraRefusedError)
        expect(refused.message).toContain('0x2019')
        // One release and three resends, then the camera's answer; the body took none of them.
        expect([body.releases, body.presses]).toEqual([3 + 4, 1])
    })

    it('waits through every release-busy answer to DeviceReady, and still fails on one that is not', async () => {
        // Command reference 6.2.2.11: Bulb (0xA200), Silent (0xA201) and MovieFrame (0xA202) release busy all mean
        // the release is still being made.
        const { camera, body } = nikonBody({ recInMedia: true })
        body.readyAnswers = [0xa200, 0xa201, 0xa202, 0x2019]
        expect((await camera.takePhoto()).name).toBe('DSC_0001.JPG')
        expect(body.readyAnswers).toEqual([])
        body.readyAnswers = [0xa204]
        expect(String(await camera.takePhoto().catch(error => error))).toContain('DeviceReady')
    })

    it('takes the Nikon RAW once no JPEG follows it within the pair grace', async () => {
        const { camera, body } = nikonBody()
        body.writes = [[0x00010102]]
        const photo = await camera.takePhoto()
        expect(photo.name).toBe('DSC_0001.NEF')
        expect(body.presses).toBe(1)
    })
})

describe('takePhoto requests a camera cannot do', () => {
    it('reports a release without autofocus on standard PTP as unsupported, sending nothing', async () => {
        const { camera, presses } = standardBody()
        const outcome = await camera.takePhoto({ autofocus: false }).catch(error => error)
        expect(outcome).toBeInstanceOf(CameraUnsupportedError)
        expect(presses()).toBe(0)
    })

    it('refuses a destination that is not the card or the computer before anything is sent', async () => {
        const { camera, presses } = nikonBody()
        const destination: string = 'memory'
        const outcome = await camera.takePhoto({ destination: destination as 'card' }).catch(error => error)
        expect(outcome).toBeInstanceOf(CameraRefusedError)
        expect(presses()).toBe(0)
    })
})

describe('takePhoto options', () => {
    it.each(vendors)('returns the ObjectInfo the %s camera sent for the photo with includeInfo', async (vendor, simulate, name) => {
        const { camera, presses, expected } = simulate()
        const photo = await camera.takePhoto({ includeInfo: true })
        expect(photo).toMatchObject({ destination: 'card', name, sizeBytes: expected.sizeBytes })
        // Sony's describes the copy it sends the computer, which is smaller than its card file.
        expect(photo.info).toMatchObject({ filename: name, objectCompressedSize: jpeg.length, storageID: CARD_STORAGE })
        expect(photo.sizeBytes).toBe(vendor === 'Sony' ? expected.card.length : jpeg.length)
        expect(presses()).toBe(1)
    })

    it.each(vendors)('takes a %s photo with download: false and reads none of its bytes', async (_vendor, simulate, name) => {
        const { camera, presses, expected } = simulate()
        const send = vi.mocked(protocolSession(camera).driver.send)
        const photo = await camera.takePhoto({ download: false })
        expect(photo).toEqual({ destination: 'card', mediaId: encodeMediaId(expected.reference), name, sizeBytes: expected.sizeBytes })
        expect(send.mock.calls.map(([operation]) => operation.name)).not.toContain('GetObject')
        expect(presses()).toBe(1)
    })

    it('keeps a Sony photo on the card only with download: false, named from the card index alone', async () => {
        const { camera, body } = sonyBody()
        const send = vi.mocked(protocolSession(camera).driver.send)
        body.destination = 'BOTH_DEVICES'
        await camera.takePhoto({ download: false })
        // The card only for the release, then the body's own destination back; no host copy was described.
        expect(body.destinations).toEqual(['CAMERA_DEVICE', 'BOTH_DEVICES'])
        expect(send.mock.calls.filter(([operation]) => operation.name === 'GetObjectInfo')).toHaveLength(0)
    })

    it('refuses download: false where a Sony body names a photo only by its download, and with includeInfo, sending nothing', async () => {
        const indexed = sonyBody()
        const withInfo = await indexed.camera.takePhoto({ download: false, includeInfo: true }).catch(error => error)
        expect(withInfo).toBeInstanceOf(CameraUnsupportedError)
        expect(withInfo.message).toContain('ObjectInfo only with the copy')
        const { camera, body, presses } = sonyBody()
        body.cardIndex = 'unsupported'
        const outcome = await camera.takePhoto({ download: false }).catch(error => error)
        expect(outcome).toBeInstanceOf(CameraUnsupportedError)
        expect(outcome.message).toContain('nothing was sent')
        expect(presses() + indexed.presses()).toBe(0)
        expect([...body.destinations, ...indexed.body.destinations]).toEqual([])
    })

    it('refuses download: false for a photo the computer is to receive, before anything is sent', async () => {
        const { camera, presses } = canonBody()
        for (const destination of ['computer', 'computerOnly'] as const) {
            const outcome = await camera.takePhoto({ destination, download: false }).catch(error => error)
            expect(outcome).toBeInstanceOf(CameraRefusedError)
            expect(outcome.message).toContain("download: false needs destination 'card'")
        }
        expect(presses()).toBe(0)
    })

    it('sends a Sony photo to the computer only, never reading the card index', async () => {
        const { camera, body, presses } = sonyBody()
        const send = vi.mocked(protocolSession(camera).driver.send)
        const photo = await camera.takePhoto({ destination: 'computerOnly', includeInfo: true })
        expect(photo).toEqual({
            destination: 'computerOnly',
            name: 'DSC00001.JPG',
            sizeBytes: jpeg.length,
            data: jpeg,
            info: expect.objectContaining({ filename: 'DSC00001.JPG' }),
        })
        expect(body.destinations).toEqual(['HOST_DEVICE', 'CAMERA_DEVICE'])
        expect(send.mock.calls.map(([operation]) => operation.name)).not.toContain('SDIO_GetContentInfoList')
        expect(presses()).toBe(1)
    })

    it('sends a Nikon photo to SDRAM only through InitiateCaptureRecInMedia', async () => {
        const { camera, body } = nikonBody({ recInMedia: true })
        body.bufferReports.push(['imagesInBuffer'], [])
        const photo = await camera.takePhoto({ destination: 'computerOnly', autofocus: false })
        expect(body.bufferReports).toEqual([])
        expect(photo).toEqual({ destination: 'computerOnly', name: 'DSC_0002.JPG', sizeBytes: jpeg.length, data: jpeg })
        expect(body.targets).toEqual([1])
        expect(body.afModes).toEqual([0xffffffff])
    })

    it.each([
        ['Nikon without InitiateCaptureRecInMedia', () => nikonBody(), 'InitiateCaptureRecInMedia'],
        ['Canon', canonBody, 'saves every photo to its card'],
        ['standard PTP', standardBody, 'saves every photo to its card'],
    ] as const)('refuses computerOnly on %s as unsupported, sending nothing', async (_body, simulate, reason) => {
        const { camera, presses } = simulate()
        const outcome = await camera.takePhoto({ destination: 'computerOnly' }).catch(error => error)
        expect(outcome).toBeInstanceOf(CameraUnsupportedError)
        expect(outcome.message).toContain(reason)
        expect(presses()).toBe(0)
    })

    it('sets a Nikon RAW compression for one photo, read back, and puts it back after the release', async () => {
        const { camera, body } = nikonBody({ rawCompressions: [0, 3, 4] })
        await expect(camera.takePhoto({ rawCompression: 'Lossless' })).resolves.toMatchObject({ name: 'DSC_0001.JPG' })
        expect(body.releasedWith).toEqual([0])
        expect(body.compressions).toEqual([0, 3])
        // Already at the asked compression: nothing is written.
        await camera.takePhoto({ rawCompression: 'High efficiency★' })
        expect(body.compressions).toEqual([0, 3])
    })

    it('refuses a RAW compression the Nikon does not offer, and RAW compression where Slate sets none, sending nothing', async () => {
        const nikon = nikonBody({ rawCompressions: [3, 4] })
        const refused = await nikon.camera.takePhoto({ rawCompression: 'Lossless' }).catch(error => error)
        expect(refused).toBeInstanceOf(CameraRefusedError)
        expect(refused.message).toContain('does not offer Lossless')
        expect(nikon.presses()).toBe(0)
        expect(nikon.body.compressions).toEqual([])
        for (const simulate of [sonyBody, canonBody, standardBody]) {
            const { camera, presses } = simulate()
            const unsupported = await camera.takePhoto({ rawCompression: 'Lossless' }).catch(error => error)
            expect(unsupported).toBeInstanceOf(CameraUnsupportedError)
            expect(unsupported.message).toContain('no RAW compression')
            expect(presses()).toBe(0)
        }
    })

    it('reports each option in getCapabilities, judged from what the body advertises', async () => {
        const options = async (camera: Camera, capabilities: object) => {
            vi.spyOn(protocolSession(camera).driver, 'getCapabilities').mockResolvedValue({ controls: {}, ...capabilities } as never)
            return (await camera.getCapabilities()).operations?.takePhoto?.options
        }
        const nikon = nikonBody()
        expect(await options(nikon.camera, { advertisedOperations: [0x1008], controls: { rawCompression: {} } })).toEqual({
            withoutAutofocus: { supported: true },
            computerOnly: { supported: false, reason: expect.stringContaining('InitiateCaptureRecInMedia') },
            withoutDownload: { supported: true },
            rawCompression: { supported: true },
            includeInfo: { supported: true },
        })
        const sony = sonyBody()
        sony.body.cardIndex = 'unsupported'
        await sony.camera.takePhoto()
        // The stand-in's partial property entries are not an inventory to judge zoom or focus from.
        Reflect.get(protocolSession(sony.camera).driver, 'propertyCache').clear()
        expect(await options(sony.camera, {})).toMatchObject({
            computerOnly: { supported: true },
            withoutDownload: { supported: false, reason: expect.stringContaining('only in the copy it sends') },
            rawCompression: { supported: false },
        })
        expect(await options(standardBody().camera, {})).toMatchObject({
            withoutAutofocus: { supported: false },
            computerOnly: { supported: false },
            withoutDownload: { supported: true },
        })
    })
})
