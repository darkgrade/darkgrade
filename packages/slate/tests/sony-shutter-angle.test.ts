import { describe, expect, it } from 'vitest'
import { SonyCamera } from '@vendors/sony/sony-camera'
import { Camera } from '@camera/index'
import { DeviceInfoCodec } from '@ptp/datasets/device-info-dataset'
import type { SonyDevicePropDesc } from '@vendors/sony/datasets/sdi-ext-device-prop-info-dataset'
import type { TransportInterface } from '@transport/interfaces/transport.interface'
import { protocolSession } from '@camera/protocol-session'
import { createSonyRegistry } from '@vendors/registry'
import { sonyShutterMapping } from '@vendors/sony/control-properties'

// What an FX2 (054c:0f4a) reported in movie mode with its shutter set to angle, 2026-12-15: ShutterSpeed
// 0xD20D raw 0xFFFFFFFF with no choices, and 0xD00E raw 180000 with these 19 choices, settable and enabled.
const FX2_ANGLES = [360000, 300000, 270000, 240000, 216000, 210000, 180000, 172800, 150000, 144000, 120000, 90000, 86400, 72000, 45000, 30000, 22500, 11250, 5600]
const NO_VALUE = 0xffffffff

function fixture(options: { speed: number; speedChoices?: number[]; angle?: number; angleEnabled?: boolean }) {
    let { speed, angle } = options
    const writes: Array<{ code: number; value: number }> = []
    const degrees = (raw: number) => `${raw / 1000}°`
    const fraction = (raw: number) => `${raw >>> 16}/${raw & 0xffff}`
    const descriptor = (code: number, name: string, raw: number, choices: number[], label: (raw: number) => string, enabled = true): SonyDevicePropDesc => ({
        devicePropertyCode: code, dataType: 6, devicePropertyName: name,
        currentValueRaw: raw, currentValueDecoded: label(raw),
        supportedValuesRaw: choices, supportedValuesDecoded: choices.map(label),
        vendorExtensions: { enabled }, sonyGetSetFlag: 1, sonyEnabledFlag: enabled ? 1 : 2, getSet: 'GET_SET',
    } as SonyDevicePropDesc)
    const inventory = () => [
        { ...descriptor(0x500e, 'ExposureProgramMode', 0x8050, [], () => 'Movie Manual') },
        descriptor(0xd20d, 'ShutterSpeed', speed, options.speedChoices ?? [], fraction, speed !== NO_VALUE),
        ...(angle === undefined ? [] : [descriptor(0xd00e, 'ShutterAngle', angle, FX2_ANGLES, degrees, options.angleEnabled ?? true)]),
    ]
    const owner = new Camera({ vendorId: 0x054c,
        transport: { isLittleEndian: () => true, isConnected: () => false, disconnect: async () => {} } as TransportInterface })
    const camera = protocolSession(owner).driver as SonyCamera
    camera.send = (async (operation, parameters: any, payload?: Uint8Array) => {
        if (operation.name === 'GetDeviceInfo') {
            const codec = new DeviceInfoCodec(camera.registry)
            return { code: 0x2001, data: codec.decode(codec.encode({
                standardVersion: 100, vendorExtensionID: 0, vendorExtensionVersion: 100,
                vendorExtensionDesc: '', functionalMode: 0,
                operationsSupportedRaw: [0x1001, 0x9209], operationsSupportedDecoded: [],
                eventsSupportedRaw: [], eventsSupportedDecoded: [], devicePropertiesSupported: [],
                devicePropertiesSupportedDecoded: [], captureFormats: [],
                imageFormatsRaw: [], imageFormatsDecoded: [], manufacturer: 'Fixture',
                model: 'Fixture', deviceVersion: '1', serialNumber: '',
            })).value }
        }
        if (operation.name === 'SDIO_GetAllExtDevicePropInfo') return { code: 0x2001, data: { properties: inventory() } }
        if (operation.name === 'SDIO_GetExtDevicePropValue') return { code: 0x2001, data: inventory().find(p => p.devicePropertyCode === parameters.DevicePropCode) }
        if (operation.name === 'SDIO_SetExtDevicePropValue') {
            const value = new DataView(payload!.buffer, payload!.byteOffset).getUint32(0, true)
            writes.push({ code: parameters.DevicePropCode, value })
            if (parameters.DevicePropCode === 0xd00e) angle = value
            else speed = value
        }
        return { code: 0x2001 }
    }) as typeof camera.send
    return { owner, writes }
}

