import { CameraUnsupportedError, type CameraCapabilities } from '@darkgrade/slate'
import type { CameraService } from '@main/camera-service'
import { errorMessage, operationAvailability } from '@main/camera-service/shared'

/** The camera service's zoom and the lens readout. Installed on CameraService in camera-service.ts. */
export interface ZoomOperations {
    /** The lens and whether the zoom buttons can drive it, from the same reading as the settings. */
    updateLensFromCapabilities(capabilities: CameraCapabilities): void
    /**
     * Press-and-hold zoom: one quick command to start and one to stop, so live view keeps running
     * while the lens moves. Slate stops the zoom by itself after ten seconds if the release is lost.
     */
    zoomStart(direction: 'wide' | 'tele'): Promise<void>
    zoomStop(): Promise<void>
    /** Zooms a power-zoom lens to a focal length; resolves to where the lens landed, in millimetres. */
    zoomTo(focalLengthMillimetres: number): Promise<number>
}

export const zoomOperations: ZoomOperations & ThisType<CameraService> = {
    updateLensFromCapabilities(capabilities: CameraCapabilities): void {
        this.lens = {
            name: capabilities.lens?.name ?? null,
            focalLengthMillimetres: capabilities.lens?.focalLengthMillimetres ?? null,
            zoom: operationAvailability(capabilities, 'startZoom', false),
        }
    },

    async zoomStart(direction: 'wide' | 'tele'): Promise<void> {
        const camera = this.requireCameraForControl()
        const releasesAtPress = this.zoomReleases
        try {
            await this.enqueue(async () => {
                // Released while this press waited in the queue: the stop already went out, so never start.
                if (this.zoomReleases !== releasesAtPress) return
                await camera.startZoom(direction === 'tele' ? 'in' : 'out', { speed: 'fast' })
            })
        } catch (error) {
            this.log('system', `Zoom ${direction === 'tele' ? 'in' : 'out'} failed: ${errorMessage(error)}`, 'error')
            // The buttons follow the camera's latest word on zoom, so a refusal reads back before the next press.
            this.scheduleSettingsRefresh()
            throw error
        }
    },

    /**
     * Stop is never blocked: it goes straight to the camera instead of waiting behind queued work,
     * and cancels a press still waiting in the queue. Slate itself drops a start a stop overtakes.
     */
    async zoomStop(): Promise<void> {
        this.zoomReleases++
        const camera = this.camera
        if (!camera || !this.connected) return
        try {
            await camera.stopZoom()
        } catch (error) {
            // A camera without zoom has nothing to stop.
            if (error instanceof CameraUnsupportedError) return
            this.log('system', `Zoom did not stop: ${errorMessage(error)}`, 'error')
            throw error
        }
        this.scheduleSettingsRefresh()
    },

    async zoomTo(focalLengthMillimetres: number): Promise<number> {
        if (!Number.isFinite(focalLengthMillimetres) || focalLengthMillimetres <= 0)
            throw new Error('Enter a focal length in millimetres')
        const camera = this.requireCameraForControl()
        try {
            const landed = await this.enqueue(() => camera.zoomTo(focalLengthMillimetres))
            this.log('system', `Zoomed to ${landed} mm`)
            return landed
        } catch (error) {
            this.log('system', `Zoom to ${focalLengthMillimetres} mm failed: ${errorMessage(error)}`, 'error')
            throw error
        } finally {
            this.scheduleSettingsRefresh()
        }
    },
}
