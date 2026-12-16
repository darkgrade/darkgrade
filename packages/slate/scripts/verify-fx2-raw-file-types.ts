/** Bench evidence only: one actual ARW at each distinct, enabled raw type this FX2 advertises.
 * Use Slate's normal validated set + confirmed readback. No candidate number is named until its file is inspected.
 * No deletes. Output must be an empty directory. */
import { Camera } from '../src/camera/index'
import { cameraContext } from '../src/camera/camera-context'
import { verifyHost } from '../../bench/src/replug-host'
import { readdir, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import assert from 'node:assert/strict'
const selector='054c:0f4a:D561000F5AFA',pin='00000000000000003287400001006330',out=process.argv[2]
verifyHost(selector);assert(out && (await readdir(out)).length===0)
const c=new Camera({vendorId:0x054c,device:{usb:{filters:[{vendorId:0x054c,productId:0x0f4a,serialNumber:'D561000F5AFA'}]}},firstContact:false,stopMacCameraDaemons:false})
async function body(){assert.equal((await c.getInfo()).serialNumber,pin);assert.equal(await c.getRecordingState(),'idle');assert.equal(await c.getPhotoVideoMode(),'photo')}
try{await c.connect();await body();const orig=await c.getPhotoFormat();assert.equal(orig,'JPEG'); const caps=await c.getCapabilities();assert(caps.controls.photoFormat?.allowedValues?.includes('RAW'))
 try{await c.setPhotoFormat('RAW');assert.equal(await c.getPhotoFormat(),'RAW');const driver=cameraContext(c).driver as any;const property=driver.registry.properties.RawFileCompressionType;assert.equal(property.code,0xd288);
 const desc=async()=>{const d=await driver.readDescriptor(property.code);assert(d.vendorExtensions.enabled && d.sonyGetSetFlag===1 && d.dataType===2 && Array.isArray(d.supportedValuesRaw));return d}
 const first=await desc(),original=first.currentValueRaw;const values=first.supportedValuesRaw;assert.equal(original,1);assert.deepEqual([...values].sort(),[1,2,3,4,5]);console.log('verified offered codes',values,'original',original)
 const write=async(v:number)=>{await body();assert((await desc()).supportedValuesRaw.includes(v));await driver.set({...property,codec:driver.registry.codecs.uint8},v);assert.equal((await desc()).currentValueRaw,v)}
 let last=original
 try{for(const v of [5,2,3,4]){assert.equal((await desc()).currentValueRaw,last);last=v;await write(v);let baseline=new Set((await c.listMedia()).map(f=>f.id));const shot=await c.takePhoto({autofocus:false,destination:'card',download:false});assert(shot.mediaId && !baseline.has(shot.mediaId) && /\.ARW$/i.test(shot.name!));console.log('shot',v,JSON.stringify(shot));const files=(await c.listMedia()).filter(f=>f.id===shot.mediaId);assert.equal(files.length,1);const file=files[0]!;assert.equal(file.name,shot.name);assert(file.sizeBytes && file.sizeBytes<256*1024*1024);const bytes=await c.downloadMedia(file.id);assert.equal(bytes.length,file.sizeBytes);await writeFile(join(out,`wire-${v}-${file.name}`),bytes,{flag:'wx'});console.log('file',v,file.name,bytes.length,createHash('sha256').update(bytes).digest('hex'));assert.equal((await desc()).currentValueRaw,v)}}finally{const now=(await desc()).currentValueRaw;if(now!==original){assert.equal(now,last);await write(original)}assert.equal((await desc()).currentValueRaw,original);console.log('restored wire',original)}
 }finally{await body();const format=await c.getPhotoFormat();if(format==='RAW')await c.setPhotoFormat(orig);assert.equal(await c.getPhotoFormat(),orig);console.log('restored format',orig)}await body();console.log('complete')
}finally{await c.disconnect()}
