import { CameraService } from '@main/camera-service'
import { IPC_EVENTS } from '@shared/ipc'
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

    it('remembers the chosen download folder for the next launch', async () => {
        const { service } = fixture()
        service.setDownloadDir(join(home, 'chosen'))
        vi.resetModules()
        const { CameraService: NextLaunch } = await import('@main/camera-service')
        expect(new NextLaunch().downloadDir).toBe(join(home, 'chosen'))
    })
})
