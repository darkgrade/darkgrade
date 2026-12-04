import { CameraRefusedError, CameraUnsupportedError, type CameraCapabilities, type CameraControlState } from '@darkgrade/slate'
import { cameraService } from '@main/camera-service'
import { studioMcpServer, toContent, toolAnnotations } from '@main/mcp/mcp-server'
import { findTool } from '@main/tools/studio-tools'
import type { McpServerStatus } from '@shared/ipc'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'

const home = await vi.hoisted(async () => {
    const { mkdtempSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    return mkdtempSync(`${tmpdir()}/studio-tools-`)
})
vi.mock('electron', () => ({ app: { getPath: () => home, getPathForFile: () => home, getVersion: () => '0' }, nativeImage: {} }))
vi.mock('@main/usb-experiments', () => ({ stopSwiftLiveView: () => {}, onUsbTransportChanged: () => {}, swiftLiveViewJpeg: () => null }))
vi.mock('@main/perf-monitor', () => ({ measurePerf: async () => ({}), tracePerf: async () => ({}) }))
vi.mock('@main/vision/vision-tools', () => ({ VISION_TOOLS: [] }))
vi.mock('usb', async () => {
    const { EventEmitter } = await import('node:events')
    return { usb: new EventEmitter() }
})

function control(id: 'iso' | 'focusMode' | 'audioLevel', value: string, allowedValues: string[], enabled = true): CameraControlState {
    return { id, label: id, aliases: [], source: { name: id, code: 0, protocol: 'ptp' }, value, allowedValues, writable: true, enabled }
}

/** The camera Studio holds, as its tools reach it: ISO with two choices, a locked focus mode, an audio level of 8. */
async function fixture() {
    const controls = {
        iso: control('iso', '100', ['100', '400']),
        focusMode: control('focusMode', 'AF-S', ['AF-S', 'MF'], false),
        audioLevel: control('audioLevel', '8', []),
    }
    const capabilities = (): CameraCapabilities => ({ observedAt: Date.now(), advertisedOperations: [], controls })
    const camera = {
        getCapabilities: vi.fn(async () => capabilities()),
        setControl: vi.fn(async (id: keyof typeof controls, value: unknown) => {
            if (id === 'iso') throw new CameraRefusedError('iso', 'Requested iso value is not advertised by the camera')
            return (controls[id] = { ...controls[id], value: String(value) })
        }),
        setFocusMode: vi.fn(async () => {
            throw new CameraUnsupportedError('focusMode', 'focusMode is not writable in the current camera mode')
        }),
        setAudioLevel: vi.fn(async (value: number) => ((controls.audioLevel = { ...controls.audioLevel, value: String(value) }), value)),
        takePhoto: vi.fn(async () => ({ mediaId: '7', name: 'DSC0001.JPG', sizeBytes: 2, data: new Uint8Array([0xff, 0xd8]) })),
        getLiveViewFrame: vi.fn(async () => ({
            jpeg: new Uint8Array([0xff, 0xd8]),
            focusFrames: [],
            overlay: { png: new Uint8Array([0x89, 0x50]) },
        })),
        getInstance: () => ({}),
    }
    Object.assign(cameraService, { camera, connected: true, downloadDir: join(home, 'downloads') })
    await cameraService.refreshSettings()
    const run = (name: string, input: Record<string, unknown> = {}) => findTool(name)!.run(input)
    return { camera, run }
}

describe("Studio's camera tools", () => {
    it('says where a photo sent to the computer was saved', async () => {
        const { run } = await fixture()
        const photo = await run('camera_take_photo', { destination: 'computer' })
        expect(photo.data).toMatchObject({ name: 'DSC0001.JPG', savedTo: [join(home, 'downloads', 'DSC0001.JPG')] })
    })

    it('words a refused setting as the window does: by its label, with the choices', async () => {
        const { run } = await fixture()
        await expect(run('camera_set_control', { id: 'iso', value: '123' })).rejects.toThrow('ISO has no value "123". Choices: 100, 400')
        await expect(run('camera_set_focus_mode', { value: 'MF' })).rejects.toThrow("Focus mode can't be changed in the camera's current mode")
    })

    it('undoes a number setting, written back as a number', async () => {
        const { camera, run } = await fixture()
        await run('camera_set_audio_level', { value: 12 })
        expect(camera.setAudioLevel).toHaveBeenCalledWith(12)
        expect((await run('undo_last_change')).data).toEqual({ restored: [{ setting: 'audioLevel', to: '8' }] })
        expect(camera.setControl).toHaveBeenLastCalledWith('audioLevel', 8)
    })

    it('returns the live-view frame and the camera’s display overlay, both', async () => {
        const { run } = await fixture()
        const frame = await run('camera_get_live_view_frame', { overlay: true })
        expect(frame.image?.mimeType).toBe('image/jpeg')
        expect(frame.furtherImages?.map(image => image.mimeType)).toEqual(['image/png'])
        expect(toContent(frame).map(part => part.type)).toEqual(['text', 'image', 'image'])
    })
})

describe("Studio's MCP server", () => {
    afterAll(() => studioMcpServer.stop())

    it('marks only a photo and a recording as destructive, and reads as safe to repeat', () => {
        const hints = (name: string) => toolAnnotations(findTool(name)!)
        expect(hints('camera_take_photo')).toMatchObject({ readOnlyHint: false, destructiveHint: true, idempotentHint: false })
        expect(hints('camera_start_recording').destructiveHint).toBe(true)
        expect(hints('camera_set_iso').destructiveHint).toBe(false)
        expect(hints('set_studio_view')).toMatchObject({ readOnlyHint: false, destructiveHint: false })
        expect(hints('camera_get_battery')).toMatchObject({ readOnlyHint: true, destructiveHint: false, idempotentHint: true })
    })

    it('keeps running through a preference it does not depend on, and restarts for Developer Mode', async () => {
        const port = await new Promise<number>(resolve => {
            const probe = createServer().listen(0, '127.0.0.1', () => {
                const { port } = probe.address() as { port: number }
                probe.close(() => resolve(port))
            })
        })
        const statuses: McpServerStatus[] = []
        studioMcpServer.onStatus(status => statuses.push(status))
        const settings = { mcpServerEnabled: true, mcpServerPort: port, developerMode: false }
        await studioMcpServer.apply(settings)
        expect(statuses.map(status => status.running)).toEqual([true])
        await studioMcpServer.apply({ ...settings })
        expect(statuses).toHaveLength(1)
        await studioMcpServer.apply({ ...settings, developerMode: true })
        expect(statuses.map(status => status.running)).toEqual([true, false, true])
    })
})
