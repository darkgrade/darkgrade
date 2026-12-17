import {readNikonWirelessStatus} from '@vendors/nikon/wireless-status'
import {describe,expect,it,vi} from 'vitest'
import {createNikonRegistry} from '@vendors/registry'
import {DevicePropDescCodec} from '@ptp/datasets/device-prop-desc-dataset'

function fixture({manufacturer='Nikon Corporation',model='Z6_3',advertised=true,malformed=false,queryFailure=false,queryThrow=false,pathValue=0,pathAdvertised=false,pathWrongProperty=false,pathType=2,pathThrow=false}={}) {
    const integer=(value:number)=>{const bytes=new Uint8Array(4);new DataView(bytes.buffer).setUint32(0,value,true);return bytes}
    const send=vi.fn(async(operation:{code:number})=>{
        if(operation.code===0x1001)return {code:0x2001,data:{manufacturer,model,operationsSupportedRaw:advertised?[0x9358,0x936d,0x90eb]:[],devicePropertiesSupported:pathAdvertised?[0xd12e]:[]}}
        if(queryFailure)return {code:0x2005}
        if(queryThrow)throw new Error('Operation not supported')
        if(operation.code===0x943a||operation.code===0x1014){
            if(pathThrow)throw new Error('Descriptor unsupported')
            return {code:0x2001,data:{dataType:pathType,devicePropertyCode:pathWrongProperty?0x5001:0xd12e,currentValueRaw:pathValue}}
        }
        if(operation.code===0x9358)return {code:0x2001,data:integer(3)}
        if(operation.code===0x936d)return {code:0x2001,data:integer(1)}
        const bytes=new Uint8Array(malformed?3:59)
        if(!malformed)new DataView(bytes.buffer).setUint16(0,200,true)
        return {code:0x2001,data:bytes}
    })
    return {send,get driver(){return ({registry:createNikonRegistry(true)})}}
}

describe('Nikon wireless prerequisite diagnostics',()=>{
    it('reads advertised capabilities without writes, credentials, or a false radio-ready claim',async()=>{
        const camera=fixture()
        const result=await readNikonWirelessStatus(camera as any)
        expect(result.usbProvisioning).toBe('ftp-only')
        expect(result.automaticRadioActivation).toBe('unverified')
        expect(result.wifiControl).toBe('not-active')
        expect(result.queries.WsGetResponderCfg).toEqual({advertised:true,queried:true,response:0x2001,configurationVersion:200,profileCount:0})
        expect(camera.send.mock.calls.map(([operation])=>operation.code)).toEqual([0x1001,0x943a,0x9358,0x936d,0x90eb])
        expect(JSON.stringify(result)).not.toMatch(/passphrase|ssid|hostGuid/i)
        expect(result.verified).toBe(true)
    })
    it.each(['Z6_3', 'Z5_2'])('verifies omitted reads on %s without claiming Wi-Fi control', async model => {
        const camera=fixture({advertised:false, model})
        const result=await readNikonWirelessStatus(camera as any)
        expect(result.usbProvisioning).toBe('ftp-only')
        expect(result.queries.WsGetSupportedProfileType).toEqual({advertised:false,queried:true,response:0x2001,value:1})
        expect(result.queries.WsGetResponderCfg).toMatchObject({configurationVersion:200, profileCount:0})
        expect(result.queries.WsGetProfileMode?.value).toBe(3)
        expect(result).toMatchObject({
            verifiedModelReadFallback: true, verified: true, connectionPath: {path: 'usb'},
            wifiControl: 'not-active', automaticRadioActivation: 'unverified',
        })
        expect(result.nextSteps.join(' ')).toContain('FTP')
        expect(result.nextSteps.some(step => step.includes('requestNikonWifi'))).toBe(model === 'Z5_2')
        expect(camera.send.mock.calls.map(([operation]) => operation.code)).toEqual([0x1001,0x943a,0x9358,0x936d,0x90eb])
    })
    it.each([{queryFailure:true}, {queryThrow:true}, {malformed:true}, {pathThrow:true}, {pathWrongProperty:true}, {pathType:1}])(
        'keeps incomplete Z5 II status unverified even on a known model %j', async failure => {
            const camera = fixture({model:'Z5_2', advertised:false, ...failure})
            const result = await readNikonWirelessStatus(camera as any)
            expect(result).toMatchObject({verifiedModelReadFallback:true, verified:false})
        }
    )
    it('does not infer Wi-Fi from an unknown path on a verified body', async () => {
        const result = await readNikonWirelessStatus(fixture({model:'Z5_2', pathValue:255}) as any)
        expect(result).toMatchObject({verified:false, wifiControl:'unverified'})
    })
    it('tries unadvertised reads on other Nikon bodies and marks the result unverified',async()=>{
        const camera=fixture({advertised:false,model:'Z8'})
        const result=await readNikonWirelessStatus(camera as any)
        expect(result).toMatchObject({usbProvisioning:'ftp-only',verifiedModelReadFallback:false,verified:false})
        expect(result.queries.WsGetSupportedProfileType).toEqual({advertised:false,queried:true,response:0x2001,value:1})
        expect(camera.send.mock.calls.map(([operation])=>operation.code)).toEqual([0x1001,0x1014,0x9358,0x936d,0x90eb])
    })
    it.each([{queryFailure:true},{queryThrow:true},{malformed:true}] as {queryFailure?:boolean;queryThrow?:boolean;malformed?:boolean}[])('keeps an unvalidated body unavailable when unadvertised reads fail: %j',async options=>{
        const result=await readNikonWirelessStatus(fixture({advertised:false,model:'D850',...options}) as any)
        expect(result.verified).toBe(false)
        if(!options.malformed)expect(result.usbProvisioning).toBe('unverified')
        expect(result.queries.WsGetResponderCfg).toMatchObject({advertised:false,queried:true})
        expect(result.queries.WsGetResponderCfg?.profileCount).toBeUndefined()
    })
    it('rejects malformed profile headers',async()=>{
        await expect(readNikonWirelessStatus(fixture({malformed:true}) as any)).rejects.toThrow('truncated')
    })
    it('refuses a non-Nikon body before any vendor query',async()=>{
        const camera=fixture({manufacturer:'Canon'})
        await expect(readNikonWirelessStatus(camera as any)).rejects.toThrow('Nikon')
        expect(camera.send).toHaveBeenCalledOnce()
    })
})


