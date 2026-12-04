import type { FocusResult } from '@darkgrade/slate'
import type { CameraService } from '@main/camera-service'
import { errorMessage } from '@main/camera-service/shared'
import { FOCUS_NOT_ACQUIRED, type FocusNudgeDirection, type FocusNudgeSize } from '@shared/ipc'

/** The camera service's autofocus and click-to-focus. Installed on CameraService in camera-service.ts. */
export interface FocusOperations {
    /** Autofocus with the camera's own focus area; after a click-to-focus, at the clicked point. */
    focus(): Promise<string>
    /**
     * Click-to-focus: focuses on a spot in the live view, 0–1 from the top left. Slate maps it onto
     * each camera's own grid and switches Sony's Wide, Zone or Center to a spot while it is placed.
     * The point is placed without focusing and autofocus is then run by itself, the one way the
     * camera's focus result comes back: resolves like `focus()`, FOCUS_NOT_ACQUIRED when it did not lock.
     */
    focusAt(x: number, y: number): Promise<string>
    /** One manual-focus step nearer or farther; `atLimit` when the lens reached the end of its travel that way. */
    nudgeFocus(direction: FocusNudgeDirection, size: FocusNudgeSize): Promise<{ atLimit: boolean }>
    /** The focus point back at the centre, with the focus area and subject detection a click changed put back. */
    resetFocusPoint(): Promise<void>
}

function describeFocus(result: FocusResult): string {
    if (result === 'acquired') return 'Focused'
    if (result === 'not-acquired') return FOCUS_NOT_ACQUIRED
    return 'Autofocus complete'
}

export const focusOperations: FocusOperations & ThisType<CameraService> = {
    async focus(): Promise<string> {
        const camera = this.requireCameraForControl()
        const description = describeFocus(await this.enqueue(() => camera.autofocus()))
        this.log('system', description)
        return description
    },

    async focusAt(x: number, y: number): Promise<string> {
        if (![x, y].every(value => Number.isFinite(value) && value >= 0 && value <= 1))
            throw new Error('Focus point must be inside the picture')
        const camera = this.requireCameraForControl()
        const result = await this.enqueue(async () => {
            const before = this.controls
            await camera.setFocusPoint(x, y, { autofocus: false })
            const focused = await camera.autofocus()
            // The point can switch the focus area and pause subject detection: read back so the panel shows it.
            if (before?.focusArea || before?.subjectDetection) await this.refreshSettingsRaw()
            return focused
        })
        const description = describeFocus(result)
        this.log(
            'system',
            `${description} at ${Math.round(x * 100)}%, ${Math.round(y * 100)}%`,
            result === 'not-acquired' ? 'error' : 'info'
        )
        return description
    },

    async nudgeFocus(direction: FocusNudgeDirection, size: FocusNudgeSize): Promise<{ atLimit: boolean }> {
        const camera = this.requireCameraForControl()
        const way = direction === 'near' ? 'nearer' : 'farther'
        try {
            const { atLimit } = await this.enqueue(() => camera.nudgeFocus(direction, size))
            this.log('system', atLimit ? `Focus is at its ${direction} limit` : `Focus moved ${way} (${size} step)`)
            return { atLimit }
        } catch (error) {
            this.log('system', `Focus did not move ${way}: ${errorMessage(error)}`, 'error')
            throw error
        }
    },

    async resetFocusPoint(): Promise<void> {
        const camera = this.requireCameraForControl()
        try {
            await this.enqueue(async () => {
                await camera.resetFocusPoint()
                // The reset puts back the focus area and subject detection a point changed: read them back.
                await this.refreshSettingsRaw()
            })
            this.log('system', 'Focus point reset')
        } catch (error) {
            this.log('system', `Focus point did not reset: ${errorMessage(error)}`, 'error')
            throw error
        }
    },
}
