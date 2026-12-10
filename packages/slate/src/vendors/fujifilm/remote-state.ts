import { formatAperture, formatShutterSpeed } from '@camera/settings/values'

/*
 * What a Fujifilm body reports in Wi-Fi remote shooting, as read on an X100VI (firmware 1.32):
 * - FujiGetDeviceInfo (0x902B) answers a count and that many length-prefixed standard property
 *   descriptors, the settings the body lets a remote change;
 * - property 0xD212 answers the values that changed since it was last read: a count, then a
 *   property code (UINT16) and its value (UINT32) each.
 * Both layouts follow libgphoto2 ptp.c (ptp_fuji_getevents) and libfuji fuji.c.
 */

export interface FujifilmRemoteDescriptor {
    code: number
    datatype: number
    writable: boolean
    current: number
    /** The enumerated values, in the body's order. */
    values?: number[]
}

const integerBytes: Readonly<Record<number, number>> = { 1: 1, 2: 1, 3: 2, 4: 2, 5: 4, 6: 4 }
const signedTypes = new Set([1, 3, 5])

function integerAt(view: DataView, offset: number, datatype: number): number {
    switch (datatype) {
        case 1:
            return view.getInt8(offset)
        case 2:
            return view.getUint8(offset)
        case 3:
            return view.getInt16(offset, true)
        case 4:
            return view.getUint16(offset, true)
        case 5:
            return view.getInt32(offset, true)
        default:
            return view.getUint32(offset, true)
    }
}

/** The integer descriptors of a FujiGetDeviceInfo answer; an entry of another type or a short one is skipped. */
export function parseFujifilmRemoteDescriptors(bytes: Uint8Array): FujifilmRemoteDescriptor[] {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const descriptors: FujifilmRemoteDescriptor[] = []
    if (bytes.length < 4) return descriptors
    let offset = 4
    for (let index = view.getUint32(0, true); index > 0 && offset + 4 <= bytes.length; index -= 1) {
        const length = view.getUint32(offset, true)
        const start = offset + 4
        const end = offset + length
        offset = end
        if (length < 10 || end > bytes.length) break
        const datatype = view.getUint16(start + 2, true)
        const size = integerBytes[datatype]
        if (!size || start + 6 + size * 2 > end) continue
        const descriptor: FujifilmRemoteDescriptor = {
            code: view.getUint16(start, true),
            datatype,
            writable: view.getUint8(start + 4) === 1,
            current: integerAt(view, start + 5 + size, datatype),
        }
        const form = start + 5 + size * 2
        if (view.getUint8(form) === 2 && form + 3 <= end) {
            const count = view.getUint16(form + 1, true)
            if (form + 3 + count * size <= end)
                descriptor.values = Array.from({ length: count }, (_, at) => integerAt(view, form + 3 + at * size, datatype))
        }
        descriptors.push(descriptor)
    }
    return descriptors
}

/** One 0xD212 answer: each changed property and its value as the unsigned 32 bits the body sent. */
export function parseFujifilmChanges(bytes: Uint8Array): Map<number, number> {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const changes = new Map<number, number>()
    if (bytes.length < 2) return changes
    const count = view.getUint16(0, true)
    for (let index = 0, offset = 2; index < count && offset + 6 <= bytes.length; index += 1, offset += 6)
        changes.set(view.getUint16(offset, true), view.getUint32(offset + 2, true))
    return changes
}

/** A 16-bit signed property as 0xD212 carries it, in 16 or 32 bits. */
export const fujifilmSigned16 = (value: number) => ((value & 0xffff) << 16) >> 16

export function fujifilmSignedDatatype(datatype: number): boolean {
    return signedTypes.has(datatype)
}

const AUTO = 0x80000000
const EXTENDED = 0x40000000

export const fujifilmIsoIsAuto = (raw: number) => raw >>> 0 >= AUTO

/** `ISO 800`, `ISO 64 (extended)` or `Auto`: bit 31 is Auto with its ceiling below, bit 30 an extended value. */
export function fujifilmIsoLabel(raw: number): string {
    const value = raw >>> 0
    if (value >= AUTO) return 'Auto'
    return value & EXTENDED ? `ISO ${value & ~EXTENDED} (extended)` : `ISO ${value}`
}

