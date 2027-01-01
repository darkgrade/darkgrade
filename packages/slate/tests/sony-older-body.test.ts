/**
 * An older Sony body at the wire: an ILCE-7M3 (firmware 4.01) in PC Remote, which opens the standard session.
 * Its operations, events, controls and property records are the ones it sent over USB on 2026-12-31. It has no
 * card index and no content-transfer mode, and its focus mode is display only. Slate asks for the 3.00 control
 * list; this body answers with its 2.00 list, without the AF-area position (read again on 2027-01-01).
 */
import { CameraClipNotFoundError, CameraRefusedError, CameraUnsupportedError } from '@camera/errors'
import { Camera } from '@camera/index'
import { protocolSession } from '@camera/protocol-session'
import { DeviceInfoCodec } from '@ptp/datasets/device-info-dataset'
import { concatenate, encodedDeviceInfo, sonyPropertyBytes, type SonyPropertyRecord } from '@tests/fixtures/camera-fixtures'
import { answeringTransport, ptpContainer, type SentContainer } from '@tests/fixtures/ptp-wire'
import { encodeMediaId } from '@vendors/generic/media-id'
import type { SonyCamera } from '@vendors/sony/sony-camera'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

const listedOperations = [
    0x1002, 0x1003, 0x1001, 0x1004, 0x1005, 0x1006, 0x1007, 0x1008, 0x1009, 0x100a, 0x101b, 0x9201, 0x9202, 0x9205, 0x9207, 0x9209,
]
const controls = [
    0xd2c1, 0xd2c2, 0xd2c3, 0xd2c9, 0xd2c8, 0xd2c5, 0xd2c7, 0xd2cb, 0xd2cc, 0xd2cd, 0xd2ce, 0xd2cf, 0xd2d0, 0xd2d2, 0xd2d3, 0xd2d4, 0xd2d1,
]
/** SDIO_GetPartialLargeObject, SDIO_SetContentsTransferMode, SDIO_GetContentInfoList and SDIO_GetContentCompressedData. */
const cardFileOperations = [0x9211, 0x9212, 0x923c, 0x923e]

const FOCUS_MODE = 0x500a
const EXPOSURE_PROGRAM = 0x500e
const FOCUS_INDICATION = 0xd213
const RECORDING_STATE = 0xd21d
const SAVE_DESTINATION = 0xd222
const FOCUS_AREA = 0xd22c
const HALF_PRESS = 0xd2c1
const FULL_PRESS = 0xd2c2
const MOVIE_BUTTON = 0xd2c8
const AF_AREA_POSITION = 0xd2dc

const UNLOCK = 1
const AF_S_FOCUSED = 2
/**
 * How the focus status follows the half-press, in milliseconds, as the body timed it on 2027-01-01: focus showed
 * up to 1487 after the press, and no sooner than 1204 over a status from before. That status stayed up to 807 after
 * a new press and 581 after a release.
 */
const FASTEST_FOCUS_OVER_EARLIER = 1_200
const SLOWEST_FOCUS = 1_490
const CLEARS_AFTER_PRESS = 810
const CLEARS_AFTER_RELEASE = 580

const records: SonyPropertyRecord[] = [
    { code: FOCUS_MODE, datatype: 4, current: 0x8005, choices: [0x1, 0x2, 0x8004, 0x8005, 0x8006, 0x8009], writable: false, enabled: 2 },
    { code: EXPOSURE_PROGRAM, datatype: 4, current: 2, choices: [1, 2, 3, 4, 0x8050, 0x8051, 0x8052, 0x8053], writable: false, enabled: 2 },
    { code: FOCUS_INDICATION, datatype: 2, current: 1, choices: [1, 2, 3, 5, 6, 7], writable: false, enabled: 2 },
    { code: RECORDING_STATE, datatype: 2, current: 0, range: [0, 2, 1], writable: false, enabled: 2 },
    { code: 0xd221, datatype: 2, current: 1, choices: [0, 1, 2] },
    { code: SAVE_DESTINATION, datatype: 4, current: 0x1, choices: [0x1, 0x11], writable: false },
    { code: FOCUS_AREA, datatype: 4, current: 3, choices: [1, 2, 3, 0x101, 0x102, 0x103, 0x104] },
]

