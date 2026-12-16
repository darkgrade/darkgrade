import { inspectorSections } from '@camera/inspector'
import { createSonyRegistry } from '@vendors/registry'
import { describe, expect, it } from 'vitest'

describe('silent shooting is an explicit prerequisite, not an automatic shutter override', () => {
    it('round trips the verified FX2 PTP values, not the Canon numbers', () => {
        const registry = createSonyRegistry(true), prop = registry.properties.SilentMode
        const codec = typeof prop.codec === 'function' ? prop.codec(registry) : prop.codec
        expect(prop.code).toBe(0xd0db)
        expect([...codec.encode('On')]).toEqual([2]); expect(codec.decode(Uint8Array.of(1)).value).toBe('Off')
    })
    it('offers an on/off switch only for an observed two-choice control and leaves the shutter alone', () => {
        const shutter = {id:'shutterType' as const, value:'Electronic', writable:false, enabled:false}
        const silent = {id:'silentShooting' as const, value:'On', allowedValues:['On','Off'], writable:true, enabled:true}
        const rows = inspectorSections({silentShooting:silent,shutterType:shutter})[0]!.rows
        expect(rows).toMatchObject([{control:'silentShooting',label:'Silent shooting',kind:'switch',enabled:true,choices:[{value:'Off'},{value:'On'}]},{control:'shutterType',enabled:false}])
        expect(inspectorSections({shutterType:shutter})[0]!.rows).toHaveLength(1)
        expect(inspectorSections({silentShooting:{...silent,allowedValues:['On'],writable:false}})[0]!.rows[0]).toMatchObject({kind:'choice',enabled:false})
    })
})
