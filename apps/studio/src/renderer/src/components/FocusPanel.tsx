import { Button } from '@kevinschaich/components'
import { ControlRows } from '@renderer/components/ControlRow'
import { InspectorSection } from '@renderer/components/InspectorSection'
import { ReasonTip } from '@renderer/components/ReasonTip'
import { inspectorRows } from '@shared/inspector-rows'
import type { CameraControlName, CameraState, FocusNudgeDirection, FocusNudgeSize } from '@shared/ipc'
import { ChevronLeft, ChevronRight } from 'lucide-react'

interface FocusPanelProps {
    cameraState: CameraState
    locked: boolean
    onChange: (name: CameraControlName, value: string) => void
    onNudgeFocus: (direction: FocusNudgeDirection, size: FocusNudgeSize) => void
    onResetFocusPoint: () => void
}

/** The six manual-focus steps, nearest first: three sizes each way, as one, two or three chevrons. */
const FOCUS_STEPS: { direction: FocusNudgeDirection; size: FocusNudgeSize; chevrons: number }[] = [
    { direction: 'near', size: 'large', chevrons: 3 },
    { direction: 'near', size: 'medium', chevrons: 2 },
    { direction: 'near', size: 'small', chevrons: 1 },
    { direction: 'far', size: 'small', chevrons: 1 },
    { direction: 'far', size: 'medium', chevrons: 2 },
    { direction: 'far', size: 'large', chevrons: 3 },
]

/** A row's own action: a filled button the height of a setting's menu. */
const ROW_BUTTON_CLASS = 'bg-foreground/5 hover:bg-foreground/9'

export function FocusPanel({
    cameraState,
    locked,
    onChange,
    onNudgeFocus,
    onResetFocusPoint,
}: FocusPanelProps): React.JSX.Element {
    const controls = cameraState.controls
    const actions = cameraState.actions
    const disabled = !cameraState.connected || locked
    const hasRows = inspectorRows('focus', controls).length > 0
    // The camera says whether a step can move the lens now (a Sony needs manual focus), and why not.
    const nudgeReason = actions?.nudgeFocus.supported === false ? actions.nudgeFocus.reason : null
    const resetReason = actions?.resetFocusPoint.supported === false ? actions.resetFocusPoint.reason : null
    const pointReason = actions?.setFocusPoint.supported === false ? actions.setFocusPoint.reason : null
    if (!controls && !actions) {
        return (
            <InspectorSection title="Focus" collapsible defaultOpen>
                <p className="text-muted-foreground">
                    {cameraState.connected
                        ? 'This camera doesn’t report its focus settings yet.'
                        : 'Connect a camera to set focus.'}
                </p>
            </InspectorSection>
        )
    }
    return (
        <InspectorSection title="Focus" collapsible defaultOpen>
            <div className="flex flex-col gap-1.75">
                {hasRows && <ControlRows group="focus" controls={controls} disabled={disabled} onChange={onChange} />}
                {actions && (
                    <div className="flex items-center justify-between gap-3">
                        <span className="min-w-0 truncate text-muted-foreground">Manual focus</span>
                        <ReasonTip reason={nudgeReason} className="flex shrink-0">
                            <div className="flex shrink-0 items-center gap-0.5" role="group" aria-label="Manual focus steps">
                                {FOCUS_STEPS.map(step => {
                                    const Chevron = step.direction === 'near' ? ChevronLeft : ChevronRight
                                    const name = `Focus ${step.direction === 'near' ? 'nearer' : 'farther'}, ${step.size} step`
                                    return (
                                        <Button
                                            key={`${step.direction}-${step.size}`}
                                            variant="ghost"
                                            size="icon-xs"
                                            className={`w-5 ${ROW_BUTTON_CLASS}`}
                                            disabled={disabled || nudgeReason !== null}
                                            title={nudgeReason ?? name}
                                            aria-label={name}
                                            onClick={() => onNudgeFocus(step.direction, step.size)}
                                        >
                                            <span className="flex -space-x-2" aria-hidden>
                                                {Array.from({ length: step.chevrons }, (_, index) => (
                                                    <Chevron key={index} />
                                                ))}
                                            </span>
                                        </Button>
                                    )
                                })}
                            </div>
                        </ReasonTip>
                    </div>
                )}
                {actions && (cameraState.clickToFocus || actions.resetFocusPoint.supported) && (
                    <div className="flex items-center justify-between gap-3">
                        <span className="min-w-0 truncate text-muted-foreground">Focus point</span>
                        <ReasonTip reason={resetReason} className="flex w-[55%] shrink-0">
                            <Button
                                variant="ghost"
                                size="xs"
                                className={`w-full ${ROW_BUTTON_CLASS} font-normal`}
                                disabled={disabled || resetReason !== null}
                                title={resetReason ?? undefined}
                                onClick={onResetFocusPoint}
                            >
                                Reset to centre
                            </Button>
                        </ReasonTip>
                    </div>
                )}
                {cameraState.clickToFocus ? (
                    <p className="pt-1 text-[11px] text-muted-foreground">
                        Click the picture to focus there. An area with no single point switches to a spot until you
                        choose another Area or reset the focus point.
                    </p>
                ) : (
                    pointReason && (
                        <p className="pt-1 text-[11px] text-muted-foreground">Click to focus is off: {pointReason}</p>
                    )
                )}
            </div>
        </InspectorSection>
    )
}
