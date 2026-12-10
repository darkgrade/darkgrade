import type { CameraLens } from '@camera/controls'

/** LensName (libgphoto2 PTP_DPC_CANON_EOS_LensName): the lens's name as ASCII, NUL-padded. */
export const CANON_LENS_NAME = 0xd1d8

/**
 * The attached lens from Canon's LensName event property ("RF24-105mm F4 L IS USM"), or undefined when the body
 * sends none or an empty one (no lens, or a lens that reports no name). Canon sends no focal length over PTP.
 */
export function canonLens(valueDataHex: string | undefined): CameraLens | undefined {
    if (!valueDataHex) return undefined
    const codes = (valueDataHex.match(/../g) ?? []).map(pair => parseInt(pair, 16))
    const end = codes.indexOf(0)
    const name = String.fromCharCode(...codes.slice(0, end === -1 ? codes.length : end))
        .replace(/[^\x20-\x7e]/g, '')
        .trim()
    return name ? { name, focalLengthMillimetres: null } : undefined
}