/**
 * `current` replaces the value of a property; `without` leaves a property out. An operation the body does not list stalls the pipe.
 * `focuses` says whether a half-press finds focus, `focusAfter` milliseconds after it; a body that `keepsStatus` never clears its focus status.
 * The body refuses read number `refusesRead` of its properties.
 */
function olderSony({
    current = {}, without = [], listed = listedOperations, events = [0xc201, 0xc202, 0xc203], controlCodes = controls,
    focuses = true, focusAfter = SLOWEST_FOCUS, keepsStatus = false, refusesRead,
}: {
    focuses?: boolean
    focusAfter?: number
    refusesRead?: number
    keepsStatus?: boolean
    current?: Record<number, number>
    without?: number[]
    listed?: number[]
    events?: number[]
    controlCodes?: number[]
} = {}) {
    const values = new Map(
        records.filter(({ code }) => !without.includes(code)).map(record => [record.code, { ...record, current: current[record.code] ?? record.current }])
    )
    const show = (code: number, value: number) => Object.assign(values.get(code)!, { current: value })
    /** Property writes and control commands, in order, as `code=value`. */
    const writes: string[] = []
    const unlisted: number[] = []
    /** How many times the host read the properties, in all and before the first half-press. */
    const reads = { count: 0, beforePress: 0 }
    let command: SentContainer
    let identityCut = false
    let focusTimers: ReturnType<typeof setTimeout>[] = []
    const showFocusLater = (...changes: [status: number, delay: number][]) => {
        focusTimers.forEach(clearTimeout)
        focusTimers = changes.map(([status, delay]) => setTimeout(() => show(FOCUS_INDICATION, status), delay))
    }
    const halfPress = (down: boolean) => {
        if (keepsStatus) return show(FOCUS_INDICATION, AF_S_FOCUSED)
        if (down) reads.beforePress ||= reads.count
        if (!down) return showFocusLater([UNLOCK, CLEARS_AFTER_RELEASE])
        showFocusLater([UNLOCK, CLEARS_AFTER_PRESS], ...(focuses ? [[AF_S_FOCUSED, focusAfter] as [number, number]] : []))
    }
    /** From now on, the DeviceInfo that follows authentication does not decode. */
    const cutIdentity = () => (identityCut = true)
    const { transport } = answeringTransport(sent => {
        const { registry } = protocolSession(camera).driver
        const { uint16, uint32 } = registry.codecs
        const ok = ptpContainer(3, 0x2001, sent.transactionId)
        const data = (...parts: Uint8Array[]) => [ptpContainer(2, sent.code, sent.transactionId, concatenate(parts)), ok]
        if (sent.type === 2) {
            const code = command.parameters[0]
            const value = sent.payload.reduce((total, byte, index) => total + byte * 2 ** (8 * index), 0)
            writes.push(`${code.toString(16)}=${value.toString(16)}`)
            if (values.has(code)) show(code, value)
            if (code === HALF_PRESS) halfPress(value === 2)
            if (code === MOVIE_BUTTON) show(RECORDING_STATE, value === 2 ? 1 : 0)
            return [ok]
        }
        const authenticated = command?.code === 0x9201
        command = sent
        if (!listed.includes(sent.code)) {
            unlisted.push(sent.code)
            throw new Error('Bulk IN failed: stall')
        }
        if (sent.code === 0x1001 && authenticated && identityCut) return data(new Uint8Array(1))
        if (sent.code === 0x1001)
            return data(new DeviceInfoCodec(registry).encode(encodedDeviceInfo(registry, {
                operationsSupportedRaw: listed, eventsSupportedRaw: events,
                manufacturer: 'Sony Corporation', model: 'ILCE-7M3', deviceVersion: '4.01',
            })))
        if (sent.code === 0x9202) {
            const codes = (list: number[]) => [uint32.encode(list.length), ...list.map(code => uint16.encode(code))]
            return data(uint16.encode(200), ...codes([...values.keys()]), ...codes(controlCodes))
        }
        if (sent.code === 0x9205 || sent.code === 0x9207) return []
        if (sent.code === 0x9209 && ++reads.count === refusesRead) return [ptpContainer(3, 0x2002, sent.transactionId)]
        if (sent.code === 0x9209) return data(sonyPropertyBytes(registry, [...values.values()]))
        return [ok]
    })
    const camera: Camera = new Camera({ vendorId: 0x054c, transport, firstContact: false })
    const pressed = (code: number) => writes.filter(write => write.startsWith(`${code.toString(16)}=`))
    return { camera, writes, reads, unlisted, pressed, cutIdentity }
}

