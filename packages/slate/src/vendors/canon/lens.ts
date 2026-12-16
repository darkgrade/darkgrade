import type { CameraLens } from '@camera/controls'

/** LensName (libgphoto2 PTP_DPC_CANON_EOS_LensName): the lens's name as ASCII, NUL-padded. */
export const CANON_LENS_NAME = 0xd1d8

/**
 * The attached lens from Canon's LensName event property ("RF24-105mm F4 L IS USM"), or undefined when the body
 * sends none or an empty one (no lens, or a lens that reports no name). Focal length comes separately from live view.
 */
export function canonLens(valueDataHex: string | undefined, focalLengthMillimetres: number | null = null): CameraLens | undefined {
    if (!valueDataHex) return undefined
    const codes = (valueDataHex.match(/../g) ?? []).map(pair => parseInt(pair, 16))
    const end = codes.indexOf(0)
    const name = String.fromCharCode(...codes.slice(0, end === -1 ? codes.length : end))
        .replace(/[^\x20-\x7e]/g, '')
        .trim()
    return name ? { name, focalLengthMillimetres } : undefined
}

/** EOS EVF record 33: current millimetres, EdsEvfImageRef property 0x01000555 (§5.2.137).
 * Missing, malformed, sentinel or ambiguous observations are unknown, never a mechanical zoom capability. */
export function viewfinderFocalLength(segments: readonly {type:number;data:Uint8Array}[]): number | null {
    const fields = segments.filter(s => s.type === 33)
    if (fields.length !== 1 || fields[0].data.byteLength !== 4) return null
    const data = fields[0].data, mm = new DataView(data.buffer, data.byteOffset, 4).getUint32(0, true)
    return mm > 0 && mm < 0xffff ? mm : null
}
