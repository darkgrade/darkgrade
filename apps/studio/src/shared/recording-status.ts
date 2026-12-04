import type { CameraState } from '@shared/ipc'

/**
 * What the window says about recording, from what the camera reports (`recordingState`) and whether
 * a take still needs Stop (`recording`). REC is shown only for a recording the camera itself confirms.
 */
export interface RecordingStatus {
    /** The camera reports that it is recording. */
    confirmed: boolean
    /** The value of the camera pill's Recording row. */
    summary: string
    /** Beside the Recording heading, for a take that needs attention: unconfirmed, changing, or ended and waiting for Stop. */
    attention: string | null
}

export function recordingStatus({ recording, recordingState }: Pick<CameraState, 'recording' | 'recordingState'>): RecordingStatus {
    if (recordingState === 'recording') return { confirmed: true, summary: 'Yes', attention: null }
    if (recordingState === 'starting') return { confirmed: false, summary: 'Starting', attention: 'Starting…' }
    if (recordingState === 'stopping') return { confirmed: false, summary: 'Stopping', attention: 'Stopping…' }
    if (recordingState === 'unknown')
        return recording
            ? { confirmed: false, summary: 'Unconfirmed', attention: 'Unconfirmed: use Stop' }
            : { confirmed: false, summary: 'Not reported by this camera', attention: null }
    return recording
        ? { confirmed: false, summary: 'Ended', attention: 'Ended: press Stop to finish' }
        : { confirmed: false, summary: 'No', attention: null }
}
