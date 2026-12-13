import { canonLens, viewfinderFocalLength } from '@vendors/canon/lens'
import { describe, expect, it } from 'vitest'

describe('canonLens', () => {
    it('reads the NUL-padded LensName an EOS R6 Mark III sent (2026-12-09)', () => {
        const hex = '524632342d3130356d6d204634204c2049532055534d' + '00'.repeat(42)
        expect(canonLens(hex)).toEqual({ name: 'RF24-105mm F4 L IS USM', focalLengthMillimetres: null })
    })
    it('reports no lens for an empty or missing name', () => {
        expect(canonLens('0000000000')).toBeUndefined()
        expect(canonLens('')).toBeUndefined()
        expect(canonLens(undefined)).toBeUndefined()
    })
})

describe('Canon EVF focal-length metadata', () => {
    const field = (n: number) => { const data = new Uint8Array(4); new DataView(data.buffer).setUint32(0, n, true); return { type: 33, data } }
    it('reads only the exact focal record, including nonzero buffer offsets', () => {
        expect(viewfinderFocalLength([{ type: 8, data: field(105).data }, { type: 33, data: Uint8Array.of(99,24,0,0,0).subarray(1) }])).toBe(24)
    })
    it('does not turn an absent, duplicate, truncated or reserved value into a measurement', () => {
        for (const records of [[],[field(0)],[field(0xffff)],[field(0xffffffff)],[field(24),field(24)],[{type:33,data:new Uint8Array(3)}]]) expect(viewfinderFocalLength(records)).toBeNull()
    })
})
