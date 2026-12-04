import {
    Camera,
    CameraClipNotFoundError,
    CameraConfirmationError,
    CameraOutcomeUnknownError,
    CameraUnsupportedError,
    type CameraRecordingState,
} from '@darkgrade/slate'
import type { CameraService } from '@main/camera-service'
import { errorMessage } from '@main/camera-service/shared'
import type { CameraState } from '@shared/ipc'

/** How often the camera is asked whether it records: while a take is shown, and while none is. */
export const RECORDING_WATCH_ACTIVE_MS = 2000
export const RECORDING_WATCH_IDLE_MS = 5000
/** How soon it is asked after it reports a change, and again before a confirmed recording is taken off the screen. */
const RECORDING_WATCH_SOON_MS = 300

/** The camera service's recording. Installed on CameraService in camera-service.ts. */
export interface VideoOperations {
    // -------------------------------------------------------------- recording

    startRecording(): Promise<CameraState>
    stopRecording(): Promise<CameraState>
    /**
     * Keeps `recording` and `recordingState` (the REC badge, Stop) true to one Record command while
     * `start` sends it: the window's own, or a camera tool's on the runtime. `start` sends it once.
     */
    followRecordingStart(camera: Camera, start: () => Promise<unknown>): Promise<void>
    /** The same for one Stop command; `stop` resolves to the finished clip. Rejects as `stop` does. */
    followRecordingStop(camera: Camera, stop: () => Promise<{ name: string }>): Promise<void>
    observeFailedRecording(camera: Camera, error: unknown): Promise<CameraRecordingState>
    // ------------------------------------------------- following the camera

    /**
     * Follows the camera's own recording state from now until it disconnects: read at once (a camera
     * already recording shows REC), then every few seconds and whenever the camera reports a change,
     * so a take that starts or ends on the camera itself is shown as it is.
     */
    startRecordingWatch(): void
    stopRecordingWatch(): void
    /** Asks the camera again in `delayMilliseconds`, unless it is already due sooner or is being asked now. */
    scheduleRecordingCheck(delayMilliseconds: number): void
    /**
     * Reads the camera's recording state and shows it. One read on the queue, in turn with live
     * view; skipped while the card is read or a Record or Stop is being confirmed. Resolves false
     * when the camera has no recording state to read, so it is not asked again.
     */
    refreshRecordingState(): Promise<boolean>
    /** Sets REC and Stop from what the camera reported, outside any Record or Stop of Studio's own. Sends nothing. */
    observeRecordingState(observed: CameraRecordingState): void
}

/**
 * Slate prepares the camera for recording (video mode, card, audio) inside startRecording and puts
 * it back inside stopRecording, after a confirmed idle. When that restore fails, Slate keeps it
 * pending and the next stopRecording retries only the restore, so Stop stays available here.
 */
