import { Logger } from '@core/logger'
import { NikonCamera } from '@vendors/nikon/nikon-camera'
import { DeviceBusy, OK } from '@ptp/definitions/response-definitions'
import { afterEach, describe, expect, it, vi } from 'vitest'

const metadata = () => ({
    majorVersion: 2, minorVersion: 1,
    wholeSize: { horizontal: 6048, vertical: 3400 },
    displayAreaSize: { horizontal: 6048, vertical: 3400 },
    displayCenterCoords: { horizontal: 3024, vertical: 1700 },
    liveViewImageImageSize: { horizontal: 640, vertical: 360 },
    afFrameSize: { horizontal: 815, vertical: 884 },
    afFrameCenterCoords: { horizontal: 3024, vertical: 848 },
    afDrivingEnabled: 1, focusDrivingStatus: 0, focusingJudgementResult: 0,
    reserved: new Uint8Array(7), afFrameData: new Uint8Array(760),
    autoCaptureSubjectDetection: new Uint8Array(52), reservedEnd: new Uint8Array(118),
    liveViewImage: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]),
})

function fixture() {
    const transport = { isLittleEndian: () => true, isConnected: () => true,
        connect: vi.fn(), disconnect: vi.fn(), send: vi.fn(), receive: vi.fn(),
        classRequestReset: vi.fn(), getType: () => 'USB', on: vi.fn() }
    const camera = new NikonCamera(transport as any, new Logger({ captureConsole: false, renderInTerminal: false }))
    let frame = metadata()
    let supported = [0x90c1, 0x9204, 0x9205, 0x9206, 0x9428, 0x90c8, 0x9201]
    const calls: { name: string; params: any }[] = []
    const responses = new Map<string, number>()
    const send = vi.spyOn(camera, 'send').mockImplementation(async (operation, params) => {
        calls.push({ name: operation.name, params })
        const code = responses.get(operation.name) ?? OK.code
        if (operation.name === 'GetDeviceInfo') return { code, data: { operationsSupportedRaw: supported } } as any
        if (operation.name === 'GetLiveViewImageEx') return { code, data: frame } as any
        return { code } as any
    })
    return { camera, calls, responses, send, transport, setFrame: (next: any) => { frame = next },
        setSupported: (next: number[]) => { supported = next } }
}

/** Answers LiveViewStatus, LiveViewSelector and, for any other property, the movie prohibition condition. */
const observe = (camera: NikonCamera, status: string, selector: string, condition = 'none') =>
    vi.spyOn(camera, 'get').mockImplementation(async property =>
        (property.name === 'LiveViewStatus' ? status : property.name === 'LiveViewSelector' ? selector : condition) as any)

afterEach(() => { vi.useRealTimers() })

