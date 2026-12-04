import { ControlRows } from '@renderer/components/ControlRow'
import { InspectorSection } from '@renderer/components/InspectorSection'
import { inspectorRows } from '@shared/inspector-rows'
import type { CameraControlName, CameraState } from '@shared/ipc'

interface ColorPanelProps {
    cameraState: CameraState
    locked: boolean
    onChange: (name: CameraControlName, value: string) => void
}

/** White balance and the picture's look. Absent for a camera that reports none of them. */
export function ColorPanel({ cameraState, locked, onChange }: ColorPanelProps): React.JSX.Element | null {
    if (inspectorRows('colour', cameraState.controls).length === 0) return null
    return (
        <InspectorSection title="Colour" collapsible defaultOpen>
            <div className="flex flex-col gap-1.75">
                <ControlRows
                    group="colour"
                    controls={cameraState.controls}
                    disabled={!cameraState.connected || locked}
                    onChange={onChange}
                />
            </div>
        </InspectorSection>
    )
}
