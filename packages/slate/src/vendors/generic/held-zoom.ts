import { ZOOM_SAFETY_STOP_MILLISECONDS, type ZoomDirection, type ZoomSpeed } from '@camera/driver'
import { CameraOutcomeUnknownError, CameraRefusedError } from '@camera/errors'
import { PTPResponseError } from '@core/ptp-errors'

const speeds: readonly ZoomSpeed[] = ['slow', 'medium', 'fast']
const text = (error: unknown) => (error instanceof Error ? error.message : String(error))

/**
 * Press-and-hold power zoom over one start command and one stop command (Canon DrivePowerZoom, Nikon
 * PowerZoomDrive), with the same contract as Sony's: a start arms the safety stop, a stop is always sent,
 * and a refused stop with nothing moving changed nothing. `send` throws PTPResponseError for a refusal.
 */
export class HeldZoom {
    #zooming = false
    #safetyStop?: ReturnType<typeof setTimeout>

    constructor(private readonly send: (drive: { direction: ZoomDirection; speed: ZoomSpeed } | 'stop') => Promise<void>) {}

    async start(direction: ZoomDirection, speed: ZoomSpeed | undefined): Promise<void> {
        if (direction !== 'in' && direction !== 'out') throw new CameraRefusedError('startZoom', 'Zoom direction must be in or out')
        if (!speeds.includes(speed!)) throw new CameraRefusedError('startZoom', 'Zoom speed must be slow, medium or fast')
        this.armSafetyStop()
        try {
            await this.send({ direction, speed: speed! })
            this.#zooming = true
        } catch (error) {
            if (error instanceof PTPResponseError) {
                this.clearSafetyStop()
                throw new CameraRefusedError('startZoom', `The camera refused to zoom ${direction}: ${error.message}`)
            }
            this.#zooming = true
            throw new CameraOutcomeUnknownError('startZoom', `Zooming ${direction} was not confirmed: ${text(error)}`)
        }
    }

    async stop(): Promise<void> {
        this.clearSafetyStop()
        const wasZooming = this.#zooming
        this.#zooming = false
        try {
            await this.send('stop')
        } catch (error) {
            if (error instanceof PTPResponseError && !wasZooming) return
            if (error instanceof PTPResponseError) throw new CameraRefusedError('stopZoom', `The camera refused to stop zooming: ${error.message}`)
            throw new CameraOutcomeUnknownError('stopZoom', `Stopping the zoom was not confirmed: ${text(error)}`)
        }
    }

    private armSafetyStop(): void {
        this.clearSafetyStop()
        this.#safetyStop = setTimeout(() => void this.stop().catch(() => undefined), ZOOM_SAFETY_STOP_MILLISECONDS)
        // A pending safety stop never keeps a Node process alive by itself.
        if (typeof this.#safetyStop === 'object' && 'unref' in this.#safetyStop) this.#safetyStop.unref()
    }

    private clearSafetyStop(): void {
        if (this.#safetyStop) clearTimeout(this.#safetyStop)
        this.#safetyStop = undefined
    }
}