describe('Nikon capability-gated focus', () => {
    it('preserves JPEG data and returns fresh metadata without duplicating JPEG bytes', async () => {
        const { camera, setFrame } = fixture()
        const first = await camera.captureLiveView({ includeInfo: false })
        expect(first.data).toEqual(metadata().liveViewImage)
        expect(first.nikonMetadata).toMatchObject({ majorVersion: 2, wholeSize: { horizontal: 6048, vertical: 3400 } })
        for (const field of ['liveViewImage', 'reserved', 'afFrameData', 'autoCaptureSubjectDetection', 'reservedEnd'])
            expect(first.nikonMetadata).not.toHaveProperty(field)
        setFrame({ ...metadata(), focusingJudgementResult: 2 })
        expect((await camera.captureLiveView()).nikonMetadata?.focusingJudgementResult).toBe(2)
    })

    it('reports Nikon OutOfFocus as an unsuccessful focus result even if metadata reports focused', async () => {
        const { camera, responses, setFrame } = fixture()
        await camera.captureLiveView()
        responses.set('DeviceReady', 0xa002)
        setFrame({ ...metadata(), focusingJudgementResult: 2 })
        expect((await camera.performAutofocus()).focusAcquired).toBe(false)
    })

    it('supports coordinate boundaries and rejects invalid coordinates or missing dimensions before point writes', async () => {
        const { camera, calls, setFrame } = fixture()
        await camera.touchFocus(1, 1, { focus: false })
        expect(calls.find(call => call.name === 'ChangeAfArea')?.params).toEqual({ X: 6047, Y: 3399 })
        calls.length = 0
        await expect(camera.touchFocus(NaN, 0)).rejects.toThrow('normalized')
        await expect(camera.touchFocus(-0.1, 0)).rejects.toThrow('normalized')
        expect(calls).toEqual([])
        setFrame({ ...metadata(), wholeSize: { horizontal: 0, vertical: 0 } })
        await expect(camera.touchFocus(0.5, 0.5, { focus: false })).rejects.toThrow('dimensions')
        expect(calls.some(call => call.name === 'ChangeAfArea')).toBe(false)
    })

    it('bounds focus inputs before sending', async () => {
        const { camera, calls } = fixture()
        await expect(camera.driveFocus('near', 0)).rejects.toThrow('lens steps')
        await expect(camera.driveFocus('far', 32768)).rejects.toThrow('lens steps')
        await expect(camera.performAutofocus(0)).rejects.toThrow('timeout')
        expect(calls).toEqual([])
    })

    it('bounds autofocus completion and cancels only an advertised autofocus command', async () => {
        vi.useFakeTimers()
        const { camera, responses, calls } = fixture()
        await camera.captureLiveView()
        responses.set('DeviceReady', DeviceBusy.code)
        const assertion = expect(camera.performAutofocus(100)).rejects.toThrow('timed out')
        await vi.advanceTimersByTimeAsync(120)
        await assertion
        expect(calls.filter(call => call.name === 'AfDriveCancel')).toHaveLength(1)
    })

    it('bounds existing readiness polling and fails immediately on non-busy error responses', async () => {
        vi.useFakeTimers()
        const { camera, responses } = fixture()
        responses.set('DeviceReady', DeviceBusy.code)
        const assertion = expect(camera.captureLiveView()).rejects.toThrow('timed out')
        await vi.advanceTimersByTimeAsync(5100)
        await assertion
        responses.set('DeviceReady', 0xa004)
        await expect(camera.captureLiveView()).rejects.toThrow('0xa004')
    })

    it('reads only advertised extended vendor IDs with kind 13 and bounded uint32 array validation', async () => {
        const { camera, send, setSupported } = fixture()
        setSupported([0x9439])
        const bytes = new Uint8Array(12), view = new DataView(bytes.buffer)
        view.setUint32(0, 2, true); view.setUint32(4, 0xd061, true); view.setUint32(8, 0x10000001, true)
        const original = send.getMockImplementation()!
        send.mockImplementation(async (operation, ...parameters) => operation.name === 'GetVendorCodes'
            ? { code: OK.code, data: bytes } as any : original(operation, ...parameters) as any)
        expect(await camera.getVendorPropertyCodes()).toEqual([0xd061, 0x10000001])
        expect(send).toHaveBeenCalledWith(camera.registry.operations.GetVendorCodes, { Kind: 13 }, undefined, 16400)
        view.setUint32(0, 4097, true)
        await expect(camera.getVendorPropertyCodes()).rejects.toThrow('invalid array length')
        view.setUint32(0, 1, true)
        await expect(camera.getVendorPropertyCodes()).rejects.toThrow('invalid array length')
        setSupported([])
        await expect(camera.getVendorPropertyCodes()).rejects.toThrow('advertise GetVendorCodes')
    })

    it('rejects failed start and stop movie responses instead of reporting completion', async () => {
        const { camera, responses } = fixture()
        observe(camera, 'OFF', 'VIDEO')
        responses.set('StartMovieRecord', 0xa004)
        await expect(camera.sendStartRecording()).rejects.toThrow('StartMovieRecord failed')
        responses.set('EndMovieRecord', 0xa004)
        await expect(camera.sendStopRecording()).rejects.toThrow('EndMovieRecord failed')
    })

    it('bounds image-buffer readiness and never starts a movie when the buffer remains busy', async () => {
        vi.useFakeTimers()
        const { camera, calls } = fixture()
        observe(camera, 'OFF', 'VIDEO', 'imagesInBuffer')
        const assertion = expect(camera.sendStartRecording()).rejects.toThrow('image buffer did not become ready')
        await vi.advanceTimersByTimeAsync(5100)
        await assertion
        expect(calls.some(call => call.name === 'StartMovieRecord')).toBe(false)
    })

    it.each([[0x2019, 'DeviceBusy', false], [0xa004, 'InvalidStatus', true], [0xa00e, 'MfDriveStepInsufficiency', false]])(
        'names manual-focus response %i as %s, suggesting AF-S only for a status refusal', async (code, name, advice) => {
            const { camera, responses } = fixture()
            responses.set('MfDrive', code as number)
            const error = await camera.driveFocus('near').catch(failure => failure)
            expect(error.message).toContain(name as string)
            expect(error.message.includes('AF-S')).toBe(advice)
        }
    )

    it('cleans up owned movie setup modes and restores the photo selector after a prohibition', async () => {
        const { camera, calls } = fixture()
        observe(camera, 'OFF', 'PHOTO', 'noCardInserted')
        const set = vi.spyOn(camera, 'set').mockResolvedValue(undefined)
        await expect(camera.sendStartRecording()).rejects.toThrow('noCardInserted')
        expect(calls.filter(call => ['ChangeCameraMode', 'ChangeApplicationMode', 'StartLiveView', 'EndLiveView'].includes(call.name)))
            .toEqual([
                { name: 'ChangeCameraMode', params: { Mode: 'REMOTE' } },
                { name: 'StartLiveView', params: {} },
                { name: 'ChangeApplicationMode', params: { Mode: 'ON' } },
                { name: 'EndLiveView', params: {} },
                { name: 'ChangeApplicationMode', params: { Mode: 'OFF' } },
                { name: 'ChangeCameraMode', params: { Mode: 'PC_CAMERA' } },
            ])
        expect(set.mock.calls.map(([, value]) => value)).toEqual(['VIDEO', 'PHOTO'])
    })

    it('restores application mode after its enable command succeeds but readiness fails', async () => {
        const { camera, calls, send } = fixture()
        observe(camera, 'OFF', 'VIDEO')
        ;(camera as any).applicationMode = 'OFF'
        const original = send.getMockImplementation()!
        let failNextReady = false
        send.mockImplementation(async (operation, parameters, ...remaining) => {
            const response = await original(operation, parameters, ...remaining)
            if (operation.name === 'ChangeApplicationMode' && (parameters as any).Mode === 'ON') failNextReady = true
            else if (operation.name === 'DeviceReady' && failNextReady) {
                failNextReady = false
                return { code: 0xa004 } as any
            }
            return response as any
        })
        await expect(camera.sendStartRecording()).rejects.toThrow('InvalidStatus')
        expect(calls.filter(call => call.name === 'ChangeApplicationMode').map(call => call.params.Mode)).toEqual(['ON', 'OFF'])
        expect(calls.some(call => call.name === 'EndLiveView')).toBe(true)
    })

    it('preserves live view and application mode that were already active before failed movie setup', async () => {
        const { camera, calls } = fixture()
        ;(camera as any).applicationMode = 'ON'
        ;(camera as any).cameraMode = 'REMOTE'
        observe(camera, 'ON', 'VIDEO', 'noCardInserted')
        await expect(camera.sendStartRecording()).rejects.toThrow('noCardInserted')
        expect(calls.some(call => ['EndLiveView', 'ChangeApplicationMode', 'ChangeCameraMode'].includes(call.name))).toBe(false)
    })

    it('continues owned cleanup after a restoration error and reports the original prohibition', async () => {
        const { camera, calls, responses } = fixture()
        responses.set('EndLiveView', 0xa004)
        observe(camera, 'OFF', 'VIDEO', 'noCardInserted')
        const operation = camera.sendStartRecording()
        await expect(operation).rejects.toThrow('noCardInserted; Nikon recording setup cleanup failed')
        expect(calls.filter(call => call.name === 'ChangeApplicationMode').at(-1)?.params).toEqual({ Mode: 'OFF' })
    })
})

