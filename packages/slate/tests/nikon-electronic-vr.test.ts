import { test, expect } from 'vitest'
import type { DevicePropDesc } from '@ptp/datasets/device-prop-desc-dataset'
import { electronicVRDescriptor } from '@vendors/nikon/controls'
const d: DevicePropDesc = {devicePropertyCode:0xd314,devicePropertyName:'NikonElectronicVR', devicePropertyDescription:'Electronic VR',dataType:2,getSet:'GET_SET',factoryDefaultValue:0,currentValueRaw:1,currentValueDecoded:'On',currentValueBytes:Uint8Array.of(1),formFlag:1,minimumValue:'Off',maximumValue:'On',stepSize:'On'}
test('Nikon movie Electronic VR: two exact wire values, independent from optical VR',()=>{
    expect(electronicVRDescriptor(d)?.supportedValuesRaw).toEqual([0,1]);expect(electronicVRDescriptor(d)?.supportedValuesDecoded).toEqual(['Off','On'])
    expect(electronicVRDescriptor({...d,getSet:'GET'})?.getSet).toBe('GET');expect(electronicVRDescriptor({...d,dataType:4})).toBeUndefined();expect(electronicVRDescriptor({...d,currentValueRaw:2})).toBeUndefined()
    for(const change of [{formFlag:0},{maximumValue:2},{minimumValue:'On'},{stepSize:'Off'}]){const r=electronicVRDescriptor({...d,...change});expect(r?.getSet).toBe('GET');expect(r?.supportedValuesRaw).toEqual([])}
})
