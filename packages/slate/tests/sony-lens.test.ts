import { sonyFocalLengthMillimetres, sonyLens } from '@vendors/sony/lens'
import { describe, expect, it } from 'vitest'

const property = (code: number, value: number | string, enabled = true) => ({ code, value, rawValue: value, enabled })
const name = (text: string) => property(0xd07b, text)
const distance = (thousandths: number, enabled: boolean) => property(0xd00b, thousandths, enabled)

describe('Sony focal length', () => {
    it('believes an enabled ZoomDistance', () => {
        expect(sonyFocalLengthMillimetres([name('FE 24-70mm F2.8 GM II'), distance(50000, true)])).toBe(50)
    })
    it('drops a disabled ZoomDistance from a manual-zoom lens (a7 V, FE 24-70mm GM II)', () => {
        expect(sonyFocalLengthMillimetres([name('FE 24-70mm F2.8 GM II'), distance(24000, false)])).toBeNull()
    })
    it('believes a disabled ZoomDistance from a PZ lens inside its range (FX2, FE PZ 16-35mm F4 G)', () => {
        const lens = name('FE PZ 16-35mm F4 G')
        expect(sonyFocalLengthMillimetres([lens, distance(16500, false)])).toBe(16.5)
        expect(sonyFocalLengthMillimetres([lens, distance(35000, false)])).toBe(35)
        expect(sonyFocalLengthMillimetres([lens, distance(70000, false)])).toBeNull()
        expect(sonyLens([lens, distance(24000, false)])).toEqual({ name: 'FE PZ 16-35mm F4 G', focalLengthMillimetres: 24 })
    })
    it('reports nothing while the distance unit is unknown', () => {
        expect(sonyFocalLengthMillimetres([name('FE PZ 16-35mm F4 G'), distance(16500, true), property(0xd029, 1)])).toBeNull()
    })
})
