/**
 * A Fujifilm over USB in tethered-shooting mode, through the public Camera API, against a scripted
 * body that answers with the descriptors an X-T4 (firmware 1.00) gave libgphoto2
 * (cameras/fuji-xt4.txt). Unlike an X100VI, such a body lists its own choices.
 */
import { Camera } from '@camera/index'
import { CameraRefusedError } from '@camera/errors'
import { DeviceInfoCodec } from '@ptp/datasets/device-info-dataset'
import { ObjectInfoCodec } from '@ptp/datasets/object-info-dataset'
import { VendorIDs } from '@ptp/definitions/vendor-ids'
import { createFujifilmRegistry } from '@vendors/registry'
import { encodedDeviceInfo } from '@tests/fixtures/camera-fixtures'
import { answeringTransport, ptpContainer } from '@tests/fixtures/ptp-wire'
import { describe, expect, it } from 'vitest'

const registry = createFujifilmRegistry(true)
const UINT16 = 4
const INT16 = 3
const INT32 = 5
const UINT32 = 6

/** code: [datatype, current, choices], as the X-T4 listed them. */
const xt4: Record<number, [number, number, number[]]> = {
    0x5005: [UINT16, 2, [2, 4, 6, 8, 32769, 32770, 32771, 32774, 32775, 32776, 32777, 32778, 32800, 32801]],
    0x500a: [UINT16, 32769, [1, 32769, 32770]],
    0x500b: [UINT16, 3, [1, 2, 3, 4]],
    0x500e: [UINT16, 6, [1, 3, 4, 6]],
    0x5010: [INT16, 0, [-1000, -667, -333, 0, 333, 667, 1000]],
    0x5012: [UINT16, 0, [10000, 2000, 0]],
    0xd001: [UINT16, 1, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18]],
    0xd017: [UINT16, 2500, Array.from({ length: 751 }, (_, index) => 2500 + index * 10)],
    0xd018: [UINT16, 3, [1, 2, 3, 4, 5, 6, 7]],
    0xd022: [UINT16, 1, [1, 2, 3]],
    0xd174: [UINT16, 2, [1, 2, 3]],
    0x500f: [INT32, 800, [80, 100, 125, 160, 200, 400, 800, 1600, 3200, 6400, 12800, 25600, 51200, -1, -2, -3]],
    0x500d: [UINT32, 19686, []],
    0x5007: [UINT16, 430, []],
}

const JPEG = Uint8Array.from([0xff, 0xd8, 7, 7, 0xff, 0xd9])

