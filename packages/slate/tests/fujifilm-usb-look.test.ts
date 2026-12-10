/**
 * A Fujifilm over USB in RAW CONV./BACKUP RESTORE mode, through the public Camera API, against a
 * scripted body answering as an X100VI (firmware 1.32) did on 2026-12-10: it advertises its look
 * settings and its battery text, answers GetDevicePropValue and SetDevicePropValue for them, refuses
 * every descriptor read (0x200A) and every value outside the sets it took (0x201C).
 */
import { Camera } from '@camera/index'
import { CameraRefusedError, CameraUnsupportedError } from '@camera/errors'
import { DeviceInfoCodec } from '@ptp/datasets/device-info-dataset'
import { VendorIDs } from '@ptp/definitions/vendor-ids'
import { createFujifilmRegistry } from '@vendors/registry'
import { encodedDeviceInfo } from '@tests/fixtures/camera-fixtures'
import { answeringTransport, ptpContainer } from '@tests/fixtures/ptp-wire'
import { describe, expect, it } from 'vitest'

const registry = createFujifilmRegistry(true)
const WHITE_BALANCE = 0x5005
const FILM_SIMULATION = 0xd001
const KELVIN = 0xd017
const QUALITY = 0xd018
const BATTERY_TEXT = 0xd36b
const KELVIN_MODE = 0x8007

const accepted: Record<number, (value: number) => boolean> = {
    [WHITE_BALANCE]: value => [2, 4, 6, 8, 0x8001, 0x8002, 0x8003, 0x8006, 0x8007, 0x8008, 0x8009, 0x800a, 0x8020, 0x8021].includes(value),
    [FILM_SIMULATION]: value => value >= 1 && value <= 20,
    [QUALITY]: value => value >= 1 && value <= 5,
}

function usbBody({ model = 'X100VI', advertised = [WHITE_BALANCE, FILM_SIMULATION, KELVIN, QUALITY, BATTERY_TEXT], battery = '50,0,0', level = undefined as { value: number; maximum: number } | undefined } = {}) {
    const values = new Map<number, number>([[WHITE_BALANCE, 2], [FILM_SIMULATION, 1], [KELVIN, 0], [QUALITY, 4]])
    const info = new DeviceInfoCodec(registry).encode(
        encodedDeviceInfo(registry, {
            manufacturer: 'FUJIFILM',
            model,
            operationsSupportedRaw: [0x1001, 0x1002, 0x1003, 0x1014, 0x1015, 0x1016],
            devicePropertiesSupported: advertised,
        })
    )
    const { transport, sent } = answeringTransport(command => {
        const answer = (code: number, payload?: Uint8Array) => [
            ...(payload ? [ptpContainer(2, command.code, command.transactionId, payload)] : []),
            ptpContainer(3, code, command.transactionId),
        ]
        const property = command.parameters[0] ?? 0
        switch (command.code) {
            case 0x1001:
                return answer(0x2001, info)
            case 0x1014:
                // The standard BatteryLevel descriptor: UINT8, read-only, a range from 0 in steps of 1.
                if (property === 0x5001 && level)
                    return answer(0x2001, Uint8Array.from([0x01, 0x50, 0x02, 0x00, 0, 0, level.value, 1, 0, level.maximum, 1]))
                return answer(0x200a)
            case 0x1015: {
                if (!advertised.includes(property)) return answer(0x200a)
                if (property === BATTERY_TEXT) return answer(0x2001, registry.codecs.string.encode(battery))
                return answer(0x2001, registry.codecs.uint16.encode(values.get(property) ?? 0))
            }
            case 0x1016:
                // The command names the property; the value arrives in the data container after it.
                if (command.type === 1) return void (target = property)
                return write(command)
            default:
                return answer(0x2001)
        }
    })
    let target = 0
    function write(data: { transactionId: number; payload: Uint8Array }) {
        const value = new DataView(data.payload.buffer, data.payload.byteOffset, data.payload.byteLength).getUint16(0, true)
        const taken =
            target === KELVIN
                ? values.get(WHITE_BALANCE) === KELVIN_MODE && value >= 2500 && value <= 10000 && value % 10 === 0
                : (accepted[target]?.(value) ?? false)
        if (!taken) return [ptpContainer(3, 0x201c, data.transactionId)]
        values.set(target, value)
        // Kelvin reads 0 away from the Kelvin white balance, and its last value on it.
        if (target === WHITE_BALANCE) values.set(KELVIN, value === KELVIN_MODE ? 5200 : 0)
        return [ptpContainer(3, 0x2001, data.transactionId)]
    }
    return { camera: new Camera({ vendorId: VendorIDs.FUJIFILM, transport }), sent, values }
}

