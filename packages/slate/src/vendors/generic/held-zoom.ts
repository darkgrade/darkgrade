import { ZOOM_SAFETY_STOP_MILLISECONDS, type ZoomDirection, type ZoomSpeed } from '@camera/driver'
import { CameraOutcomeUnknownError, CameraRefusedError } from '@camera/errors'
import { PTPResponseError } from '@core/ptp-errors'

const zoomSpeeds: readonly ZoomSpeed[] = ['slow', 'medium', 'fast']
const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** CameraRefusedError, before anything is sent, for a direction or speed Slate does not have. */
export function requireZoom(direction: ZoomDirection, speed: ZoomSpeed | undefined): asserts speed is ZoomSpeed {
    if (direction !== 'in' && direction !== 'out') throw new CameraRefusedError('startZoom', 'Zoom direction must be in or out')
    if (!zoomSpeeds.includes(speed!)) throw new CameraRefusedError('startZoom', 'Zoom speed must be slow, medium or fast')
}

export type ZoomDrive = { direction: ZoomDirection; speed: ZoomSpeed } | 'stop'

/**
 * Press-and-hold zoom over one start command and one stop command, for every brand (Sony Zoom Operation, Canon
 * DrivePowerZoom, Nikon PowerZoomDrive). A start arms the safety stop; a stop wins over a start still being prepared
 * (the caller takes `stops` before its reads and passes it to `start`); a refused stop with nothing moving changed
 * nothing. `send` throws PTPResponseError for a refusal.
 */
export class HeldZoom {
    // Starts that may still be moving. Replies can arrive after a newer start or stop.
    #nextStart = 0
    #possible = new Set<number>()
    #stops = 0
    #safetyStop?: ReturnType<typeof setTimeout>

    constructor(
        private readonly send: (drive: ZoomDrive) => Promise<void>,
        /** Called when a zoom this session started is stopped: the lens may still be coasting. */
        private readonly onStopped: () => void = () => undefined
    ) {}

    /** True from a start this session sent until a stop. */
    get zooming(): boolean {
        return this.#possible.size > 0
    }

    /** Advanced by every stop(), so a start prepared before it sends nothing. */
    get stops(): number {
        return this.#stops
    }

    /** Starts zooming unless a stop came after `stopsAtStart`; resolves whether the start was sent. */
    async start(operation: 'startZoom' | 'zoomTo', direction: ZoomDirection, speed: ZoomSpeed, stopsAtStart = this.#stops): Promise<boolean> {
        if (this.#stops !== stopsAtStart) return false
        const id = ++this.#nextStart
        this.#possible.add(id)
        this.armSafetyStop()
        try {
            await this.send({ direction, speed })
            this.retireThrough(id - 1)
            return true
        } catch (error) {
            if (error instanceof PTPResponseError) {
                this.#possible.delete(id)
                if (!this.zooming) this.clearSafetyStop()
                throw new CameraRefusedError(operation, `The camera refused to zoom ${direction}: ${error.message}`)
            }
            this.retireThrough(id - 1)
            throw new CameraOutcomeUnknownError(operation, `Zooming ${direction} was not confirmed: ${errorMessage(error)}`)
        }
    }

    /**
     * The caller's stop: any start still being prepared sends nothing from now on. With nothing this session started
     * moving, `admit` decides first whether the camera should get a stop at all (it throws when it should not).
     */
    async stop(admit?: () => Promise<void>): Promise<void> {
        this.#stops++
        if (!this.zooming) await admit?.()
        await this.halt()
    }

    /** Stops the lens without cancelling what is being prepared (a zoomTo ending one of its movements). */
    async halt(): Promise<void> {
        this.clearSafetyStop()
        const wasZooming = this.zooming, through = this.#nextStart
        // Confirmed or not, the lens may coast on.
        if (wasZooming) this.onStopped()
        try {
            await this.send('stop')
            this.retireThrough(through)
        } catch (error) {
            // Nothing this session started was moving, so a refused stop changed nothing.
            if (error instanceof PTPResponseError && !wasZooming) return
            if (error instanceof PTPResponseError) throw new CameraRefusedError('stopZoom', `The camera refused to stop zooming: ${error.message}`)
            throw new CameraOutcomeUnknownError('stopZoom', `Stopping the zoom was not confirmed: ${errorMessage(error)}`)
        }
    }

    private retireThrough(id: number): void {
        for (const start of this.#possible) if (start <= id) this.#possible.delete(start)
    }

    private armSafetyStop(): void {
        // Another Start must not postpone an already armed Stop.
        if (this.#safetyStop !== undefined) return
        this.#safetyStop = setTimeout(() => void this.halt().catch(() => undefined), ZOOM_SAFETY_STOP_MILLISECONDS)
        // A pending safety stop never keeps a Node process alive by itself.
        if (typeof this.#safetyStop === 'object' && 'unref' in this.#safetyStop) this.#safetyStop.unref()
    }

    private clearSafetyStop(): void {
        if (this.#safetyStop) clearTimeout(this.#safetyStop)
        this.#safetyStop = undefined
    }
}
