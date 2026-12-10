import { describe, expect, it } from 'vitest'
import { nikonLensName } from '@vendors/nikon/lens'

describe('nikonLensName', () => {
    it('names a constant-aperture zoom', () => {
        expect(nikonLensName({ focalMin: 2400, focalMax: 12000, apertureMin: 400, apertureMax: 400 })).toBe('24-120 mm f/4')
    })
    it('names a variable-aperture zoom', () => {
        expect(nikonLensName({ focalMin: 2400, focalMax: 7000, apertureMin: 350, apertureMax: 560 })).toBe('24-70 mm f/3.5-5.6')
    })
    it('names a prime', () => {
        expect(nikonLensName({ focalMin: 5000, focalMax: 5000, apertureMin: 180, apertureMax: 180 })).toBe('50 mm f/1.8')
    })
    it('leaves out an unreported aperture and refuses values that are no lens', () => {
        expect(nikonLensName({ focalMin: 2800, focalMax: 2800, apertureMin: 0, apertureMax: 0 })).toBe('28 mm')
        expect(nikonLensName({ focalMin: 0, focalMax: 0, apertureMin: 0, apertureMax: 0 })).toBeNull()
        expect(nikonLensName({ focalMin: 7000, focalMax: 2400, apertureMin: 400, apertureMax: 400 })).toBeNull()
    })
})
