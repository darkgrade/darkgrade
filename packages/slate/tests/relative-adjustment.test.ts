import { describe, expect, it } from 'vitest'
import { applyRelativeAdjustment as apply, planRelativeAdjustment as plan, undoRelativeAdjustment as undo } from '@camera/settings/relative-adjustment'

const knob = (value: string, ...allowedValues: string[]) => ({ value, allowedValues, writable: true, enabled: true })
describe('planRelativeAdjustment', () => {
    it('uses an offered compensation before changing sensitivity or depth of field', () => {
        expect(plan({ exposureCompensation: knob('0.0', '-0.3', '0.0', '+0.3', '+0.7'), iso: knob('ISO 400', 'ISO 800') },
            { stops: 1 / 3 })).toEqual({ id: 'exposureCompensation', from: '0.0', value: '+0.3' })
    })
    it('skips unavailable or automatic settings and preserves the active shutter units', () => {
        const iso = { ...knob('ISO 400', 'ISO 800'), writable: false }
        expect(plan({ iso, aperture: knob('Auto', 'f/2'), shutterSpeed: knob('90°', '1/60', '180°') }, { stops: 1 }).value).toBe('180°')
        expect(plan({ iso: knob('ISO 400','ISO 800','Auto') }, { stops: 1 }).value).toBe('ISO 800')
        expect(plan({ aperture: knob('f/4','f/8','f/2.8') }, { stops: -2 }).value).toBe('f/8')
        expect(plan({ shutterSpeed: knob('1/125','Bulb','1/250','2"') }, { stops: -1 }).value).toBe('1/250')
    })
    it('rounds Kelvin to an observed step or choice, without changing the balance mode', () => {
        const colorTemperature = { ...knob('5500'), range: { minimum:3000, maximum:6000, step:100 } }
        const controls = { colorTemperature, whiteBalance: knob('Color Temperature') }
        expect(plan(controls,{kelvin:175}).value).toBe('5700')
        expect(plan(controls,{kelvin:2000}).value).toBe('6000')
        expect(plan({...controls,colorTemperature:knob('5500','5000','5600','6000')},{kelvin:200}).value).toBe('5600')
        expect(() => plan({...controls,whiteBalance:knob('Daylight')},{kelvin:-100})).toThrow(/manual Kelvin/)
    })
    it('uses the same nearest directional tick for a range as for its explicit choices', () => {
        const ranged = { ...knob('0.0'), range: { minimum: -1, maximum: 1, step: 0.5 } }
        const iso = knob('ISO 400', 'ISO 200', 'ISO 800')
        for (const stops of [0.1, -0.1]) {
            const offered = plan({ iso, exposureCompensation: knob('0.0', '-1.0', '-0.5', '0.0', '+0.5', '+1.0') }, { stops })
            expect(plan({ iso, exposureCompensation: ranged }, { stops })).toEqual(offered)
        }
        // At the end of the range there really is no higher compensation; only then use ISO.
        expect(plan({ iso, exposureCompensation: { ...ranged, value: '+1.0' } }, { stops: 0.1 }).id).toBe('iso')
        const kelvin = { ...knob('5200'), range: { minimum: 2500, maximum: 10000, step: 100 } }
        for (const [delta, expected] of [[25, '5300'], [-25, '5100']] as const)
            expect(plan({ colorTemperature: kelvin, whiteBalance: knob('Color Temperature') }, { kelvin: delta }).value).toBe(expected)
    })
    it('refuses absent, locked, unknown, nonnumeric and exhausted choices', () => {
        for (const iso of [undefined, {...knob('ISO 400','ISO 800'),enabled:false}, knob('Auto','ISO 800'),knob('ISO 400','ISO 200')])
            expect(() => plan({iso},{stops:1})).toThrow(/No writable setting/)
        for (const stops of [0,NaN,Infinity]) expect(() => plan({},{stops})).toThrow(/finite, nonzero/)
    })
})

const manual = 'Color Temperature', optIn = { allowModeChange: true }
function body() {
    const wb = knob('Auto', 'Auto', manual), temperature = { ...knob('5200'), range: { minimum: 3000, maximum: 6500, step: 100 } }
    const writes: string[] = []
    return { wb, temperature, writes,
        async controls() { return { whiteBalance: wb, colorTemperature: wb.value === manual ? temperature : undefined } },
        async set(id: string, value: string) {
            writes.push(value)
            if (id === 'whiteBalance') wb.value = value
            else temperature.value = value
            return { value }
        },
    }
}

