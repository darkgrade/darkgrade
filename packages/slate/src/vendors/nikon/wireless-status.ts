import { protocolAccess } from '@camera/protocol-session'
import { nikonVendor } from '@vendors/nikon/vendor'
import type {Camera} from '@camera/index'
import {GetDevicePropDescEx, GetSupportedWirelessProfileTypes} from '@vendors/nikon/definitions/nikon-operation-definitions'
import {ConnectionPath} from '@vendors/nikon/definitions/nikon-property-definitions'
import {isVerifiedFeature} from '@camera/validated-models'

/** Z5 II and Z6 III USB/MTP §6.5.15.2 identifies the active transport only.
 * Read on every Nikon body; an unadvertised descriptor that is refused or malformed stays unknown. */
async function readConnectionPath(camera:Camera,information:{model:string;devicePropertiesSupported?:number[]},advertisedOperations:Set<number>,verifiedModel:boolean){
    const advertised=information.devicePropertiesSupported?.includes(ConnectionPath.code)===true
    const result:{advertised:boolean;queried:boolean;response?:number;value?:number;path:'usb'|'wifi'|'ethernet'|'unknown'}={advertised,queried:true,path:'unknown'}
    const operation=advertisedOperations.has(GetDevicePropDescEx.code)||verifiedModel
        ?GetDevicePropDescEx:protocolAccess(camera).driver.registry.operations.GetDevicePropDesc
    try{
        const reply=await protocolAccess(camera).send(operation,{DevicePropCode:ConnectionPath.code})
        result.response=reply.code
        const descriptor=reply.data,value=descriptor?.currentValueRaw
        if (
            reply.code !== 0x2001 ||
            descriptor?.devicePropertyCode !== ConnectionPath.code ||
            descriptor.dataType !== ConnectionPath.datatype ||
            typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 255
        ) return result
        result.value=value
        result.path=value===0?'usb':value===2?'wifi':value===3?'ethernet':'unknown'
    }catch{ /* Unsupported descriptors cannot establish a connection path. */ }
    return result
}

type WirelessQuery={code:number;name:'WsGetProfileMode'|'WsGetSupportedProfileType'|'WsGetResponderCfg'}
type WirelessQueryResult={advertised:boolean;queried?:boolean;response?:number;value?:number;configurationVersion?:number;profileCount?:number}

/** Malformed replies throw; the caller decides whether that is fatal for an unadvertised read. */
async function readWirelessQuery(camera:Camera,query:WirelessQuery,advertised:boolean):Promise<WirelessQueryResult>{
    const reply=await protocolAccess(camera).send({...query,description:'Read-only Nikon WTU wireless capability query',dataDirection:'out',operationParameters:[],responseParameters:[]} as const,{})
    const result:WirelessQueryResult={advertised,queried:true,response:reply.code}
    if(reply.code!==0x2001 || !reply.data)return result
    const view=new DataView(reply.data.buffer,reply.data.byteOffset,reply.data.byteLength)
    if(query.name==='WsGetResponderCfg'){
        if(view.byteLength<6)throw new Error('Nikon wireless configuration header is truncated')
        result.configurationVersion=view.getUint16(0,true)
        result.profileCount=view.getUint32(2,true)
        if(result.profileCount>64)throw new Error('Nikon wireless configuration profile count is invalid')
        return result
    }
    if(view.byteLength!==4)throw new Error('Nikon wireless capability response is malformed')
    result.value=view.getUint32(0,true)
    return result
}

/** Read-only Nikon WTU capabilities; a USB profile bank is not proof of an active Wi-Fi connection. */
export async function readNikonWirelessStatus(camera:Camera) {
    const instance=protocolAccess(camera).driver
    const information=await protocolAccess(camera).send(instance.registry.operations.GetDeviceInfo,{})
    if(information.code!==0x2001 || !information.data || !nikonVendor.manufacturer?.test(information.data.manufacturer))
        throw new Error('Nikon wireless diagnostics require a responding Nikon camera')
    const advertised=new Set(information.data.operationsSupportedRaw)
    const verifiedModelFallback=isVerifiedFeature('nikon-wireless-status',information.data.model)
    const connectionPath=await readConnectionPath(camera,information.data,advertised,verifiedModelFallback)
    const queries=[
        {code:0x9358,name:'WsGetProfileMode'},
        {code:GetSupportedWirelessProfileTypes.code,name:'WsGetSupportedProfileType'},
        {code:0x90eb,name:'WsGetResponderCfg'},
    ] as const
    const results:Record<string,WirelessQueryResult>={}
    for(const query of queries){
        if(advertised.has(query.code)){results[query.name]=await readWirelessQuery(camera,query,true);continue}
        // The Z5 II accepts these unadvertised provisioning reads on USB and rejects them on Wi-Fi.
        if (connectionPath.path === 'wifi' && information.data.model === 'Z5_2') {
            results[query.name] = { advertised: false, queried: false }
            continue
        }
        try{results[query.name]=await readWirelessQuery(camera,query,false)}
        catch{results[query.name]={advertised:false,queried:true}}
    }
    const knownReads = verifiedModelFallback || (connectionPath.advertised && queries.every(query => advertised.has(query.code)))
    const complete = connectionPath.path !== 'unknown'
        && results.WsGetProfileMode?.value !== undefined
        && results.WsGetSupportedProfileType?.value !== undefined
        && results.WsGetResponderCfg?.profileCount !== undefined
    const ftpOnly = results.WsGetSupportedProfileType?.value === 1
    return {
        model:information.data.model,
        connectionPath,
        usbProvisioning:ftpOnly?'ftp-only':'unverified',
        automaticRadioActivation:'unverified',
        wifiControl:connectionPath.path==='wifi'?'connected':connectionPath.path==='unknown'?'unverified':'not-active',
        bluetoothControl:'requires-camera-setup',
        queries:results,
        verifiedModelReadFallback:verifiedModelFallback,
        /** All status reads succeeded and were advertised or confirmed on this model. */
        verified: knownReads && complete,
        nextSteps:connectionPath.path==='wifi'?[
            'The camera confirms active Wi-Fi control. Reuse this session; no pairing or USB handoff is needed.',
            'Active Wi-Fi does not establish first-time pairing, Bluetooth remote control or endurance qualification.',
        ]:[
            ...(ftpOnly ? ['USB profile creation is limited to FTP uploads.'] : []),
            ...(information.data.model === 'Z5_2' ? ['If already paired through Connect to smart device, disconnect USB and use requestNikonWifi with the saved Bluetooth registration.'] : []),
            'For a computer profile, select Network → Connect to computer → Camera Control, then create and enable a network profile.',
            'Use a stable host GUID for PTP/IP pairing. Compare the PIN and confirm the computer on the camera. PIN pairing remains experimental.',
            'For Bluetooth, disconnect USB and other wireless connections, then open Wireless remote (ML-L7) options → Save wireless remote controller on the camera.',
        ],
    }
}
