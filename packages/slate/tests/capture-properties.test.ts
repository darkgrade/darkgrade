import { isSafeProtocolProperty } from '@contribute/protocol'
import { capturePropertyCodes } from '@vendors/capture-properties'
import { expect, it } from 'vitest'

it("keeps the camera's clock out of a capture, and the parity controls in it", () => {
    const canon = capturePropertyCodes(0x04a9)
    // CanonUtcTime: a clock, refused by Matrix's fixed snapshot list (2026-12-02).
    expect(canon.has(0xd17c)).toBe(false)
    for (const code of [0xd194, 0xd229, 0xd12c, 0xd243, 0xd29e]) expect(canon.has(code)).toBe(true)
    const nikon = capturePropertyCodes(0x04b0)
    for (const code of [0xd0af, 0xd0a0, 0xd1f8, 0x0001d005, 0x0001d006, 0xd030, 0x0001d033, 0xd1ac]) expect(nikon.has(code)).toBe(true)
})


it('does not widen persisted or disclosed data when Silent shooting becomes controllable', () => {
    expect(capturePropertyCodes(0x04a9).has(0xd129)).toBe(false)
    expect(isSafeProtocolProperty(0x04a9, 0xd129)).toBe(false)
    for (const code of [0xd1af, 0xd0d2, 0xd288, 0xe043, 0xd0db]) {
        expect(capturePropertyCodes(0x054c).has(code)).toBe(true)
        expect(isSafeProtocolProperty(0x054c, code)).toBe(false)
    }
})
