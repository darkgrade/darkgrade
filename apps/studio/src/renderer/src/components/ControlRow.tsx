import {
    Combobox,
    ComboboxContent,
    ComboboxEmpty,
    ComboboxInput,
    ComboboxItem,
    ComboboxList,
    ComboboxTrigger,
    Switch,
} from '@kevinschaich/components'
import {
    controlChoices,
    controlUnavailable,
    formatControlValue,
    inspectorRows,
    isOnOffControl,
    type InspectorGroup,
} from '@shared/inspector-rows'
import type { CameraControl, CameraControlName, CameraControls } from '@shared/ipc'

interface ControlRowProps {
    label: string
    control: CameraControl | null
    disabled: boolean
    onChange: (value: string) => void
    /** How a value reads to a person (e.g. "5600" → "5600 K"); the raw value is what's sent. */
    format?: (value: string) => string
}

/** A setting's menu button: the same everywhere in the inspector. */
export const CONTROL_TRIGGER_CLASS =
    'flex h-6 w-[55%] shrink-0 items-center justify-between gap-1.5 rounded-md bg-foreground/5 pr-1.5 pl-2 outline-none hover:bg-foreground/9 focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50 data-popup-open:bg-foreground/12'

/** Menus with more choices than this get a search field. */
export const SEARCH_FROM = 8

/** A camera setting as a label on the left and its allowed values in a combobox on the right. */
export function ControlRow({
    label,
    control,
    disabled,
    onChange,
    format = value => value,
}: ControlRowProps): React.JSX.Element | null {
    if (!control) return null
    // Exactly the camera's choices: with none advertised, the current value alone, and the menu stays shut.
    const choices = controlChoices(control).map(option => ({ value: option, label: format(option) }))
    const unavailable = disabled || controlUnavailable(control)
    return (
        <div className="flex items-center justify-between gap-2">
            {/* At the sidebar's narrowest a long label is cut short: hovering it says it whole. */}
            <span className="min-w-0 truncate text-muted-foreground" title={label}>
                {label}
            </span>
            <Combobox<{ value: string; label: string }>
                items={choices}
                value={choices.find(option => option.value === control.value) ?? null}
                disabled={unavailable}
                itemToStringLabel={option => option.label}
                itemToStringValue={option => option.value}
                isItemEqualToValue={(item, current) => item.value === current.value}
                onValueChange={option => {
                    if (option && option.value !== control.value) onChange(option.value)
                }}
            >
                <ComboboxTrigger aria-label={label} render={<button type="button" className={CONTROL_TRIGGER_CLASS} />}>
                    <span className="truncate">{control.value ? format(control.value) : '—'}</span>
                </ComboboxTrigger>
                <ComboboxContent className="min-w-44">
                    {/* Search only a list long enough to need it, not a handful of choices. */}
                    {choices.length > SEARCH_FROM && (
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

interface ToggleRowProps {
    label: string
    control: CameraControl
    disabled: boolean
    onChange: (value: string) => void
}

/** A setting whose choices are On and Off, as a switch. */
export function ToggleRow({ label, control, disabled, onChange }: ToggleRowProps): React.JSX.Element {
    return (
        <label className="flex min-h-6 items-center justify-between gap-2 leading-none">
            <span className="text-muted-foreground">{label}</span>
            <Switch
                checked={control.value === 'On'}
                disabled={disabled || controlUnavailable(control)}
                onCheckedChange={checked => onChange(checked ? 'On' : 'Off')}
            />
        </label>
    )
}

interface ControlRowsProps {
    group: InspectorGroup
    controls: CameraControls | null
    disabled: boolean
    onChange: (name: CameraControlName, value: string) => void
}

/** Every setting of one group that the connected camera reports, each with the values it offers now. */
export function ControlRows({ group, controls, disabled, onChange }: ControlRowsProps): React.JSX.Element {
    return (
        <>
            {inspectorRows(group, controls).map(row => {
                const control = controls?.[row.name]
                if (!control) return null
                return row.toggle && isOnOffControl(control) ? (
                    <ToggleRow
                        key={row.name}
                        label={row.label}
                        control={control}
                        disabled={disabled}
                        onChange={value => onChange(row.name, value)}
                    />
                ) : (
                    <ControlRow
                        key={row.name}
                        label={row.label}
                        control={control}
                        disabled={disabled}
                        onChange={value => onChange(row.name, value)}
                        format={value => formatControlValue(row.name, value)}
                    />
                )
            })}
        </>
    )
}