describe('Nikon recording transition reliability',()=>{
 it.each([true,false])('handles an existing Nikon session with recording=%s after USB transport loss',async recording=>{
  const {camera,calls,send,transport}=fixture()
  let connected=false,opens=0
  transport.isConnected=()=>connected
  transport.connect.mockImplementation(async()=>{connected=true})
  transport.disconnect.mockImplementation(async()=>{connected=false})
  camera.sessionId=37
  await camera.disconnect()
  const work=send.getMockImplementation()!
  send.mockImplementation(async(operation,parameters,...rest)=>{
   const result=await work(operation,parameters,...rest)
   if(operation.name==='OpenSession')return {code:++opens===1?0x201e:0x2001} as any
   if(operation.name==='GetDevicePropDescEx')return {code:0x2001,data:{
    devicePropertyCode:0xd0a4,currentValueRaw:recording?0x400:0,
   }} as any
   return result
  })
  await camera.connect()
  expect(opens).toBe(recording?1:2)
  expect(calls.filter(call=>call.name==='CloseSession')).toHaveLength(recording?0:1)
  if(recording)expect(camera.sessionId).toBe(37)
  expect(calls.some(call=>['StartMovieRecord','EndMovieRecord','ChangeApplicationMode'].includes(call.name))).toBe(false)
 })
 it.each(['unreadable','unknown-owner'] as const)('preserves an existing recording session with %s admission',async scenario=>{
  const {camera,calls,send}=fixture()
  const work=send.getMockImplementation()!
  send.mockImplementation(async(operation,parameters,...rest)=>{
   const result=await work(operation,parameters,...rest)
   if(operation.name==='OpenSession')return {code:0x201e} as any
   if(operation.name==='GetDevicePropDescEx')return {code:0x2001,data:{
    devicePropertyCode:0xd0a4,currentValueRaw:scenario==='unreadable'?undefined:0x400,
   }} as any
   return result
  })
  await expect(camera.connect()).rejects.toThrow('its session was preserved')
  expect(calls.filter(call=>call.name==='OpenSession')).toHaveLength(1)
  expect(calls.some(call=>['CloseSession','StartMovieRecord','EndMovieRecord'].includes(call.name))).toBe(false)
 })
 it.each(['recording', 'unreadable'] as const)('preserves movie setup after a refused Start leaves state %s',async state=>{
  const {camera,calls,responses,send}=fixture()
  let attempted=false
  const work=send.getMockImplementation()!
  send.mockImplementation(async(operation,parameters,...rest)=>{
   const result=await work(operation,parameters,...rest)
   if(operation.name==='StartMovieRecord')attempted=true
   return result
  })
  responses.set('StartMovieRecord',0xa004)
  vi.spyOn(camera,'get').mockImplementation(async property=>{
   if(property.name==='LiveViewStatus')return 'OFF' as never
   if(property.name==='LiveViewSelector')return 'PHOTO' as never
   if(attempted&&state==='unreadable')throw new Error('Recording state unavailable')
   return (attempted?'alreadyRecording':'none') as never
  })
  const set=vi.spyOn(camera,'set').mockResolvedValue(undefined)
  await expect(camera.sendStartRecording()).rejects.toThrow('StartMovieRecord failed with response 0xa004')
  expect(calls.filter(call=>call.name==='StartMovieRecord')).toHaveLength(1)
  expect(calls.some(call=>call.name==='EndLiveView'||
   call.name==='ChangeApplicationMode'&&call.params.Mode==='OFF'||
   call.name==='ChangeCameraMode'&&call.params.Mode==='PC_CAMERA')).toBe(false)
  expect(set.mock.calls.map(([,value])=>value)).toEqual(['VIDEO'])
 })
 it('accepts denied application mode only when fresh telemetry confirms the requested state',async()=>{
  const {camera,responses}=fixture();responses.set('ChangeApplicationMode',0x200f)
  vi.spyOn(camera,'get').mockResolvedValue('none' as never)
  await expect((camera as any).changeApplicationMode('ON')).resolves.toBeUndefined()
  vi.mocked(camera.get).mockResolvedValue('notInApplicationMode' as never)
  await expect((camera as any).changeApplicationMode('OFF')).resolves.toBeUndefined()
 })
 it('retries a denied transition within a bound and refuses unconfirmed application mode',async()=>{
  const {camera,responses,calls}=fixture();responses.set('ChangeApplicationMode',0x200f)
  vi.spyOn(camera,'get').mockResolvedValue('notInApplicationMode' as never)
  await expect((camera as any).changeApplicationMode('ON')).rejects.toThrow('AccessDenied')
  expect(calls.filter(call=>call.name==='ChangeApplicationMode')).toHaveLength(3)
 })
 it('closes the transport even when stopping live view fails',async()=>{
  const {camera,responses,transport}=fixture();await camera.captureLiveView();responses.set('EndLiveView',0xa004)
  await expect(camera.disconnect()).rejects.toThrow('EndLiveView')
  expect(transport.disconnect).toHaveBeenCalled()
 })
})

