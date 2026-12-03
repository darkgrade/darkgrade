import { redactMessage } from '@contribute/schema'
import { describe, expect, it } from 'vitest'

/* How view refusals are worded in call entries; the legacy form is what a collector from before 2026-12-02 checks. */

describe('view refusals in call entries', () => {
    it("keeps a refused view's frame size in the redacted message (a setting value, not a serial)", () => {
        // nikonViewChoice / canonMovieRecordChoice word these refusals themselves.
        expect(redactMessage('Nikon does not offer 3840x2160 with the current NikonMovieRecordScreenSize settings')).toContain('3840x2160')
        expect(redactMessage('Canon does not offer 7680x4320 with the current movie settings')).toContain('7680x4320')
        expect(redactMessage('Nikon does not offer 3840x2160 now', true)).toBe('Nikon does not offer [id] now')
        expect(redactMessage('Serial A29YB618328BBM refused')).toBe('Serial [id] refused')
    })
})
