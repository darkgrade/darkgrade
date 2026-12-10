import { describe, expect, it } from 'vitest'
import { cameraDisplayName } from '@camera/identification/display-name'

describe('cameraDisplayName', () => {
    it('names a body by its common name, without the USB descriptor filler', () => {
        expect(cameraDisplayName({ vendorId: 0x04b0, productId: 0x0454, model: 'NIKON DSC Z6_3' })).toBe('Nikon Z6 III')
        expect(cameraDisplayName({ vendorId: 0x054c, productId: 0x0f4a, model: 'ILME-FX2' })).toBe('Sony FX2')
        // Named by USB id alone (`--camera 054c:0f4a`), from the identity table.
        expect(cameraDisplayName({ vendorId: 0x054c, productId: 0x0f4a })).toBe('Sony FX2')
    })

    it('falls back to the make when nothing specific is reported', () => {
        expect(cameraDisplayName({ vendorId: 0x04cb, productId: 0x0305 })).toBe('Fujifilm camera')
        expect(cameraDisplayName({ vendorId: 0x054c, productId: 0xffff })).toBe('Sony camera')
    })
})