function tetherBody({
    focus = 2,
    raw = false,
    settings = {} as Record<number, [number, number, number[]]>,
    /** How many reads of the focus status say "busy" before the verdict. */
    busyReads = 0,
    /** Operation code to response code: what the body refuses. For 0x100e the key is the action instead. */
    refuse = {} as Record<number, number>,
    /** How many times GetObjectInfo on the new file answers AccessDenied first. */
    writing = 0,
    model = 'X-T4',
} = {}) {
    const listed = { ...xt4, ...settings }
    /** What the body did, in order: each action InitiateCapture carried out. */
    const actions: number[] = []
    const files: number[] = [0x21]
    let action = 0x0304
    let afStatus = 2
    let priority = 1
    const priorities: number[] = []
    const objectInfo = new ObjectInfoCodec(registry)
    /** Live view as the body keeps it: open capture's transaction, and a frame that is made a moment after the last was deleted. */
    const liveView = { open: undefined as number | undefined, ended: [] as number[], frame: 0, ready: false, deleted: 0 }
    const fileInfo = (bytes: number, filename: string) =>
        objectInfo.encode({ storageID: 0x10000001, objectFormat: 0x3801, objectFormatDecoded: '', protectionStatus: 0, objectCompressedSize: bytes, thumbFormat: 0x3808, thumbFormatDecoded: '', thumbCompressedSize: 0, thumbPixWidth: 0, thumbPixHeight: 0, imagePixWidth: 0, imagePixHeight: 0, imageBitDepth: 0, parentObject: 0, associationType: 0, associationTypeDecoded: '', associationDesc: 0, sequenceNumber: 0, filename, captureDate: '', modificationDate: '', keywords: '' } as never)
    const values = new Map<number, number>(Object.entries(listed).map(([code, [, current]]) => [Number(code), current]))
    const info = new DeviceInfoCodec(registry).encode(
        encodedDeviceInfo(registry, {
            manufacturer: 'FUJIFILM',
            model,
            operationsSupportedRaw: [0x1001, 0x1002, 0x1003, 0x1007, 0x1008, 0x1009, 0x100b, 0x100e, 0x1014, 0x1015, 0x1016, 0x1018, 0x101b, 0x101c],
            devicePropertiesSupported: [...Object.keys(listed).map(Number), 0xd36b, 0xd38d, 0xd207, 0xd208, 0xd209],
        })
    )
    const word = (value: number) => [value & 0xff, (value >> 8) & 0xff]
    const dword = (value: number) => [...word(value & 0xffff), ...word(value >>> 16)]
    const sized = (datatype: number, value: number) => (datatype === INT32 || datatype === UINT32 ? dword(value) : word(value))
    let target = 0
    let busy = 0
    let shots = 0
    let stillWriting = writing
    /** Writes whose payload was not the width the body counts that setting in. */
    const wrongWidths: number[] = []
    const { transport, sent } = answeringTransport(command => {
        const answer = (code: number, payload?: Uint8Array) => [
            ...(payload ? [ptpContainer(2, command.code, command.transactionId, payload)] : []),
            ptpContainer(3, code, command.transactionId),
        ]
        const property = command.parameters[0] ?? 0
        const entry = listed[property]
        switch (command.code) {
            case 0x1001:
                return answer(0x2001, info)
            case 0x1014:
                if (!entry) return answer(0x200a)
                return answer(0x2001, Uint8Array.from([...word(property), ...word(entry[0]), 1, ...sized(entry[0], entry[1]), ...sized(entry[0], values.get(property) ?? 0), 2, ...word(entry[2].length), ...entry[2].flatMap(choice => sized(entry[0], choice))]))
            case 0x1007:
                return answer(0x2001, Uint8Array.from([...dword(files.length), ...files.flatMap(dword)]))
            case 0x101c:
                liveView.open = command.transactionId
                return answer(0x2001)
            case 0x1018:
                liveView.ended.push(property)
                if (refuse[0x1018]) return answer(refuse[0x1018])
                liveView.open = undefined
                return answer(0x2001)
            case 0x1009:
                return answer(0x2001, Uint8Array.from([0xff, 0xd8, liveView.frame, 0xff, 0xd9, 0xff, 0xff]))
            case 0x100b:
                liveView.deleted += 1
                liveView.ready = false
                return answer(0x2001)
            case 0x1008:
                if (property === 0x80000001) {
                    // The first ask after a frame was taken finds none; the next finds the new one.
                    if (liveView.open === undefined) return answer(0x2009)
                    if (!liveView.ready) return (liveView.ready = true), (liveView.frame += 1), answer(0x2009)
                    return answer(0x2001, fileInfo(7, 'preview.jpg'))
                }
                if (!files.includes(property)) return answer(0x2009)
                if (property !== 0x21 && stillWriting > 0) return (stillWriting -= 1), answer(0x200f)
                return answer(0x2001, fileInfo(JPEG.length, property % 0x10 === 3 ? 'DSCF0042.RAF' : 'DSCF0042.JPG'))
            case 0x101b:
                return answer(0x2001, JPEG)
            case 0x100e:
                actions.push(action)
                if (refuse[action]) return answer(refuse[action])
                if (action === 0x0200 || action === 0x9300 || action === 0xa000) (afStatus = focus), (busy = busyReads)
                // With RAW + JPEG the RAW is listed first.
                if (action === 0x0304) (shots += 1), files.push(...(raw ? [0x13 + 0x10 * shots, 0x12 + 0x10 * shots] : [0x12 + 0x10 * shots]))
                return answer(0x2001)
            case 0x1015:
                if (property === 0xd209) {
                    if (refuse[0xd209]) return answer(refuse[0xd209])
                    if (busy > 0) return (busy -= 1), answer(0x2001, Uint8Array.from(word(1)))
                    return answer(0x2001, Uint8Array.from(word(afStatus)))
                }
                if (property === 0xd208) return answer(0x2001, Uint8Array.from(word(action)))
                if (property === 0xd207) return answer(0x2001, Uint8Array.from(word(priority)))
                if (property === 0xd36b) return answer(0x2001, registry.codecs.string.encode('100,0,0'))
                if (property === 0xd38d) return answer(0x2001, registry.codecs.string.encode('350,400,450,500,560,640,710,800,900,1000,1100,1300,1400,1600,1800,2000,2200'))
                if (!entry) return answer(0x200a)
                return answer(0x2001, Uint8Array.from(sized(entry[0], values.get(property) ?? 0)))
            case 0x1016: {
                if (command.type === 1) return void (target = property)
                const view = new DataView(command.payload.buffer, command.payload.byteOffset, command.payload.byteLength)
                // A body counts each setting in one width; a payload of another is a wrong write.
                const expected = target === 0xd208 || target === 0xd207 ? UINT16 : listed[target]?.[0]
                if (expected !== undefined && command.payload.byteLength !== (expected === INT32 || expected === UINT32 ? 4 : 2)) {
                    wrongWidths.push(target)
                    return [ptpContainer(3, 0x201c, command.transactionId)]
                }
                if (target === 0xd208) return void (action = view.getUint16(0, true)), [ptpContainer(3, 0x2001, command.transactionId)]
                if (target === 0xd207) return (priorities.push((priority = view.getUint16(0, true)))), [ptpContainer(3, 0x2001, command.transactionId)]
                const datatype = listed[target]?.[0]
                const value = datatype === INT16 ? view.getInt16(0, true) : datatype === INT32 ? view.getInt32(0, true) : datatype === UINT32 ? view.getUint32(0, true) : view.getUint16(0, true)
                // A setting the body lists no values for takes what it is sent, as far as this script knows.
                const choices = listed[target]?.[2]
                if (!choices || (choices.length > 0 && !choices.includes(value))) return [ptpContainer(3, 0x201c, command.transactionId)]
                values.set(target, value)
                return [ptpContainer(3, 0x2001, command.transactionId)]
            }
            default:
                return answer(0x2001)
        }
    })
    return { transport, sent, values, actions, priorities, liveView, wrongWidths, files }
}