it('renews an idle Nikon PTP session before movie mode without reconnecting USB',async()=>{
 const {camera,calls,transport}=fixture();camera.sessionId=12
 observe(camera, 'OFF', 'VIDEO', 'notInApplicationMode')
 await expect(camera.sendStartRecording()).rejects.toThrow('Movie recording is prohibited')
 expect(calls.filter(call=>['CloseSession','OpenSession'].includes(call.name))).toEqual([{name:'CloseSession',params:{}},{name:'OpenSession',params:{SessionID:13}}])
 expect(calls.findIndex(call=>call.name==='OpenSession')).toBeLessThan(calls.findIndex(call=>call.name==='ChangeApplicationMode'))
 expect(transport.disconnect).not.toHaveBeenCalled()
 expect(camera.sessionId).toBe(13)
})
it('never renews a Nikon session while its card movie is recording',async()=>{
 const {camera,calls}=fixture();camera.sessionId=12
 vi.spyOn(camera,'get').mockResolvedValue('alreadyRecording' as never)
 await expect(camera.sendStartRecording()).rejects.toThrow('already recording')
 expect(calls).toHaveLength(0);expect(camera.sessionId).toBe(12)
})
it('does not continue movie setup when the fresh Nikon PTP session is rejected',async()=>{
 const {camera,calls,responses}=fixture();camera.sessionId=12;responses.set('OpenSession',0x200f)
 vi.spyOn(camera,'get').mockResolvedValue('notInApplicationMode' as never)
 await expect(camera.sendStartRecording()).rejects.toThrow('movie session open failed: AccessDenied')
 expect(calls.some(call=>call.name==='StartMovieRecord'||call.name==='ChangeApplicationMode')).toBe(false)
 expect(camera.sessionId).toBeNull()
})


