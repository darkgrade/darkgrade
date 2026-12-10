import type { CameraLens } from '@camera/controls'

/** The Sony property inventory fields the lens readout uses (a subset of SonyPropertyState). */
export interface SonyLensProperty {
    code: number
    value: number | bigint | string
    rawValue: number | bigint | string
    enabled: boolean
}

/** The attached lens's name, as text. */
const LENS_MODEL_NAME = 0xd07b
/** The current focal length in thousandths of a millimetre. */
const ZOOM_DISTANCE = 0xd00b
/**
 * The unit of the focal-length reading. Slate has no decoding for its values, so a body that
 * advertises it may be reporting the focal length in another unit: its focal length stays unknown.
 */
const ZOOM_DISTANCE_UNIT_SETTING = 0xd029

/** A power-zoom lens's name ("FE PZ 16-35mm F4 G", "E PZ 10-20mm F4 G") and its zoom range in millimetres. */
function powerZoomRange(name: string | null): { wide: number; tele: number } | null {
    const match = name?.match(/\bPZ\b.*?(\d+(?:\.\d+)?)-(\d+(?:\.\d+)?)\s*mm/i)
    return match ? { wide: Number(match[1]), tele: Number(match[2]) } : null
}

/**
 * The focal length in millimetres, or null when the body does not report a valid one. Sony marks
 * the property disabled when its value does not apply: the a7 V with a manual-zoom FE 24-70mm
 * F2.8 GM II reports ZoomDistance 24000 with the enabled flag off (bench, 2026-11-24). The FX2 marks it
 * disabled with a power-zoom FE PZ 16-35mm F4 G too, yet the value follows the zoom (16.5, 35, 16 mm; bench,
 * 2026-12-09): a disabled value is believed for a PZ lens when it falls inside the lens's range.
 */
export function sonyFocalLengthMillimetres(properties: readonly SonyLensProperty[]): number | null {
    if (properties.some(property => property.code === ZOOM_DISTANCE_UNIT_SETTING)) return null
    const distance = properties.find(property => property.code === ZOOM_DISTANCE)
    if (!distance) return null
    const thousandths = Number(distance.rawValue)
    const millimetres = Number.isFinite(thousandths) && thousandths > 0 ? thousandths / 1000 : null
    if (millimetres === null || distance.enabled) return millimetres
    const range = powerZoomRange(lensName(properties))
    return range && millimetres >= range.wide - 1 && millimetres <= range.tele + 1 ? millimetres : null
}

function lensName(properties: readonly SonyLensProperty[]): string | null {
    const value = properties.find(property => property.code === LENS_MODEL_NAME)?.value
    return typeof value === 'string' && value.trim() ? value.trim() : null
}

/** The lens from one Sony property inventory; undefined when the body reports neither field. */
export function sonyLens(properties: readonly SonyLensProperty[]): CameraLens | undefined {
    const name = lensName(properties)
    const focalLengthMillimetres = sonyFocalLengthMillimetres(properties)
    if (name === null && focalLengthMillimetres === null) return undefined
    return { name, focalLengthMillimetres }
}
