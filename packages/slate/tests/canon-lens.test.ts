import { canonLens } from '@vendors/canon/lens'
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
