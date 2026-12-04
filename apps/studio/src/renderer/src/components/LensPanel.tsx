import { Button } from '@kevinschaich/components'
import { ControlRows } from '@renderer/components/ControlRow'
import { InspectorSection } from '@renderer/components/InspectorSection'
import { ReasonTip } from '@renderer/components/ReasonTip'
import { formatFocalLength } from '@shared/format'
import type { CameraControlName, CameraState } from '@shared/ipc'
import { ZoomIn, ZoomOut } from 'lucide-react'
import { useState } from 'react'

interface LensPanelProps {
    cameraState: CameraState
    locked: boolean
    onZoomStart: (direction: 'wide' | 'tele') => void
    onZoomStop: () => void
    /** Zoom a power-zoom lens to a focal length, in millimetres. */
    onZoomTo: (focalLengthMillimetres: number) => void
    onChange: (name: CameraControlName, value: string) => void
}

const ZOOM_BUTTONS = [
    { direction: 'wide', label: 'Zoom out (hold)', Icon: ZoomOut },
    { direction: 'tele', label: 'Zoom in (hold)', Icon: ZoomIn },
] as const

export function LensPanel({
    cameraState,
    locked,
    onZoomStart,
    onZoomStop,
    onZoomTo,
    onChange,
}: LensPanelProps): React.JSX.Element {
    const lens = cameraState.lens
    const disabled = !cameraState.connected || locked
    // The camera says whether remote zoom can drive this lens in this mode, and why not. Until it has said, the
    // buttons stay off: a press it would refuse is never offered.
    const zoomReason = lens?.zoom.supported ? null : (lens?.zoom.reason ?? 'Zoom isn’t available on this camera')
    const [focalLength, setFocalLength] = useState('')
    const requested = Number(focalLength)
    return (
        <InspectorSection title="Lens" collapsible defaultOpen>
            {cameraState.connected ? (
                <div className="flex flex-col gap-2">
                    <div className="flex items-center justify-between gap-3">
                        <div className="flex min-w-0 flex-col">
                            <span className="truncate font-medium">{lens?.name ?? 'Unknown lens'}</span>
                            <span className="text-[11px] text-muted-foreground tabular-nums">
                                {lens?.focalLengthMillimetres != null
                                    ? formatFocalLength(lens.focalLengthMillimetres)
                                    : 'Focal length not reported'}
                            </span>
                        </div>
                        <ReasonTip reason={zoomReason} className="flex shrink-0">
                            <div className="flex items-center gap-1">
                                {ZOOM_BUTTONS.map(({ direction, label, Icon }) => (
                                    <Button
                                        key={direction}
                                        variant="ghost"
                                        size="icon-sm"
                                        disabled={disabled || zoomReason !== null}
                                        title={zoomReason ?? undefined}
                                        aria-label={label}
                                        onPointerDown={event => {
                                            event.currentTarget.setPointerCapture(event.pointerId)
                                            onZoomStart(direction)
                                        }}
                                        onPointerUp={onZoomStop}
                                        onPointerCancel={onZoomStop}
                                        onLostPointerCapture={onZoomStop}
                                    >
                                        <Icon />
                                    </Button>
                                ))}
                            </div>
                        </ReasonTip>
                    </div>
                    {/* Only a lens the camera can send to a focal length has this row. */}
                    {cameraState.actions?.zoomTo.supported && (
                        <form
                            className="flex items-center justify-between gap-3"
                            onSubmit={event => {
                                event.preventDefault()
                                if (!(requested > 0)) return
                                onZoomTo(requested)
                                setFocalLength('')
                            }}
                        >
                            <span className="min-w-0 truncate text-muted-foreground">Zoom to</span>
                            <input
                                className="h-6 w-[55%] min-w-0 shrink-0 rounded-md bg-foreground/5 px-2 tabular-nums outline-none placeholder:text-muted-foreground hover:bg-foreground/9 focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50 aria-invalid:ring-3 aria-invalid:ring-destructive/40"
                                inputMode="decimal"
                                value={focalLength}
                                disabled={disabled}
                                placeholder="mm, then Return"
                                aria-label="Zoom to a focal length in millimetres"
                                aria-invalid={focalLength !== '' && !(requested > 0)}
                                onChange={event => setFocalLength(event.target.value)}
                            />
                        </form>
                    )}
                    <ControlRows group="lens" controls={cameraState.controls} disabled={disabled} onChange={onChange} />
                </div>
            ) : (
                <p className="text-muted-foreground">Connect a camera to see its lens.</p>
            )}
        </InspectorSection>
    )
}