it('reapplies explicitly requested remote Manual exposure after renewing a movie session',async()=>{
 const {camera,calls,send}=fixture();camera.sessionId=12
 let exposure=3,remote=false,manualWrites=0
 observe(camera, 'OFF', 'VIDEO')
 send.mockImplementation(async(operation,params:any,data?:Uint8Array)=>{
  calls.push({name:operation.name,params})
  if(operation.name==='CloseSession'){exposure=3;remote=false}
  if(operation.name==='ChangeCameraMode')remote=params.Mode==='REMOTE'
  if(operation.name==='GetDevicePropDescEx')return {code:OK.code,data:params.DevicePropCode===0xd0a4?{devicePropertyCode:0xd0a4,currentValueRaw:0}:{devicePropertyCode:0x500e,dataType:4,currentValueRaw:exposure,getSet:'GET_SET',supportedValuesRaw:[1,2,3,4]}} as any
  if(operation.name==='SetDevicePropValueEx'){expect(remote).toBe(true);exposure=new DataView(data!.buffer,data!.byteOffset).getUint16(0,true);manualWrites++}
  if(operation.name==='StartMovieRecord'){expect(exposure).toBe(1);expect(remote).toBe(true)}
  return {code:OK.code} as any
 })
 await camera.prepareManualVideoExposure();expect(manualWrites).toBe(1)
 await camera.sendStartRecording();expect(manualWrites).toBe(2)
 expect(calls.some(call=>call.name==='StartMovieRecord')).toBe(true)
 expect(calls.findIndex(call=>call.name==='OpenSession')).toBeLessThan(calls.map(call=>call.name).lastIndexOf('ChangeCameraMode'))
})

