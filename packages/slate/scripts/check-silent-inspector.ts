/** Bench only. The public Camera API, inspector and setControl must agree before, during and after an explicit quiet-mode change. */
import { Camera } from '../src/camera/index'
import { verifyHost, read } from '../../bench/src/replug-host'
import { uiFilter, uiSocket } from '../../bench/src/replug-guards'
import { walkInventory } from '../../bench/src/walk-proof'
import { writeFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
const [selector, pin, prefix] = process.argv.slice(2); assert(selector && pin && prefix)
const sony = selector === '054c:0f4a:D561000F5AFA'; assert(sony || selector === '04a9:3323'); const seriallessPin=sony ? undefined : pin; verifyHost(selector,undefined,seriallessPin)
uiSocket(walkInventory(read('/usr/sbin/ioreg','-p','IOUSB','-l','-w0')),selector,seriallessPin)
const camera = new Camera({ device:{usb:{filters:[uiFilter(selector,seriallessPin)]}}, stopMacCameraDaemons:false,firstContact:false })
async function snap(stage:string) {
    assert.equal((await camera.getInfo()).serialNumber,pin); assert.equal(await camera.getRecordingState(),'idle'); assert.equal(await camera.getPhotoVideoMode(),'photo')
    const caps=await camera.getCapabilities(), silent=caps.controls.silentShooting, shutter=caps.controls.shutterType
    assert(silent && shutter && silent.enabled && silent.writable); assert.deepEqual([...(silent.allowedValues??[])].sort(),['Off','On'])
    const row=caps.inspector?.flatMap(section=>section.rows).find(r=>'control' in r && r.control==='silentShooting');assert(row && 'displayValue' in row && row.kind==='switch' && row.enabled && row.displayValue===silent.value)
    await writeFile(`${prefix}-${stage}.json`,JSON.stringify(caps)+'\n',{flag:'wx'});console.log(stage, silent.value,shutter.value,shutter.allowedValues);return {silent:silent.value,shutter:shutter.value,choices:shutter.allowedValues,writable:shutter.writable}
}
try {
    await camera.connect();const initial=await snap('before');assert.equal(initial.silent,'On');assert.equal(initial.shutter,'Electronic')
    try {await camera.setControl('silentShooting','Off');const off=await snap('off');assert.equal(off.silent,'Off');assert(off.writable && off.choices?.includes('Mechanical') && off.choices?.includes('Electronic'))}
    finally {const val=(await camera.getCapabilities()).controls.silentShooting?.value;if(val==='Off')await camera.setControl('silentShooting','On');assert.deepEqual(await snap('restored'),initial)}
} finally {await camera.disconnect()}