describe('Sony shutter angle', () => {
    it('reads and writes ShutterAngle in thousandths of a degree', () => {
        const registry = createSonyRegistry(true)
        const definition = registry.properties.ShutterAngle
        const codec = (typeof definition.codec === 'function' ? definition.codec(registry) : definition.codec) as { encode(value: string): Uint8Array; decode(bytes: Uint8Array): { value: unknown } }
        expect(definition.code).toBe(0xd00e)
        expect(codec.decode(registry.codecs.uint32.encode(180000)).value).toBe('180°')
        expect(codec.decode(registry.codecs.uint32.encode(172800)).value).toBe('172.8°')
        expect(codec.decode(registry.codecs.uint32.encode(5600)).value).toBe('5.6°')
        expect([...codec.encode('172.8°')]).toEqual([...registry.codecs.uint32.encode(172800)])
        expect(() => codec.encode('1/50')).toThrow()
    })

    it('reports the angle, never 1", when the body has its shutter set to angle', async () => {
        const { owner } = fixture({ speed: NO_VALUE, angle: 180000 })
        const shutter = (await owner.getCapabilities()).controls.shutterSpeed!
        expect(shutter.value).toBe('180°')
        expect(shutter.source).toMatchObject({ name: 'ShutterAngle', code: 0xd00e })
        expect(shutter.exposureTime).toEqual({ kind: 'angle', degrees: 180 })
        expect(shutter.allowedValues).toEqual(FX2_ANGLES.map(raw => `${raw / 1000}°`))
        expect(shutter).toMatchObject({ enabled: true, writable: true })
    })

    it('sets an advertised angle on the angle property and refuses one the body does not list', async () => {
        const { owner, writes } = fixture({ speed: NO_VALUE, angle: 180000 })
        expect((await owner.setControl('shutterSpeed', '172.8°')).value).toBe('172.8°')
        expect(writes).toEqual([{ code: 0xd00e, value: 172800 }])
        await expect(owner.setControl('shutterSpeed', '200°')).rejects.toThrow()
        expect(writes).toHaveLength(1)
    })

    it('has no shutter control when the speed is "no value" and there is no angle to read', async () => {
        expect((await fixture({ speed: NO_VALUE }).owner.getCapabilities()).controls.shutterSpeed).toBeUndefined()
        expect((await fixture({ speed: NO_VALUE, angle: 180000, angleEnabled: false }).owner.getCapabilities()).controls.shutterSpeed).toBeUndefined()
    })

    it('leaves a body with a shutter speed exactly as it was, angle property or not', async () => {
        const choices = [0x00010032, 0x00010064, 0x000a000a]
        for (const angle of [undefined, 180000]) {
            const shutter = (await fixture({ speed: 0x00010064, speedChoices: choices, angle }).owner.getCapabilities()).controls.shutterSpeed!
            expect(shutter.value).toBe('1/100')
            expect(shutter.source).toMatchObject({ name: 'ShutterSpeed', code: 0xd20d })
            expect(shutter.allowedValues).toEqual(['1/50', '1/100', '1"'])
        }
        expect(sonyShutterMapping([{ name: 'ShutterSpeed', rawValue: 0x000a000a }, { name: 'ShutterAngle', rawValue: 180000 }])).toBeUndefined()
    })
})
