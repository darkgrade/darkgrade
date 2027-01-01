import { VariableValueCodec } from '@ptp/datasets/codecs/variable-value-codec'
import { DevicePropDesc } from '@ptp/datasets/device-prop-desc-dataset'
import { getDatatypeByCode } from '@ptp/definitions/datatype-definitions'
import { CustomCodec, EnumCodec, type PTPRegistry } from '@ptp/types/codec'
import { DatatypeCode } from '@ptp/types/datatype'
import type { PropertyDefinition } from '@ptp/types/property'
import { StillCaptureMode } from '@vendors/sony/definitions/sony-property-definitions'
import { SonyExposureProgramCodec } from '@vendors/sony/exposure-program'

type SonyEnumValues = { raw: (number | bigint | string)[]; decoded: (number | bigint | string)[] }

/** A standard DevicePropDesc with Sony's flags and its two value lists: display (Set) and Get/Set. */
export interface SonyDevicePropDesc extends DevicePropDesc {
    sonyDescriptorKind: 'property' | 'control'
    sonyGetSetFlag: number
    sonyEnabledFlag: number
    vendorExtensions: { enabled: boolean; enumValuesSet?: SonyEnumValues; enumValuesGetSet?: SonyEnumValues }
}

export interface SDIDevicePropInfoArray {
    numOfElements: number
    properties: SonyDevicePropDesc[]
}

/**
 * Properties Slate reads by name but does not decode yet: the battery readings that
 * `vendors/power-reading.ts` looks up. Their values stay raw.
 */
const SONY_READ_UNDECODED: Readonly<Record<number, string>> = {
    0xd037: 'BatteryRemainDisplayUnit',
    0xd038: 'BatteryRemainingInMinutes',
    0xd03a: 'PowerSource',
    0xd218: 'BatteryRemain',
}

/**
 * Name for a Sony property Darkgrade has no definition for: one of the few it reads
 * undecoded, unless a defined property already uses that name (lookups by name must
 * stay unambiguous), else Unknown_0x....
 */
export function sonyFallbackPropertyName(code: number, registry: PTPRegistry): { name: string; description: string } {
    const name = SONY_READ_UNDECODED[code]
    if (name !== undefined && !Object.values(registry.properties).some((property: any) => property.name === name)) {
        return { name, description: 'Read by Darkgrade; value not decoded yet.' }
    }
    return { name: `Unknown_0x${code.toString(16).padStart(4, '0')}`, description: '' }
}

/**
 * The codec that reads and writes a property at the width of the body's descriptor. Older bodies send the exposure
 * program and the drive mode as UINT16: the low word of the UINT32 value, without the group in the high word.
 */
export function sonyDescriptorCodec(registry: PTPRegistry, property: PropertyDefinition, datatype: number) {
    if (property.code === 0x500e && (datatype === 0x0004 || datatype === 0x0006))
        return new SonyExposureProgramCodec(registry, datatype)
    if (property.code === StillCaptureMode.code && datatype === 0x0004) {
        const lowWords = StillCaptureMode.codec(registry).getAllValues().map(mode => ({ ...mode, value: mode.value & 0xffff }))
        return new EnumCodec(registry, lowWords, registry.codecs.uint16)
    }
    return typeof property.codec === 'function' ? property.codec(registry) : property.codec
}

// The α6700 sends the Wi-Fi preview URL as counted UTF-16 without a terminator.
// Consume exactly its declared extent and discard the private URL, including its raw bytes.
const privatePreviewUrl = {
    decode(buffer: Uint8Array, offset: number) {
        const bytesRead = 1 + 2 * buffer[offset]
        if (offset >= buffer.length || offset + bytesRead > buffer.length)
            throw new Error('Truncated Sony Wi-Fi preview URL')
        return { value: { value: '', rawBytes: new Uint8Array() }, bytesRead }
    },
}

export class SDIExtDevicePropInfoCodec extends CustomCodec<SonyDevicePropDesc> {
    encode(_value: SonyDevicePropDesc): Uint8Array {
        throw new Error('Encoding SonyDevicePropDesc is not yet implemented')
    }