describe('Fujifilm look settings over USB in RAW conversion mode', () => {
    it('reads each advertised look setting by value, with the choices measured on an X100VI', async () => {
        const { camera, sent } = usbBody()
        const { controls } = await camera.getCapabilities()
        expect(controls.whiteBalance).toMatchObject({ value: 'Auto', writable: true })
        expect(controls.whiteBalance?.allowedValues).toContain('Color Temperature')
        expect(controls.whiteBalance?.allowedValues).toHaveLength(14)
        expect(controls.pictureStyle).toMatchObject({ value: 'Provia / Standard', writable: true })
        expect(controls.pictureStyle?.allowedValues).toHaveLength(20)
        expect(controls.photoFormat).toMatchObject({ value: 'RAW+JPEG Fine', writable: true })
        expect(controls.photoFormat?.allowedValues).toHaveLength(5)
        // The quality half of the same code: only the qualities that keep the RAW file.
        expect(controls.jpegQuality).toMatchObject({ value: 'Fine', allowedValues: ['Fine', 'Normal'], writable: true })
        // Kelvin reads 0 while white balance is not on Color Temperature: reported as not applicable.
        expect(controls.colorTemperature).toMatchObject({ enabled: false })
        expect(sent.filter(command => command.code === 0x1015).map(command => command.parameters[0])).toEqual(
            expect.arrayContaining([WHITE_BALANCE, FILM_SIMULATION, KELVIN, QUALITY])
        )
    })

    it('writes a film simulation, a white balance and then a Kelvin value, each confirmed by readback', async () => {
        const { camera, values } = usbBody()
        expect(await camera.setControl('pictureStyle', 'Classic Chrome')).toMatchObject({ value: 'Classic Chrome' })
        expect(values.get(FILM_SIMULATION)).toBe(11)
        expect(await camera.setControl('whiteBalance', 'Color Temperature')).toMatchObject({ value: 'Color Temperature' })
        expect((await camera.getCapabilities()).controls.colorTemperature).toMatchObject({ value: '5200', writable: true, range: { minimum: 2500, maximum: 10000, step: 10 } })
        expect(await camera.setControl('colorTemperature', 6300)).toMatchObject({ value: '6300' })
        expect(values.get(KELVIN)).toBe(6300)
    })

    it('writes a JPEG quality as the image quality that keeps the RAW file, and reports none for RAW alone', async () => {
        const { camera, values } = usbBody()
        expect(await camera.setControl('jpegQuality', 'Normal')).toMatchObject({ value: 'Normal' })
        expect(values.get(QUALITY)).toBe(5)
        expect((await camera.getCapabilities()).controls.photoFormat).toMatchObject({ value: 'RAW+JPEG Normal' })
        await camera.setControl('photoFormat', 'JPEG Normal')
        expect(await camera.setControl('jpegQuality', 'Fine')).toMatchObject({ value: 'Fine' })
        expect(values.get(QUALITY)).toBe(2)
        await camera.setControl('photoFormat', 'RAW')
        const { controls } = await camera.getCapabilities()
        expect(controls.photoFormat).toMatchObject({ value: 'RAW' })
        expect(controls.jpegQuality).toBeUndefined()
    })

    it('refuses a Kelvin value between steps without sending it, and a value the body does not list', async () => {
        const { camera, sent, values } = usbBody()
        await camera.setControl('whiteBalance', 'Color Temperature')
        const writes = () => sent.filter(command => command.code === 0x1016 && command.type === 1).length
        const before = writes()
        await expect(camera.setControl('colorTemperature', 5205)).rejects.toBeInstanceOf(CameraRefusedError)
        await expect(camera.setControl('pictureStyle', 'Not a film')).rejects.toBeInstanceOf(CameraRefusedError)
        expect(writes()).toBe(before)
        expect(values.get(KELVIN)).toBe(5200)
    })

    it('reports another model’s look settings read-only: its choices were never measured', async () => {
        const { camera, sent } = usbBody({ model: 'X-T5' })
        const { controls } = await camera.getCapabilities()
        expect(controls.pictureStyle).toMatchObject({ value: 'Provia / Standard', writable: false })
        expect(controls.pictureStyle?.allowedValues ?? []).toEqual([])
        expect(controls.whiteBalance).toMatchObject({ value: 'Auto', writable: false })
        await expect(camera.setControl('pictureStyle', 'Velvia')).rejects.toBeInstanceOf(CameraUnsupportedError)
        expect(sent.some(command => command.code === 0x1016)).toBe(false)
    })

    it('offers no look setting in a mode that advertises none (card reader)', async () => {
        const { camera, sent } = usbBody({ advertised: [0x5001] })
        const { controls } = await camera.getCapabilities()
        expect(controls.pictureStyle).toBeUndefined()
        expect(controls.photoFormat).toBeUndefined()
        expect(sent.some(command => command.code === 0x1015 && command.parameters[0] === FILM_SIMULATION)).toBe(false)
    })

    it('reads the battery percentage from the body’s battery text', async () => {
        expect(await usbBody().camera.getBattery()).toMatchObject({ percent: 50 })
        // Text without a leading percentage is not a reading.
        expect((await usbBody({ battery: 'n/a' }).camera.getBattery().catch(() => undefined))?.percent).toBeUndefined()
    })

    it('reports the standard battery level as a percentage only on a scale of 0 to 100', async () => {
        // USB CARD READER mode: no battery text, and a level of 10 on a scale of 0 to 10.
        const cardReader = usbBody({ advertised: [0x5001], level: { value: 10, maximum: 10 } })
        await expect(cardReader.camera.getBattery()).rejects.toThrow(/does not report its battery/)
        expect(await usbBody({ advertised: [0x5001], level: { value: 80, maximum: 100 } }).camera.getBattery()).toMatchObject({ percent: 80 })
    })
})
