import type {Camera} from '@camera/index'
import {protocolAccess,type ProtocolSession} from '@camera/protocol-session'
import {OK} from '@ptp/definitions/response-definitions'
import {GetDevicePropDescEx} from '@vendors/nikon/definitions/nikon-operation-definitions'
import {MovieRecProhibitionCondition} from '@vendors/nikon/definitions/nikon-property-definitions'

/** Fresh read on an owned Nikon session, including bodies omitting this descriptor from DeviceInfo. */
export async function readNikonRecordingStatus(target:Camera|Pick<ProtocolSession,'send'>){
    const camera=protocolAccess(target)
    try{
        const response=await camera.send(GetDevicePropDescEx,{DevicePropCode:MovieRecProhibitionCondition.code})
        const descriptor=response.data,flags=descriptor?.currentValueRaw
        if(response.code!==OK.code||descriptor?.devicePropertyCode!==MovieRecProhibitionCondition.code||typeof flags!=='number'||!Number.isInteger(flags)||flags<0||flags>0xffffffff)return undefined
        return {confirmed:true as const,source:'nikon-ptp-0xd0a4' as const,observedAt:new Date().toISOString(),prohibitionBits:flags,recording:Boolean(flags&0x400),bufferedImages:Boolean(flags&0x200)}
    }catch{return undefined}
}

/** Throws `message` unless a fresh read confirms no recording and no pending card writes. */
export async function requireNikonIdle(target:Camera|Pick<ProtocolSession,'send'>,message:string){
    const status=await readNikonRecordingStatus(target)
    if(!status||status.recording||status.bufferedImages)throw new Error(message)
}

/** LiveViewProhibitionCondition (0xD1A4, UINT32, Get): each set bit is a reason StartLiveView would fail. */
const LIVE_VIEW_PROHIBITION_CONDITION = 0xd1a4
/** Bit 17 on every Z body's USB reference: live view cannot start because the camera is too hot. */
export const NIKON_LIVE_VIEW_TOO_HOT = 1 << 17

/** Fresh read of why live view could not start now; undefined when the body does not answer it. */
export async function readNikonLiveViewProhibition(target:Camera|Pick<ProtocolSession,'send'>):Promise<number|undefined>{
    const camera=protocolAccess(target)
    try{
        const response=await camera.send(GetDevicePropDescEx,{DevicePropCode:LIVE_VIEW_PROHIBITION_CONDITION})
        const descriptor=response.data,flags=descriptor?.currentValueRaw
        if(response.code!==OK.code||descriptor?.devicePropertyCode!==LIVE_VIEW_PROHIBITION_CONDITION||typeof flags!=='number'||!Number.isInteger(flags)||flags<0||flags>0xffffffff)return undefined
        return flags
    }catch{return undefined}
}