it('ordinary movie startup never silently enables remote Manual exposure',async()=>{
 const {camera,calls}=fixture();camera.sessionId=12
 observe(camera, 'OFF', 'VIDEO')
 await camera.sendStartRecording()
 expect(calls.some(call=>call.name==='SetDevicePropValueEx'||call.name==='ChangeCameraMode')).toBe(false)
})


it('starts a Wi-Fi movie within the existing session without the USB renewal workaround', async () => {
 const {camera,calls,transport}=fixture();camera.sessionId=12
 transport.getType=()=> 'ip'
 observe(camera, 'OFF', 'VIDEO')
 await camera.sendStartRecording()
 expect(calls.some(call=>call.name==='CloseSession'||call.name==='OpenSession')).toBe(false)
 expect(calls.findIndex(call=>call.name==='ChangeCameraMode')).toBeLessThan(calls.findIndex(call=>call.name==='StartLiveView'))
 expect(calls.find(call=>call.name==='ChangeCameraMode')?.params).toEqual({Mode:'REMOTE'})
 expect(calls.some(call=>call.name==='ChangeApplicationMode')).toBe(true)
 expect(calls.some(call=>call.name==='StartMovieRecord')).toBe(true)
 expect(camera.sessionId).toBe(12)
})


it('prepares remote mode before starting a Wi-Fi preview', async () => {
 const {camera,calls,transport}=fixture();transport.getType=()=> 'ip'
 await camera.captureLiveView({includeInfo:false})
 expect(calls.find(call=>call.name==='ChangeCameraMode')?.params).toEqual({Mode:'REMOTE'})
 expect(calls.findIndex(call=>call.name==='ChangeCameraMode')).toBeLessThan(calls.findIndex(call=>call.name==='StartLiveView'))
})

// A Z6 III (firmware 2.00) beeps from its speaker, Silent mode or not, when Record follows application mode ON
// before the body re-announces its prohibition (about 1 s), or when application mode ends before the movie is done.
describe('Nikon recording waits for the body to settle around application mode', () => {
    const queued = (send: any, calls: { name: string; params: any }[], polls: unknown[][]) => {
        const original = send.getMockImplementation()!
        send.mockImplementation(async (operation: any, ...rest: any[]) => {
            const response = await original(operation, ...rest)
            return operation.name === 'GetEventEx' ? { ...response, data: polls.shift() ?? [] } : response
        })
        return () => calls.map(call => call.name + (call.params?.Mode ? ' ' + call.params.Mode : ''))
    }

    it('sends StartMovieRecord only after DevicePropChanged MovieRecProhibitionCondition, and leaves application mode after MovieRecordComplete', async () => {
        const { camera, calls, send } = fixture()
        observe(camera, 'ON', 'VIDEO')
        const other = { code: 0x4006, parameters: [0x5007] }
        const prohibition = { code: 0x4006, parameters: [0xd0a4] }
        const finished = { code: 0xc108, parameters: [0, 0] }
        const names = queued(send, calls, [[], [other], [prohibition], [], [finished]])
        await camera.sendStartRecording()
        const started = names()
        const entered = started.indexOf('ChangeApplicationMode ON')
        const recorded = started.indexOf('StartMovieRecord')
        expect(entered).toBeGreaterThan(-1)
        expect(started.slice(entered, recorded).filter(name => name === 'GetEventEx')).toHaveLength(3)
        calls.length = 0
        await camera.sendStopRecording()
        const stopped = names()
        expect(stopped.indexOf('EndMovieRecord')).toBe(0)
        const left = stopped.indexOf('ChangeApplicationMode OFF')
        expect(stopped.slice(0, left).filter(name => name === 'GetEventEx')).toHaveLength(2)
    })

    it('records anyway when the body never announces it, after the bound', async () => {
        vi.useFakeTimers()
        const { camera, calls, send } = fixture()
        observe(camera, 'ON', 'VIDEO')
        const names = queued(send, calls, [])
        const start = camera.sendStartRecording()
        await vi.advanceTimersByTimeAsync(5200)
        await start
        expect(names()).toContain('StartMovieRecord')
    })
})