describe('relative temperature workflow', () => {
    it.each([2,3,4])('never silently moves preset %d to the first Kelvin slot', async n => {
        const camera = body(); camera.wb.value = 'Color Temperature ' + n; camera.wb.allowedValues.push(camera.wb.value)
        await expect(apply(camera,{kelvin:100},optIn)).rejects.toThrow(/No writable setting/)
        expect(camera.writes).toEqual([])
    })
    it('enters offered manual mode, plans with newly available bounds, and undoes both writes in reverse', async () => {
        const camera = body()
        const changes = await apply(camera, { kelvin: 175 }, optIn)
        expect(await undo(camera, changes)).toEqual([{ setting: 'colorTemperature', to: '5200' }, { setting: 'whiteBalance', to: 'Auto' }])
        expect(camera.writes).toEqual([manual, '5400', '5200', 'Auto'])
    })
    it.each([2, 3, 4])('leaves externally selected preset %i untouched after an acknowledged mode switch', async slot => {
        const camera = body(), set = camera.set
        camera.set = async (id, value) => {
            const reply = await set(id, value)
            if (id === 'whiteBalance') camera.wb.value = manual + ' ' + slot
            return reply
        }
        camera.controls = async () => ({ whiteBalance: camera.wb, colorTemperature: camera.temperature })
        await expect(apply(camera, { kelvin: 100 }, optIn)).rejects.toThrow(/white balance/i)
        expect(camera.writes).toEqual([manual])
        expect(camera.temperature.value).toBe('5200')
        expect(camera.wb.value).toBe(manual + ' ' + slot)
    })
    it('requires opt-in, a valid delta and a writable round trip from the observed mode', async () => {
        const camera = body()
        await expect(apply(camera, { kelvin: 200 })).rejects.toThrow(/manual Kelvin/)
        await expect(apply(camera, { kelvin: 0 }, optIn)).rejects.toThrow(/nonzero/)
        for (const patch of [{ writable: false }, { writable: true, allowedValues: ['Auto'] }, { allowedValues: [manual] }]) {
            Object.assign(camera.wb, patch)
            await expect(apply(camera, { kelvin: 200 }, optIn)).rejects.toThrow(/manual Kelvin/)
        }
        expect(camera.writes).toEqual([])
    })
    it('restores the mode when the new capabilities cannot move or the temperature write fails', async () => {
        const camera = body()
        camera.temperature.writable = false
        await expect(apply(camera, { kelvin: 200 }, optIn)).rejects.toThrow(/No writable/)
        expect(camera.writes).toEqual([manual, 'Auto'])
        camera.temperature.writable = true
        const set = camera.set
        camera.set = async (id, value) => {
            if (id === 'colorTemperature') throw Error('write refused')
            return set(id, value)
        }
        await expect(apply(camera, { kelvin: 200 }, optIn)).rejects.toThrow(/write refused/)
        expect(camera.writes).toEqual([manual, 'Auto', manual, 'Auto'])
    })
    it('does not roll back over an externally changed mode', async () => {
        const camera = body(), set = camera.set
        camera.set = async (id, value) => {
            if (id === 'colorTemperature') { camera.wb.value = 'Daylight'; throw Error('write refused') }
            return set(id, value)
        }
        await expect(apply(camera, { kelvin: 200 }, optIn)).rejects.toThrow(/write refused.*could not restore/)
        expect(camera.writes).toEqual([manual])
    })
    it.each(['temperature', 'wb'] as const)('refuses the entire undo on an external %s change', async key => {
        const camera = body(), changes = await apply(camera, { kelvin: 200 }, optIn)
        camera[key].value = key === 'wb' ? 'Daylight' : '5600'
        await expect(undo(camera, changes)).rejects.toThrow(/leaving it untouched/)
        expect(camera.writes).toEqual([manual, '5400'])
    })
    it('checks again before restoring the original mode', async () => {
        const camera = body(), changes = await apply(camera, { kelvin: 200 }, optIn), set = camera.set
        camera.set = async (id, value) => { const observed = await set(id, value); camera.temperature.value = '6000'; return observed }
        await expect(undo(camera, changes)).rejects.toThrow(/leaving it untouched/)
        expect(camera.writes).toEqual([manual, '5400', '5200'])
    })
})
