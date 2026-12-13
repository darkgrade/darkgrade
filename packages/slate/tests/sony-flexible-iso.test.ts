import { describe, expect, it } from 'vitest'
import { SonyCamera } from '@vendors/sony/sony-camera'
import { Camera } from '@camera/index'
import { DeviceInfoCodec } from '@ptp/datasets/device-info-dataset'
import type { SonyDevicePropDesc } from '@vendors/sony/datasets/sdi-ext-device-prop-info-dataset'
import type { TransportInterface } from '@transport/interfaces/transport.interface'
import { protocolSession } from '@camera/protocol-session'

function fixture(initialMode = 2) {
    let mode = initialMode, iso = 1250, program = 1
    let manualChoices = [0xffffff, 100, 1250]
    const writes: Array<{ code: number; value: number }> = []
    const descriptor = (code: number, raw: number, choices: number[], enabled: boolean): SonyDevicePropDesc => ({
        devicePropertyCode: code, dataType: code === 0xd01c ? 2 : 6,
        devicePropertyName: code === 0xd01c ? 'GainControlSetting' : 'Iso',
        currentValueRaw: raw, currentValueDecoded: code === 0xd01c ? (raw === 1 ? 'Auto' : 'Manual') : raw === 0xffffff ? 'ISO AUTO' : `ISO ${raw}`,
        supportedValuesRaw: choices, supportedValuesDecoded: choices.map(value =>
            code === 0xd01c ? (value === 1 ? 'Auto' : 'Manual') : value === 0xffffff ? 'ISO AUTO' : `ISO ${value}`),
        vendorExtensions: { enabled }, sonyGetSetFlag: 1, sonyEnabledFlag: enabled ? 1 : 2,
        getSet: 'GET_SET',
    } as SonyDevicePropDesc)
    const inventory = () => [
        { ...descriptor(0x500e, program, [], true), devicePropertyName: 'ExposureProgramMode', currentValueDecoded: program === 1 ? 'Manual' : 'Movie Flexible Exposure' },
        descriptor(0xd01c, mode, [1, 2], true),
        descriptor(0xd21e, iso, mode === 1 ? [] : manualChoices, mode === 2),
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
            const code = parameters.DevicePropCode
            const value = code === 0xd01c ? payload![0]! : new DataView(payload!.buffer, payload!.byteOffset).getUint32(0, true)
            writes.push({ code, value })
            if (code === 0xd01c) mode = value
            else iso = value
        }
        return { code: 0x2001 }
    }) as typeof camera.send
    return { owner, writes, setProgram: (p: number) => { program = p }, setManualChoices: (choices: number[]) => { manualChoices = choices }, setIso: (value: number) => { iso = value } }
}

describe('Sony Flexible Exposure ISO', () => {
    it('preserves advertised manual choices in this owned session when Auto hides the ISO list', async () => {
        const { owner, writes } = fixture()
        expect((await owner.getCapabilities()).controls.iso?.allowedValues).toContain('ISO 1250')
        await owner.setControl('iso', 'ISO AUTO')
        expect((await owner.getCapabilities()).controls.iso).toMatchObject({
            value: 'Auto', enabled: true, writable: true,
            allowedValues: ['Auto', 'ISO 100', 'ISO 1250'],
        })
        await expect(owner.setControl('iso', 'ISO 800')).rejects.toThrow('not advertised')
        await owner.setControl('iso', 'ISO 100')
        expect(await owner.getIso()).toBe('ISO 100')
        expect(writes).toEqual([{ code: 0xd01c, value: 1 }, { code: 0xd01c, value: 2 }, { code: 0xd21e, value: 100 }])
    })
    it('does not publish manual sensitivities from the previous exposure program while movie gain is Auto', async () => {
        const { owner, writes, setProgram, setManualChoices } = fixture()
        await owner.getCapabilities(); await owner.setControl('iso', 'ISO AUTO')
        setProgram(0x78090); setManualChoices([1250])
        expect((await owner.getCapabilities()).controls.iso?.allowedValues).toEqual(['Auto', 'ISO 1250'])
        await expect(owner.setControl('iso', 'ISO 100')).rejects.toThrow('not advertised')
        expect(writes).toEqual([{ code: 0xd01c, value: 1 }])
    })
    it('can request Manual gain before choosing an actually offered movie ISO; no gain writes during observation', async () => {
        const { owner, writes, setProgram, setIso } = fixture(1)
        expect((await owner.getCapabilities()).controls.isoControlMode).toBeUndefined()
        setProgram(0x78090); setIso(0xffffff)
        expect((await owner.getCapabilities()).controls.isoControlMode).toMatchObject({ value: 'Auto', allowedValues: ['Auto', 'Manual'] })
        expect(writes).toEqual([])
        await owner.setControl('isoControlMode', 'Manual'); await owner.setControl('iso', 'ISO 1250')
        expect(await owner.getIso()).toBe('ISO 1250')
        await owner.setControl('isoControlMode', 'Auto'); expect(await owner.getIso()).toBe('Auto')
    })
    it('first seeing Auto, offers only the manual sensitivity the camera reports it returns to', async () => {
        const { owner, writes } = fixture(1)
        expect((await owner.getCapabilities()).controls.iso).toMatchObject({ value: 'Auto', writable: true, allowedValues: ['Auto', 'ISO 1250'] })
        await expect(owner.setControl('iso', 'ISO 100')).rejects.toThrow('not advertised')
        expect(writes).toEqual([])
        await owner.setControl('iso', 'ISO 1250')
        expect(await owner.getIso()).toBe('ISO 1250')
        expect(writes).toEqual([{ code: 0xd01c, value: 2 }, { code: 0xd21e, value: 1250 }])
        expect((await owner.getCapabilities()).controls.iso?.allowedValues).toEqual(['Auto', 'ISO 100', 'ISO 1250'])
    })
    it('does not invent a manual sensitivity when the camera at Auto reports none', async () => {
        const { owner, writes, setIso } = fixture(1)
        setIso(0xffffff)
        expect((await owner.getCapabilities()).controls.iso).toMatchObject({ value: 'Auto', writable: false })
        await expect(owner.setControl('iso', 'ISO 100')).rejects.toThrow('not writable')
        expect(writes).toEqual([])
    })
    it('clears retained manual ISO choices on disconnect, including a lost USB session', async () => {
        const { owner } = fixture()
        await owner.getCapabilities()
        await owner.setControl('iso', 'ISO AUTO')
        await owner.disconnect()
        // Only the sensitivity the camera itself reports is left, not the list the closed session saw.
        expect((await owner.getCapabilities()).controls.iso?.allowedValues).toEqual(['Auto', 'ISO 1250'])
    })
    it('revalidates retained manual values and restores Auto if the fresh inventory rejects them', async () => {
        const { owner, writes, setManualChoices } = fixture()
        await owner.getCapabilities()
        await owner.setControl('iso', 'ISO AUTO')
        setManualChoices([0xffffff, 100])
        await expect(owner.setControl('iso', 'ISO 1250')).rejects.toThrow('not advertised')
        expect(await owner.getIso()).toBe('Auto')
        expect(writes).toEqual([{ code: 0xd01c, value: 1 }, { code: 0xd01c, value: 2 }, { code: 0xd01c, value: 1 }])
    })
})