async function connected(options?: Parameters<typeof olderSony>[0]) {
    const body = olderSony(options)
    await body.camera.connect({ observeOnly: true })
    return { ...body, operations: async () => (await body.camera.getCapabilities()).operations! }
}

/** Advances fake time until the operation settles; returns its result or its error, and how long it took. */
async function settled(operation: Promise<unknown>) {
    const startedAt = Date.now()
    let outcome: { value: unknown } | undefined
    operation.then(value => (outcome = { value }), error => (outcome = { value: error }))
    while (!outcome && Date.now() - startedAt < 60_000) await vi.advanceTimersByTimeAsync(50)
    return { result: outcome?.value, milliseconds: Date.now() - startedAt }
}

describe('an older Sony body, which opens the standard session', () => {
    it('reports the focus it found although its focus mode is never writable', async () => {
        const { camera, pressed } = await connected()
        expect(await settled(camera.autofocus())).toMatchObject({ result: 'acquired' })
        expect(pressed(HALF_PRESS)).toEqual(['d2c1=2', 'd2c1=1'])
    })

    it('does not take the focus status of an earlier half-press for its own', async () => {
        const earlier = { [FOCUS_INDICATION]: AF_S_FOCUSED }
        const unfocused = await connected({ current: earlier, focuses: false })
        expect((await settled(unfocused.camera.autofocus())).result).toBe('unknown')
        const { result, milliseconds } = await settled((await connected({ current: earlier })).camera.autofocus())
        expect(result).toBe('acquired')
        expect(milliseconds).toBeGreaterThanOrEqual(SLOWEST_FOCUS)
        const fast = await settled((await connected({ current: earlier, focusAfter: FASTEST_FOCUS_OVER_EARLIER })).camera.autofocus())
        expect(fast.result).toBe('acquired')
        expect(fast.milliseconds).toBeLessThan(1_400)
    })

    it('takes no photo on the focus status of an earlier half-press', async () => {
        const { camera, pressed } = await connected({ current: { [FOCUS_INDICATION]: AF_S_FOCUSED }, focuses: false })
        expect((await settled(camera.takePhoto({ destination: 'computerOnly' }))).result).toBeInstanceOf(CameraRefusedError)
        // The driver releases both buttons after each attempt. It never pressed this one.
        expect(pressed(FULL_PRESS)).toEqual(['d2c2=1'])
    })

    it('touches no button for a photo when the body refuses the read before the half-press', async () => {
        const { camera: taken, reads } = await connected()
        await settled(taken.takePhoto({ destination: 'computerOnly' }))
        const { camera, pressed } = await connected({ refusesRead: reads.beforePress })
        expect((await settled(camera.takePhoto({ destination: 'computerOnly' }))).result).toBeInstanceOf(CameraRefusedError)
        expect([...pressed(HALF_PRESS), ...pressed(FULL_PRESS)]).toEqual([])
    })

    it('waits for focus in an exposure program without a name, and after it places a focus point', async () => {
        const { camera } = await connected({ current: { [EXPOSURE_PROGRAM]: 0x7fff }, controlCodes: [...controls, AF_AREA_POSITION] })
        expect((await settled(camera.autofocus())).result).toBe('acquired')
        await vi.advanceTimersByTimeAsync(CLEARS_AFTER_RELEASE)
        expect((await settled(camera.setFocusPoint(0.5, 0.5))).milliseconds).toBeGreaterThanOrEqual(SLOWEST_FOCUS)
    })

    it('holds the half-press for the duration the caller gives', async () => {
        const { camera, pressed } = await connected()
        const driver = protocolSession(camera).driver as SonyCamera
        expect(String((await settled(driver.performAutofocus(50))).result)).toContain('between 100 and 5000 milliseconds')
        expect(pressed(HALF_PRESS)).toEqual([])
        const { result, milliseconds } = await settled(driver.performAutofocus(400))
        expect(result).toBe('unknown')
        expect(milliseconds).toBeLessThan(600)
    })

    it('accepts a focus status that the body never clears between half-presses', async () => {
        const { camera } = await connected({ keepsStatus: true, current: { [FOCUS_INDICATION]: AF_S_FOCUSED } })
        const { result, milliseconds } = await settled(camera.autofocus())
        expect(result).toBe('acquired')
        expect(milliseconds).toBeLessThan(2_000)
    })

    it.each([
        ['in a movie program', { [EXPOSURE_PROGRAM]: 0x8053 }],
        ['in manual focus', { [FOCUS_MODE]: 1 }],
    ])('holds the half-press for less than a second %s, where the body reports no focus', async (_case, current) => {
        const { camera } = await connected({ current, focuses: false })
        const { result, milliseconds } = await settled(camera.autofocus())
        expect(result).toBe('unknown')
        expect(milliseconds).toBeLessThan(1_000)
    })

    it('records with the dial at Movie, and after Stop says at once that it cannot name the clip', async () => {
        const { camera, operations, pressed, unlisted } = await connected({ current: { [EXPOSURE_PROGRAM]: 0x8053 } })
        expect((await operations()).startRecording).toEqual({ supported: true })
        expect((await settled(camera.startRecording())).result).toBeUndefined()
        expect(await camera.getRecordingState()).toBe('recording')
        const stopped = await settled(camera.stopRecording())
        expect(stopped.result).toBeInstanceOf(CameraClipNotFoundError)
        expect(String(stopped.result)).toMatch(/Recording stopped.*remains on the card/)
        expect(stopped.milliseconds).toBeLessThan(5_000)
        expect(await camera.getRecordingState()).toBe('idle')
        expect(pressed(MOVIE_BUTTON)).toEqual(['d2c8=2', 'd2c8=1'])
        expect(unlisted).toEqual([])
    })

    it('refuses a focus point before it changes the focus area, as the body lists no AF-area position control', async () => {
        const { camera, operations, writes } = await connected()
        const unsupported = { supported: false, reason: expect.stringContaining('0xd2dc') }
        expect(await operations()).toMatchObject({ setFocusPoint: unsupported, resetFocusPoint: unsupported })
        for (const attempt of [() => camera.setFocusPoint(0.5, 0.5), () => camera.resetFocusPoint()])
            expect((await settled(attempt())).result).toBeInstanceOf(CameraUnsupportedError)
        expect(writes).toEqual([])
    })

    it.each([
        ['lists the position control', [...controls, AF_AREA_POSITION]],
        ['sends an empty list of controls', []],
    ])('places a focus point on a body that %s and has no subject detection', async (_case, controlCodes) => {
        const { camera, operations, writes } = await connected({ controlCodes })
        expect((await operations()).setFocusPoint).toEqual({ supported: true })
        expect((await settled(camera.setFocusPoint(0, 1, { autofocus: false }))).result).toBeUndefined()
        expect(writes).toEqual(['d22c=102', 'd2dc=1df'])
    })

    it('refuses a photo without autofocus while its focus mode is locked at an autofocus mode, and takes one with autofocus', async () => {
        const { camera, operations, writes, pressed } = await connected()
        expect((await operations()).takePhoto).toMatchObject({
            supported: true,
            options: { withoutAutofocus: { supported: false, reason: expect.stringContaining('focus mode') }, computerOnly: { supported: true } },
        })
        for (const destination of ['computerOnly', 'card'] as const)
            expect((await settled(camera.takePhoto({ autofocus: false, destination }))).result).toBeInstanceOf(CameraUnsupportedError)
        expect(writes).toEqual([])
        await settled(camera.takePhoto({ destination: 'computerOnly' }))
        expect(pressed(FULL_PRESS)).toEqual(['d2c2=2', 'd2c2=1'])
    })

    it('judges a photo without autofocus after it leaves the movie program, which can unlock the focus mode', async () => {
        const { camera, operations } = await connected({ current: { [EXPOSURE_PROGRAM]: 0x8053 } })
        expect((await operations()).takePhoto?.options?.withoutAutofocus).toEqual({ supported: true })
        expect(String((await settled(camera.takePhoto({ autofocus: false }))).result)).toContain('ExposureProgramMode is currently disabled')
    })

    it.each([['Manual', 1], ['Manual Reverse', 0x8007]])('releases without autofocus while its focus mode is locked at %s', async (_mode, focusMode) => {
        const { camera, operations, pressed } = await connected({ current: { [FOCUS_MODE]: focusMode } })
        expect((await operations()).takePhoto?.options?.withoutAutofocus).toEqual({ supported: true })
        await settled(camera.takePhoto({ autofocus: false, destination: 'computerOnly' }))
        expect(pressed(FULL_PRESS)).toEqual(['d2c2=2', 'd2c2=1'])
    })

    it('reports its card files as unsupported and never sends an operation it does not list', async () => {
        const { camera, operations, unlisted } = await connected()
        const unsupported = (name: string) => ({ supported: false, reason: expect.stringContaining(name) })
        expect(await operations()).toMatchObject({
            listMedia: unsupported('SDIO_GetContentInfoList'),
            getMediaPreview: unsupported('SDIO_GetContentCompressedData'),
            downloadMedia: unsupported('SDIO_SetContentsTransferMode'),
        })
        const id = encodeMediaId({ source: 'sony-content', slot: 1, contentId: 7, fileId: 1, name: 'DSC00001.JPG', sizeBytes: 9 })
        for (const attempt of [() => camera.listMedia(), () => camera.getMediaPreview(id), () => camera.downloadMedia(id)])
            expect((await settled(attempt())).result).toBeInstanceOf(CameraUnsupportedError)
        expect(unlisted).toEqual([])
        const current = await connected({ listed: [...listedOperations, ...cardFileOperations] })
        expect(await current.operations()).toMatchObject({
            listMedia: { supported: true }, getMediaPreview: { supported: true }, downloadMedia: { supported: true },
        })
    })

    it('needs every Sony operation that a card operation sends', async () => {
        for (const [missing, refused] of [
            [0x923c, ['listMedia', 'getMediaPreview', 'downloadMedia']],
            [0x923e, ['getMediaPreview']],
            [0x9212, ['downloadMedia']],
            [0x9211, ['downloadMedia']],
        ] as const) {
            const listed = [...listedOperations, ...cardFileOperations].filter(code => code !== missing)
            const operations = await (await connected({ listed })).operations()
            const names = ['listMedia', 'getMediaPreview', 'downloadMedia'] as const
            expect(names.filter(name => !operations[name]?.supported)).toEqual(refused)
        }
    })

    it('still refuses a media id that no Sony camera lists as a wrong id', async () => {
        const { camera } = await connected()
        const id = encodeMediaId({ source: 'object', storageId: 0x10001, objectHandle: 1, name: 'DSC00001.JPG' })
        for (const attempt of [() => camera.getMediaPreview(id), () => camera.downloadMedia(id)])
            expect((await settled(attempt())).result).toBeInstanceOf(CameraRefusedError)
    })

    it('still waits for the card index to name a clip on a body that announces it without content-transfer mode', async () => {
        const { camera } = await connected({ current: { [EXPOSURE_PROGRAM]: 0x8053 }, events: [0xc234] })
        await settled(camera.startRecording())
        expect(String((await settled(camera.stopRecording())).result)).toContain('in its card index within 30 seconds')
    })

    it('refuses content-transfer mode before it sends anything', async () => {
        const { camera, unlisted } = await connected()
        const driver = protocolSession(camera).driver as SonyCamera
        for (const read of [() => driver.prepareStorageRead(), () => driver.prepareMediaDownload(), () => driver.getObject(1, 9)]) {
            const { result } = await settled(read())
            expect(result).toBeInstanceOf(CameraUnsupportedError)
            expect(String(result)).toContain('SDIO_SetContentsTransferMode')
        }
        expect(unlisted).toEqual([])
    })

    it('forgets the listed operations at a reconnect that reads none, and then refuses nothing', async () => {
        const { camera, operations, unlisted, cutIdentity } = await connected()
        await camera.disconnect()
        cutIdentity()
        await camera.connect({ observeOnly: true })
        expect((await operations()).listMedia).toEqual({ supported: true })
        expect((await settled(camera.listMedia())).result).not.toBeInstanceOf(CameraUnsupportedError)
        expect(unlisted).toEqual([0x923c])
    })

    it.each([['a still', 2], ['a movie', 0x8053]])('refuses every photo on a body without a save destination in %s program, before the shutter', async (_kind, program) => {
        const { camera, operations, writes } = await connected({ without: [SAVE_DESTINATION], current: { [EXPOSURE_PROGRAM]: program } })
        expect((await operations()).takePhoto).toMatchObject({ supported: false, reason: expect.stringContaining('0xd222') })
        for (const destination of ['card', 'computer', 'computerOnly'] as const)
            expect((await settled(camera.takePhoto({ destination }))).result).toBeInstanceOf(CameraUnsupportedError)
        expect(writes).toEqual([])
    })
})