/**
 * The exposure the body reports, in thousandths: with bit 31 set it is the denominator of a
 * fraction of a second (0x80007530 is 1/30 s, read on an X100VI), without it whole seconds (2000 is
 * 2 s, after fuji-cam-wifi-tool's settings.cpp). Undefined for zero, which is no exposure.
 */
export function fujifilmShutterLabel(raw: number): string | undefined {
    const thousandths = (raw >>> 0) & 0x0fffffff
    if (!thousandths) return undefined
    const seconds = raw >>> 0 >= AUTO ? 1000 / thousandths : thousandths / 1000
    return fujifilmNominalShutter(seconds)
}

/**
 * An exposure under a name a caller can ask for. The body counts 1/1.3 s and 1/1.6 s as fractions
 * (0x80000514, 0x80000640), which are neither 1/n nor whole tenths of a second: such a time is
 * named by its nearest tenth (0.8", 0.6") in place of its sixteen decimals, and a write
 * reaches the stop under that name.
 */
export function fujifilmNominalShutter(seconds: number): string {
    const label = formatShutterSpeed({ kind: 'duration', seconds })
    return label === `${seconds}"` && !Number.isInteger(seconds * 10) ? `${Math.round(seconds * 10) / 10}"` : label
}

/**
 * Where an exposure stands on the shutter dial, as a thousand times its reciprocal in seconds: 125000
 * for 1/125 s, 500 for 2 s. It rises with each step towards a shorter exposure, the direction the
 * body's step operation calls 1 (1/125, 1/160, 1/200 on an X100VI). Undefined for no exposure.
 */
export function fujifilmShutterRank(raw: number): number | undefined {
    const thousandths = (raw >>> 0) & 0x0fffffff
    if (!thousandths) return undefined
    return raw >>> 0 >= AUTO ? thousandths : Math.round(1_000_000 / thousandths)
}

/** `f/2.2` from hundredths of a stop number; 0xFFFF is the aperture ring's A. */
export function fujifilmApertureLabel(raw: number): string {
    return raw === 0xffff ? 'Auto' : formatAperture(raw / 100)
}

/** ISO 15740 ExposureProgramMode, in the standard codec's words. */
export const fujifilmExposureModes: Readonly<Record<number, string>> = {
    1: 'Manual',
    2: 'Program Auto',
    3: 'Aperture Priority',
    4: 'Shutter Priority',
    6: 'Auto',
}

/**
 * 0xD018, the image quality, reported and never offered: the X100VI lists no descriptor for it in
 * remote shooting. Values: XApp 2.7.6 CameraControlActivity (PROPERTY_CCD_MODE) and fuji-cam-wifi-tool
 * capabilities.hpp IMAGE_FORMAT_*. An X100VI read 4; what its menu showed then was not noted.
 */
export const fujifilmPhotoFormats: Readonly<Record<number, string>> = {
    1: 'RAW',
    2: 'JPEG Fine',
    3: 'JPEG Normal',
    4: 'RAW+JPEG Fine',
    5: 'RAW+JPEG Normal',
    6: 'JPEG Super Fine',
    7: 'RAW+JPEG Super Fine',
}

/** FujiRemoteShutterType: the shutter in use, as FUJIFILM's app shows it (no icon, or the electronic one). */
export const fujifilmShutterTypes: Readonly<Record<number, string>> = { 0: 'Mechanical', 1: 'Electronic' }

/** The JPEG quality inside each FujiImageQuality value (fujifilmPhotoFormats); RAW alone has none. */
export const fujifilmJpegQualities: Readonly<Record<number, string>> = {
    2: 'Fine',
    3: 'Normal',
    4: 'Fine',
    5: 'Normal',
    6: 'Super Fine',
    7: 'Super Fine',
}

/** True for the FujiImageQuality values that also write a RAW file. */
export const fujifilmWritesRaw = (raw: number): boolean => raw === 1 || raw === 4 || raw === 5 || raw === 7

/**
 * The exposure-compensation steps: the body pads its list after the real values (the X100VI sends
 * 19 thirds of a stop and then twelve other numbers), so only the rising run at its head counts.
 */