describe('Fujifilm over USB, tethered shooting (X-T4 descriptors)', () => {
    const connected = (options?: Parameters<typeof tetherBody>[0]) => {
        const body = tetherBody(options)
        return { ...body, camera: new Camera({ vendorId: VendorIDs.FUJIFILM, transport: body.transport }) }
    }

    it('offers the choices the body lists itself, under Fujifilm names', async () => {
        const { camera } = connected()
        const { controls } = await camera.getCapabilities()
        expect(controls.whiteBalance).toMatchObject({ value: 'Auto', writable: true })
        expect(controls.whiteBalance?.allowedValues).toEqual(expect.arrayContaining(['Shade', 'Color Temperature', 'Custom 1', 'Auto White Priority']))
        expect(controls.whiteBalance?.allowedValues).toHaveLength(14)
        expect(controls.pictureStyle).toMatchObject({ value: 'Provia / Standard', writable: true })
        expect(controls.pictureStyle?.allowedValues).toHaveLength(18)
        expect(controls.photoFormat).toMatchObject({ value: 'JPEG Normal', writable: true })
        expect(controls.photoFormat?.allowedValues).toContain('RAW+JPEG Super Fine')
        expect(controls.jpegQuality).toMatchObject({ value: 'Normal', allowedValues: ['Fine', 'Normal', 'Super Fine'], writable: true })
        expect(controls.focusMode).toMatchObject({ value: 'AF-S', allowedValues: ['MF', 'AF-S', 'AF-C'], writable: true })
        expect(controls.colorTemperature).toMatchObject({ value: '2500', writable: true, range: { minimum: 2500, maximum: 10000, step: 10 } })
        // The program follows the body's dials: named, never offered.
        expect(controls.exposureMode).toMatchObject({ value: 'Auto', writable: false })
        expect(controls.driveMode).toMatchObject({ value: 'Single', allowedValues: ['Self-timer 10 s', 'Self-timer 2 s', 'Single'], writable: true })
        expect(controls.rawCompression).toMatchObject({ value: 'Uncompressed', allowedValues: ['Uncompressed', 'Lossless', 'Compressed'], writable: true })
        expect(controls.meteringMode).toMatchObject({ value: 'Multi', writable: true })
        expect(await camera.getBattery()).toMatchObject({ percent: 100 })
    })

    it('writes the value the body listed for a name, confirmed by readback', async () => {
        const { camera, values } = connected()
        expect(await camera.setControl('pictureStyle', 'Classic Chrome')).toMatchObject({ value: 'Classic Chrome' })
        expect(values.get(0xd001)).toBe(11)
        expect(await camera.setControl('focusMode', 'AF-C')).toMatchObject({ value: 'AF-C' })
        expect(values.get(0x500a)).toBe(0x8002)
        expect(await camera.setControl('photoFormat', 'RAW+JPEG Super Fine')).toMatchObject({ value: 'RAW+JPEG Super Fine' })
        expect(values.get(0xd018)).toBe(7)
        expect(await camera.setControl('jpegQuality', 'Fine')).toMatchObject({ value: 'Fine' })
        expect(values.get(0xd018)).toBe(4)
        expect(await camera.setControl('driveMode', 'Self-timer 2 s')).toMatchObject({ value: 'Self-timer 2 s' })
        expect(values.get(0x5012)).toBe(2000)
        expect(await camera.setControl('rawCompression', 'Lossless')).toMatchObject({ value: 'Lossless' })
        // The live view picture size, under the names the same three sizes have on a Nikon.
        expect((await camera.getCapabilities()).controls.liveViewQuality).toMatchObject({ value: 'Medium', allowedValues: ['High', 'Medium', 'Low'], writable: true })
        expect(await camera.setControl('liveViewQuality', 'High')).toMatchObject({ value: 'High' })
        expect(values.get(0xd174)).toBe(1)
        expect(values.get(0xd022)).toBe(2)
        expect(await camera.setControl('colorTemperature', 5600)).toMatchObject({ value: '5600' })
        expect(values.get(0xd017)).toBe(5600)
    })

    it('refuses a name the body did not list, without a write', async () => {
        const { camera, sent } = connected()
        // Reala Ace is film simulation 20; this body lists 1 to 18.
        await expect(camera.setControl('pictureStyle', 'Reala Ace')).rejects.toThrow()
        await expect(camera.setControl('colorTemperature', 5605)).rejects.toThrow()
        expect(sent.filter(command => command.code === 0x1016)).toHaveLength(0)
    })

    it('takes a photo the way libgphoto2 does: computer priority, half-press, focus verdict, release, the new file', async () => {
        const { camera, actions, priorities, wrongWidths } = connected()
        expect((await camera.getCapabilities()).operations?.takePhoto).toMatchObject({ supported: true })
        const photo = await camera.takePhoto({ destination: 'computer' })
        expect(photo).toMatchObject({ name: 'DSCF0042.JPG' })
        expect(photo.data).toEqual(JPEG)
        expect(actions).toEqual([0x0200, 0x0304])
        // libgphoto2 keeps the computer's priority after a photo; it goes back to the body on disconnect.
        expect(priorities).toEqual([2])
        await camera.takePhoto()
        expect(priorities).toEqual([2])
        await camera.disconnect()
        expect(priorities).toEqual([2, 1])
        expect(wrongWidths).toEqual([])
    })

    it('waits out a body that is still focusing, then releases', async () => {
        const { camera, actions } = connected({ busyReads: 3 })
        expect(await camera.takePhoto()).toMatchObject({ name: 'DSCF0042.JPG' })
        expect(actions).toEqual([0x0200, 0x0304])
    })

    it('lets the half-press go when the release is refused or the focus status cannot be read', async () => {
        const refused = connected({ refuse: { 0x0304: 0x2002 } })
        await expect(refused.camera.takePhoto()).rejects.toThrow()
        expect(refused.actions).toEqual([0x0200, 0x0304, 0x0004])
        const unread = connected({ refuse: { 0xd209: 0x2002 } })
        await expect(unread.camera.takePhoto()).rejects.toThrow()
        expect(unread.actions).toEqual([0x0200, 0x0004])
    })

    it('finds a photo whose file the body would not describe at first', async () => {
        const { camera } = connected({ writing: 2 })
        expect(await camera.takePhoto({ destination: 'computer' })).toMatchObject({ name: 'DSCF0042.JPG' })
    })

    it('still takes a photo after the body refused to end live view once', async () => {
        const { camera, actions } = connected({ refuse: { 0x1018: 0x2019 } })
        await camera.getLiveViewFrame()
        await expect(camera.takePhoto()).rejects.toThrow()
        expect(await camera.takePhoto()).toMatchObject({ name: 'DSCF0042.JPG' })
        expect(actions).toEqual([0x0200, 0x0304])
    })

    it('starts a new session with nothing left of the last', async () => {
        const { camera, sent, priorities } = connected()
        await camera.getLiveViewFrame()
        await camera.connect()
        await camera.getLiveViewFrame()
        // Live view is opened again, and the priority taken again.
        expect(sent.filter(command => command.code === 0x101c)).toHaveLength(2)
        expect(priorities.filter(priority => priority === 2)).toHaveLength(2)
    })

    it('returns the JPEG of a RAW + JPEG pair, though the RAW is listed first', async () => {
        const { camera } = connected({ raw: true })
        expect(await camera.takePhoto({ destination: 'computer' })).toMatchObject({ name: 'DSCF0042.JPG' })
    })

    it('takes no photo when the body reports that focus failed, and lets the half-press go', async () => {
        const { camera, actions, priorities } = connected({ focus: 3 })
        await expect(camera.takePhoto()).rejects.toThrow(CameraRefusedError)
        expect(actions).toEqual([0x0200, 0x0004])
        expect(priorities).toEqual([2, 1])
    })

    it('releases on a verdict that is neither focused nor failed, as libgphoto2 does (manual focus)', async () => {
        const { camera, actions } = connected({ focus: 0 })
        expect(await camera.takePhoto({ destination: 'computer' })).toMatchObject({ name: 'DSCF0042.JPG' })
        expect(actions).toEqual([0x0200, 0x0304])
    })

    it('focuses with libgphoto2\'s focus drive and reports the body\'s verdict', async () => {
        const focused = connected()
        expect(await focused.camera.autofocus()).toBe('acquired')
        expect(focused.actions).toEqual([0x9300, 0x0005])
        // Live view and focus run under the computer's priority too.
        expect(focused.priorities).toEqual([2])
        expect(await connected({ focus: 3 }).camera.autofocus()).toBe('not-acquired')
        // Manual focus has its own pair of actions.
        const manual = connected({ settings: { 0x500a: [UINT16, 1, [1, 32769, 32770]] } })
        await manual.camera.autofocus()
        expect(manual.actions).toEqual([0xa000, 0x0006])
        // An X-Pro2 has another, and gives no verdict.
        const xpro2 = connected({ model: 'X-Pro2' })
        expect(await xpro2.camera.autofocus()).toBe('unknown')
        expect(xpro2.actions).toEqual([0x9100, 0x0001])
        // The focus lock is let go even when the status cannot be read.
        const unread = connected({ refuse: { 0xd209: 0x2002 } })
        await expect(unread.camera.autofocus()).rejects.toThrow()
        expect(unread.actions).toEqual([0x9300, 0x0005])
    })

    it('reads live view frames from the fixed object, deleting each, and ends open capture before a photo', async () => {
        const { camera, sent, liveView, actions } = connected()
        expect((await camera.getCapabilities()).operations?.getLiveViewFrame).toMatchObject({ supported: true })
        // Through the JPEG end marker: what the body pads after it is dropped.
        expect((await camera.getLiveViewFrame()).jpeg).toEqual(Uint8Array.from([0xff, 0xd8, 1, 0xff, 0xd9]))
        expect((await camera.getLiveViewFrame()).jpeg).toEqual(Uint8Array.from([0xff, 0xd8, 2, 0xff, 0xd9]))
        expect(liveView.deleted).toBe(2)
        expect(sent.filter(command => command.code === 0x101c)).toHaveLength(1)
        const opened = liveView.open
        await camera.takePhoto()
        expect(liveView.ended).toEqual([opened])
        expect(actions).toEqual([0x0200, 0x0304])
        // The next frame opens capture again.
        expect((await camera.getLiveViewFrame()).jpeg.length).toBe(5)
        expect(sent.filter(command => command.code === 0x101c)).toHaveLength(2)
        await camera.disconnect()
        expect(liveView.ended).toHaveLength(2)
    })

    it('keeps the Auto ISO setting the body is on when Auto is asked for', async () => {
        const { camera, values, sent } = connected({ settings: { 0x500f: [INT32, -3, [100, 200, -1, -2, -3]] } })
        expect((await camera.getCapabilities()).controls.iso).toMatchObject({ value: 'Auto', allowedValues: ['ISO 100', 'ISO 200', 'Auto'] })
        await camera.setControl('iso', 'Auto')
        expect(values.get(0x500f)).toBe(-3)
        // What was written, if anything, was the Auto the body was on: four bytes of -3.
        for (const write of sent.filter(command => command.code === 0x1016 && command.type === 2 && command.payload.byteLength === 4))
            expect(new DataView(write.payload.buffer, write.payload.byteOffset).getInt32(0, true)).toBe(-3)
    })

    it('reports a setting read-only when the body counts it in a width Slate does not write', async () => {
        const { camera, sent } = connected({ settings: { 0x500f: [UINT16, 800, [100, 200, 400, 800]] } })
        expect((await camera.getCapabilities()).controls.iso).toMatchObject({ value: 'ISO 800', writable: false })
        await expect(camera.setControl('iso', 'ISO 100')).rejects.toThrow()
        expect(sent.filter(command => command.code === 0x1016)).toHaveLength(0)
    })

    it('names the exposure settings a tethered body counts its own way, and writes them', async () => {
        const { camera, values, sent } = connected()
        const { controls } = await camera.getCapabilities()
        // Three Auto settings (-1, -2, -3) are one word in Slate: one Auto is offered.
        expect(controls.iso).toMatchObject({ value: 'ISO 800', writable: true })
        expect(controls.iso?.allowedValues?.filter(choice => choice === 'Auto')).toHaveLength(1)
        expect(controls.iso?.allowedValues).toHaveLength(14)
        // 19686 microseconds on the doubling scale is the 1/50 s stop; the body lists no times.
        expect(controls.shutterSpeed).toMatchObject({ value: '1/50', writable: true, exposureTime: { kind: 'duration', seconds: 1 / 50 } })
        // Exposure compensation and metering are the standard properties, read by the shared code.
        expect(controls.exposureCompensation).toMatchObject({ value: '0.0', writable: true })
        expect(controls.meteringMode).toMatchObject({ value: 'Multi', writable: true })
        // The aperture's choices are the lens's own list.
        expect(controls.aperture).toMatchObject({ value: 'f/4.3', writable: true })
        expect(controls.aperture?.allowedValues).toEqual(expect.arrayContaining(['f/3.5', 'f/8', 'f/22']))

        expect(await camera.setControl('iso', 'ISO 1600')).toMatchObject({ value: 'ISO 1600' })
        expect(values.get(0x500f)).toBe(1600)
        expect(await camera.setControl('iso', 'Auto')).toMatchObject({ value: 'Auto' })
        expect(values.get(0x500f)).toBe(-1)
        expect(await camera.setControl('shutterSpeed', '1/125')).toMatchObject({ value: '1/125' })
        expect(values.get(0x500d)).toBe(7812)
        expect(await camera.setControl('shutterSpeed', '30"')).toMatchObject({ value: '30"' })
        expect(values.get(0x500d)).toBe(32000000)
        expect(await camera.setControl('aperture', 'f/8')).toMatchObject({ value: 'f/8' })
        expect(values.get(0x5007)).toBe(800)
        // A time outside the cited table is never sent.
        const writes = sent.filter(command => command.code === 0x1016).length
        await expect(camera.setControl('shutterSpeed', '1/7')).rejects.toThrow()
        expect(sent.filter(command => command.code === 0x1016)).toHaveLength(writes)
    })
})
