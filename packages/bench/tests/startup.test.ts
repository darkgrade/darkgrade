import { expect, test } from 'vitest'
import { hasPicture } from '../src/parsing.ts'
import { startOnExternalPower } from '../src/startup.ts'

test('recognizes a dark picture but rejects uniform dropout and an incomplete frame', () => {
    const pixels = new Uint8Array(144).fill(4)
    expect(hasPicture(pixels)).toBe(false)
    pixels[20] = 24
    expect(hasPicture(pixels)).toBe(true)
    expect(hasPicture(pixels.subarray(1))).toBe(false)
    pixels[0] = 2
    pixels[15] = 20
    pixels[128] = 8
    pixels[143] = 25
    pixels.set([45, 47, 54, 44], 70)
    expect(hasPicture(pixels)).toBe(false)
})

function rig(failAt = '') {
    const events: string[] = []
    const record = async (event: string) => {
        events.push(event)
        if (event === failAt) throw new Error(event)
    }
    const control = (name: string) => (on: boolean) => record(name + (on ? '+' : '-'))
    const power = { usb: control('USB'), hdmi: control('HDMI'), supply: control('AC') }
    return { events, power, wait: (ms: number) => record(String(ms)) }
}

test.each([2000, 60000] as const)('restores USB after the external supply and HDMI last (%i ms)', async hold => {
    const { events, power, wait } = rig()
    await startOnExternalPower(power, wait, hold)
    expect(events).toEqual(['USB-', 'HDMI-', 'AC-', String(hold), 'AC+', '10000', 'USB+', '3000', 'HDMI+'])
})

test('restores only attempted switches after an uncertain cutoff', async () => {
    const { events, power, wait } = rig('HDMI-')
    await expect(startOnExternalPower(power, wait, 2000)).rejects.toThrow('HDMI-')
    expect(events).toEqual(['USB-', 'HDMI-', 'USB+', 'HDMI+'])
})

test('applies the supplied USB delay and leaves HDMI powered', async () => {
    const { events, power, wait } = rig()
    await startOnExternalPower(power, wait, 8000, { keepHdmi: true, usbDelayMs: 15000 })
    expect(events).toEqual(['USB-', 'AC-', '8000', 'AC+', '15000', 'USB+', '3000'])
})

test('restores USB after a supply timeout without disturbing an always-on adapter', async () => {
    const { events, power, wait } = rig('AC+')
    await expect(startOnExternalPower(power, wait, 8000, { keepHdmi: true, usbDelayMs: 15000 })).rejects.toThrow('AC+')
    expect(events).toEqual(['USB-', 'AC-', '8000', 'AC+', 'AC+', 'USB+'])
})

test('starts without an adapter and still observes the camera USB delay', async () => {
    const {
        events,
        power: { usb, supply },
        wait,
    } = rig()
    await startOnExternalPower({ usb, supply }, wait, 8000, { keepHdmi: true, usbDelayMs: 15000 })
    expect(events).toEqual(['USB-', 'AC-', '8000', 'AC+', '15000', 'USB+', '3000'])
})

test('a USB-only startup restores power and the camera socket on error', async () => {
    const {
        events,
        power: { usb, supply },
        wait,
    } = rig('AC-')
    await expect(startOnExternalPower({ usb, supply }, wait, 2000)).rejects.toThrow('AC-')
    expect(events).toEqual(['USB-', 'AC-', 'AC+', 'USB+'])
})
