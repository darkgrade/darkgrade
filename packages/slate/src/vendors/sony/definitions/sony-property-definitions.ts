import { getDatatypeByName } from '@ptp/definitions/datatype-definitions'
import { baseCodecs, CustomCodec, type PTPRegistry } from '@ptp/types/codec'
import { PropertyDefinition, type PropertyAccess } from '@ptp/types/property'
import { sonyEnum, sonyLooseEnum } from '@vendors/sony/definitions/sony-enum-codec'
import { sonyIsoLabel, sonyIsoRaw } from '@vendors/sony/iso-value'

const INT8 = getDatatypeByName('INT8')!.code
const UINT8 = getDatatypeByName('UINT8')!.code
const UINT16 = getDatatypeByName('UINT16')!.code
const INT16 = getDatatypeByName('INT16')!.code
const UINT32 = getDatatypeByName('UINT32')!.code

const BUTTON_STATES = [
    { value: 0x0001, name: 'UP', description: 'UP' },
    { value: 0x0002, name: 'DOWN', description: 'DOWN' },
] as const
const VIEW_ENABLE_STATES = [
    { value: 0x0001, name: 'DISABLE', description: 'DISABLE' },
    { value: 0x0002, name: 'ENABLE', description: 'ENABLE' },
] as const

/** One Sony property definition, typed as literally as an `as const` object. */
const sonyProperty = <
    const Code extends number,
    const Name extends string,
    const Description extends string,
    const Access extends PropertyAccess,
    const Codec extends PropertyDefinition['codec'],
>(
    code: Code,
    name: Name,
    description: Description,
    datatype: number,
    access: Access,
    codec: Codec
) => ({ code, name, description, datatype, access, codec }) as const

const parseAperture = (v: string | number): number => {
    const s = String(v)
        .toLowerCase()
        .replace(/[fƒ]/g, '')
        .replace(/[\/:\s]/g, '')
    return parseFloat(s) || 0
}