export function fujifilmCompensationSteps(values: readonly number[] | undefined): number[] {
    const steps: number[] = []
    for (const value of values ?? []) {
        if (steps.length && value <= steps[steps.length - 1]) break
        steps.push(value)
    }
    return steps
}

/**
 * White balances from the cited tables (libgphoto2 config.c, fujifilm-ptp-recipes properties.md);
 * 6 is ISO 15740's Tungsten. A code outside it is shown as its number.
 */
export const fujifilmWhiteBalances: Readonly<Record<number, string>> = {
    0x0002: 'Auto',
    0x0004: 'Daylight',
    0x0006: 'Tungsten',
    0x0008: 'Underwater',
    0x8001: 'Fluorescent 1',
    0x8002: 'Fluorescent 2',
    0x8003: 'Fluorescent 3',
    0x8006: 'Shade',
    // The Kelvin setting: 0xD017 takes a write only while this is selected (X100VI, 2026-12-10).
    0x8007: 'Color Temperature',
    // libfuji fp.h and fujifilm-ptp-recipes xrfc-value-tables.md; an X-T10 table from 2015
    // (fuji-cam-wifi-tool) has 0x800A as Underwater instead.
    0x8008: 'Custom 1',
    0x8009: 'Custom 2',
    0x800a: 'Custom 3',
    0x8020: 'Auto White Priority',
    0x8021: 'Auto Ambience Priority',
}

/**
 * Wi-Fi remote shooting numbers the vendor white balances differently from USB. Measured on an
 * X100VI (firmware 1.32, 2026-12-10): each listed value was written, a photo taken, and the
 * MakerNote WhiteBalance (0x1002) of the file read: 0x800A gave 0x600 Underwater, 0x800B 0xFF0
 * Kelvin, 0x800C 0xF00 Custom, 0x800D 0x1 Auto (white priority), 0x800E 0x2 Auto (ambience
 * priority); which custom slot 0x800C is was not told apart. The rest agree with the USB table,
 * whose own codes for these five are left out so that no name stands for two values.
 */
export const fujifilmRemoteWhiteBalances: Readonly<Record<number, string>> = {
    0x0002: 'Auto',
    0x0004: 'Daylight',
    0x0006: 'Tungsten',
    0x8001: 'Fluorescent 1',
    0x8002: 'Fluorescent 2',
    0x8003: 'Fluorescent 3',
    0x8006: 'Shade',
    0x800a: 'Underwater',
    0x800b: 'Color Temperature',
    0x800c: 'Custom 1',
    0x800d: 'Auto White Priority',
    0x800e: 'Auto Ambience Priority',
}

/** FujiRemoteDriveMode in Slate's words. */
export const fujifilmDriveModes: Readonly<Record<number, string>> = { 0: 'photo', 1: 'video' }

/** fuji-cam-wifi-tool capabilities.hpp FLASH_DISABLE and FLASH_ENABLE, the two an X100VI lists. */
export const fujifilmFlashModes: Readonly<Record<number, string>> = { 0x8009: 'Off', 0x800a: 'On' }

/** fuji-cam-wifi-tool capabilities.hpp TIMER_*: the self-timer as a drive mode, as other bodies carry it. */
export const fujifilmSelfTimers: Readonly<Record<number, string>> = {
    0: 'Single',
    1: 'Self-timer 1 s',
    2: 'Self-timer 2 s',
    3: 'Self-timer 5 s',
    4: 'Self-timer 10 s',
}

/** Film simulations, in fujifilm-ptp-recipes properties.md's words; all twenty were written on an X100VI. */
export const fujifilmFilmSimulations: Readonly<Record<number, string>> = {
    1: 'Provia / Standard',
    2: 'Velvia / Vivid',
    3: 'Astia / Soft',
    4: 'Pro Neg Hi',
    5: 'Pro Neg Std',
    6: 'Monochrome',
    7: 'Monochrome + Y',
    8: 'Monochrome + R',
    9: 'Monochrome + G',
    10: 'Sepia',
    11: 'Classic Chrome',
    12: 'Acros',
    13: 'Acros + Y',
    14: 'Acros + R',
    15: 'Acros + G',
    16: 'Eterna',
    17: 'Classic Neg',
    18: 'Eterna Bleach Bypass',
    19: 'Nostalgic Neg',
    20: 'Reala Ace',
}

