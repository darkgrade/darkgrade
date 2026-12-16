import type { Camera } from '@darkgrade/slate'
import { HardwareBusyError } from '@darkgrade/slate/runtime'
export function cameraBusy(error: unknown): boolean {
    return (
        error instanceof HardwareBusyError ||
        /LIBUSB_ERROR_(ACCESS|BUSY)|DeviceBusy|is using this camera/i.test(String(error)) ||
        (error instanceof Error && !!error.cause && cameraBusy(error.cause))
    )
}

export type CameraCheck = 'answers' | 'recording' | 'silent' | 'busy' | 'unverified'

export function refuseUnsafeCamera(check: CameraCheck | undefined) {
    if (check === 'recording') throw new Error('The camera is recording; stop it first')
    if (check === 'busy') throw new HardwareBusyError('The camera is open in another program (Studio?); close it there')
}
/** Scoped observe-only process; even a stalled native transfer cannot leave a camera handle in the cutter. */
export async function requireIdle(camera: Pick<Camera, 'connect' | 'getInfo' | 'getRecordingState' | 'disconnect'>) {
    try {
        await camera.connect({ observeOnly: true })
        const info = await camera.getInfo()
        const state = await camera.getRecordingState()
        if (state !== 'idle') {
            if (state !== 'unknown') refuseUnsafeCamera('recording')
            throw new Error('Cannot prove recording is idle')
        }
        return info
    } catch (error) {
        if (cameraBusy(error)) refuseUnsafeCamera('busy')
        if (/OpenSession: no send phase completion|OpenSession.*timed out/i.test(String(error)))
            throw new Error(`Silent camera; no independent recording-state proof. No cut. ${String(error)}`)
        throw error
    } finally {
        await camera.disconnect()
    }
}