const parseShutter = (v: string): [number, number] => {
    let s = String(v).toLowerCase().trim()
    if (s === 'bulb' || s === 'b') return [0, 0]

    s = s.replace(/["'`]/g, '').replace(/\s*(sec(onds?)?|s)\s*$/g, '')

    if (s.includes('/')) {
        const parts = s.split('/')
        const n = parseInt(parts[0] || '1') || 1
        const d = parseInt(parts[1] || '1') || 1
        return [n, d]
    }

    const num = parseFloat(s)
    if (isNaN(num)) return [1, 1]

    if (num >= 0.4) {
        return [Math.round(num * 10), 10]
    } else {
        const denominator = Math.round(1 / num)
        return [1, denominator]
    }
}

/** A uint16 named by `names`; a value it does not list reads and writes as "<prefix> 0x…". */
class NamedUint16Codec extends CustomCodec<string> {
    constructor(
        registry: PTPRegistry,
        readonly names: Readonly<Record<number, string>>,
        readonly kind: string,
        readonly prefix: string
    ) {
        super(registry)
    }
    encode(value: string): Uint8Array {
        const entry = Object.entries(this.names).find(([, name]) => name.toLowerCase() === String(value).toLowerCase())
        const raw = entry ? Number(entry[0]) : Number.parseInt(String(value).replace(/^.*0x/i, ''), 16)
        if (!Number.isFinite(raw)) throw new Error(`Unknown ${this.kind}: ${value}`)
        return this.baseCodecs.uint16.encode(raw)
    }
    decode(buffer: Uint8Array, offset = 0): { value: string; bytesRead: number } {
        const result = this.baseCodecs.uint16.decode(buffer, offset)
        return { value: this.names[result.value] ?? `${this.prefix} 0x${result.value.toString(16)}`, bytesRead: result.bytesRead }
    }
}
const namedUint16 = (names: Readonly<Record<number, string>>, kind: string, prefix: string) => (registry: PTPRegistry) =>
    new NamedUint16Codec(registry, names, kind, prefix)

class ApertureCodec extends CustomCodec<string> {
    encode(value: string): Uint8Array {
        const v = String(value).toLowerCase()
        const u16 = this.baseCodecs.uint16
        if (v === 'iris close') return u16.encode(0xfffd)
        if (v === '--') return u16.encode(0xfffe)
        if (v === 'nothing to display') return u16.encode(0xffff)
        return u16.encode(Math.round(parseAperture(value) * 100))
    }

    decode(buffer: Uint8Array, offset = 0): { value: string; bytesRead: number } {
        const u16 = this.baseCodecs.uint16
        const result = u16.decode(buffer, offset)
        const hexValue = result.value

        const decoded =
            hexValue === 0xfffd
                ? 'Iris Close'
                : hexValue === 0xfffe
                  ? '--'
                  : hexValue === 0xffff
                    ? 'nothing to display'
                    : `f/${hexValue / 100}`

        return { value: decoded, bytesRead: result.bytesRead }
    }
}

class ShutterSpeedCodec extends CustomCodec<string> {
    encode(value: string): Uint8Array {
        const [n, d] = parseShutter(value)
        const u32 = this.baseCodecs.uint32
        if (n === 0 && d === 0) return u32.encode(0x00000000)
        return u32.encode((n << 16) | d)
    }

    decode(buffer: Uint8Array, offset = 0): { value: string; bytesRead: number } {
        const u32 = this.baseCodecs.uint32
        const result = u32.decode(buffer, offset)
        const hexValue = result.value

        if (hexValue === 0x00000000) {
            return { value: 'BULB', bytesRead: result.bytesRead }
        }

        const numerator = (hexValue >> 16) & 0xffff
        const denominator = hexValue & 0xffff

        let decoded: string
        if (numerator === 1) {
            decoded = `1/${denominator}`
        } else if (denominator === 0x000a) {
            const seconds = numerator / 10
            if (seconds === Math.floor(seconds)) {
                decoded = `${Math.floor(seconds)}"`
            } else {
                decoded = `${seconds}"`
            }
        } else {
            decoded = `${numerator}/${denominator}`
        }

        return { value: decoded, bytesRead: result.bytesRead }
    }
}

/**
 * ShutterAngle (0xD00E): thousandths of a degree (180000 is 180°, 172800 is 172.8°), the SDK's
 * CrDeviceProperty_ShutterAngle scale. An FX2 in movie mode with its shutter set to angle reports
 * 180000 here with 19 choices from 360° to 5.6°, while ShutterSpeed reads "no value" (2026-12-15).
 */
class ShutterAngleCodec extends CustomCodec<string> {
    encode(value: string): Uint8Array {
        const degrees = Number(String(value).trim().replace(/\s*(°|deg|degrees)$/i, ''))
        if (!Number.isFinite(degrees) || degrees <= 0 || degrees > 360) throw new Error(`Invalid shutter angle: ${value}`)
        return this.baseCodecs.uint32.encode(Math.round(degrees * 1000))
    }

    decode(buffer: Uint8Array, offset = 0): { value: string; bytesRead: number } {
        const result = this.baseCodecs.uint32.decode(buffer, offset)
        return { value: `${result.value / 1000}°`, bytesRead: result.bytesRead }
    }
}

class IsoCodec extends CustomCodec<string> {
    encode(value: string): Uint8Array {
        return this.baseCodecs.uint32.encode(sonyIsoRaw(value))
    }

    decode(buffer: Uint8Array, offset = 0): { value: string; bytesRead: number } {
        const u32 = this.baseCodecs.uint32
        const result = u32.decode(buffer, offset)
        return { value: sonyIsoLabel(result.value), bytesRead: result.bytesRead }
    }
}

class ExposureValueCodec extends CustomCodec<string> {
    encode(value: string): Uint8Array {
        const i16 = this.baseCodecs.int16
        return i16.encode(Math.round(parseFloat(value) * 1000))
    }

    decode(buffer: Uint8Array, offset = 0): { value: string; bytesRead: number } {
        const i16 = this.baseCodecs.int16
        const result = i16.decode(buffer, offset)
        const decoded = result.value / 1000
        return { value: `${decoded < 0 ? '-' : '+'}${Math.abs(decoded)} EV`, bytesRead: result.bytesRead }
    }
}

class SonyZoomPositionCodec extends CustomCodec<number> {
    encode(value: number): Uint8Array {
        if (!Number.isFinite(value) || value < 0) {
            throw new Error(`Sony zoom position must be a non-negative number, received ${value}`)
        }
        return this.baseCodecs.uint32.encode(Math.round(value * 1_000_000))
    }

    decode(buffer: Uint8Array, offset = 0): { value: number; bytesRead: number } {
        const result = this.baseCodecs.uint32.decode(buffer, offset)
        return { value: result.value / 1_000_000, bytesRead: result.bytesRead }
    }
}

export const WhiteBalance = sonyProperty(0x5005, 'WhiteBalance', 'Sony white-balance mode.', UINT16, 'GetSet', sonyEnum('uint16', [
    { value: 0x0002, name: 'Auto', description: 'Automatic white balance' },
    { value: 0x0004, name: 'Daylight', description: 'Daylight' },
    { value: 0x8011, name: 'Shade', description: 'Shade' },
    { value: 0x8010, name: 'Cloudy', description: 'Cloudy' },
    { value: 0x0006, name: 'Tungsten', description: 'Tungsten / incandescent' },
    { value: 0x8001, name: 'Fluorescent Warm White', description: 'Warm-white fluorescent' },
    { value: 0x8002, name: 'Fluorescent Cool White', description: 'Cool-white fluorescent' },
    { value: 0x8003, name: 'Fluorescent Day White', description: 'Day-white fluorescent' },
    { value: 0x8004, name: 'Fluorescent Daylight', description: 'Daylight fluorescent' },
    { value: 0x0007, name: 'Flash', description: 'Flash' },
    { value: 0x8030, name: 'Underwater Auto', description: 'Underwater automatic' },
    { value: 0x8012, name: 'Color Temperature', description: 'Explicit color temperature' },
    { value: 0x8020, name: 'Custom 1', description: 'Custom white-balance preset 1' },
    { value: 0x8021, name: 'Custom 2', description: 'Custom white-balance preset 2' },
    { value: 0x8022, name: 'Custom 3', description: 'Custom white-balance preset 3' },
    { value: 0x8023, name: 'Custom', description: 'Custom white-balance preset' },
]))

export const FocusMode = sonyProperty(0x500a, 'FocusMode', 'Sony focus mode.', UINT16, 'GetSet', sonyEnum('uint16', [
    { value: 0x0001, name: 'Manual', description: 'Manual focus' },
    { value: 0x0002, name: 'AF-S', description: 'Single-shot autofocus' },
    { value: 0x8004, name: 'AF-C', description: 'Continuous autofocus' },
    { value: 0x8005, name: 'AF-A', description: 'Automatic AF-S / AF-C selection' },
    { value: 0x8006, name: 'DMF', description: 'Direct manual focus' },
    { value: 0x8007, name: 'Manual Reverse', description: 'Reverse manual focus' },
    { value: 0x8008, name: 'AF-D', description: 'Depth-map assisted autofocus' },
    { value: 0x8009, name: 'Preset Focus', description: 'Preset focus' },
]))

// Sony autofocus area (PTP 0xd22c), as listed in Sony's Camera Control PTP 3 reference. Unknown
// areas still decode to "Area 0x…" so a newer body reports rather than fails.
export const SONY_FOCUS_AREA_NAMES = {
    0x0001: 'Wide',
    0x0002: 'Zone',
    0x0003: 'Center',
    0x0101: 'Flexible Spot S',
    0x0102: 'Flexible Spot M',
    0x0103: 'Flexible Spot L',
    0x0104: 'Expand Flexible Spot',
    0x0105: 'Flexible Spot',
    0x0106: 'Flexible Spot XS',
    0x0107: 'Flexible Spot XL',
    0x1101: 'Flexible Spot Free Size 1',
    0x1102: 'Flexible Spot Free Size 2',
    0x1103: 'Flexible Spot Free Size 3',
    0x0201: 'Lock on AF Wide',
    0x0202: 'Lock on AF Zone',
    0x0203: 'Lock on AF Center',
    0x0204: 'Lock on AF Flexible Spot S',
    0x0205: 'Lock on AF Flexible Spot M',
    0x0206: 'Lock on AF Flexible Spot L',
    0x0207: 'Lock on AF Expand Flexible Spot',
    0x0208: 'Lock on AF Flexible Spot',
    0x0209: 'Lock on AF Flexible Spot XS',
    0x020a: 'Lock on AF Flexible Spot XL',
    0x1201: 'Lock on AF Flexible Spot Free Size 1',
    0x1202: 'Lock on AF Flexible Spot Free Size 2',
    0x1203: 'Lock on AF Flexible Spot Free Size 3',
    // Not in the PTP 3 reference; reported by older bodies.
    0x0301: 'Tracking Flexible Spot S',
    0x0302: 'Tracking Flexible Spot M',
    0x0303: 'Tracking Flexible Spot L',
    0x0304: 'Tracking Expand Flexible Spot',
} as const satisfies Record<number, string>
export type SonyFocusAreaName = (typeof SONY_FOCUS_AREA_NAMES)[keyof typeof SONY_FOCUS_AREA_NAMES]
export const FocusArea = sonyProperty(
    0xd22c, 'FocusArea', 'Sony autofocus area mode.', UINT16, 'GetSet',
    namedUint16(SONY_FOCUS_AREA_NAMES, 'focus area', 'Area')
)

export const CompressionSetting = sonyProperty(0x5004, 'CompressionSetting', 'Sony still-image recording format and JPEG/HEIF quality.', UINT8, 'GetSet', sonyEnum('uint8', [
    { value: 0x01, name: 'JPEG Light', description: 'JPEG Light' },
    { value: 0x02, name: 'JPEG Standard', description: 'JPEG Standard' },
    { value: 0x03, name: 'JPEG Fine', description: 'JPEG Fine' },
    { value: 0x04, name: 'JPEG Extra Fine', description: 'JPEG Extra Fine' },
    { value: 0x10, name: 'RAW', description: 'RAW' },
    { value: 0x11, name: 'RAW+JPEG Light', description: 'RAW plus JPEG Light' },
    { value: 0x12, name: 'RAW+JPEG Standard', description: 'RAW plus JPEG Standard' },
    { value: 0x13, name: 'RAW+JPEG Fine', description: 'RAW plus JPEG Fine' },
    { value: 0x14, name: 'RAW+JPEG Extra Fine', description: 'RAW plus JPEG Extra Fine' },
    { value: 0x31, name: 'HEIF Light', description: 'HEIF Light' },
    { value: 0x32, name: 'HEIF Standard', description: 'HEIF Standard' },
    { value: 0x33, name: 'HEIF Fine', description: 'HEIF Fine' },
    { value: 0x34, name: 'HEIF Extra Fine', description: 'HEIF Extra Fine' },
    { value: 0x41, name: 'RAW+HEIF Light', description: 'RAW plus HEIF Light' },
    { value: 0x42, name: 'RAW+HEIF Standard', description: 'RAW plus HEIF Standard' },
    { value: 0x43, name: 'RAW+HEIF Fine', description: 'RAW plus HEIF Fine' },
    { value: 0x44, name: 'RAW+HEIF Extra Fine', description: 'RAW plus HEIF Extra Fine' },
]))

export const SonyImageSize = sonyProperty(0xd203, 'SonyImageSize', 'Sony still-image size.', UINT8, 'GetSet', sonyEnum('uint8', [
    { value: 0x01, name: 'Large', description: 'Large' },
    { value: 0x02, name: 'Medium', description: 'Medium' },
    { value: 0x03, name: 'Small', description: 'Small' },
]))

export const AspectRatio = sonyProperty(0xd211, 'AspectRatio', 'Sony still-image aspect ratio.', UINT8, 'GetSet', sonyEnum('uint8', [
    { value: 0x01, name: '3:2', description: '3:2' },
    { value: 0x02, name: '16:9', description: '16:9' },
    { value: 0x03, name: '4:3', description: '4:3' },
    { value: 0x04, name: '1:1', description: '1:1' },
]))

export const ColorTemperature = sonyProperty(
    0xd20f, 'ColorTemperature', 'Sony white-balance color temperature in kelvin.', UINT16, 'GetSet',
    baseCodecs.uint16
)

/**
 * Sony Camera Control PTP 3 Reference (2026-06), "Creative Look" 0xD0FA. Named in Slate's
 * canonical look spelling; custom looks are 0x0100 plus their number.
 */
export const CreativeLook = sonyProperty(0xd0fa, 'CreativeLook', 'Sony Creative Look.', UINT16, 'GetSet', sonyEnum('uint16', [
    { value: 0x0001, name: 'Standard', description: 'ST' },
    { value: 0x0002, name: 'Portrait', description: 'PT' },
    { value: 0x0003, name: 'Neutral', description: 'NT' },
    { value: 0x0004, name: 'Vivid', description: 'VV' },
    { value: 0x0005, name: 'Vivid 2', description: 'VV2' },
    { value: 0x0006, name: 'Film', description: 'FL' },
    { value: 0x0007, name: 'Instant', description: 'IN' },
    { value: 0x0008, name: 'Soft highkey', description: 'SH' },
    { value: 0x0009, name: 'Monochrome', description: 'BW (black and white)' },
    { value: 0x000a, name: 'Sepia', description: 'SE' },
    { value: 0x000b, name: 'Film 2', description: 'FL2' },
    { value: 0x000c, name: 'Film 3', description: 'FL3' },
    { value: 0x0101, name: 'Custom look 1', description: 'Custom Look 1' },
    { value: 0x0102, name: 'Custom look 2', description: 'Custom Look 2' },
    { value: 0x0103, name: 'Custom look 3', description: 'Custom Look 3' },
    { value: 0x0104, name: 'Custom look 4', description: 'Custom Look 4' },
    { value: 0x0105, name: 'Custom look 5', description: 'Custom Look 5' },
    { value: 0x0106, name: 'Custom look 6', description: 'Custom Look 6' },
]))

/** Sony Camera Control PTP 3 Reference (2026-06), "Creative Style" 0xD240, on bodies before Creative Look. */
export const CreativeStyle = sonyProperty(0xd240, 'CreativeStyle', 'Sony Creative Style.', UINT8, 'GetSet', sonyEnum('uint8', [
    { value: 0x01, name: 'Standard', description: 'Standard' },
    { value: 0x02, name: 'Vivid', description: 'Vivid' },
    { value: 0x03, name: 'Portrait', description: 'Portrait' },
    { value: 0x04, name: 'Landscape', description: 'Landscape' },
    { value: 0x05, name: 'Sunset', description: 'Sunset' },
    { value: 0x06, name: 'Monochrome', description: 'B/W (black and white)' },
    { value: 0x07, name: 'Light', description: 'Light' },
    { value: 0x08, name: 'Neutral', description: 'Neutral' },
    { value: 0x09, name: 'Clear', description: 'Clear' },
    { value: 0x0a, name: 'Deep', description: 'Deep' },
    { value: 0x0b, name: 'Night view', description: 'Night View' },
    { value: 0x0c, name: 'Autumn leaves', description: 'Autumn Leaves' },
    { value: 0x0d, name: 'Sepia', description: 'Sepia' },
    { value: 0x0e, name: 'Creative box 1', description: 'Creative BOX1' },
    { value: 0x0f, name: 'Creative box 2', description: 'Creative BOX2' },
    { value: 0x10, name: 'Creative box 3', description: 'Creative BOX3' },
    { value: 0x11, name: 'Creative box 4', description: 'Creative BOX4' },
    { value: 0x12, name: 'Creative box 5', description: 'Creative BOX5' },
    { value: 0x13, name: 'Creative box 6', description: 'Creative BOX6' },
]))

/** Sony Camera Control PTP 3 Reference (2026-06), "Picture Profile" 0xD23F: the video gamma preset. */
export const PictureProfile = sonyProperty(0xd23f, 'PictureProfile', 'Sony Picture Profile.', UINT8, 'GetSet', sonyEnum('uint8', [
    { value: 0x00, name: 'Off', description: 'Picture Profile off' },
    { value: 0x01, name: 'PP1', description: 'Picture Profile 1' },
    { value: 0x02, name: 'PP2', description: 'Picture Profile 2' },
    { value: 0x03, name: 'PP3', description: 'Picture Profile 3' },
    { value: 0x04, name: 'PP4', description: 'Picture Profile 4' },
    { value: 0x05, name: 'PP5', description: 'Picture Profile 5' },
    { value: 0x06, name: 'PP6', description: 'Picture Profile 6' },
    { value: 0x07, name: 'PP7', description: 'Picture Profile 7' },
    { value: 0x08, name: 'PP8', description: 'Picture Profile 8' },
    { value: 0x09, name: 'PP9', description: 'Picture Profile 9' },
    { value: 0x0a, name: 'PP10', description: 'Picture Profile 10' },
    { value: 0x0b, name: 'PP11', description: 'Picture Profile 11' },
    { value: 0x41, name: 'PP LUT 1', description: 'Picture Profile LUT 1' },
    { value: 0x42, name: 'PP LUT 2', description: 'Picture Profile LUT 2' },
    { value: 0x43, name: 'PP LUT 3', description: 'Picture Profile LUT 3' },
    { value: 0x44, name: 'PP LUT 4', description: 'Picture Profile LUT 4' },
]))

export const ZoomPosition = sonyProperty(
    0xd214, 'ZoomPosition', 'Sony lens zoom/focal position reported in millimetres.', UINT32, 'Get',
    (registry: PTPRegistry) => new SonyZoomPositionCodec(registry)
)

export const StillFileFormat = sonyProperty(0xd253, 'StillFileFormat', 'Sony still-image file format used by current protocol-v3 bodies.', UINT8, 'GetSet', sonyEnum('uint8', [
    { value: 0x01, name: 'RAW', description: 'RAW' },
    { value: 0x02, name: 'RAW+JPEG', description: 'RAW plus JPEG' },
    { value: 0x03, name: 'JPEG', description: 'JPEG' },
]))

export const JpegQuality = sonyProperty(0xd252, 'JpegQuality', 'Sony JPEG quality for protocol-v3 bodies.', UINT8, 'GetSet', sonyEnum('uint8', [
    { value: 0x01, name: 'Extra Fine', description: 'Extra Fine' },
    { value: 0x02, name: 'Fine', description: 'Fine' },
    { value: 0x03, name: 'Standard', description: 'Standard' },
    { value: 0x04, name: 'Light', description: 'Light' },
]))

export const MovieFileFormat = sonyProperty(0xd241, 'MovieFileFormat', 'Sony movie codec/container family.', UINT8, 'GetSet', sonyEnum('uint8', [
    { value: 0x03, name: 'AVCHD', description: 'AVCHD' },
    { value: 0x08, name: 'XAVC S 4K', description: 'XAVC S 4K' },
    { value: 0x09, name: 'XAVC S HD', description: 'XAVC S HD' },
    { value: 0x0a, name: 'XAVC HS 8K', description: 'XAVC HS 8K' },
    { value: 0x0b, name: 'XAVC HS 4K', description: 'XAVC HS 4K' },
    { value: 0x0c, name: 'XAVC S 4K (modern)', description: 'XAVC S 4K on newer Sony bodies' },
    { value: 0x0d, name: 'XAVC S HD (modern)', description: 'XAVC S HD on newer Sony bodies' },
    { value: 0x0e, name: 'XAVC S-I 4K', description: 'XAVC S-I 4K' },
    { value: 0x0f, name: 'XAVC S-I HD', description: 'XAVC S-I HD' },
]))

export const MovieRecordingSetting = sonyProperty(0xd242, 'MovieRecordingSetting', 'Sony movie recording setting (bitrate, chroma sampling and bit depth), per the Camera Control PTP 3 reference.', UINT16, 'GetSet', sonyEnum('uint16', [
    { value: 0x01, name: '60p 50M · XAVC S', description: '60p 50M · XAVC S' },
    { value: 0x02, name: '30p 50M · XAVC S', description: '30p 50M · XAVC S' },
    { value: 0x03, name: '24p 50M · XAVC S', description: '24p 50M · XAVC S' },
    { value: 0x04, name: '50p 50M · XAVC S', description: '50p 50M · XAVC S' },
    { value: 0x05, name: '25p 50M · XAVC S', description: '25p 50M · XAVC S' },
    { value: 0x06, name: '60i 24M (FX) · AVCHD', description: '60i 24M (FX) · AVCHD' },
    { value: 0x07, name: '50i 24M (FX) · AVCHD', description: '50i 24M (FX) · AVCHD' },
    { value: 0x08, name: '60i 17M (FH) · AVCHD', description: '60i 17M (FH) · AVCHD' },
    { value: 0x09, name: '50i 17M (FH) · AVCHD', description: '50i 17M (FH) · AVCHD' },
    { value: 0x0a, name: '60p 28M (PS) · AVCHD', description: '60p 28M (PS) · AVCHD' },
    { value: 0x0b, name: '50p 28M (PS) · AVCHD', description: '50p 28M (PS) · AVCHD' },
    { value: 0x0c, name: '24p 24M (FX) · AVCHD', description: '24p 24M (FX) · AVCHD' },
    { value: 0x0d, name: '25p 24M (FX) · AVCHD', description: '25p 24M (FX) · AVCHD' },
    { value: 0x0e, name: '24p 17M (FH) · AVCHD', description: '24p 17M (FH) · AVCHD' },
    { value: 0x0f, name: '25p 17M (FH) · AVCHD', description: '25p 17M (FH) · AVCHD' },
    { value: 0x10, name: '720 120p 50M · XAVC S', description: '720 120p 50M · XAVC S' },
    { value: 0x11, name: '720 100p 50M · XAVC S', description: '720 100p 50M · XAVC S' },
    { value: 0x12, name: '1080 30p 16M · MP4', description: '1080 30p 16M · MP4' },
    { value: 0x13, name: '1080 25p 16M · MP4', description: '1080 25p 16M · MP4' },
    { value: 0x14, name: '720 30p 6M · MP4', description: '720 30p 6M · MP4' },
    { value: 0x15, name: '720 25p 6M · MP4', description: '720 25p 6M · MP4' },
    { value: 0x16, name: '1080 60p 28M · MP4', description: '1080 60p 28M · MP4' },
    { value: 0x17, name: '1080 50p 28M · MP4', description: '1080 50p 28M · MP4' },
    { value: 0x18, name: '60p 25M · XAVC S HD', description: '60p 25M · XAVC S HD' },
    { value: 0x19, name: '50p 25M · XAVC S HD', description: '50p 25M · XAVC S HD' },
    { value: 0x1a, name: '30p 16M · XAVC S HD', description: '30p 16M · XAVC S HD' },
    { value: 0x1b, name: '25p 16M · XAVC S HD', description: '25p 16M · XAVC S HD' },
    { value: 0x1c, name: '1080 120p 100M · XAVC S HD', description: '1080 120p 100M · XAVC S HD' },
    { value: 0x1d, name: '1080 100p 100M · XAVC S HD', description: '1080 100p 100M · XAVC S HD' },
    { value: 0x1e, name: '1080 120p 60M · XAVC S HD', description: '1080 120p 60M · XAVC S HD' },
    { value: 0x1f, name: '1080 100p 60M · XAVC S HD', description: '1080 100p 60M · XAVC S HD' },
    { value: 0x20, name: '30p 100M · XAVC S 4K', description: '30p 100M · XAVC S 4K' },
    { value: 0x21, name: '25p 100M · XAVC S 4K', description: '25p 100M · XAVC S 4K' },
    { value: 0x22, name: '24p 100M · XAVC S 4K', description: '24p 100M · XAVC S 4K' },
    { value: 0x23, name: '30p 60M · XAVC S 4K', description: '30p 60M · XAVC S 4K' },
    { value: 0x24, name: '25p 60M · XAVC S 4K', description: '25p 60M · XAVC S 4K' },
    { value: 0x25, name: '24p 60M · XAVC S 4K', description: '24p 60M · XAVC S 4K' },
    { value: 0x26, name: '600M 4:2:2 10-bit', description: '600M 4:2:2 10-bit' },
    { value: 0x27, name: '500M 4:2:2 10-bit', description: '500M 4:2:2 10-bit' },
    { value: 0x28, name: '400M 4:2:0 10-bit', description: '400M 4:2:0 10-bit' },
    { value: 0x29, name: '300M 4:2:2 10-bit', description: '300M 4:2:2 10-bit' },
    { value: 0x2a, name: '280M 4:2:2 10-bit', description: '280M 4:2:2 10-bit' },
    { value: 0x2b, name: '250M 4:2:2 10-bit', description: '250M 4:2:2 10-bit' },
    { value: 0x2c, name: '240M 4:2:2 10-bit', description: '240M 4:2:2 10-bit' },
    { value: 0x2d, name: '222M 4:2:2 10-bit', description: '222M 4:2:2 10-bit' },
    { value: 0x2e, name: '200M 4:2:2 10-bit', description: '200M 4:2:2 10-bit' },
    { value: 0x2f, name: '200M 4:2:0 10-bit', description: '200M 4:2:0 10-bit' },
    { value: 0x30, name: '200M 4:2:0 8-bit', description: '200M 4:2:0 8-bit' },
    { value: 0x31, name: '185M 4:2:2 10-bit', description: '185M 4:2:2 10-bit' },
    { value: 0x32, name: '150M 4:2:0 10-bit', description: '150M 4:2:0 10-bit' },
    { value: 0x33, name: '150M 4:2:0 8-bit', description: '150M 4:2:0 8-bit' },
    { value: 0x34, name: '140M 4:2:2 10-bit', description: '140M 4:2:2 10-bit' },
    { value: 0x35, name: '111M 4:2:2 10-bit', description: '111M 4:2:2 10-bit' },
    { value: 0x36, name: '100M 4:2:2 10-bit', description: '100M 4:2:2 10-bit' },
    { value: 0x37, name: '100M 4:2:0 10-bit', description: '100M 4:2:0 10-bit' },
    { value: 0x38, name: '100M 4:2:0 8-bit', description: '100M 4:2:0 8-bit' },
    { value: 0x39, name: '93M 4:2:2 10-bit', description: '93M 4:2:2 10-bit' },
    { value: 0x3a, name: '89M 4:2:2 10-bit', description: '89M 4:2:2 10-bit' },
    { value: 0x3b, name: '75M 4:2:0 10-bit', description: '75M 4:2:0 10-bit' },
    { value: 0x3c, name: '60M 4:2:0 8-bit', description: '60M 4:2:0 8-bit' },
    { value: 0x3d, name: '50M 4:2:2 10-bit', description: '50M 4:2:2 10-bit' },
    { value: 0x3e, name: '50M 4:2:0 10-bit', description: '50M 4:2:0 10-bit' },
    { value: 0x3f, name: '50M 4:2:0 8-bit', description: '50M 4:2:0 8-bit' },
    { value: 0x40, name: '45M 4:2:0 10-bit', description: '45M 4:2:0 10-bit' },
    { value: 0x41, name: '30M 4:2:0 10-bit', description: '30M 4:2:0 10-bit' },
    { value: 0x42, name: '25M 4:2:0 8-bit', description: '25M 4:2:0 8-bit' },
    { value: 0x43, name: '16M 4:2:0 8-bit', description: '16M 4:2:0 8-bit' },
    { value: 0x44, name: '520M 4:2:2 10-bit', description: '520M 4:2:2 10-bit' },
    { value: 0x45, name: '260M 4:2:2 10-bit', description: '260M 4:2:2 10-bit' },
]))

export const SubjectRecognitionInAF = sonyProperty(0xd157, 'SubjectRecognitionInAF', 'Sony subject recognition (face and eye detection) in AF.', UINT8, 'GetSet', sonyEnum('uint8', [
    { value: 0x01, name: 'Off', description: 'Off' },
    { value: 0x02, name: 'On', description: 'On' },
]))

export const RecognitionTarget = sonyProperty(0xd158, 'RecognitionTarget', 'Sony subject recognition target.', UINT16, 'GetSet', sonyEnum('uint16', [
    { value: 0x01, name: 'Person', description: 'Person' },
    { value: 0x02, name: 'Animal + Bird', description: 'Animal + Bird' },
    { value: 0x03, name: 'Animal', description: 'Animal' },
    { value: 0x04, name: 'Bird', description: 'Bird' },
    { value: 0x05, name: 'Insect', description: 'Insect' },
    { value: 0x06, name: 'Car/Train', description: 'Car/Train' },
    { value: 0x07, name: 'Plane', description: 'Plane' },
    { value: 0xffff, name: 'Auto', description: 'Auto' },
]))

export const RightLeftEyeSelect = sonyProperty(0xd159, 'RightLeftEyeSelect', 'Sony right/left eye select for subject recognition.', UINT8, 'GetSet', sonyEnum('uint8', [
    { value: 0x01, name: 'Auto', description: 'Auto' },
    { value: 0x02, name: 'Right Eye', description: 'Right Eye' },
    { value: 0x03, name: 'Left Eye', description: 'Left Eye' },
]))

/**
 * Pre-AF (0xD1AF): focus before a half-press, Canon's "Continuous AF". SDK CrPreAF names 1 Off, 2 On; the a6700
 * and FX2 offer both over PTP (UINT8, 2026-12-02).
 */
export const PreAF = sonyProperty(0xd1af, 'PreAF', 'Sony Pre-AF: focus before a half-press.', UINT8, 'GetSet', sonyEnum('uint8', [
    { value: 0x01, name: 'Off', description: 'Off' },
    { value: 0x02, name: 'On', description: 'On' },
]))

/**
 * Movie audio recording (0xD0D2), UINT8, choices 1 and 0 on the a6700 and FX2. SDK CrAudioRecording names
 * 0 Off and 1 On; an FX2 clip at each was checked for its audio track and samples (2026-12-02).
 */
export const AudioRecording = sonyProperty(0xd0d2, 'AudioRecording', 'Sony movie audio recording.', UINT8, 'GetSet', sonyEnum('uint8', [
    { value: 0x00, name: 'Off', description: 'Off' },
    { value: 0x01, name: 'On', description: 'On' },
]))

/**
 * RAW file type (0xD288), UINT8. PTP values are not the SDK's CrRAWFileCompressionType numbers: an a6700 offers
 * PTP 1 and 6 where the SDK reports 1 and 2. Names come from the ARW files themselves (ExifTool RAWFileType),
 * one photo at each value (2026-12-02); a value not yet checked that way reads as unrecognized and is never written.
 */
export const RawFileCompressionType = sonyProperty(0xd288, 'RawFileCompressionType', 'Sony RAW file type (compression).', UINT8, 'GetSet', sonyEnum('uint8', [
    { value: 0x01, name: 'Compressed', description: 'Compressed RAW' },
    // FX2: separate ARWs captured and read back via ExifTool at each setting (2026-12-12).
    { value: 0x02, name: 'Lossless (L)', description: 'Lossless compressed RAW, large' },
    { value: 0x03, name: 'Lossless (M)', description: 'Lossless compressed RAW, medium' },
    { value: 0x04, name: 'Lossless (S)', description: 'Lossless compressed RAW, small' },
    { value: 0x05, name: 'Uncompressed', description: 'Uncompressed RAW' },
    { value: 0x06, name: 'Lossless', description: 'Lossless compressed RAW' },
]))

/**
 * SteadyShot, photo (0xD0D9) and movie (0xD0DA), and the shutter type (0xD0DF): UINT8, the SDK's CrImageStabilizationSteadyShot,
 * CrImageStabilizationSteadyShotMovie and CrShutterType numbers, which an FX2 reads identically over PTP and the SDK (2026-12-03).
 */
export const ImageStabilizationSteadyShot = sonyProperty(0xd0d9, 'ImageStabilizationSteadyShot', 'Sony SteadyShot (photo).', UINT8, 'GetSet', sonyEnum('uint8', [
    { value: 0x01, name: 'Off', description: 'Off' },
    { value: 0x02, name: 'On', description: 'On' },
]))
export const MovieImageStabilizationSteadyShot = sonyProperty(0xd0da, 'MovieImageStabilizationSteadyShot', 'Sony SteadyShot (movie).', UINT8, 'GetSet', sonyEnum('uint8', [
    { value: 0x01, name: 'Off', description: 'Off' },
    { value: 0x02, name: 'Standard', description: 'Standard' },
    { value: 0x03, name: 'Active', description: 'Active' },
    { value: 0x04, name: 'Dynamic Active', description: 'Dynamic active' },
]))
// libgphoto2 Sony SilentMode; the FX2 reports and restores 2 (On) / 1 (Off).
export const SilentMode = sonyProperty(0xd0db, 'SilentMode', 'Silent shooting.', UINT8, 'GetSet', sonyEnum('uint8', [
    { value: 0x01, name: 'Off', description: 'Off' },
    { value: 0x02, name: 'On', description: 'On' },
]))
export const ShutterType = sonyProperty(0xd0df, 'ShutterType', 'Sony shutter type.', UINT8, 'GetSet', sonyEnum('uint8', [
    { value: 0x01, name: 'Auto', description: 'Auto' },
    { value: 0x02, name: 'Mechanical', description: 'Mechanical shutter' },
    { value: 0x03, name: 'Electronic', description: 'Electronic shutter' },
]))
/** Audio input master level (0xE050), UINT16; its range is the body's own (an FX2: 0 to 31). */
export const AudioInputMasterLevel = sonyProperty(0xe050, 'AudioInputMasterLevel', 'Sony audio recording level.', UINT16, 'GetSet', baseCodecs.uint16)

/** The lens focus position (0xE043, UINT16, read-only): 0 and 0xFFFF are the two ends of its travel. */
export const FocusPositionCurrentValue = sonyProperty(0xe043, 'FocusPositionCurrentValue', 'Sony current focus position (0 to 0xFFFF).', UINT16, 'Get', baseCodecs.uint16)

export const FaceEyeFrameDisplay = sonyProperty(0xd1b8, 'FaceEyeFrameDisplay', 'Sony face/eye frame display.', UINT8, 'GetSet', sonyEnum('uint8', [
    { value: 0x01, name: 'OFF', description: 'OFF' },
    { value: 0x02, name: 'ON', description: 'ON' },
]))

export const MovieRecordingFrameRate = sonyProperty(0xd286, 'MovieRecordingFrameRate', 'Sony movie recording frame rate, per the Camera Control PTP 3 reference.', UINT8, 'GetSet', sonyEnum('uint8', [
    { value: 0x01, name: '120p', description: '120p' },
    { value: 0x02, name: '100p', description: '100p' },
    { value: 0x03, name: '60p', description: '60p' },
    { value: 0x04, name: '50p', description: '50p' },
    { value: 0x05, name: '30p', description: '30p' },
    { value: 0x06, name: '25p', description: '25p' },
    { value: 0x07, name: '24p', description: '24p' },
    { value: 0x08, name: '23.98p', description: '23.98p' },
    { value: 0x09, name: '29.97p', description: '29.97p' },
    { value: 0x0a, name: '59.94p', description: '59.94p' },
    { value: 0x0b, name: '19.98p', description: '19.98p' },
    { value: 0x0c, name: '14.99p', description: '14.99p' },
    { value: 0x0d, name: '12.50p', description: '12.50p' },
    { value: 0x0e, name: '12.00p', description: '12.00p' },
    { value: 0x0f, name: '11.99p', description: '11.99p' },
    { value: 0x10, name: '10.00p', description: '10.00p' },
    { value: 0x11, name: '9.99p', description: '9.99p' },
    { value: 0x12, name: '6.00p', description: '6.00p' },
    { value: 0x13, name: '5.99p', description: '5.99p' },
    { value: 0x14, name: '5.00p', description: '5.00p' },
    { value: 0x15, name: '4.995p', description: '4.995p' },
    { value: 0x16, name: '24.00p', description: '24.00p' },
    { value: 0x17, name: '119.88p', description: '119.88p' },
    { value: 0x41, name: '120i', description: '120i' },
    { value: 0x42, name: '100i', description: '100i' },
    { value: 0x43, name: '60i', description: '60i' },
    { value: 0x44, name: '50i', description: '50i' },
    { value: 0x45, name: '30i', description: '30i' },
    { value: 0x46, name: '25i', description: '25i' },
]))

export const DateTimeSetting = sonyProperty(
    0xd223, 'DateTimeSetting',
    'Sets the camera clock (write-only). ISO 8601 "YYYYMMDDThhmmss.s±hhmm"; valid from 2016-01-01. The result arrives as SDIE_DateTimeSettingResult.',
    getDatatypeByName('STR')!.code, 'GetSet',
    (registry: PTPRegistry) => registry.codecs.string
)

export const MovieRecordingState = sonyProperty(0xd21d, 'MovieRecordingState', 'Sony movie-recording state.', UINT8, 'Get', sonyEnum('uint8', [
    { value: 0, name: 'Idle', description: 'Not recording' },
    { value: 1, name: 'Recording', description: 'Recording' },
    { value: 2, name: 'RecordingFailed', description: 'Recording failed' },
    { value: 3, name: 'IntervalRecordingWaiting', description: 'Waiting for interval recording' },
]))

/**
 * Whether the body is shooting or showing its card (CrSDK CrDeviceProperty_CameraOperatingMode,
 * CrCameraOperatingMode Record 1, Playback 2). Read-only over PTP: a card read switches the body
 * to Playback, and leaving content-transfer mode does not switch it back.
 */
export const CameraOperatingMode = sonyProperty(0xd0bc, 'CameraOperatingMode', 'Sony camera operating mode: shooting (Record) or showing the card (Playback).', UINT8, 'Get', sonyEnum('uint8', [
    { value: 1, name: 'Record', description: 'Shooting' },
    { value: 2, name: 'Playback', description: 'Showing the card' },
]))

export const ZoomEnableStatus = sonyProperty(0xd25b, 'ZoomEnableStatus', 'Whether the attached lens/configuration accepts remote zoom.', UINT8, 'Get', sonyEnum('uint8', [
    { value: 0, name: 'Unavailable', description: 'Remote zoom unavailable' },
    { value: 1, name: 'Enabled', description: 'Remote zoom enabled' },
]))

export const ZoomScale = sonyProperty(0xd25c, 'ZoomScale', 'Sony zoom scale in thousandths.', UINT32, 'Get', baseCodecs.uint32)

export const ZoomBarInfo = sonyProperty(0xd25d, 'ZoomBarInfo', 'Sony packed zoom-bar position information.', UINT32, 'Get', baseCodecs.uint32)

export const ZoomSpeed = sonyProperty(0xd25e, 'ZoomSpeed', 'Current Sony remote zoom direction/speed.', INT8, 'Get', baseCodecs.int8)

export const ZoomSetting = sonyProperty(0xd25f, 'ZoomSetting', 'Sony zoom range/type setting.', UINT8, 'GetSet', sonyEnum('uint8', [
    { value: 1, name: 'Optical Zoom Only', description: 'Optical zoom only' },
    { value: 3, name: 'Clear Image Zoom', description: 'Optical plus Clear Image Zoom' },
    { value: 4, name: 'Digital Zoom', description: 'Optical plus digital zoom' },
]))

export const ZoomTypeStatus = sonyProperty(0xd260, 'ZoomTypeStatus', 'Active Sony zoom type.', UINT8, 'Get', sonyEnum('uint8', [
    { value: 1, name: 'Optical', description: 'Optical zoom' },
    { value: 2, name: 'Smart Zoom', description: 'Smart Zoom' },
    { value: 3, name: 'Clear Image Zoom', description: 'Clear Image Zoom' },
    { value: 4, name: 'Digital Zoom', description: 'Digital zoom' },
]))

export const Aperture = sonyProperty(0x5007, 'Aperture', 'Sony aperture (f-number).', UINT16, 'GetSet', (registry: PTPRegistry) => new ApertureCodec(registry))

export const ShutterSpeed = sonyProperty(
    0xd20d, 'ShutterSpeed', 'Sony shutter speed.', UINT32, 'GetSet',
    (registry: PTPRegistry) => new ShutterSpeedCodec(registry)
)

export const ShutterAngle = sonyProperty(
    0xd00e, 'ShutterAngle', 'Sony movie shutter angle.', UINT32, 'GetSet',
    (registry: PTPRegistry) => new ShutterAngleCodec(registry)
)

/** ShutterSpeed's "no value" pattern: what a body reports while its shutter is not a speed (set to angle). */
export const SONY_SHUTTER_SPEED_NO_VALUE = 0xffffffff

export const Iso = sonyProperty(0xd21e, 'Iso', 'Sony ISO sensitivity.', UINT32, 'GetSet', (registry: PTPRegistry) => new IsoCodec(registry))

export const GainControlSetting = sonyProperty(0xd01c, 'GainControlSetting', 'ISO auto/manual switch in Sony Flexible Exposure mode.', UINT8, 'GetSet', sonyEnum('uint8', [
    { value: 1, name: 'Auto', description: 'Automatic ISO sensitivity' },
    { value: 2, name: 'Manual', description: 'Manually selected ISO sensitivity' },
]))

export const MeteredExposure = sonyProperty(
    0xd1b5, 'MeteredExposure', 'AKA Metered Manual Level - Get the metered manual level.', INT16, 'GetSet',
    (registry: PTPRegistry) => new ExposureValueCodec(registry)
)

export const ExposureCompensation = sonyProperty(
    0x5010, 'ExposureCompensation', 'Sony exposure compensation. The same property as ExposureBiasCompensation, under a second name.', INT16, 'GetSet',
    (registry: PTPRegistry) => new ExposureValueCodec(registry)
)

/** Overrides generic 0x5010 under its key: Sony reports thousandths of a stop (300 = +0.3 EV, verified on the ILCE-6700). */
export const ExposureBiasCompensation = sonyProperty(
    0x5010, 'ExposureBiasCompensation', 'Exposure bias compensation, decoded as EV.', INT16, 'GetSet',
    (registry: PTPRegistry) => new ExposureValueCodec(registry)
)

/** Metering modes (PTP 0x500b) verified on the ILCE-6700 against the SDK's CrMeteringMode; others decode as "Mode 0x…". */
const SONY_METERING_MODE_NAMES: Record<number, string> = {
    0x8001: 'Multi',
    0x8002: 'Center',
    0x8003: 'Entire Screen Avg.',
    0x8004: 'Spot: Standard',
    0x8005: 'Spot: Large',
    0x8006: 'Highlight',
}
export const ExposureMeteringMode = sonyProperty(
    0x500b, 'ExposureMeteringMode', 'Sony exposure metering mode.', UINT16, 'GetSet',
    namedUint16(SONY_METERING_MODE_NAMES, 'metering mode', 'Mode')
)

/**
 * Overrides generic 0x500c. 0x0003 Fill, 0x8001 Slow Sync and 0x8003 Rear Sync were read back as SDK
 * CrFlashMode 3/5/6 on a flashless bench body; 0x0001/0x0002 follow the standard-PTP alignment.
 */
export const FlashMode = sonyProperty(0x500c, 'FlashMode', 'Sony flash mode.', UINT16, 'GetSet', sonyEnum('uint16', [
    { value: 0x0001, name: 'Auto', description: 'Autoflash' },
    { value: 0x0002, name: 'Off', description: 'Flash off' },
    { value: 0x0003, name: 'Fill', description: 'Fill-flash' },
    { value: 0x8001, name: 'Slow sync', description: 'Slow sync' },
    { value: 0x8003, name: 'Rear sync', description: 'Rear sync' },
]))

export const StillCaptureMode = sonyProperty(0x5013, 'StillCaptureMode', 'Sony drive mode.', UINT32, 'GetSet', sonyEnum('uint32', [
    { value: 0x00000001, name: 'Single', description: 'One frame per press' },
    { value: 0x00010002, name: 'Continuous high', description: 'Burst while the shutter is held: high' },
    { value: 0x00018010, name: 'Continuous high+', description: 'Burst while the shutter is held: high plus' },
    { value: 0x00018011, name: 'Continuous high live', description: 'Burst while the shutter is held: high live' },
    { value: 0x00018012, name: 'Continuous low', description: 'Burst while the shutter is held: low' },
    { value: 0x00018013, name: 'Continuous', description: 'Burst while the shutter is held' },
    { value: 0x00018014, name: 'Continuous speed priority', description: 'Burst while the shutter is held: speed priority' },
    { value: 0x00018015, name: 'Continuous mid', description: 'Burst while the shutter is held: mid' },
    { value: 0x00018016, name: 'Continuous mid live', description: 'Burst while the shutter is held: mid live' },
    { value: 0x00018017, name: 'Continuous low live', description: 'Burst while the shutter is held: low live' },
    { value: 0x00020003, name: 'Timelapse', description: 'Interval shooting' },
    { value: 0x00038003, name: 'Self-timer 5 s', description: 'Waits 5 seconds, then takes one frame' },
    { value: 0x00038004, name: 'Self-timer 10 s', description: 'Waits 10 seconds, then takes one frame' },
    { value: 0x00038005, name: 'Self-timer 2 s', description: 'Waits 2 seconds, then takes one frame' },
    {
        value: 0x0004c237,
        name: 'Continuous bracket 0.3 EV 2 frames +',
        description: 'Exposure bracket: 2 frames, 0.3 EV apart, in one burst, toward brighter',
    },
    {
        value: 0x0004c23f,
        name: 'Continuous bracket 0.3 EV 2 frames -',
        description: 'Exposure bracket: 2 frames, 0.3 EV apart, in one burst, toward darker',
    },
    {
        value: 0x00048337,
        name: 'Continuous bracket 0.3 EV 3 frames',
        description: 'Exposure bracket: 3 frames, 0.3 EV apart, in one burst',
    },
    {
        value: 0x00048537,
        name: 'Continuous bracket 0.3 EV 5 frames',
        description: 'Exposure bracket: 5 frames, 0.3 EV apart, in one burst',
    },
    {
        value: 0x00048737,
        name: 'Continuous bracket 0.3 EV 7 frames',
        description: 'Exposure bracket: 7 frames, 0.3 EV apart, in one burst',
    },
    {
        value: 0x00048937,
        name: 'Continuous bracket 0.3 EV 9 frames',
        description: 'Exposure bracket: 9 frames, 0.3 EV apart, in one burst',
    },
    {
        value: 0x0004c257,
        name: 'Continuous bracket 0.5 EV 2 frames +',
        description: 'Exposure bracket: 2 frames, 0.5 EV apart, in one burst, toward brighter',
    },
    {
        value: 0x0004c25f,
        name: 'Continuous bracket 0.5 EV 2 frames -',
        description: 'Exposure bracket: 2 frames, 0.5 EV apart, in one burst, toward darker',
    },
    {
        value: 0x00048357,
        name: 'Continuous bracket 0.5 EV 3 frames',
        description: 'Exposure bracket: 3 frames, 0.5 EV apart, in one burst',
    },
    {
        value: 0x00048557,
        name: 'Continuous bracket 0.5 EV 5 frames',
        description: 'Exposure bracket: 5 frames, 0.5 EV apart, in one burst',
    },
    {
        value: 0x00048757,
        name: 'Continuous bracket 0.5 EV 7 frames',
        description: 'Exposure bracket: 7 frames, 0.5 EV apart, in one burst',
    },
    {
        value: 0x00048957,
        name: 'Continuous bracket 0.5 EV 9 frames',
        description: 'Exposure bracket: 9 frames, 0.5 EV apart, in one burst',
    },
    {
        value: 0x0004c277,
        name: 'Continuous bracket 0.7 EV 2 frames +',
        description: 'Exposure bracket: 2 frames, 0.7 EV apart, in one burst, toward brighter',
    },
    {
        value: 0x0004c27f,
        name: 'Continuous bracket 0.7 EV 2 frames -',
        description: 'Exposure bracket: 2 frames, 0.7 EV apart, in one burst, toward darker',
    },
    {
        value: 0x00048377,
        name: 'Continuous bracket 0.7 EV 3 frames',
        description: 'Exposure bracket: 3 frames, 0.7 EV apart, in one burst',
    },
    {
        value: 0x00048577,
        name: 'Continuous bracket 0.7 EV 5 frames',
        description: 'Exposure bracket: 5 frames, 0.7 EV apart, in one burst',
    },
    {
        value: 0x00048777,
        name: 'Continuous bracket 0.7 EV 7 frames',
        description: 'Exposure bracket: 7 frames, 0.7 EV apart, in one burst',
    },
    {
        value: 0x00048977,
        name: 'Continuous bracket 0.7 EV 9 frames',
        description: 'Exposure bracket: 9 frames, 0.7 EV apart, in one burst',
    },
    {
        value: 0x0004c211,
        name: 'Continuous bracket 1.0 EV 2 frames +',
        description: 'Exposure bracket: 2 frames, 1.0 EV apart, in one burst, toward brighter',
    },
    {
        value: 0x0004c219,
        name: 'Continuous bracket 1.0 EV 2 frames -',
        description: 'Exposure bracket: 2 frames, 1.0 EV apart, in one burst, toward darker',
    },
    {
        value: 0x00048311,
        name: 'Continuous bracket 1.0 EV 3 frames',
        description: 'Exposure bracket: 3 frames, 1.0 EV apart, in one burst',
    },
    {
        value: 0x00048511,
        name: 'Continuous bracket 1.0 EV 5 frames',
        description: 'Exposure bracket: 5 frames, 1.0 EV apart, in one burst',
    },
    {
        value: 0x00048711,
        name: 'Continuous bracket 1.0 EV 7 frames',
        description: 'Exposure bracket: 7 frames, 1.0 EV apart, in one burst',
    },
    {
        value: 0x00048911,
        name: 'Continuous bracket 1.0 EV 9 frames',
        description: 'Exposure bracket: 9 frames, 1.0 EV apart, in one burst',
    },
    {
        value: 0x0004c241,
        name: 'Continuous bracket 1.3 EV 2 frames +',
        description: 'Exposure bracket: 2 frames, 1.3 EV apart, in one burst, toward brighter',
    },
    {
        value: 0x0004c249,
        name: 'Continuous bracket 1.3 EV 2 frames -',
        description: 'Exposure bracket: 2 frames, 1.3 EV apart, in one burst, toward darker',
    },
    {
        value: 0x00048341,
        name: 'Continuous bracket 1.3 EV 3 frames',
        description: 'Exposure bracket: 3 frames, 1.3 EV apart, in one burst',
    },
    {
        value: 0x00048541,
        name: 'Continuous bracket 1.3 EV 5 frames',
        description: 'Exposure bracket: 5 frames, 1.3 EV apart, in one burst',
    },
    {
        value: 0x00048741,
        name: 'Continuous bracket 1.3 EV 7 frames',
        description: 'Exposure bracket: 7 frames, 1.3 EV apart, in one burst',
    },
    {
        value: 0x0004c261,
        name: 'Continuous bracket 1.5 EV 2 frames +',
        description: 'Exposure bracket: 2 frames, 1.5 EV apart, in one burst, toward brighter',
    },
    {
        value: 0x0004c269,
        name: 'Continuous bracket 1.5 EV 2 frames -',
        description: 'Exposure bracket: 2 frames, 1.5 EV apart, in one burst, toward darker',
    },
    {
        value: 0x00048361,
        name: 'Continuous bracket 1.5 EV 3 frames',
        description: 'Exposure bracket: 3 frames, 1.5 EV apart, in one burst',
    },
    {
        value: 0x00048561,
        name: 'Continuous bracket 1.5 EV 5 frames',
        description: 'Exposure bracket: 5 frames, 1.5 EV apart, in one burst',
    },
    {
        value: 0x00048761,
        name: 'Continuous bracket 1.5 EV 7 frames',
        description: 'Exposure bracket: 7 frames, 1.5 EV apart, in one burst',
    },
    {
        value: 0x0004c281,
        name: 'Continuous bracket 1.7 EV 2 frames +',
        description: 'Exposure bracket: 2 frames, 1.7 EV apart, in one burst, toward brighter',
    },
    {
        value: 0x0004c289,
        name: 'Continuous bracket 1.7 EV 2 frames -',
        description: 'Exposure bracket: 2 frames, 1.7 EV apart, in one burst, toward darker',
    },
    {
        value: 0x00048381,
        name: 'Continuous bracket 1.7 EV 3 frames',
        description: 'Exposure bracket: 3 frames, 1.7 EV apart, in one burst',
    },
    {
        value: 0x00048581,
        name: 'Continuous bracket 1.7 EV 5 frames',
        description: 'Exposure bracket: 5 frames, 1.7 EV apart, in one burst',
    },
    {
        value: 0x00048781,
        name: 'Continuous bracket 1.7 EV 7 frames',
        description: 'Exposure bracket: 7 frames, 1.7 EV apart, in one burst',
    },
    {
        value: 0x0004c221,
        name: 'Continuous bracket 2.0 EV 2 frames +',
        description: 'Exposure bracket: 2 frames, 2.0 EV apart, in one burst, toward brighter',
    },
    {
        value: 0x0004c229,
        name: 'Continuous bracket 2.0 EV 2 frames -',
        description: 'Exposure bracket: 2 frames, 2.0 EV apart, in one burst, toward darker',
    },
    {
        value: 0x00048321,
        name: 'Continuous bracket 2.0 EV 3 frames',
        description: 'Exposure bracket: 3 frames, 2.0 EV apart, in one burst',
    },
    {
        value: 0x00048521,
        name: 'Continuous bracket 2.0 EV 5 frames',
        description: 'Exposure bracket: 5 frames, 2.0 EV apart, in one burst',
    },
    {
        value: 0x00048721,
        name: 'Continuous bracket 2.0 EV 7 frames',
        description: 'Exposure bracket: 7 frames, 2.0 EV apart, in one burst',
    },
    {
        value: 0x0004c251,
        name: 'Continuous bracket 2.3 EV 2 frames +',
        description: 'Exposure bracket: 2 frames, 2.3 EV apart, in one burst, toward brighter',
    },
    {
        value: 0x0004c259,
        name: 'Continuous bracket 2.3 EV 2 frames -',
        description: 'Exposure bracket: 2 frames, 2.3 EV apart, in one burst, toward darker',
    },
    {
        value: 0x00048351,
        name: 'Continuous bracket 2.3 EV 3 frames',
        description: 'Exposure bracket: 3 frames, 2.3 EV apart, in one burst',
    },
    {
        value: 0x00048551,
        name: 'Continuous bracket 2.3 EV 5 frames',
        description: 'Exposure bracket: 5 frames, 2.3 EV apart, in one burst',
    },
    {
        value: 0x0004c271,
        name: 'Continuous bracket 2.5 EV 2 frames +',
        description: 'Exposure bracket: 2 frames, 2.5 EV apart, in one burst, toward brighter',
    },
    {
        value: 0x0004c279,
        name: 'Continuous bracket 2.5 EV 2 frames -',
        description: 'Exposure bracket: 2 frames, 2.5 EV apart, in one burst, toward darker',
    },
    {
        value: 0x00048371,
        name: 'Continuous bracket 2.5 EV 3 frames',
        description: 'Exposure bracket: 3 frames, 2.5 EV apart, in one burst',
    },
    {
        value: 0x00048571,
        name: 'Continuous bracket 2.5 EV 5 frames',
        description: 'Exposure bracket: 5 frames, 2.5 EV apart, in one burst',
    },
    {
        value: 0x0004c291,
        name: 'Continuous bracket 2.7 EV 2 frames +',
        description: 'Exposure bracket: 2 frames, 2.7 EV apart, in one burst, toward brighter',
    },
    {
        value: 0x0004c299,
        name: 'Continuous bracket 2.7 EV 2 frames -',
        description: 'Exposure bracket: 2 frames, 2.7 EV apart, in one burst, toward darker',
    },
    {
        value: 0x00048391,
        name: 'Continuous bracket 2.7 EV 3 frames',
        description: 'Exposure bracket: 3 frames, 2.7 EV apart, in one burst',
    },
    {
        value: 0x00048591,
        name: 'Continuous bracket 2.7 EV 5 frames',
        description: 'Exposure bracket: 5 frames, 2.7 EV apart, in one burst',
    },
    {
        value: 0x0004c231,
        name: 'Continuous bracket 3.0 EV 2 frames +',
        description: 'Exposure bracket: 2 frames, 3.0 EV apart, in one burst, toward brighter',
    },
    {
        value: 0x0004c239,
        name: 'Continuous bracket 3.0 EV 2 frames -',
        description: 'Exposure bracket: 2 frames, 3.0 EV apart, in one burst, toward darker',
    },
    {
        value: 0x00048331,
        name: 'Continuous bracket 3.0 EV 3 frames',
        description: 'Exposure bracket: 3 frames, 3.0 EV apart, in one burst',
    },
    {
        value: 0x00048531,
        name: 'Continuous bracket 3.0 EV 5 frames',
        description: 'Exposure bracket: 5 frames, 3.0 EV apart, in one burst',
    },
    { value: 0x0005c236, name: 'Single bracket 0.3 EV 2 frames +', description: 'Exposure bracket: 2 frames, 0.3 EV apart, one press per frame, toward brighter' },
    { value: 0x0005c23e, name: 'Single bracket 0.3 EV 2 frames -', description: 'Exposure bracket: 2 frames, 0.3 EV apart, one press per frame, toward darker' },
    { value: 0x00058336, name: 'Single bracket 0.3 EV 3 frames', description: 'Exposure bracket: 3 frames, 0.3 EV apart, one press per frame' },
    { value: 0x00058536, name: 'Single bracket 0.3 EV 5 frames', description: 'Exposure bracket: 5 frames, 0.3 EV apart, one press per frame' },
    { value: 0x00058736, name: 'Single bracket 0.3 EV 7 frames', description: 'Exposure bracket: 7 frames, 0.3 EV apart, one press per frame' },
    { value: 0x00058936, name: 'Single bracket 0.3 EV 9 frames', description: 'Exposure bracket: 9 frames, 0.3 EV apart, one press per frame' },
    { value: 0x0005c256, name: 'Single bracket 0.5 EV 2 frames +', description: 'Exposure bracket: 2 frames, 0.5 EV apart, one press per frame, toward brighter' },
    { value: 0x0005c25e, name: 'Single bracket 0.5 EV 2 frames -', description: 'Exposure bracket: 2 frames, 0.5 EV apart, one press per frame, toward darker' },
    { value: 0x00058356, name: 'Single bracket 0.5 EV 3 frames', description: 'Exposure bracket: 3 frames, 0.5 EV apart, one press per frame' },
    { value: 0x00058556, name: 'Single bracket 0.5 EV 5 frames', description: 'Exposure bracket: 5 frames, 0.5 EV apart, one press per frame' },
    { value: 0x00058756, name: 'Single bracket 0.5 EV 7 frames', description: 'Exposure bracket: 7 frames, 0.5 EV apart, one press per frame' },
    { value: 0x00058956, name: 'Single bracket 0.5 EV 9 frames', description: 'Exposure bracket: 9 frames, 0.5 EV apart, one press per frame' },
    { value: 0x0005c276, name: 'Single bracket 0.7 EV 2 frames +', description: 'Exposure bracket: 2 frames, 0.7 EV apart, one press per frame, toward brighter' },
    { value: 0x0005c27e, name: 'Single bracket 0.7 EV 2 frames -', description: 'Exposure bracket: 2 frames, 0.7 EV apart, one press per frame, toward darker' },
    { value: 0x00058376, name: 'Single bracket 0.7 EV 3 frames', description: 'Exposure bracket: 3 frames, 0.7 EV apart, one press per frame' },
    { value: 0x00058576, name: 'Single bracket 0.7 EV 5 frames', description: 'Exposure bracket: 5 frames, 0.7 EV apart, one press per frame' },
    { value: 0x00058776, name: 'Single bracket 0.7 EV 7 frames', description: 'Exposure bracket: 7 frames, 0.7 EV apart, one press per frame' },
    { value: 0x00058976, name: 'Single bracket 0.7 EV 9 frames', description: 'Exposure bracket: 9 frames, 0.7 EV apart, one press per frame' },
    { value: 0x0005c210, name: 'Single bracket 1.0 EV 2 frames +', description: 'Exposure bracket: 2 frames, 1.0 EV apart, one press per frame, toward brighter' },
    { value: 0x0005c218, name: 'Single bracket 1.0 EV 2 frames -', description: 'Exposure bracket: 2 frames, 1.0 EV apart, one press per frame, toward darker' },
    { value: 0x00058310, name: 'Single bracket 1.0 EV 3 frames', description: 'Exposure bracket: 3 frames, 1.0 EV apart, one press per frame' },
    { value: 0x00058510, name: 'Single bracket 1.0 EV 5 frames', description: 'Exposure bracket: 5 frames, 1.0 EV apart, one press per frame' },
    { value: 0x00058710, name: 'Single bracket 1.0 EV 7 frames', description: 'Exposure bracket: 7 frames, 1.0 EV apart, one press per frame' },
    { value: 0x00058910, name: 'Single bracket 1.0 EV 9 frames', description: 'Exposure bracket: 9 frames, 1.0 EV apart, one press per frame' },
    { value: 0x0005c240, name: 'Single bracket 1.3 EV 2 frames +', description: 'Exposure bracket: 2 frames, 1.3 EV apart, one press per frame, toward brighter' },
    { value: 0x0005c248, name: 'Single bracket 1.3 EV 2 frames -', description: 'Exposure bracket: 2 frames, 1.3 EV apart, one press per frame, toward darker' },
    { value: 0x00058340, name: 'Single bracket 1.3 EV 3 frames', description: 'Exposure bracket: 3 frames, 1.3 EV apart, one press per frame' },
    { value: 0x00058540, name: 'Single bracket 1.3 EV 5 frames', description: 'Exposure bracket: 5 frames, 1.3 EV apart, one press per frame' },
    { value: 0x00058740, name: 'Single bracket 1.3 EV 7 frames', description: 'Exposure bracket: 7 frames, 1.3 EV apart, one press per frame' },
    { value: 0x0005c260, name: 'Single bracket 1.5 EV 2 frames +', description: 'Exposure bracket: 2 frames, 1.5 EV apart, one press per frame, toward brighter' },
    { value: 0x0005c268, name: 'Single bracket 1.5 EV 2 frames -', description: 'Exposure bracket: 2 frames, 1.5 EV apart, one press per frame, toward darker' },
    { value: 0x00058360, name: 'Single bracket 1.5 EV 3 frames', description: 'Exposure bracket: 3 frames, 1.5 EV apart, one press per frame' },
    { value: 0x00058560, name: 'Single bracket 1.5 EV 5 frames', description: 'Exposure bracket: 5 frames, 1.5 EV apart, one press per frame' },
    { value: 0x00058760, name: 'Single bracket 1.5 EV 7 frames', description: 'Exposure bracket: 7 frames, 1.5 EV apart, one press per frame' },
    { value: 0x0005c280, name: 'Single bracket 1.7 EV 2 frames +', description: 'Exposure bracket: 2 frames, 1.7 EV apart, one press per frame, toward brighter' },
    { value: 0x0005c288, name: 'Single bracket 1.7 EV 2 frames -', description: 'Exposure bracket: 2 frames, 1.7 EV apart, one press per frame, toward darker' },
    { value: 0x00058380, name: 'Single bracket 1.7 EV 3 frames', description: 'Exposure bracket: 3 frames, 1.7 EV apart, one press per frame' },
    { value: 0x00058580, name: 'Single bracket 1.7 EV 5 frames', description: 'Exposure bracket: 5 frames, 1.7 EV apart, one press per frame' },
    { value: 0x00058780, name: 'Single bracket 1.7 EV 7 frames', description: 'Exposure bracket: 7 frames, 1.7 EV apart, one press per frame' },
    { value: 0x0005c220, name: 'Single bracket 2.0 EV 2 frames +', description: 'Exposure bracket: 2 frames, 2.0 EV apart, one press per frame, toward brighter' },
    { value: 0x0005c228, name: 'Single bracket 2.0 EV 2 frames -', description: 'Exposure bracket: 2 frames, 2.0 EV apart, one press per frame, toward darker' },
    { value: 0x00058320, name: 'Single bracket 2.0 EV 3 frames', description: 'Exposure bracket: 3 frames, 2.0 EV apart, one press per frame' },
    { value: 0x00058520, name: 'Single bracket 2.0 EV 5 frames', description: 'Exposure bracket: 5 frames, 2.0 EV apart, one press per frame' },
    { value: 0x00058720, name: 'Single bracket 2.0 EV 7 frames', description: 'Exposure bracket: 7 frames, 2.0 EV apart, one press per frame' },
    { value: 0x0005c250, name: 'Single bracket 2.3 EV 2 frames +', description: 'Exposure bracket: 2 frames, 2.3 EV apart, one press per frame, toward brighter' },
    { value: 0x0005c258, name: 'Single bracket 2.3 EV 2 frames -', description: 'Exposure bracket: 2 frames, 2.3 EV apart, one press per frame, toward darker' },
    { value: 0x00058350, name: 'Single bracket 2.3 EV 3 frames', description: 'Exposure bracket: 3 frames, 2.3 EV apart, one press per frame' },
    { value: 0x00058550, name: 'Single bracket 2.3 EV 5 frames', description: 'Exposure bracket: 5 frames, 2.3 EV apart, one press per frame' },
    { value: 0x0005c270, name: 'Single bracket 2.5 EV 2 frames +', description: 'Exposure bracket: 2 frames, 2.5 EV apart, one press per frame, toward brighter' },
    { value: 0x0005c278, name: 'Single bracket 2.5 EV 2 frames -', description: 'Exposure bracket: 2 frames, 2.5 EV apart, one press per frame, toward darker' },
    { value: 0x00058370, name: 'Single bracket 2.5 EV 3 frames', description: 'Exposure bracket: 3 frames, 2.5 EV apart, one press per frame' },
    { value: 0x00058570, name: 'Single bracket 2.5 EV 5 frames', description: 'Exposure bracket: 5 frames, 2.5 EV apart, one press per frame' },
    { value: 0x0005c290, name: 'Single bracket 2.7 EV 2 frames +', description: 'Exposure bracket: 2 frames, 2.7 EV apart, one press per frame, toward brighter' },
    { value: 0x0005c298, name: 'Single bracket 2.7 EV 2 frames -', description: 'Exposure bracket: 2 frames, 2.7 EV apart, one press per frame, toward darker' },
    { value: 0x00058390, name: 'Single bracket 2.7 EV 3 frames', description: 'Exposure bracket: 3 frames, 2.7 EV apart, one press per frame' },
    { value: 0x00058590, name: 'Single bracket 2.7 EV 5 frames', description: 'Exposure bracket: 5 frames, 2.7 EV apart, one press per frame' },
    { value: 0x0005c230, name: 'Single bracket 3.0 EV 2 frames +', description: 'Exposure bracket: 2 frames, 3.0 EV apart, one press per frame, toward brighter' },
    { value: 0x0005c238, name: 'Single bracket 3.0 EV 2 frames -', description: 'Exposure bracket: 2 frames, 3.0 EV apart, one press per frame, toward darker' },
    { value: 0x00058330, name: 'Single bracket 3.0 EV 3 frames', description: 'Exposure bracket: 3 frames, 3.0 EV apart, one press per frame' },
    { value: 0x00058530, name: 'Single bracket 3.0 EV 5 frames', description: 'Exposure bracket: 5 frames, 3.0 EV apart, one press per frame' },
    { value: 0x00068018, name: 'White balance bracket low', description: 'White balance bracket, low' },
    { value: 0x00068028, name: 'White balance bracket high', description: 'White balance bracket, high' },
    { value: 0x00078019, name: 'DRO bracket low', description: 'DRO bracket, low' },
    { value: 0x00078029, name: 'DRO bracket high', description: 'DRO bracket, high' },
    { value: 0x0007801a, name: 'LPF bracket', description: 'LPF bracket' },
    { value: 0x0007800a, name: 'Remote commander', description: 'Triggered from a remote commander' },
    { value: 0x0007800b, name: 'Mirror up', description: 'Raises the mirror before the exposure' },
    { value: 0x00078006, name: 'Self-portrait 1 person', description: 'Self-portrait timer for one person' },
    { value: 0x00078007, name: 'Self-portrait 2 people', description: 'Self-portrait timer for two people' },
    { value: 0x00088008, name: 'Continuous self-timer 3 frames', description: 'Waits for the self-timer, then takes 3 frames' },
    { value: 0x00088009, name: 'Continuous self-timer 5 frames', description: 'Waits for the self-timer, then takes 5 frames' },
    {
        value: 0x0008800c,
        name: 'Continuous self-timer 3 frames 5 s',
        description: 'Waits 5 seconds, then takes 3 frames',
    },
    {
        value: 0x0008800d,
        name: 'Continuous self-timer 5 frames 5 s',
        description: 'Waits 5 seconds, then takes 5 frames',
    },
    {
        value: 0x0008800e,
        name: 'Continuous self-timer 3 frames 2 s',
        description: 'Waits 2 seconds, then takes 3 frames',
    },
    {
        value: 0x0008800f,
        name: 'Continuous self-timer 5 frames 2 s',
        description: 'Waits 2 seconds, then takes 5 frames',
    },
    { value: 0x00098030, name: 'Spot burst low', description: 'Short burst: low rate' },
    { value: 0x00098031, name: 'Spot burst mid', description: 'Short burst: mid rate' },
    { value: 0x00098032, name: 'Spot burst high', description: 'Short burst: high rate' },
    { value: 0x000a8040, name: 'Focus bracket', description: 'A series of frames at stepped focus distances' },
]))

export const OsdImageMode = sonyProperty(0xd207, 'OsdImageMode', 'Get/Set the OSD image mode', UINT8, 'GetSet', sonyLooseEnum('uint8', [
    { value: 0x00, name: 'OFF', description: 'OFF' },
    { value: 0x01, name: 'ON', description: 'ON' },
]))

// 0xd251 and 0xd150 were confirmed on an ILCE-6700.
export const DeviceOverheatingState = sonyProperty(0xd251, 'DeviceOverheatingState', 'Whether the body is approaching or at its thermal shutdown.', UINT8, 'Get', sonyLooseEnum('uint8', [
    { value: 0x00, name: 'Not Overheating', description: 'Normal temperature' },
    { value: 0x01, name: 'Pre-Overheating', description: 'Approaching the thermal shutdown' },
    { value: 0x02, name: 'Overheating', description: 'The body will power off to cool down' },
]))

export const UsbPowerSupply = sonyProperty(0xd150, 'UsbPowerSupply', 'Whether the body draws power over USB. On keeps a body alive on USB VBUS even when its battery supply is cut.', UINT8, 'GetSet', sonyLooseEnum('uint8', [
    { value: 0x01, name: 'Off', description: 'Run from the battery or dummy battery only' },
    { value: 0x02, name: 'On', description: 'Draw power from USB' },
    { value: 0x03, name: 'Auto', description: 'Automatic' },
    { value: 0x04, name: 'Port 1', description: 'Draw power from USB port 1' },
    { value: 0x05, name: 'Port 2', description: 'Draw power from USB port 2' },
]))

export const LiveViewStatus = sonyProperty(0xd221, 'LiveViewStatus', 'Get the live view status.', UINT8, 'Get', sonyLooseEnum('uint8', [
    { value: 0x00, name: 'SUPPORTED_DISABLED', description: 'SUPPORTED_DISABLED' },
    { value: 0x01, name: 'SUPPORTED_ENABLED', description: 'SUPPORTED_ENABLED' },
    { value: 0x02, name: 'NOT_SUPPORTED', description: 'NOT_SUPPORTED' },
]))

export const StillImageSaveDestination = sonyProperty(0xd222, 'StillImageSaveDestination', 'Get the information of still image save destination.', UINT16, 'GetSet', sonyLooseEnum('uint16', [
    { value: 0x0010, name: 'CAMERA_DEVICE', description: 'Save to camera card' },
    { value: 0x0001, name: 'HOST_DEVICE', description: 'Transfer from camera memory to host' },
    { value: 0x0011, name: 'BOTH_DEVICES', description: 'BOTH_DEVICES' },
]))

export const PositionKeySetting = sonyProperty(0xd25a, 'PositionKeySetting', 'Get/Set the position key setting (controls which setting takes priority between host and camera)', UINT8, 'GetSet', sonyLooseEnum('uint8', [
    { value: 0x00, name: 'CAMERA_PRIORITY', description: 'CAMERA_PRIORITY' },
    { value: 0x01, name: 'HOST_PRIORITY', description: 'HOST_PRIORITY' },
]))

export const SetLiveViewEnable = sonyProperty(
    0xd313, 'SetLiveViewEnable',
    'Set live view enable. When using Live View while connected in "Remote Control with Transfer Mode," it is necessary to enable the feature using this Control Code.',
    UINT16, 'GetSet', sonyLooseEnum('uint16', VIEW_ENABLE_STATES))

export const SetPostViewEnable = sonyProperty(
    0xd312, 'SetPostViewEnable',
    'Set post view enable. When using Live View while connected in "Remote Control with Transfer Mode," it is necessary to enable the feature using this Control Code.',
    UINT16, 'GetSet', sonyLooseEnum('uint16', VIEW_ENABLE_STATES))

export const ShootingFileInfo = sonyProperty(
    0xd215, 'ShootingFileInfo',
    'Get the shooting file info. 0x0000 indicates no files are available, 0x0001 - 0x7FFF indicate files exist. 0x8001 and over indicate the files are ready for transfer.',
    UINT16, 'Get',
    baseCodecs.uint16
)

export const ShutterHalfReleaseButton = sonyProperty(0xd2c1, 'ShutterHalfReleaseButton', 'Control shutter half-release (S1) (focus) button.', UINT16, 'GetSet', sonyLooseEnum('uint16', BUTTON_STATES))

export const ShutterReleaseButton = sonyProperty(0xd2c2, 'ShutterReleaseButton', 'Control shutter release (S2) button.', UINT16, 'GetSet', sonyLooseEnum('uint16', BUTTON_STATES))

export const S1S2Button = sonyProperty(0xd2e6, 'S1S2Button', 'Execute shutter half-release (S1) and shutter release (S2) buttons.', UINT16, 'GetSet', sonyEnum('uint16', BUTTON_STATES))

export const MovieRecButton = sonyProperty(0xd2c8, 'MovieRecButton', 'Control movie record button (hold)', UINT16, 'GetSet', sonyLooseEnum('uint16', BUTTON_STATES))

export const LiveViewImageQuality = sonyProperty(0xd26a, 'LiveViewImageQuality', 'Get/Set the live view image quality.', UINT8, 'GetSet', sonyLooseEnum('uint8', [
    { value: 0x01, name: 'LOW', description: 'LOW' },
    { value: 0x02, name: 'HIGH', description: 'HIGH' },
]))

/**
 * PC Save Image Size (0xD268), UINT8: which copy of a photo the body sends the computer when it saves to both the card
 * and the computer. An FX2 lists 1 and 2; at 2 it sent a 1616x1080 JPEG of 134,584 bytes for a 1.2 MB card photo, and
 * at 1 the card's own file (darkgrade02, 2026-12-15).
 */
export const PcSaveImageSize = sonyProperty(0xd268, 'PcSaveImageSize', 'Which copy of a photo saved to both is sent to the computer.', UINT8, 'GetSet', sonyLooseEnum('uint8', [
    { value: 0x01, name: 'ORIGINAL', description: 'The photo as saved to the card' },
    { value: 0x02, name: 'REDUCED', description: 'A reduced copy (2M)' },
]))

export const ContentTransferEnable = sonyProperty(0xd295, 'ContentTransferEnable', 'Get the contents transfer enabled status.', UINT8, 'Get', sonyLooseEnum('uint8', [
    { value: 0x00, name: 'DISABLE', description: 'DISABLE' },
    { value: 0x01, name: 'ENABLE', description: 'ENABLE' },
]))

export const FocusIndicationCodec = sonyEnum('uint8', [
    { value: 0x01, name: 'UNLOCK', description: 'Unlock' },
    { value: 0x02, name: 'AF_S_FOCUSED', description: '[AF-S] Focused and AF Locked State' },
    { value: 0x03, name: 'AF_S_NOT_FOCUSED', description: '[AF-S] Not Focused and Low Contrast State' },
    { value: 0x04, name: 'NOT_USED', description: 'Not Used' },
    { value: 0x05, name: 'AF_C_TRACKING', description: '[AF-C] Tracking Subject motion' },
    { value: 0x06, name: 'AF_C_FOCUSED', description: '[AF-C] Focused State' },
    { value: 0x07, name: 'AF_C_NOT_FOCUSED', description: '[AF-C] Not Focused and Low Contrast State' },
    { value: 0x08, name: 'UNPAUSE', description: 'Unpause' },
    { value: 0x09, name: 'PAUSE', description: 'Pause' },
])

export const FocusIndication = sonyProperty(0xd213, 'FocusIndication', 'Get the focus indication.', UINT8, 'Get', FocusIndicationCodec)

export const sonyPropertyRegistry = {
    Aperture,
    ShutterSpeed,
    ShutterAngle,
    Iso,
    GainControlSetting,
    WhiteBalance,
    FocusMode,
    FocusArea,
    SubjectRecognitionInAF,
    RecognitionTarget,
    RightLeftEyeSelect,
    PreAF,
    AudioRecording,
    RawFileCompressionType,
    FocusPositionCurrentValue,
    ImageStabilizationSteadyShot,
    MovieImageStabilizationSteadyShot,
    SilentMode,
    ShutterType,
    AudioInputMasterLevel,
    FaceEyeFrameDisplay,
    CompressionSetting,
    SonyImageSize,
    AspectRatio,
    ColorTemperature,
    CreativeLook,
    CreativeStyle,
    PictureProfile,
    ZoomPosition,
    StillFileFormat,
    JpegQuality,
    MovieFileFormat,
    MovieRecordingSetting,
    MovieRecordingState,
    CameraOperatingMode,
    ZoomEnableStatus,
    ZoomScale,
    ZoomBarInfo,
    ZoomSpeed,
    ZoomSetting,
    ZoomTypeStatus,
    MeteredExposure,
    ExposureCompensation,
    ExposureBiasCompensation,
    ExposureMeteringMode,
    FlashMode,
    StillCaptureMode,
    OsdImageMode,
    DeviceOverheatingState,
    UsbPowerSupply,
    LiveViewStatus,
    StillImageSaveDestination,
    PositionKeySetting,
    SetLiveViewEnable,
    SetPostViewEnable,
    ShutterHalfReleaseButton,
    ShutterReleaseButton,
    S1S2Button,
    MovieRecButton,
    LiveViewImageQuality,
    PcSaveImageSize,
    ContentTransferEnable,
    FocusIndication,
    MovieRecordingFrameRate,
    DateTimeSetting,
} as const satisfies { [key: string]: PropertyDefinition }

export type SonyPropertyDef = (typeof sonyPropertyRegistry)[keyof typeof sonyPropertyRegistry]
