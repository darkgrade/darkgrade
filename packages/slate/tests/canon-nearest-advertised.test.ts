import { nearestAdvertised } from '@vendors/canon/canon-camera'
import { expect, it } from 'vitest'

// Studio launch: what a mode change carries across when the other mode does not offer the value in use.
const movieShutters = ['1/8', '1/10', '1/13', '1/15', '1/20', '1/25', '1/30', '1/50', '1/60', '1/125', '1/8000']

it('takes the nearest shutter the mode offers, in stops', () => {
    expect(nearestAdvertised(movieShutters, '1/5')).toBe('1/8')
    expect(nearestAdvertised(movieShutters, '30"')).toBe('1/8')
    expect(nearestAdvertised(movieShutters, '0.3"')).toBe('1/8')
    expect(nearestAdvertised(movieShutters, '1/16000')).toBe('1/8000')
    expect(nearestAdvertised(movieShutters, '1/40')).toBe('1/50')
})

it('takes the nearest ISO and aperture', () => {
    expect(nearestAdvertised(['100', '200', '400', '25600'], '102400')).toBe('25600')
    expect(nearestAdvertised(['f/4', 'f/5.6', 'f/8'], 'f/2.8')).toBe('f/4')
})

it('leaves a value that is not a number to the camera', () => {
    expect(nearestAdvertised(['Auto', 'Daylight'], 'Cloudy')).toBeUndefined()
    expect(nearestAdvertised(['100', '200'], 'Auto')).toBeUndefined()
    expect(nearestAdvertised(undefined, '1/5')).toBeUndefined()
})