    decode(buffer: Uint8Array, offset = 0): { value: SonyDevicePropDesc; bytesRead: number } {
        if (!Number.isInteger(offset) || offset < 0 || buffer.length - offset < 6) {
            throw new Error(`Buffer too short: expected at least 6 bytes, got ${buffer.length}`)
        }
        let currentOffset = offset
        const read = <Value>(codec: { decode(buffer: Uint8Array, offset: number): { value: Value; bytesRead: number } }) => {
            const result = codec.decode(buffer, currentOffset)
            currentOffset += result.bytesRead
            return result.value
        }
        const u8 = this.registry.codecs.uint8
        const u16 = this.registry.codecs.uint16

        const devicePropertyCode = read(u16)
        const dataType: DatatypeCode = read(u16)
        const getSet = read(u8)
        const isEnabled = read(u8)
        const valueCodec = devicePropertyCode === 0xd278 && dataType === 0xffff
            ? privatePreviewUrl
            : new VariableValueCodec(this.registry, dataType)
        const readValue = () => read(valueCodec).value
        const factoryDefaultValue = readValue()
        const current = read(valueCodec)
        const currentValueRaw = current.value
        const currentValueBytes = current.rawBytes
        const formFlag = read(u8)
        if (formFlag > 2) throw new Error(`Invalid Sony property form flag: ${formFlag}`)

        const enumValuesSet: (number | bigint | string)[] = []
        const enumValuesGetSet: (number | bigint | string)[] = []
        let minimumValue: number | bigint | string | undefined
        let maximumValue: number | bigint | string | undefined
        let stepSize: number | bigint | string | undefined

        if (formFlag === 0x01) {
            minimumValue = readValue()
            maximumValue = readValue()
            stepSize = readValue()
        } else if (formFlag === 0x02) {
            const numEnumSet = read(u16)
            for (let index = 0; index < numEnumSet; index++) enumValuesSet.push(readValue())
            // A second (Get/Set) list follows when its count is plausible.
            if (currentOffset + 2 <= buffer.length && u16.decode(buffer, currentOffset).value < 0x0200) {
                const possibleSecondCount = read(u16)
                for (let index = 0; index < possibleSecondCount; index++) enumValuesGetSet.push(readValue())
            }
        }

        const propertyDef = Object.values(this.registry.properties).find((p: any) => p.code === devicePropertyCode)

        const fallback = propertyDef ? undefined : sonyFallbackPropertyName(devicePropertyCode, this.registry)
        const devicePropertyName = propertyDef?.name || fallback!.name
        const devicePropertyDescription = propertyDef?.description || fallback!.description

        let currentValueDecoded: number | bigint | string = currentValueRaw
        let currentValueUnrecognized: true | undefined
        let enumValuesSetDecoded: (number | bigint | string)[] = enumValuesSet
        let enumValuesGetSetDecoded: (number | bigint | string)[] = enumValuesGetSet
        const rejectedValues = new Set<number | bigint | string>()

        if (propertyDef && propertyDef.codec && currentValueBytes.length > 0) {
            const codecInstance = sonyDescriptorCodec(this.registry, propertyDef, dataType)

            try {
                currentValueDecoded = codecInstance.decode(currentValueBytes, 0).value
            } catch {
                currentValueUnrecognized = true
            }

            const definition = getDatatypeByCode(dataType)
            const decodeEnumValue = (rawValue: number | bigint | string) => {
                if (!definition?.codec) return rawValue
                try {
                    const wire = typeof definition.codec === 'function' ? definition.codec(this.registry) : definition.codec
                    return codecInstance.decode(wire.encode(rawValue), 0).value
                } catch {
                    rejectedValues.add(rawValue)
                    return rawValue
                }
            }
            enumValuesSetDecoded = enumValuesSet.map(decodeEnumValue)
            enumValuesGetSetDecoded = enumValuesGetSet.map(decodeEnumValue)
        }
        // The first list is what the camera accepts now; the second (Get/Set) is every value it can report. In Manual an
        // a6700 lists Flash Off and Autoflash only in the second and ignores a write of either; an FX2 in movie mode does
        // the same with photo size Large (darkgrade01/02, 2026-11-30). Choices come from the first when it is sent.
        const choicesFromSet = enumValuesSet.length > 0
        const supportedValuesRaw = choicesFromSet ? enumValuesSet : enumValuesGetSet
        const unrecognizedSupportedValues = supportedValuesRaw.filter(value => rejectedValues.has(value))

        return {
            value: {
                devicePropertyCode,
                devicePropertyName,
                devicePropertyDescription,
                dataType,
                getSet: (getSet & 0x01) === 0x01 ? 'GET_SET' : 'GET',
                factoryDefaultValue,
                currentValueRaw,
                currentValueBytes,
                currentValueDecoded,
                formFlag,
                minimumValue,
                maximumValue,
                stepSize,
                numberOfValues: supportedValuesRaw.length || undefined,
                supportedValuesRaw,
                supportedValuesDecoded: choicesFromSet ? enumValuesSetDecoded : enumValuesGetSetDecoded,
                ...(currentValueUnrecognized && { currentValueUnrecognized }),
                ...(unrecognizedSupportedValues.length > 0 && { unrecognizedSupportedValues }),
                sonyDescriptorKind: (getSet & 0x80) === 0x80 ? 'control' : 'property',
                sonyGetSetFlag: getSet,
                sonyEnabledFlag: isEnabled,
                vendorExtensions: {
                    // Sony mode 3 reports 0=grayed out, 1=enabled, and 2=display-only.
                    // A display-only property may advertise choices but silently ignore writes.
                    enabled: isEnabled === 0x01,
                    enumValuesSet: { raw: enumValuesSet, decoded: enumValuesSetDecoded },
                    enumValuesGetSet: { raw: enumValuesGetSet, decoded: enumValuesGetSetDecoded },
                },
            },
            bytesRead: currentOffset - offset,
        }
    }
}

export class SDIDevicePropInfoArrayCodec extends CustomCodec<SDIDevicePropInfoArray> {
    encode(_value: SDIDevicePropInfoArray): Uint8Array {
        throw new Error('Encoding SDIDevicePropInfoArray is not yet implemented')
    }

    decode(buffer: Uint8Array, offset = 0): { value: SDIDevicePropInfoArray; bytesRead: number } {
        const u32 = this.registry.codecs.uint32
        const numOfElements = u32.decode(buffer, offset).value
        u32.decode(buffer, offset + 4) // A reserved word follows the count and must be present.
        let currentOffset = offset + 8
        const properties: SonyDevicePropDesc[] = []
        const propCodec = new SDIExtDevicePropInfoCodec(this.registry)
        for (let index = 0; index < numOfElements; index++) {
            const { value, bytesRead } = propCodec.decode(buffer, currentOffset)
            properties.push(value)
            currentOffset += bytesRead
        }
        return { value: { numOfElements, properties }, bytesRead: currentOffset - offset }
    }
}
