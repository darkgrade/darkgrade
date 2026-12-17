import type { Camera } from '@camera/index'
import { setTimeout as pause } from 'node:timers/promises'

type CheckStep = <Result>(name: string, run: () => Promise<Result>, operation?: string) => Promise<Result | undefined>

/** Exercise a connected camera. Pairing, transport selection and the lease belong to the caller. */
export async function checkCameraMedia(camera: Camera, step: CheckStep) {
    const photo = await step('takePhoto card', () => camera.takePhoto({ destination: 'card', autofocus: false }), 'takePhoto')
    const media = await step('listMedia', () => camera.listMedia(), 'listMedia')
    const photoId = photo?.mediaId
    await step('photo id is in listMedia', async () => {
        if (!photoId || !media?.some(item => item.id === photoId)) throw new Error('New photo missing from card listing')
    })
    if (photo && photoId) {
        await step('getMediaPreview thumbnail', () => camera.getMediaPreview(photoId, 'thumbnail'), 'getMediaPreview')
        await step('downloadMedia', async () => {
            const bytes = await camera.downloadMedia(photoId)
            if (!bytes.length || bytes.length !== photo.sizeBytes) throw new Error('Photo size differs from capture')
            return bytes
        }, 'downloadMedia')
    }
    await step('getCardStatus', () => camera.getCardStatus(), 'getCardStatus')

    async function confirmIdle() {
        const state = await camera.getRecordingState()
        if (state !== 'idle') throw new Error(`Expected an idle camera, got ${state}`)
        return state
    }
    if (!await step('getRecordingState before', confirmIdle, 'getRecordingState')) return
    const started = await step('startRecording', async () => {
        await camera.startRecording()
        return true
    }, 'startRecording')
    if (started) {
        await pause(2_000)
        await step('stopRecording', () => camera.stopRecording(), 'stopRecording')
    }
    await step('getRecordingState after', confirmIdle, 'getRecordingState')
}
