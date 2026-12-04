export interface TakeMedia {id:string;filename:string;bytes:number;downloadUrl?:string;verified:boolean}
export interface TakeCamera {
    prepare():Promise<void>
    start():Promise<{recordingConfirmed:boolean;evidence:string}>
    stop():Promise<{stopped:boolean;media:TakeMedia[];warning?:string}>
    collect(media:TakeMedia[],progress:(bytes:number,total:number)=>void):Promise<TakeMedia[]>
    close():Promise<void>
}
/** stopRequestedAt precedes the first adapter stop attempt; stoppedAt includes card finalization/media discovery. */
export interface TakeCameraState {camera:string;state:'preparing'|'ready'|'recording'|'stopping'|'stopped'|'collected'|'error'|'uncertain';recordingConfirmed?:boolean;startedAt?:string;stopRequestedAt?:string;stoppedAt?:string;evidence?:string;error?:string;warning?:string;media:TakeMedia[];transferredBytes?:number;totalBytes?:number;transferRecovery?:string}
export interface VideoTakeState {id:string;name:string;stage:'preparing'|'armed'|'recording'|'stopping'|'review'|'collecting'|'complete'|'attention';createdAt:string;maximumMinutes:number;error?:string;stopRequested?:boolean;startedAt?:string;stoppedAt?:string;startSkewMilliseconds?:number;
    /** True once the take ran for `maximumMinutes` and was stopped by its safety stop rather than by the caller. */
    safetyStopped?:boolean;cameras:TakeCameraState[]}
const message=(error:unknown)=>error instanceof Error?error.message:String(error)
function matchesOriginalMedia(original:TakeMedia[],files:TakeMedia[]):boolean {
    if(!Array.isArray(files)||files.length!==original.length)return false
    const expected=new Map(original.map(file=>[file.id,file]))
    if(expected.size!==original.length||new Set(files.map(file=>file.id)).size!==files.length)return false
    return files.every(file=>{
        const source=expected.get(file.id)
        return Boolean(source&&file.verified===true&&typeof file.downloadUrl==='string'&&file.downloadUrl.length>0&&file.filename===source.filename&&Number.isSafeInteger(file.bytes)&&file.bytes>0&&file.bytes===source.bytes)
    })
}

/**
 * Device-independent take lifecycle shared by applications and MCP. No framesync is implied.
 * `maximumMinutes` is the safety stop: once every camera records, a timer runs that long and then stops the take as
 * `stop()` does (marking `state.safetyStopped`). It ends when the last camera stops and never keeps the process alive.
 * A camera whose stop then fails stays `uncertain` with the take in `attention`, as after any failed stop: it is not retried.
 * `collect()` completes a take when every camera that recorded has its clips; one that recorded but reported no clip
 * keeps the take in `attention`, and one that never started has nothing to collect.
 */
