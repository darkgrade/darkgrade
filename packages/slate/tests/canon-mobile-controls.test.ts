import {expect,it} from 'vitest'
import {canonTestCamera} from '@tests/fixtures/canon-camera'
import {observeCanonControls} from '@vendors/canon/controls'

it('only exposes the effective filter, and only offers the mic gain range in movie manual input',async()=>{
 const {camera,cache}=canonTestCamera(),p=camera.registry.properties
 camera.refreshEventProperties=async()=>{}
 let movie=false; camera.listUnknownPropertyStates=()=>[{code:0xd1c2,codeHex:'0xd1c2',name:'FixedMovie',rawValue:movie?1:0}]
 cache.set(p.CanonMovieRecVolumeIntMic,{current:47});cache.set(p.CanonMovieSoundRecording,{current:'On',allowed:['On','Off']});cache.set(p.CanonColorFilter,{current:'AccentRed',allowed:['AccentRed','StoryBlue']});cache.set(p.CanonLogGamma,{current:'Canon Log off'});
 async function states(){return Object.fromEntries((await observeCanonControls(camera)).states.map(s=>[s.name,s]))}
 expect((await states()).CanonColorFilter).toBeUndefined();movie=true
 cache.set(p.CanonBuiltInMicMode,{current:'Auto',allowed:['Auto','Manual']});expect((await states()).CanonMovieRecVolumeIntMic?.writable).toBe(false)
 cache.set(p.CanonBuiltInMicMode,{current:'Manual',allowed:['Auto','Manual']});expect((await states()).CanonMovieRecVolumeIntMic?.range).toEqual({minimum:0,maximum:63,step:1})
 cache.set(p.CanonColorMode,{current:'Color Filter'});expect((await states()).CanonColorFilter?.value).toBe('AccentRed');expect((await states()).CanonLogGamma).toBeUndefined()
 cache.set(p.CanonMovieSoundRecording,{current:'Off'});expect((await states()).CanonMovieRecVolumeIntMic?.writable).toBe(false);expect((await states()).CanonBuiltInMicMode).toBeUndefined()
 movie=false;expect((await states()).CanonMovieRecVolumeIntMic?.range).toBeUndefined()
})

it('only offers built-in wind filtering for sound-enabled movies and retains the body’s actual choices',async()=>{
 const {camera,cache}=canonTestCamera(),p=camera.registry.properties;camera.refreshEventProperties=async()=>{};let movie=false
 camera.listUnknownPropertyStates=()=>[{code:0xd1c2,codeHex:'0xd1c2',name:'FixedMovie',rawValue:movie?1:0}];const field=async()=>(await observeCanonControls(camera)).states.find(s=>s.name==='CanonBuiltInWindFilter')
 cache.set(p.CanonBuiltInWindFilter,{current:'On',allowed:['On','Off']});cache.set(p.CanonMovieSoundRecording,{current:'On'});expect(await field()).toBeUndefined();movie=true
 expect(await field()).toMatchObject({code:0xd263,value:'On',allowedValues:['On','Off'],writable:true});cache.set(p.CanonBuiltInWindFilter,{current:'On'});expect((await field())?.writable).toBe(false)
 cache.set(p.CanonMovieSoundRecording,{current:'Off'});expect(await field()).toBeUndefined()
})
