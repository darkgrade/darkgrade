import { Camera } from '@camera/index'
import { checkCameraMedia } from '@scripts/check-camera-media'
import { fakeTransport } from '@tests/fixtures/camera-fixtures'
import { expect, it, vi } from 'vitest'

it('keeps failed media checks separate from old photos and an existing recording', async () => {
    const camera = new Camera({ transport: fakeTransport() })
    vi.spyOn(camera, 'takePhoto').mockRejectedValue(new Error('Release refused'))
    vi.spyOn(camera, 'listMedia').mockResolvedValue([{ id: 'old', name: 'old.jpg', kind: 'photo', slot: 1, previews: [] }])
    vi.spyOn(camera, 'getCardStatus').mockResolvedValue([])
    vi.spyOn(camera, 'getRecordingState').mockResolvedValue('recording')
    const preview = vi.spyOn(camera, 'getMediaPreview')
    const download = vi.spyOn(camera, 'downloadMedia')
    const start = vi.spyOn(camera, 'startRecording')
    const stop = vi.spyOn(camera, 'stopRecording')
    const failures: string[] = []
    await checkCameraMedia(camera, (name, run) => run().catch(() => {
        failures.push(name)
        return undefined
    }))
    expect(failures).toEqual(['takePhoto card', 'photo id is in listMedia', 'getRecordingState before'])
    for (const method of [preview, download, start, stop]) expect(method).not.toHaveBeenCalled()
})
