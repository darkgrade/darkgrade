import { ToggleGroup, ToggleGroupItem } from '@kevinschaich/components'
import { ControlRows } from '@renderer/components/ControlRow'
import { InspectorSection } from '@renderer/components/InspectorSection'
import { ReasonTip } from '@renderer/components/ReasonTip'
import { inspectorRows } from '@shared/inspector-rows'
import type { CameraControl, CameraControlName, CameraState } from '@shared/ipc'
import { useRecordingClock } from '@renderer/lib/recording-clock'
import { recordingStatus } from '@shared/recording-status'

interface RecordingPanelProps {
    cameraState: CameraState
    locked: boolean
    onChange: (name: CameraControlName, value: string) => void
}

type ShootingMode = 'photo' | 'video'

/** Slate's photoVideoMode: 'photo' or 'video', with only the modes the camera can switch to as options. */
function shootingModeOf(value: string | null | undefined): ShootingMode | null {
    return value === 'photo' || value === 'video' ? value : null
}

/**
 * Why a segment is off: Slate offers only the same program in the other half (Manual and Movie
 * Manual), never a guess, so from Auto, a scene, S&Q or interval the camera's dial decides.
 */
function unavailableModeTip(control: CameraControl | null | undefined, target: ShootingMode): string | undefined {
    if (!control || control.value === target || control.options.includes(target)) return undefined
    return target === 'video'
        ? 'The camera offers no switch to video from this mode. Choose M, A, S or P on the camera, or switch there.'
        : 'The camera offers no switch to photo from this mode. Choose movie M, A, S or P on the camera, or switch there.'
}

const SEGMENT_CLASS =
    'flex-1 rounded-md! text-muted-foreground hover:bg-transparent hover:text-foreground data-[pressed]:bg-foreground/12 data-[pressed]:text-foreground'

export function RecordingPanel({ cameraState, locked, onChange }: RecordingPanelProps): React.JSX.Element {
    const controls = cameraState.controls
    const elapsed = useRecordingClock(cameraState.recordingState === 'recording')
    // The body won't change movie settings mid-take.
    const disabled = !cameraState.connected || locked || cameraState.recording
    const photoDisabled = !cameraState.connected || locked
    return (
        <InspectorSection
            title="Recording"
            collapsible
            defaultOpen
            action={
                elapsed ? (
                    <span className="flex items-center gap-1.5 text-[12px] font-medium text-rec tabular-nums">
                        <span className="size-2 animate-pulse rounded-full bg-rec" aria-hidden /> {elapsed}
                    </span>
                ) : cameraState.recording && recordingStatus(cameraState).attention ? (
                    <span className="text-xs text-muted-foreground">{recordingStatus(cameraState).attention}</span>
                ) : undefined
            }
        >
            {controls &&
            (shootingModeOf(controls.photoVideoMode?.value) ||
                inspectorRows('photo', controls).length > 0 ||
                inspectorRows('video', controls).length > 0) ? (
                <div className="flex flex-col gap-6">
                    {shootingModeOf(controls.photoVideoMode?.value) && (
                        <ToggleGroup
                            className="w-full rounded-lg bg-foreground/6 p-0.5"
                            spacing={0}
                            size="sm"
                            value={[shootingModeOf(controls.photoVideoMode?.value) as ShootingMode]}
                            onValueChange={values => {
                                const target = values[0] as ShootingMode | undefined
                                const mode = controls.photoVideoMode
                                if (!target || !mode?.value || target === mode.value) return
                                if (mode.options.includes(target)) onChange('photoVideoMode', target)
                            }}
                            disabled={disabled || !controls.photoVideoMode?.enabled}
                            aria-label="Photo or video"
                        >
                            {(['photo', 'video'] as const).map(mode => (
                                <ReasonTip
                                    key={mode}
                                    reason={unavailableModeTip(controls.photoVideoMode, mode)}
                                    className="flex flex-1"
                                >
                                    <ToggleGroupItem
                                        value={mode}
                                        className={SEGMENT_CLASS}
                                        disabled={!controls.photoVideoMode?.options.includes(mode)}
                                        title={unavailableModeTip(controls.photoVideoMode, mode)}
                                    >
                                        {mode === 'photo' ? 'Photo' : 'Movie'}
                                    </ToggleGroupItem>
                                </ReasonTip>
                            ))}
                        </ToggleGroup>
                    )}
                    {/* A group is listed only when the camera reports one of its settings. */}
                    {inspectorRows('photo', controls).length > 0 && (
                        <div className="flex flex-col gap-1.75">
                            <span className="slate-label">Photo</span>
                            <ControlRows group="photo" controls={controls} disabled={photoDisabled} onChange={onChange} />
                        </div>
                    )}
                    {inspectorRows('video', controls).length > 0 && (
                        <div className="flex flex-col gap-1.75">
                            <span className="slate-label">Video</span>
                            <ControlRows group="video" controls={controls} disabled={disabled} onChange={onChange} />
                        </div>
                    )}
                </div>
            ) : (
                <p className="text-muted-foreground">
                    {cameraState.connected
                        ? 'This camera doesn’t report its movie settings yet.'
                        : 'Connect a camera to set up recording.'}
                </p>
            )}
        </InspectorSection>
    )
}
