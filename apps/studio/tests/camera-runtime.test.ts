import { CameraUnsupportedError } from '@darkgrade/slate'
import { CameraService } from '@main/camera-service'
import { IPC_EVENTS } from '@shared/ipc'
import { recordingStatus } from '@shared/recording-status'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

/** Studio's own folder (its preferences) for this file's services, apart from every other test's. */
const home = await vi.hoisted(async () => {
    const { mkdtempSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    return mkdtempSync(`${tmpdir()}/studio-runtime-`)
})
vi.mock('electron', () => ({ app: { getPath: () => home, getPathForFile: () => home } }))
vi.mock('@main/usb-experiments', () => ({ stopSwiftLiveView: () => {}, onUsbTransportChanged: () => {} }))
vi.mock('usb', async () => {
    const { EventEmitter } = await import('node:events')
    return { usb: new EventEmitter() }
})

function fixture() {
    const calls: string[] = []
    const camera = {
        getBattery: vi.fn(async () => (calls.push('battery'), { percent: 80 })),
        startRecording: vi.fn(async () => void calls.push('start')),
        stopRecording: vi.fn(async () => (calls.push('stop'), { name: 'C0001.MP4' })),
        getRecordingState: vi.fn(async () => 'idle'),
        setControl: vi.fn(async () => (calls.push('set'), {})),
        takePhoto: vi.fn(async () => ({ mediaId: '7', name: 'DSC0001.JPG', sizeBytes: 3, data: new Uint8Array([0xff, 0xd8, calls.push('photo')]) })),
        downloadMedia: vi.fn(async () => new Uint8Array([1, 2, 3])),
        listMedia: vi.fn(async () => [{ id: 'media-7', name: 'DSC0001.JPG', kind: 'photo', slot: 1, previews: [] }]),
        getLiveViewFrame: vi.fn(async () => ({ jpeg: new Uint8Array([0xff, 0xd8]), focusFrames: [] })),
    }
    const service = new CameraService()
    const events: [string, unknown][] = []
    service.setBroadcast((channel, payload) => events.push([channel, payload]))
    Object.assign(service, { camera, connected: true, downloadDir: join(home, `downloads-${Math.random()}`) })
    let release!: () => void
    const held = new Promise<void>(resolve => (release = resolve))
    void service.enqueue(() => held)
    return { service, camera, calls, events, release }
}

describe("Studio's camera runtime", () => {
    it('runs a camera tool behind the window’s requests, and stopping before them', async () => {
        const { service, calls, release } = fixture()
        const battery = service.operation('getBattery', {})
        await service.operation('stopRecording', {})
        expect(calls).toEqual(['stop'])
        release()
        expect((await battery).result).toEqual({ percent: 80 })
        expect(calls).toEqual(['stop', 'battery'])
    })

    it('refuses a change while the card is being read, and still allows reads', async () => {
        const { service, release } = fixture()
        release()
        service.storageSessionActive = true
        await expect(service.operation('setControl', { id: 'iso', value: '800' })).rejects.toThrow(/reading its card/)
        await expect(service.operation('getBattery', {})).resolves.toMatchObject({ result: { percent: 80 } })
    })

    it('saves the photo or download a tool is sent, beside a file of the same name, and tells the window', async () => {
        const { service, events, release } = fixture()
        release()
        const first = await service.operation('takePhoto', { destination: 'computer' })
        const second = await service.operation('takePhoto', { destination: 'computer' })
        const download = await service.operation('downloadMedia', { id: 'media-7' })
        const frame = await service.operation('getLiveViewFrame', {})
        expect(first.files[0].path).toBe(join(service.downloadDir, 'DSC0001.JPG'))
        expect(second.files[0].path).toBe(join(service.downloadDir, 'DSC0001 (2).JPG'))
        expect(download.files[0].path).toBe(join(service.downloadDir, 'DSC0001 (3).JPG'))
        expect(frame.files[0].path).toBeUndefined()
        expect(readdirSync(service.downloadDir)).toHaveLength(3)
        // A download is saved under its name on the card, and the first photo is still the first photo.
        expect([...readFileSync(first.files[0].path!)]).toEqual([0xff, 0xd8, 1])
        expect(events.filter(([channel]) => channel === IPC_EVENTS.Capture).map(([, photo]) => photo)).toMatchObject([
            { filename: 'DSC0001.JPG', savedPath: first.files[0].path },
            { filename: 'DSC0001.JPG', savedPath: second.files[0].path },
        ])
    })

    it('shows a recording a tool started until a tool or the window stops it, sending each command once', async () => {
        const { service, camera, release } = fixture()
        release()
        await service.operation('startRecording', {})
        expect(service.getState()).toMatchObject({ recording: true, recordingState: 'recording' })
        await expect(service.operation('startRecording', {})).rejects.toThrow(/Stop and confirm/)
        expect((await service.operation('stopRecording', {})).result).toEqual({ name: 'C0001.MP4' })
        expect(service.getState()).toMatchObject({ recording: false, recordingState: 'idle' })
        await service.operation('startRecording', {})
        await service.stopRecording()
        expect(service.getState().recording).toBe(false)
        expect([camera.startRecording.mock.calls.length, camera.stopRecording.mock.calls.length]).toEqual([2, 2])
    })

    it('shows no recording when the camera refused a tool’s Record and reports idle', async () => {
        const { service, camera, release } = fixture()
        release()
        camera.startRecording.mockRejectedValueOnce(new Error('No card'))
        await expect(service.operation('startRecording', {})).rejects.toThrow('No card')
        expect(service.getState()).toMatchObject({ recording: false, recordingState: 'idle' })
    })

    it('shows a recording that began and ended on the camera itself, and sends it nothing', async () => {
        const { service, camera, release } = fixture()
        release()
        camera.getRecordingState.mockResolvedValue('recording')
        await service.refreshRecordingState()
        expect(service.getState()).toMatchObject({ recording: true, recordingState: 'recording' })
        expect(recordingStatus(service.getState())).toMatchObject({ confirmed: true, summary: 'Yes' })

        // One read that says idle is asked again before REC is taken away; the second settles it.
        camera.getRecordingState.mockResolvedValue('idle')
        await service.refreshRecordingState()
        expect(service.getState()).toMatchObject({ recording: true, recordingState: 'recording' })
        await service.refreshRecordingState()
        expect(service.getState()).toMatchObject({ recording: false, recordingState: 'idle' })
        expect([camera.startRecording.mock.calls.length, camera.stopRecording.mock.calls.length]).toEqual([0, 0])
    })

    it('keeps Stop when a take Studio started ends on the camera, and sends Stop once', async () => {
        const { service, camera, release } = fixture()
        release()
        await service.startRecording()
        camera.getRecordingState.mockResolvedValue('idle')
        await service.refreshRecordingState()
        await service.refreshRecordingState()
        // No REC, and no Stop sent on Studio's own: Slate still holds the take's setup, which Stop puts back.
        expect(service.getState()).toMatchObject({ recording: true, recordingState: 'idle' })
        expect(recordingStatus(service.getState())).toEqual({ confirmed: false, summary: 'Ended', attention: 'Ended: press Stop to finish' })
        expect(camera.stopRecording).not.toHaveBeenCalled()
        await service.stopRecording()
        expect(service.getState()).toMatchObject({ recording: false, recordingState: 'idle' })
        expect([camera.startRecording.mock.calls.length, camera.stopRecording.mock.calls.length]).toEqual([1, 1])
    })

    it('says unconfirmed when the camera cannot say, and stops asking a camera that has no recording state', async () => {
        const { service, camera, release } = fixture()
        release()
        await service.startRecording()
        camera.getRecordingState.mockResolvedValue('unknown')
        await service.refreshRecordingState()
        await service.refreshRecordingState()
        expect(service.getState()).toMatchObject({ recording: true, recordingState: 'unknown' })
        expect(recordingStatus(service.getState())).toMatchObject({ confirmed: false, summary: 'Unconfirmed', attention: 'Unconfirmed: use Stop' })
        // The camera says it again: REC comes back without another Record.
        camera.getRecordingState.mockResolvedValue('recording')
        await service.refreshRecordingState()
        expect(service.getState()).toMatchObject({ recording: true, recordingState: 'recording' })
        await service.stopRecording()

        camera.getRecordingState.mockRejectedValue(new CameraUnsupportedError('getRecordingState', 'Not supported by this camera'))
        await expect(service.refreshRecordingState()).resolves.toBe(false)
        expect(service.getState()).toMatchObject({ recording: false, recordingState: 'unknown' })
        expect(recordingStatus(service.getState())).toEqual({ confirmed: false, summary: 'Not reported by this camera', attention: null })
        expect(camera.startRecording).toHaveBeenCalledTimes(1)
    })

    it('never asks during a card read, and drops an answer a Stop has overtaken', async () => {
        const { service, camera, release } = fixture()
        release()
        service.storageSessionActive = true
        await expect(service.refreshRecordingState()).resolves.toBe(true)
        expect(camera.getRecordingState).not.toHaveBeenCalled()
        service.storageSessionActive = false

        await service.startRecording()
        let answer!: (state: string) => void
        camera.getRecordingState.mockImplementationOnce(() => new Promise<string>(resolve => (answer = resolve)))
        const asked = service.refreshRecordingState()
        await vi.waitFor(() => expect(answer).toBeTypeOf('function'))
        await service.operation('stopRecording', {})
        answer('recording')
        await asked
        expect(service.getState()).toMatchObject({ recording: false, recordingState: 'idle' })
    })

    it('reads the recording state on connect, then at intervals and when the camera reports a change', async () => {
        vi.useFakeTimers()
        try {
            const { service, camera, release } = fixture()
            release()
            const handlers: Record<string, () => void> = {}
            Object.assign(camera, { on: (event: string, handler: () => void) => (handlers[event] = handler) })
            camera.getRecordingState.mockResolvedValue('recording')
            service.startRecordingWatch()
            await vi.advanceTimersByTimeAsync(0)
            // A camera already recording when Studio attaches shows REC at once.
            expect(service.getState()).toMatchObject({ recording: true, recordingState: 'recording' })

            // The take ends on the camera and a clip lands: asked again straight away, and once more to be sure.
            camera.getRecordingState.mockResolvedValue('idle')
            handlers.mediaAdded()
            await vi.advanceTimersByTimeAsync(700)
            expect(service.getState()).toMatchObject({ recording: false, recordingState: 'idle' })

            // With no event at all, a take begun on the camera's own button is seen at the next turn.
            camera.getRecordingState.mockResolvedValue('recording')
            await vi.advanceTimersByTimeAsync(5000)
            expect(service.getState()).toMatchObject({ recording: true, recordingState: 'recording' })

            service.stopRecordingWatch()
            const reads = camera.getRecordingState.mock.calls.length
            await vi.advanceTimersByTimeAsync(20_000)
            expect(camera.getRecordingState).toHaveBeenCalledTimes(reads)
        } finally {
            vi.useRealTimers()
        }
    })

    it('leaves a recording started on the camera running when Studio disconnects', async () => {
        const { service, camera, release } = fixture()
        release()
        Object.assign(camera, { disconnect: vi.fn(async () => {}) })
        camera.getRecordingState.mockResolvedValue('recording')
        await service.refreshRecordingState()
        await service.disconnect()
        expect(camera.stopRecording).not.toHaveBeenCalled()
        expect(service.getState()).toMatchObject({ connected: false, recording: false })
    })

    it('remembers the chosen download folder for the next launch', async () => {
        const { service } = fixture()
        service.setDownloadDir(join(home, 'chosen'))
        vi.resetModules()
        const { CameraService: NextLaunch } = await import('@main/camera-service')
        expect(new NextLaunch().downloadDir).toBe(join(home, 'chosen'))
    })
})