export class VideoTake {
    readonly state:VideoTakeState
    private busy=false
    private starting=false
    private stopRequested=false
    private attempted=new Set<string>()
    private safetyStop?:ReturnType<typeof setTimeout>
    constructor(id:string,name:string,private readonly devices:Map<string,TakeCamera>,maximumMinutes=30,private readonly publish:(state:VideoTakeState)=>void=()=>{}){
        if(!id||!devices.size||devices.size>64||!Number.isFinite(maximumMinutes)||maximumMinutes<1||maximumMinutes>120)throw new Error('Choose 1–64 cameras and a safety stop of 1–120 minutes')
        this.state={id,name:name.trim().slice(0,100)||'Untitled take',stage:'preparing',createdAt:new Date().toISOString(),maximumMinutes,cameras:[...devices.keys()].map(camera=>({camera,state:'preparing',media:[]}))}
    }
    /** Resume collection from persisted stopped-take evidence; never infer an interrupted stop. */
    static resume(state:VideoTakeState,devices:Map<string,TakeCamera>,publish:(state:VideoTakeState)=>void=()=>{}){
        if(!Array.isArray(state.cameras)||!state.cameras.length||new Set(state.cameras.map(camera=>camera.camera)).size!==state.cameras.length)throw new Error('A persisted take needs distinct camera identities')
        if(state.cameras.some(camera=>['recording','stopping','ready','uncertain','preparing'].includes(camera.state)))throw new Error('Confirm all recording stopped before resuming collection')
        if(state.cameras.some(camera=>!devices.has(camera.camera)))throw new Error('A camera from this take is unavailable')
        const take=new VideoTake(state.id,state.name,devices,state.maximumMinutes,publish)
        Object.assign(take.state,structuredClone(state))
        // Nothing is copying after a restart: a take saved mid-collection goes back to review so collect() can finish it.
        if(take.state.stage==='collecting')take.state.stage='review'
        return take
    }
    private changed(){this.publish(structuredClone(this.state))}
    async prepare(){
        if(this.busy||this.state.stage!=='preparing')throw new Error('This take is already prepared or started')
        this.busy=true;this.changed()
        try{
            await Promise.all(this.state.cameras.map(async state=>{try{await this.devices.get(state.camera)!.prepare();state.state='ready'}catch(error){state.state='error';state.error=message(error)}this.changed()}))
            if(this.stopRequested){await this.releasePreparedCameras();this.state.stage='review'}
            else if(this.state.cameras.some(camera=>camera.state!=='ready')){await this.releasePreparedCameras();this.state.stage='attention'}
            else this.state.stage='armed'
            this.changed();return this.state
        }finally{this.busy=false}
    }
    async start(){
        if(this.starting)throw new Error('A take start is already in progress')
        this.starting=true
        try{return await this.startPrepared()}finally{this.starting=false}
    }
    private async startPrepared(){
        if(this.busy||!['preparing','armed'].includes(this.state.stage))throw new Error('This take has already been started')
        if(this.stopRequested){await this.releasePreparedCameras();this.state.stage='review';this.changed();return this.state}
        if(this.state.stage==='preparing')await this.prepare()
        if(this.state.stage!=='armed')return this.state
        this.busy=true;this.changed()
        try{
            await Promise.all(this.state.cameras.map(async state=>{
                this.attempted.add(state.camera)
                try{const result=await this.devices.get(state.camera)!.start();state.state='recording';state.recordingConfirmed=result.recordingConfirmed;state.evidence=result.evidence;state.startedAt=new Date().toISOString()}
                catch(error){state.state='uncertain';state.error=message(error)}this.changed()
            }))
            if(this.stopRequested||this.state.cameras.some(camera=>camera.state!=='recording')){await this.stopAttempted();this.state.stage=this.stopRequested&&!this.attempted.size?'review':'attention';await this.closeIdle();this.changed();return this.state}
            const times=this.state.cameras.map(camera=>Date.parse(camera.startedAt!))
            this.state.stage='recording';this.state.startedAt=new Date(Math.min(...times)).toISOString();this.state.startSkewMilliseconds=Math.max(...times)-Math.min(...times)
            this.safetyStop=setTimeout(()=>void this.stopAtMaximum(),this.state.maximumMinutes*60000);this.safetyStop.unref?.()
            this.changed();return this.state
        }finally{this.busy=false}
    }
    /** The safety stop: the same path as stop(). An operation already running is told to stop everything when it ends. */
    private async stopAtMaximum(){
        if(!this.attempted.size)return
        this.state.safetyStopped=true;this.requestStop()
        if(!this.busy)await this.stop().catch(()=>undefined)
    }
    private async stopAttempted(){
        await Promise.all(this.state.cameras.filter(state=>this.attempted.has(state.camera)).map(async state=>{await this.stopOne(state);this.changed()}))
        this.state.stoppedAt=new Date().toISOString()
    }
    private async stopOne(state:TakeCameraState){
        try{state.stopRequestedAt??=new Date().toISOString();this.changed();const result=await this.devices.get(state.camera)!.stop();if(!result.stopped)throw new Error('Camera did not confirm recording stopped');state.state='stopped';state.media=structuredClone(result.media);state.warning=result.warning;state.stoppedAt=new Date().toISOString();delete state.error;this.attempted.delete(state.camera);if(!this.attempted.size)clearTimeout(this.safetyStop)}
        catch(error){state.state='uncertain';state.error=message(error)}
    }
    /** Stop one camera while the remaining cameras continue their take. */
    async stopCamera(camera:string){
        if(this.busy)throw new Error('A take operation is still running')
        const state=this.state.cameras.find(state=>state.camera===camera)
        if(!state)throw new Error('This camera is not part of the take')
        if(!this.attempted.has(camera))return this.state
        if(!['recording','attention'].includes(this.state.stage))throw new Error('Wait for the take to start before stopping an individual camera')
        this.busy=true;state.state='stopping'
        if(this.attempted.size===1)this.state.stage='stopping'
        this.changed()
        try{
            await this.stopOne(state)
            if(this.stopRequested)await this.stopAttempted()
            await this.closeIdle()
            this.state.stage=this.state.cameras.some(camera=>camera.state==='recording')?'recording':this.attempted.size?'attention':'review'
            if(!this.attempted.size)this.state.stoppedAt=new Date().toISOString()
            this.changed();return this.state
        }finally{this.busy=false}
    }
    async stop(){
        if(this.busy)throw new Error('A take operation is still running')
        if(!this.attempted.size){if(['preparing','armed'].includes(this.state.stage)){await this.releasePreparedCameras();this.state.stage='review';this.changed()}return this.state}
        this.busy=true;this.state.stage='stopping';this.changed()
        try{await this.stopAttempted();await this.closeIdle();this.state.stage=this.attempted.size?'attention':'review';this.changed();return this.state}finally{this.busy=false}
    }
    async collect(){
        if(this.busy)throw new Error('A take operation is still running')
        if(this.attempted.size||!['review','attention','complete'].includes(this.state.stage))throw new Error('Confirm all cameras stopped before collecting footage')
        if(this.state.stage==='complete')return this.state
        this.busy=true;this.state.stage='collecting';this.changed()
        try{
            // Limit simultaneous large transfers and make retries camera-specific.
            for(const state of this.state.cameras){
                if(state.state==='collected')continue
                if(!state.media.length){if(state.startedAt)state.error='The camera recorded but reported no clip to collect';continue}
                try{
                    delete state.error
                    const original=structuredClone(state.media)
                    let files:TakeMedia[]=[]
                    for(let attempt=0;attempt<2;attempt++){
                        try{files=await this.devices.get(state.camera)!.collect(structuredClone(original),(bytes,total)=>{state.transferredBytes=bytes;state.totalBytes=total;this.changed()});break}
                        catch(error){
                            if(attempt||(error as {retryable?:boolean})?.retryable!==true)throw error
                            state.transferRecovery='Transfer interrupted · reconnecting and retrying automatically'
                            state.transferredBytes=0;this.changed()
                        }
                    }
                    delete state.transferRecovery
                    if(!matchesOriginalMedia(original,files))throw new Error('Transferred footage did not match the camera files')
                    state.media=files;state.totalBytes=files.reduce((total,file)=>total+file.bytes,0);state.transferredBytes=state.totalBytes;state.state='collected';delete state.error
                }catch(error){delete state.transferRecovery;state.error=message(error)}
                finally{
                    // Release finished cameras while another original transfers.
                    // Their bench keep-alive must not remain blocked by this take.
                    try{await this.devices.get(state.camera)!.close()}
                    catch(error){state.warning=[state.warning,'Camera connection release needs attention: '+message(error)].filter(Boolean).join('; ')}
                }
                this.changed()
            }
            // A camera that never started recording has nothing to collect; one that recorded must have its clips.
            this.state.stage=this.state.cameras.every(camera=>camera.state==='collected'||(camera.state==='stopped'&&!camera.startedAt&&!camera.media.length))?'complete':'attention';this.changed();return this.state
        }finally{await this.closeIdle();this.busy=false}
    }
    private async releasePreparedCameras(){
        for(const camera of this.state.cameras)if(['ready','preparing'].includes(camera.state)){
            camera.state='stopped'
            camera.warning='Recording was cancelled before this camera started'
        }
        await this.closeIdle()
    }
    async closeIdle(){await Promise.allSettled([...this.devices].filter(([camera])=>!this.attempted.has(camera)).map(([,device])=>device.close()))}
    requestStop(){this.stopRequested=true;this.state.stopRequested=true;this.changed()}
    hasUnstoppedCameras(){return this.attempted.size>0}
}
