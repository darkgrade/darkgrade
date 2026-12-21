import { redactMessage } from '@contribute/schema'
import { describe, expect, it } from 'vitest'

/* How view refusals are worded in call entries; the legacy form is what a collector from before 2026-12-02 checks. */

describe('view refusals in call entries', () => {
    it('removes network endpoints and media references from diagnostic messages', () => {
        expect(redactMessage('connect EHOSTDOWN 192.0.2.4:15740 - Local (192.0.2.10:51764)')).toBe('connect EHOSTDOWN [host] - Local ([host])')
        expect(redactMessage('connect ENETUNREACH [fe80::1%en0]:15740')).toBe('connect ENETUNREACH [host]')
        expect(redactMessage('connect ECONNREFUSED ::1:15740')).toBe('connect ECONNREFUSED [host]')
        expect(redactMessage('getaddrinfo ENOTFOUND camera.local')).toBe('getaddrinfo ENOTFOUND [host]')
        expect(redactMessage('No such file ptp:20001:00010001:00234:_MG_0016.CR2')).toBe('No such file [media]')
        expect(redactMessage('{"id":"ptp:20001:001:DSC_0001.JPG","name":"DSC_0001.JPG"}')).toBe('[media]')
        expect(redactMessage('Read 3840x2160 at 1/200 failed with 0x200f')).toBe('Read 3840x2160 at 1/200 failed with 0x200f')
    })

    it("keeps a refused view's frame size in the redacted message (a setting value, not a serial)", () => {
        // nikonViewChoice / canonMovieRecordChoice word these refusals themselves.
        expect(redactMessage('Nikon does not offer 3840x2160 with the current NikonMovieRecordScreenSize settings')).toContain('3840x2160')
        expect(redactMessage('Canon does not offer 7680x4320 with the current movie settings')).toContain('7680x4320')
        expect(redactMessage('Nikon does not offer 3840x2160 now', true)).toBe('Nikon does not offer [id] now')
        expect(redactMessage('Serial A29YB618328BBM refused')).toBe('Serial [id] refused')
    })
})