/**
 * 0xD241, the photo size and aspect ratio in one code, reported and never offered (the X100VI lists
 * no descriptor for it). Table: fuji-cam-wifi-tool capabilities.hpp IMAGE_SIZE_* (an X-T10) at
 * c597fc42151f0e4c726714e63dd13552b9fad3aa. An X100VI read 10 after a factory reset, whose default
 * is L 3:2, and 6 before it; neither was checked against the menu. Other codes stay unnamed.
 */
export const fujifilmImageSizes: Readonly<Record<number, readonly [size: string, aspect: string]>> = {
    2: ['Small', '3:2'],
    3: ['Small', '16:9'],
    4: ['Small', '1:1'],
    6: ['Medium', '3:2'],
    7: ['Medium', '16:9'],
    8: ['Medium', '1:1'],
    10: ['Large', '3:2'],
    11: ['Large', '16:9'],
    12: ['Large', '1:1'],
}

/**
 * The exposure times a tethered body takes at 0x500D, each with the nominal time it stands for in
 * seconds (libgphoto2 config.c fuji_new_shutterspeed): microseconds on the true doubling scale, so
 * 19686 is 1/50 s and 64000000 is 60 s; above that the values are codes 30 apart that
 * stand for 2, 4, 8, 15, 30 and 60 minutes.
 */
export const fujifilmTetherShutters: ReadonlyMap<number, number> = new Map([
    [64000180, 3600], [64000150, 1800], [64000120, 900], [64000090, 480], [64000060, 240], [64000030, 120],
    [64000000, 60], [50796833, 50], [40317473, 40], [32000000, 30], [25398416, 25], [20158736, 20], [16000000, 15],
    [12699208, 13], [10079368, 10], [8000000, 8], [6349604, 6], [5039684, 5], [4000000, 4], [3174802, 3],
    [2519842, 2.5], [2000000, 2], [1587401, 1.6], [1259921, 1.3], [1000000, 1], [793700, 0.8], [629960, 0.6],
    [500000, 1 / 2], [396850, 0.4], [314980, 1 / 3], [250000, 1 / 4], [198425, 1 / 5], [157490, 1 / 6], [125000, 1 / 8],
    [99212, 1 / 10], [78745, 1 / 13], [62500, 1 / 15], [49606, 1 / 20], [39372, 1 / 25], [31250, 1 / 30], [24803, 1 / 40],
    [19686, 1 / 50], [15625, 1 / 60], [12401, 1 / 80], [9843, 1 / 100], [7812, 1 / 125], [6200, 1 / 160], [4921, 1 / 200],
    [3906, 1 / 250], [3100, 1 / 320], [2460, 1 / 400], [1953, 1 / 500], [1550, 1 / 640], [1230, 1 / 800], [976, 1 / 1000],
    [775, 1 / 1250], [615, 1 / 1600], [488, 1 / 2000], [387, 1 / 2500], [307, 1 / 3200], [244, 1 / 4000], [193, 1 / 5000],
    [153, 1 / 6400], [122, 1 / 8000], [96, 1 / 10000], [76, 1 / 13000], [61, 1 / 16000], [48, 1 / 20000], [38, 1 / 25000],
    [30, 1 / 32000],
])
const TETHER_BULB = 0xffffffff

/** A tethered exposure time in Slate's words; one outside the table as its own microseconds. */
export function fujifilmTetherShutterLabel(raw: number): string {
    if (raw >>> 0 === TETHER_BULB) return formatShutterSpeed({ kind: 'bulb' })
    return formatShutterSpeed({ kind: 'duration', seconds: fujifilmTetherShutters.get(raw) ?? raw / 1_000_000 })
}

/** The table's value for a nominal time in seconds, when it has one. */
export function fujifilmTetherShutterValue(seconds: number): number | undefined {
    for (const [raw, nominal] of fujifilmTetherShutters) if (Math.abs(nominal - seconds) <= nominal * 1e-6) return raw
    return undefined
}

/** A tethered ISO: negative numbers are the body's Auto settings, which Slate has one word for. */
export function fujifilmTetherIsoLabel(raw: number): string {
    return (raw | 0) < 0 ? 'Auto' : `ISO ${raw}`
}