describe('Nikon actual connection path',()=>{
    it.each([[0,'usb'],[2,'wifi'],[3,'ethernet'],[255,'unknown']] as const)('reports raw path %s as %s without claiming provisioning or control readiness',async(value,path)=>{
        const camera=fixture({pathValue:value})
        const result=await readNikonWirelessStatus(camera as any)
        expect(result.connectionPath).toEqual({advertised:false,queried:true,response:0x2001,value,path})
        expect(result.wifiControl).toBe(path==='wifi'?'connected':path==='unknown'?'unverified':'not-active')
        if(path==='wifi')expect(result.nextSteps.join(' ')).not.toContain('create and enable')
        expect(result.automaticRadioActivation).toBe('unverified')
        expect(camera.send).toHaveBeenNthCalledWith(2,expect.objectContaining({code:0x943a}),{DevicePropCode:0xd12e})
    })
    it.each([false, true])('only reads advertised profile data over Z5 II Wi-Fi (advertised %s)', async advertised => {
        const camera = fixture({ model: 'Z5_2', advertised, pathValue: 2 })
        const status = await readNikonWirelessStatus(camera as any)
        expect(status.wifiControl).toBe('connected')
        expect(status.verified).toBe(advertised)
        expect(Object.values(status.queries).map(query => query.queried)).toEqual([advertised, advertised, advertised])
        expect(camera.send.mock.calls.map(([op]) => op.code)).toEqual(
            advertised ? [0x1001, 0x943a, 0x9358, 0x936d, 0x90eb] : [0x1001, 0x943a]
        )
    })
    it.each([true,false])('reads ConnectionPath with the standard descriptor on an older unvalidated body (advertised: %s)',async pathAdvertised=>{
        const camera=fixture({model:'D850',advertised:false,pathAdvertised,pathValue:2})
        const result=await readNikonWirelessStatus(camera as any)
        expect(result.connectionPath).toEqual({advertised:pathAdvertised,queried:true,response:0x2001,value:2,path:'wifi'})
        expect(result.verified).toBe(false)
        expect(camera.send).toHaveBeenNthCalledWith(2,expect.objectContaining({code:0x1014}),{DevicePropCode:0xd12e})
    })
    it('preserves unsupported, malformed and failed reads as unknown',async()=>{
        for(const options of [{queryFailure:true},{pathWrongProperty:true},{pathThrow:true},{pathValue:-1},{pathValue:256},{pathValue:1.5}]){
            expect((await readNikonWirelessStatus(fixture(options) as any)).connectionPath.path).toBe('unknown')
            expect((await readNikonWirelessStatus(fixture(options) as any)).connectionPath.value).toBeUndefined()
        }
    })
    it('decodes a real descriptor while preserving unknown future connection values',()=>{
        const registry=createNikonRegistry(true),codec=new DevicePropDescCodec(registry,true)
        for(const value of [0,2,3,255]){
            const bytes=new Uint8Array([0x2e,0xd1,0,0,2,0,0,0,value,0])
            const result=codec.decode(bytes).value
            expect(result.devicePropertyName).toBe('ConnectionPath')
            expect(result.currentValueRaw).toBe(value)
            expect(result.currentValueDecoded).toBe(value)
        }
    })
})