export const videoOperations: VideoOperations & ThisType<CameraService> = {
    // -------------------------------------------------------------- recording

    async startRecording(): Promise<CameraState> {
        const camera = this.requireCameraForControl()
        await this.enqueue(() => this.followRecordingStart(camera, () => camera.startRecording()))
        return this.getState()
    },

    async followRecordingStart(camera: Camera, start: () => Promise<unknown>): Promise<void> {
        if (this.recording) throw new Error('Stop and confirm the current recording before starting another')
        this.recordingCommandRunning = true
        this.recordingCommands++
        this.recording = true
        this.takeStartedHere = true
        this.recordingState = 'starting'
        this.broadcastState()
        try {
            await start()
            this.recordingState = 'recording'
            this.log('system', 'Recording confirmed')
        } catch (error) {
            // An idle camera was put back by Slate, unless the failure is not a plain unconfirmed
            // or refused Record: then its setup may still be pending, and Stop finishes it.
            const observed = await this.observeFailedRecording(camera, error)
            if (observed === 'idle' && error instanceof CameraOutcomeUnknownError && !(error instanceof CameraConfirmationError))
                this.recording = true
            this.takeStartedHere = this.recording
            throw error
        } finally {
            this.recordingCommandRunning = false
            this.broadcastState()
        }
    },

    async stopRecording(): Promise<CameraState> {
        const camera = this.requireCamera()
        await this.enqueue(() => this.followRecordingStop(camera, () => camera.stopRecording())).catch(error => {
            if (!(error instanceof CameraClipNotFoundError)) throw error
        })
        this.scheduleFilesRefresh()
        this.broadcastState()
        return this.getState()
    },

    async followRecordingStop(camera: Camera, stop: () => Promise<{ name: string }>): Promise<void> {
        this.recordingCommandRunning = true
        this.recordingCommands++
        this.recordingState = 'stopping'
        this.broadcastState()
        try {
            const clip = await stop()
            this.recordingState = 'idle'
            this.recording = false
            this.takeStartedHere = false
            this.log('system', `Recording stop confirmed; ${clip.name} is on the card`)
        } catch (error) {
            if (error instanceof CameraClipNotFoundError) {
                // Stopped and put back; only the new clip could not be identified.
                this.recordingState = 'idle'
                this.recording = false
                this.takeStartedHere = false
                this.log('system', `Recording stopped, but no new clip was found: ${errorMessage(error)}`, 'error')
            } else if ((await this.observeFailedRecording(camera, error)) === 'idle') {
                // Stopped, but the camera setup was not put back; Stop retries the restore.
                this.recording = true
                this.log(
                    'system',
                    `Recording stopped; camera setup restoration failed: ${errorMessage(error)}. Retry Stop.`,
                    'error'
                )
            }
            throw error
        } finally {
            this.recordingCommandRunning = false
            this.broadcastState()
        }
    },

    async observeFailedRecording(camera: Camera, error: unknown): Promise<CameraRecordingState> {
        this.recordingState =
            error instanceof CameraConfirmationError &&
            ['idle', 'recording', 'starting', 'stopping'].includes(error.observed ?? '')
                ? (error.observed as CameraRecordingState)
                : await camera.getRecordingState().catch(() => 'unknown' as const)
        // Unknown still needs a usable Stop action; it is never displayed as confirmed recording.
        this.recording = this.recordingState !== 'idle'
        this.log('system', `Recording change unconfirmed: ${errorMessage(error)}`, 'error')
        return this.recordingState
    },

    // ------------------------------------------------- following the camera

    startRecordingWatch(): void {
        this.stopRecordingWatch()
        const camera = this.camera
        if (!camera) return
        // A recording state is a setting on the camera, and a finished take is a new file: either may be a take
        // that began or ended on the camera itself, so it is asked at once rather than at the next turn.
        const soon = (): void => {
            if (this.camera === camera) this.scheduleRecordingCheck(RECORDING_WATCH_SOON_MS)
        }
        try {
            camera.on('settingsChanged', soon)
            camera.on('mediaAdded', soon)
        } catch {
            // Without events the camera is still asked every few seconds.
        }
        this.scheduleRecordingCheck(0)
    },

    stopRecordingWatch(): void {
        if (this.recordingWatchTimer) clearTimeout(this.recordingWatchTimer)
        this.recordingWatchTimer = null
        this.recordingWatchDueAtMs = 0
        this.recordingDoubt = null
    },

    scheduleRecordingCheck(delayMilliseconds: number): void {
        const camera = this.camera
        if (!camera || !this.connected) return
        const dueAtMs = Date.now() + delayMilliseconds
        // A read under way schedules the next one itself; a check already due sooner stands.
        if (this.recordingWatchTimer ? this.recordingWatchDueAtMs <= dueAtMs : this.recordingWatchDueAtMs !== 0) return
        if (this.recordingWatchTimer) clearTimeout(this.recordingWatchTimer)
        this.recordingWatchDueAtMs = dueAtMs
        this.recordingWatchTimer = setTimeout(() => {
            this.recordingWatchTimer = null
            void this.refreshRecordingState()
                .catch(() => true)
                .then(reported => {
                    if (this.camera !== camera || this.recordingWatchTimer) return
                    // A camera with no recording state to read is not asked again, by the clock or by an event.
                    this.recordingWatchDueAtMs = reported ? 0 : Number.POSITIVE_INFINITY
                    if (!reported) return
                    const wait = this.recordingDoubt ? RECORDING_WATCH_SOON_MS : this.recording ? RECORDING_WATCH_ACTIVE_MS : RECORDING_WATCH_IDLE_MS
                    this.scheduleRecordingCheck(wait)
                })
        }, delayMilliseconds)
    },

    async refreshRecordingState(): Promise<boolean> {
        const camera = this.camera
        if (!camera || !this.connected) return false
        const busy = (): boolean =>
            this.storageSessionActive ||
            this.filesRefreshRunning ||
            this.benchmarkRunning ||
            this.disconnecting ||
            this.recoveryInProgress ||
            this.recordingCommandRunning
        if (busy()) return true
        const commands = this.recordingCommands
        let observed: CameraRecordingState | null
        try {
            // Checked again in its turn on the queue: a card read may have begun while this waited.
            observed = await this.enqueue(async () => (busy() ? null : camera.getRecordingState()))
        } catch (error) {
            // Any other failure says nothing either way; a lost session is recovered by the queue itself.
            if (!(error instanceof CameraUnsupportedError)) return true
            this.observeRecordingState('unknown')
            return false
        }
        // A Record or Stop sent meanwhile has confirmed the state itself, and more recently.
        if (observed === null || this.camera !== camera || commands !== this.recordingCommands || this.recordingCommandRunning)
            return true
        this.observeRecordingState(observed)
        return true
    },

    observeRecordingState(observed: CameraRecordingState): void {
        const before = `${this.recording} ${this.recordingState}`
        // One read that contradicts a confirmed recording is asked again before REC is taken away.
        if (this.recordingState === 'recording' && (observed === 'idle' || observed === 'unknown') && this.recordingDoubt !== observed) {
            this.recordingDoubt = observed
            return
        }
        this.recordingDoubt = null
        if (observed === 'unknown') {
            // The camera cannot say. A take Studio believes in keeps its Stop and is shown as unconfirmed.
            this.recordingState = 'unknown'
        } else if (observed !== 'idle') {
            if (!this.recording) {
                this.takeStartedHere = false
                this.log('system', 'The camera is recording: the recording was started on the camera itself')
            }
            this.recording = true
            this.recordingState = observed
        } else if (this.recording && this.takeStartedHere) {
            // The take ended without Studio's Stop: the card filled, the camera's own button, a time limit.
            // Slate still holds the setup it made for the take, and only Stop puts it back, so Stop stays.
            if (this.recordingState !== 'idle')
                this.log('system', 'The recording ended on the camera. Press Stop to put the camera’s setup back.')
            this.recordingState = 'idle'
        } else {
            if (this.recording) {
                this.log('system', 'The recording ended on the camera')
                this.scheduleFilesRefresh()
            }
            this.recording = false
            this.recordingState = 'idle'
        }
        if (before !== `${this.recording} ${this.recordingState}`) this.broadcastState()
    },
}