/** 0xD022 over USB in tethered shooting (libgphoto2 config.c fuji_rawcompression). */
export const fujifilmRawCompressions: Readonly<Record<number, string>> = { 1: 'Uncompressed', 2: 'Lossless', 3: 'Compressed' }

/**
 * 0xD174 over USB in tethered shooting (libgphoto2 config.c fuji_liveviewsize: 1 XGA, 2 VGA, 3 QVGA),
 * under the names Slate gives the same three picture sizes on a Nikon.
 */
export const fujifilmLiveViewSizes: Readonly<Record<number, string>> = { 1: 'High', 2: 'Medium', 3: 'Low' }

/** The tethered self-timer is a delay in milliseconds; none is a single frame. */
export function fujifilmSelfTimerDelayLabel(milliseconds: number): string {
    return milliseconds === 0 ? 'Single' : `Self-timer ${milliseconds / 1000} s`
}

export const fujifilmFocusModes: Readonly<Record<number, string>> = { 0x0001: 'MF', 0x8001: 'AF-S', 0x8002: 'AF-C' }

/** A value with no cited name, as the number the body sent. */
export const fujifilmUnnamed = (raw: number) => `0x${(raw >>> 0).toString(16).padStart(4, '0')}`

/** The AF grid an X100VI takes over Wi-Fi: 13 columns by 9 rows, counted from 1 at the top-left. */
export const FUJIFILM_FOCUS_COLUMNS = 13
export const FUJIFILM_FOCUS_ROWS = 9

/**
 * The AF point word for a place in the picture (0-1 from the top-left), keeping the upper half of
 * the body's current word (0x0302 on an X100VI, whose meaning is not known).
 */
export function fujifilmFocusPoint(current: number, x: number, y: number): number {
    const cell = (fraction: number, cells: number) => Math.min(cells, Math.floor(fraction * cells) + 1)
    return (((current >>> 16) << 16) | (cell(x, FUJIFILM_FOCUS_COLUMNS) << 8) | cell(y, FUJIFILM_FOCUS_ROWS)) >>> 0
}

/**
 * The battery's bars from 0xD242, after fuji-cam-wifi-tool capabilities.hpp at
 * c597fc42151f0e4c726714e63dd13552b9fad3aa: 1-4 on the older battery (critical, one bar, two bars,
 * full) and 6-11 on the NP-W126S (critical, one to four bars, full). An X100VI read 8 and 9.
 */
export function fujifilmBatteryLevel(raw: number): 'low' | 'medium' | 'high' | 'full' | undefined {
    const levels: Record<number, 'low' | 'medium' | 'high' | 'full'> = {
        1: 'low', 2: 'low', 3: 'medium', 4: 'full',
        6: 'low', 7: 'low', 8: 'medium', 9: 'high', 10: 'high', 11: 'full',
    }
    return levels[raw]
}

/*
 * What an X100VI (firmware 1.32) took and read back over USB in RAW CONV./BACKUP RESTORE mode,
 * 2026-12-10; every other value was refused with InvalidDevicePropValue (0x201C). The body answers no
 * descriptor there, so these measured sets are the only choices there are, and only for that model.
 */
export const fujifilmUsbLookChoices: Readonly<Record<number, readonly number[]>> = {
    0x5005: [0x0002, 0x0004, 0x0006, 0x0008, 0x8001, 0x8002, 0x8003, 0x8006, 0x8007, 0x8008, 0x8009, 0x800a, 0x8020, 0x8021],
    0xd001: Array.from({ length: 20 }, (_, index) => index + 1),
    0xd018: [1, 2, 3, 4, 5],
}

/** Kelvin over USB on the same body: 2500 to 10000 in tens; any other number is refused. */
export const fujifilmUsbKelvin = { minimum: 2500, maximum: 10000, step: 10 } as const

/** `50` from the body's own battery text (`50,0,0`, 0xD36B); undefined for anything else. */
export function fujifilmBatteryPercent(text: string): number | undefined {
    const match = /^(\d{1,3})(?:,|$)/.exec(text.trim())
    const percent = match ? Number(match[1]) : NaN
    return Number.isInteger(percent) && percent <= 100 ? percent : undefined
}
