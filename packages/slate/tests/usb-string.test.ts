import { describe, expect, it } from 'vitest'
import { cleanUsbString } from '@transport/usb/usb-transport'

describe('a USB string from the descriptor', () => {
    it('loses the NUL padding a Canon R6 Mark III puts after its serial', () => {
        expect(cleanUsbString('08b64f0615445eb438eb6e8cdeab7bdf\u0000')).toBe('08b64f0615445eb438eb6e8cdeab7bdf')
    })
    it('is undefined when nothing is left', () => {
        expect(cleanUsbString('\u0000 ')).toBeUndefined()
        expect(cleanUsbString(null)).toBeUndefined()
    })
})
