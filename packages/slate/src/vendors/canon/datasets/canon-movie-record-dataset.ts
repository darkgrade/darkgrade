import { CustomCodec } from '@ptp/types/codec'

/*
 * The movie record of current EOS R bodies (0xD29E): eight uint32 fields, the first its length (32).
 * Read from an R6 Mark III (27 choices) and an R8 Mark II (8 choices), darkgrade01/02, 2026-12-02:
 *
 *   [1] nominal frame rate x100   [2] frame size code   [3, 4] container   [5] compression
 *   [6] an option the R6 III offers on 4K up to 59.94 fps (0 or 16)   [7] exact frame rate x100
 *
 * Frame size codes are EDSDK 13.21.10's kEdsPropID_MovieParam sizes (0 1920x1080, 3 4096x2160,
 * 5 3840x2160, 7 2048x1080; only 3 and 7 offer exactly 24.00 fps, as DCI does). Container 3,1 and
 * compression 0 are MP4 and IPB (Standard) as on the EOS 80D's record (0xD1CD); an R8 II clip at
 * [32,3000,0,3,1,0,0,2997] and R6 III clips at [32,3000,5,3,1,0,{0,16},2997] probed as H.264 MP4 at
 * 1920x1080 and 3840x2160, 30000/1001 fps. Option 16 changed neither the stream nor the framing, so
 * it is kept by its number; a field Slate cannot name keeps the record's number too.
 */

const frameSizes = {
    0: '1920x1080',
    1: '1280x720',
    2: '640x480',
    3: '4096x2160',
    5: '3840x2160',
    7: '2048x1080',
    8: '8192x4320',
    9: '7680x4320',
} as const satisfies Readonly<Record<number, string>>

/** Frame rates by their exact frequency, in Sony's spellings: a true 24.00 fps is Sony's `24.00p` (0x16). */
const frameRates = {
    2398: '23.98p',
    2400: '24.00p',
    2500: '25p',
    2997: '29.97p',
    3000: '30p',
    5000: '50p',
    5994: '59.94p',
    6000: '60p',
    10000: '100p',
    11988: '119.88p',
    12000: '120p',
    15000: '150p',
    17982: '179.82p',
    20000: '200p',
} as const satisfies Readonly<Record<number, string>>

export const canonMovieRecordFrameSizes = [
    '1920x1080', '1280x720', '640x480', '4096x2160', '3840x2160', '2048x1080', '8192x4320', '7680x4320',
    '1920x1080 (option 16)', '1280x720 (option 16)', '640x480 (option 16)', '4096x2160 (option 16)',
    '3840x2160 (option 16)', '2048x1080 (option 16)', '8192x4320 (option 16)', '7680x4320 (option 16)',
] as const satisfies readonly `${(typeof frameSizes)[keyof typeof frameSizes]}${'' | ' (option 16)'}`[]
export const canonMovieRecordFrameRates = [
    '23.98p', '24.00p', '25p', '29.97p', '30p', '50p', '59.94p', '60p', '100p', '119.88p', '120p', '150p', '179.82p', '200p',
] as const satisfies readonly (typeof frameRates)[keyof typeof frameRates][]

export interface CanonMovieRecordValue {
    /** The exact advertised fields, joined; what a write chooses by. */
    key: string
    /** `3840x2160 29.97 fps · MP4 · IPB (Standard)`, or with the record's numbers where Slate has no name. */
    label: string
    /** `3840x2160`, with `(option 16)` when the record carries it; undefined for a size code Slate cannot name. */
    frameSize?: string
    /** `29.97p`; undefined for a rate Slate cannot name. */
    frameRate?: string
    container: 'MP4' | 'unknown'
    compression: 'IPB (Standard)' | 'unknown'
    wireValues: number[]
}

export function canonMovieRecordFromWire(wireValues: number[]): CanonMovieRecordValue {
    if (wireValues.length !== 8 || wireValues[0] !== 32) throw new Error(`Invalid Canon movie record (${wireValues.length} fields)`)
    if (wireValues.some(value => !Number.isInteger(value) || value < 0 || value > 0xffffffff))
        throw new Error('Canon movie record fields must be unsigned 32-bit integers')
    const [, nominal, size, containerA, containerB, compressionCode, option, exact] = wireValues as [number, number, number, number, number, number, number, number]
    // A real record's exact rate is its nominal rate or the NTSC one below it (29.97 for 30). In photo mode
    // both bodies sent a choice that is no record; written, it hung an R6 III and an R8 II (2026-12-02),
    // so anything else is refused here and stays unrecognized, never offered or written.
    const ntsc = Math.round((nominal * 1000) / 1001)
    if (nominal <= 0 || exact <= 0 || (exact !== nominal && Math.abs(exact - ntsc) > 1) || size > 0x0f)
        throw new Error(`Not a Canon movie record: ${wireValues.join(':')}`)
    const container = containerA === 3 && containerB === 1 ? 'MP4' : 'unknown'
    const compression = container === 'MP4' && compressionCode === 0 ? 'IPB (Standard)' : 'unknown'
    const optionLabel = option === 0 ? '' : option === 16 ? ' (option 16)' : undefined
    const sizeName = (frameSizes as Readonly<Record<number, string>>)[size]
    const frameSize = sizeName !== undefined && optionLabel !== undefined ? `${sizeName}${optionLabel}` : undefined
    const frameRate = (frameRates as Readonly<Record<number, string>>)[exact]
    const fps = exact / 100
    // A container or compression Slate cannot name keeps its numbers, so two records never share a label.
    const label =
        `${frameSize ?? `size ${size}${option ? ` option ${option}` : ''}`} ` +
        `${Number.isInteger(fps) ? fps.toFixed(0) : fps.toFixed(2)} fps · ` +
        `${container === 'MP4' ? container : `container ${containerA}.${containerB}`} · ` +
        `${compression === 'unknown' ? `compression ${compressionCode}` : compression}`
    return {
        key: wireValues.join(':'),
        label,
        ...(frameSize && { frameSize }),
        ...(frameRate && { frameRate }),
        container,
        compression,
        wireValues: [...wireValues],
    }
}

export class CanonMovieRecordCodec extends CustomCodec<CanonMovieRecordValue> {
    encode(value: CanonMovieRecordValue): Uint8Array {
        const record = canonMovieRecordFromWire(value.wireValues)
        const output = new Uint8Array(32)
        record.wireValues.forEach((field, index) => output.set(this.codecs.uint32.encode(field), index * 4))
        return output
    }

    decode(buffer: Uint8Array, offset = 0): { value: CanonMovieRecordValue; bytesRead: number } {
        if (offset + 32 > buffer.length) throw new Error('Canon movie record is truncated')
        const wireValues = Array.from({ length: 8 }, (_, index) => this.codecs.uint32.decode(buffer, offset + index * 4).value)
        return { value: canonMovieRecordFromWire(wireValues), bytesRead: 32 }
    }
}
