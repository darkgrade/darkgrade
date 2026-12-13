import { Camera } from '../src/camera/index'
import { cameraContext } from '../src/camera/camera-context'
import { verifyHost } from '../../bench/src/replug-host'
import assert from 'node:assert/strict'
const selector='054c:0f4a:D561000F5AFA',pin='00000000000000003287400001006330',out=process.argv[2]
const c=new Camera({vendorId:0x054c,device:{usb:{filters:[{vendorId:0x054c,productId:0x0f4a,serialNumber:'D561000F5AFA'}]}},firstContact:false,stopMacCameraDaemons:false})
async function body(){assert.equal((await c.getInfo()).serialNumber,pin);assert.equal(await c.getRecordingState(),'idle');assert.equal(await c.getPhotoVideoMode(),'photo')}
verifyHost(selector)
const dir=process.env.HOME+'/repositories/studio-from-main',app=process.env.HOME+'/Applications/Darkgrade Studio Native.app'
function cmd(args:string[],env={}) {const r=Bun.spawnSync(args,{cwd:dir,stdout:'inherit',stderr:'inherit',env:{...process.env,...env}});assert.equal(r.exitCode,0)}
const matrix=process.argv[2]==='--installed-matrix'
if(matrix){assert.match(process.env.STUDIO_QUALIFIED_HOST_SHA??'',/^[a-f0-9]{64}$/);cmd(['scripts/verified-host.sh',app,process.env.STUDIO_QUALIFIED_HOST_SHA!])}
async function state(){await body();const d=cameraContext(c).driver as any;const fields:{code:number,value:number,writable:boolean,choices:number[]}[]=[];for(const code of [0xd0db,0xd0df,0x500c]){const v=await d.readDescriptor(code);assert(v);fields.push({code,value:v.currentValueRaw,writable:v.sonyGetSetFlag===1&&v.vendorExtensions.enabled===true,choices:v.vendorExtensions.enumValuesSet.raw})}console.log(JSON.stringify(fields));return fields}
async function setSilent(v:1|2){const s=(await state())[0]!;assert(s.writable && s.choices.includes(v));const d=cameraContext(c).driver as any;await d.set({...d.registry.properties.ShutterType,code:0xd0db,name:'SilentMode',codec:d.registry.codecs.uint8},v);assert.equal((await state())[0]!.value,v)}
try{await c.connect();const original=await state();assert.deepEqual(original.map(v=>v.value),[2,3,2]);let handedOff=false,shutter:string|undefined;
 try{await setSilent(1);shutter=await c.getShutterType();assert(['Mechanical','Electronic'].includes(shutter!));if(shutter==='Electronic')await c.setShutterType('Mechanical');const ready=await state();assert.equal(ready[1]!.value,2);assert(ready[1]!.writable);console.log('flash available',ready[2]!.writable);if(matrix){await c.disconnect();handedOff=true;cmd(['scripts/tool-matrix.sh','--camera',selector],{DARKGRADE_CAMERA:selector,STUDIO_MATRIX_MODE:'both',STUDIO_MATRIX_SHUTTER:'default',STUDIO_SCENARIO:'matrix',STUDIO_PTP_SERIAL:pin,MATRIX_RELEASE_APP:app});}}
 finally{if(handedOff){verifyHost(selector);await c.connect()}const s=await state();if(s[0]!.value===1){if(shutter==='Electronic'&&s[1]!.value===2)await c.setShutterType('Electronic');await setSilent(2)}assert.deepEqual(await state(),original);console.log('restored original silent, shutter and flash descriptors')}}finally{await c.disconnect();console.log('closed')}
