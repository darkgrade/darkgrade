import {
    Combobox,
    ComboboxContent,
    ComboboxEmpty,
    ComboboxInput,
    ComboboxItem,
    ComboboxList,
    ComboboxTrigger,
} from '@kevinschaich/components'
import { CONTROL_TRIGGER_CLASS, ControlRows, SEARCH_FROM } from '@renderer/components/ControlRow'
import { InspectorSection } from '@renderer/components/InspectorSection'
import {
    apertureToNumber,
    exposureDialChoices,
    isoToNumber,
    shutterDialToNumber,
    stepValue,
} from '@shared/exposure-stops'
import type { CameraControl, CameraControlName, CameraState } from '@shared/ipc'
import { useRef } from 'react'

const WHEEL_STEP_INTERVAL_MS = 90

interface ExposureDialProps {
    label: string
    currentValue: string | null
    /** The setting as the camera reports it; null when it reports none. */
    control: CameraControl | null | undefined
    toNumber: (value: string) => number | null
    /** Fastest first, as a shutter dial reads. */
    descending?: boolean
    format: (value: string) => string
    disabled: boolean
    onApply: (value: string) => void
}

/**
 * A camera-style readout: click for the values the camera offers with this body, lens and mode, or
 * scroll over it to step through them. With none advertised it shows the current value and stays shut.
 */
function ExposureDial({
    label,
    currentValue,
    control,
    toNumber,
    descending = false,
    format,
    disabled: locked,
    onApply,
}: ExposureDialProps): React.JSX.Element {
    const lastWheelStepMs = useRef(0)
    const { values, selected, adjustable } = exposureDialChoices(control, currentValue, toNumber, descending)
    const disabled = locked || !adjustable
    const options = values.map(value => ({ value, label: format(value) }))

    const onWheel = (event: React.WheelEvent): void => {
        if (disabled || event.deltaY === 0) return
        const now = performance.now()
        if (now - lastWheelStepMs.current < WHEEL_STEP_INTERVAL_MS) return
        lastWheelStepMs.current = now
        const next = stepValue(values, currentValue, toNumber, event.deltaY > 0 ? 1 : -1)
        if (next && next !== selected) onApply(next)
    }

    return (
        <div className="flex items-center justify-between gap-2">
            <span className="min-w-0 truncate text-muted-foreground">{label}</span>
            <Combobox<{ value: string; label: string }>
                items={options}
                value={options.find(option => option.value === selected) ?? null}
                disabled={disabled}
                itemToStringLabel={option => option.label}
                itemToStringValue={option => option.value}
                isItemEqualToValue={(item, current) => item.value === current.value}
                onValueChange={option => {
                    if (option && option.value !== selected) onApply(option.value)
                }}
            >
                <ComboboxTrigger
                    aria-label={label}
                    render={<button type="button" className={CONTROL_TRIGGER_CLASS} onWheel={onWheel} />}
                >
                    <span className="truncate tabular-nums">{currentValue ? format(currentValue) : '—'}</span>
                </ComboboxTrigger>
                <ComboboxContent className="min-w-32">
                    {/* Search only a list long enough to need it (ISO, shutter), not a handful of choices. */}
                    {options.length > SEARCH_FROM && (
                        <ComboboxInput showTrigger={false} placeholder={`Search ${label.toLowerCase()}`} />
                    )}
                    <ComboboxEmpty>No matches</ComboboxEmpty>
                    <ComboboxList>
                        {(option: { value: string; label: string }) => (
                            <ComboboxItem key={option.value} value={option} className="tabular-nums">
                                {option.label}
                            </ComboboxItem>
                        )}
                    </ComboboxList>
                </ComboboxContent>
            </Combobox>
        </div>
    )
}

function formatShutter(value: string): string {
    if (/bulb/i.test(value)) return 'Bulb'
    if (/°|time|flash/i.test(value)) return value
    if (value.includes('/')) return value
    return `${value.replace(/["″]/g, '')}″`
}

function formatAperture(value: string): string {
    return value.toLowerCase().startsWith('f') ? `ƒ/${value.replace(/^f\/?/i, '')}` : `ƒ/${value}`
}

function formatIso(value: string): string {
    const number = value.replace(/^iso\s*/i, '')
    return /auto/i.test(number) ? 'Auto' : number
}

interface SettingsPanelProps {
    cameraState: CameraState
    /** True while the card is read; changing settings then would interrupt the transfer. */
    locked: boolean
    onChangeControl: (name: CameraControlName, value: string) => void
}

export function SettingsPanel({
    cameraState,
    locked,
    onChangeControl,
}: SettingsPanelProps): React.JSX.Element {
    const disabled = !cameraState.connected || locked
    return (
        <InspectorSection title="Exposure" collapsible defaultOpen>
            {!cameraState.connected ? (
                <p className="text-muted-foreground">Connect a camera to set exposure.</p>
            ) : (
                <div className="flex flex-col gap-1.75">
                    <div className="contents">
                        <ExposureDial
                            label="Shutter"
                            currentValue={cameraState.settings.shutterSpeed}
                            control={cameraState.controls?.shutterSpeed}
                            toNumber={shutterDialToNumber}
                            descending
                            format={formatShutter}
                            disabled={disabled}
                            onApply={value => onChangeControl('shutterSpeed', value)}
                        />
                        <ExposureDial
                            label="Aperture"
                            currentValue={cameraState.settings.aperture}
                            control={cameraState.controls?.aperture}
                            toNumber={apertureToNumber}
                            format={formatAperture}
                            disabled={disabled}
                            onApply={value => onChangeControl('aperture', value)}
                        />
                        <ExposureDial
                            label="ISO"
                            currentValue={cameraState.settings.iso}
                            control={cameraState.controls?.iso}
                            toNumber={isoToNumber}
                            format={formatIso}
                            disabled={disabled}
                            onApply={value => onChangeControl('iso', value)}
                        />
                    </div>
                    <div className="contents">
                        <ControlRows
                            group="exposure"
                            controls={cameraState.controls}
                            disabled={disabled}
                            onChange={onChangeControl}
                        />
                    </div>
                </div>
            )}
        </InspectorSection>
    )
}
