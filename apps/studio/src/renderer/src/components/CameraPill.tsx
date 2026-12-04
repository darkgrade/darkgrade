import {
    Button,
    Popover,
    PopoverContent,
    PopoverDescription,
    PopoverHeader,
    PopoverTitle,
    PopoverTrigger,
    Spinner,
    Switch,
} from '@kevinschaich/components'
import { formatGigabytes, shortSerial } from '@shared/format'
import { formatFocalLength } from '@shared/format'
import type { AttachedCamera, CameraBattery, CameraState } from '@shared/ipc'
import { recordingStatus } from '@shared/recording-status'
import { BatteryFull, BatteryLow, BatteryMedium, BatteryWarning, CardSim, Check, PlugZap, Unplug } from 'lucide-react'

interface CameraPillProps {
    cameraState: CameraState
    busy: boolean
    onConnect: () => void
    onDisconnect: () => void
    /** Control another attached camera, by its AttachedCamera id. */
    onSelectCamera: (id: string) => void
    onOsdOverlayChange: (enabled: boolean) => void
}

/** "3 h 20 min", "45 min", "under a minute". */
function formatDuration(totalMinutes: number): string {
    if (totalMinutes < 1) return 'under a minute'
    const hours = Math.floor(totalMinutes / 60)
    const minutes = Math.round(totalMinutes % 60)
    if (hours === 0) return `${minutes} min`
    return minutes === 0 ? `${hours} h` : `${hours} h ${minutes} min`
}


function batteryLabel(battery: CameraBattery): string {
    if (battery.percent !== null) return `${battery.percent}%`
    return battery.level ? battery.level[0].toUpperCase() + battery.level.slice(1) : 'Unknown'
}

function BatteryIcon({ battery }: { battery: CameraBattery }): React.JSX.Element {
    const percent = battery.percent
    if (battery.powerSource === 'dc' || battery.powerSource === 'usb') return <PlugZap aria-hidden />
    if (percent === null) return <BatteryMedium aria-hidden />
    if (percent <= 10) return <BatteryWarning aria-hidden className="text-destructive" />
    if (percent <= 35) return <BatteryLow aria-hidden />
    if (percent <= 70) return <BatteryMedium aria-hidden />
    return <BatteryFull aria-hidden />
}

function cameraName(cameraState: CameraState): string {
    const vendor = cameraState.vendor ?? ''
    const model = cameraState.model
    if (!model) return vendor || 'Camera'
    return model.startsWith(vendor) ? model : `${vendor} ${model}`.trim()
}

/** With another body of the same name attached, the one in use is told apart by its serial number. */
function cameraLabel(cameraState: CameraState): string {
    const name = cameraName(cameraState)
    const held = cameraState.cameras.find(camera => camera.connected)
    const alike = cameraState.cameras.some(camera => camera !== held && camera.name === held?.name)
    return alike && cameraState.serial ? `${name} · ${shortSerial(cameraState.serial)}` : name
}

function StatusDot({ cameraState }: { cameraState: CameraState }): React.JSX.Element {
    if (cameraState.phase === 'connecting' || cameraState.phase === 'recovering') return <Spinner className="size-3" />
    // Red pulses only for a recording the camera confirms; a take it has not confirmed is gold, and still.
    const color = recordingStatus(cameraState).confirmed
        ? 'bg-rec animate-pulse'
        : cameraState.recording
          ? 'bg-gold'
          : cameraState.connected
            ? 'bg-live'
            : 'bg-muted-foreground/40'
    return <span className={`size-2 rounded-full ${color}`} aria-hidden />
}

function statusText(cameraState: CameraState): string {
    if (cameraState.phase === 'connecting') return 'Connecting…'
    if (cameraState.phase === 'recovering') return 'Reconnecting…'
    if (cameraState.connected) return cameraLabel(cameraState)
    return cameraState.cameras.length > 1 ? `${cameraState.cameras.length} cameras attached` : 'No camera'
}

/**
 * Space left on the card, as the camera states it: gigabytes when it reports bytes, otherwise its
 * own count of shots left (Sony reports no byte count over USB).
 */
function cardSpaceLabel(cameraState: CameraState): string | null {
    const card = cameraState.card
    if (!card) return null
    if (card.freeBytes !== null) return formatGigabytes(card.freeBytes)
    // In movie mode the camera counts recording time left and reports 0 photos.
    if (inMovieMode(cameraState) && card.remainingVideoSeconds !== null)
        return formatDuration(Math.floor(card.remainingVideoSeconds / 60))
    if (card.remainingPhotos !== null) return `${card.remainingPhotos.toLocaleString()} shots`
    return null
}

function inMovieMode(cameraState: CameraState): boolean {
    return cameraState.controls?.photoVideoMode?.value === 'video'
}

type DetailRow = [label: string, value: string]

/** The camera clock always follows this computer; say when it was last set, or why it wasn't. */
function clockRow(cameraState: CameraState): DetailRow | null {
    const clock = cameraState.clock
    if (!clock) return null
    if (clock.error) return ['Clock', `Not set: ${clock.error}`]
    if (clock.syncedAtMs === null) return ['Clock', 'Setting…']
    const time = new Date(clock.syncedAtMs).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
    return ['Clock', `Set from this Mac at ${time}`]
}

function DetailGroup({ rows }: { rows: DetailRow[] }): React.JSX.Element | null {
    if (rows.length === 0) return null
    return (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-6 gap-y-1.75">
            {rows.map(([term, value]) => (
                <div key={term} className="contents">
                    <dt className="text-muted-foreground">{term}</dt>
                    <dd className="truncate text-right tabular-nums" title={value}>
                        {value}
                    </dd>
                </div>
            ))}
        </dl>
    )
}

function CameraDetails({ cameraState }: { cameraState: CameraState }): React.JSX.Element | null {
    if (!cameraState.connected) return null
    const { battery, card } = cameraState
    const present = (rows: Array<DetailRow | null>): DetailRow[] => rows.filter((row): row is DetailRow => row !== null)
    return (
        <div className="flex flex-col gap-3">
            <DetailGroup
                rows={present([
                    ['Connection', 'USB'],
                    cameraState.serial ? ['Serial', cameraState.serial.replace(/^0+(?=.)/, '')] : null,
                ])}
            />
            <DetailGroup
                rows={present([
                    ['Battery', battery ? batteryLabel(battery) : 'Unknown'],
                    battery?.remainingMinutes != null ? ['Time left', formatDuration(battery.remainingMinutes)] : null,
                ])}
            />
            <DetailGroup
                rows={present([
                    card?.freeBytes != null ? ['Card space', `${formatGigabytes(card.freeBytes)} free`] : null,
                    card?.remainingPhotos != null && !inMovieMode(cameraState)
                        ? ['Photos left', card.remainingPhotos.toLocaleString()]
                        : null,
                    card?.remainingVideoSeconds != null
                        ? ['Video left', formatDuration(Math.floor(card.remainingVideoSeconds / 60))]
                        : null,
                ])}
            />
            <DetailGroup rows={present([clockRow(cameraState)])} />
            <DetailGroup
                rows={[
                    ['Live view', cameraState.liveView ? 'On' : 'Paused'],
                    ['Recording', recordingStatus(cameraState).summary],
                ]}
            />
        </div>
    )
}

/**
 * Every attached camera, to choose the one Studio controls; listed only when there is more than one. Two of a
 * model are told apart by serial number, and a pair that reports none cannot be chosen between.
 */
export function CameraChooser({
    cameras,
    disabled,
    onSelect,
}: {
    cameras: AttachedCamera[]
    disabled: boolean
    onSelect: (id: string) => void
}): React.JSX.Element | null {
    if (cameras.length < 2) return null
    return (
        <div className="flex flex-col gap-1" role="radiogroup" aria-label="Camera to control">
            <span className="slate-label">Cameras</span>
            {cameras.map((camera, index) => (
                <Button
                    key={`${camera.id} ${index}`}
                    variant="ghost"
                    size="sm"
                    role="radio"
                    aria-checked={camera.connected}
                    className="h-auto justify-start gap-2.5 px-2 py-1.5 text-left font-normal"
                    disabled={disabled || !camera.selectable}
                    title={
                        camera.selectable
                            ? undefined
                            : 'Two cameras of this model are attached and neither reports a serial number. Unplug one to choose.'
                    }
                    onClick={() => {
                        if (!camera.connected) onSelect(camera.id)
                    }}
                >
                    <span
                        className={`size-2 shrink-0 rounded-full ${camera.connected ? 'bg-live' : 'border border-foreground/30'}`}
                        aria-hidden
                    />
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <span className="truncate">{camera.name}</span>
                        <span className="truncate text-muted-foreground tabular-nums">
                            {camera.serial
                                ? `Serial ${shortSerial(camera.serial)}`
                                : camera.selectable
                                  ? 'No serial number'
                                  : 'No serial number: unplug one to choose'}
                            {camera.connected && ' · In use'}
                        </span>
                    </span>
                    {camera.connected && <Check className="shrink-0" aria-hidden />}
                </Button>
            ))}
        </div>
    )
}

/**
 * The camera's status as a pill above the picture: its name, lens, battery and card space. Its popover has the
 * details, the camera display switch, the cameras to choose from when several are attached, and Connect or
 * Disconnect.
 */
export function CameraPill({
    cameraState,
    busy,
    onConnect,
    onDisconnect,
    onSelectCamera,
    onOsdOverlayChange,
}: CameraPillProps): React.JSX.Element {
    const connecting = cameraState.phase === 'connecting' || cameraState.phase === 'recovering'
    return (
        <Popover>
            <PopoverTrigger
                render={
                    <Button
                        variant="secondary"
                        size="sm"
                        className="gap-3.5 rounded-full bg-black/70 px-3.5 font-normal hover:bg-black/80"
                    />
                }
            >
                <span className="flex items-center gap-2">
                    <StatusDot cameraState={cameraState} />
                    <span className="font-medium">{statusText(cameraState)}</span>
                    {cameraState.connected && cameraState.cameras.length > 1 && (
                        <span className="text-muted-foreground tabular-nums">
                            {cameraState.cameras.length} attached
                        </span>
                    )}
                </span>
                {cameraState.connected && cameraState.lens?.name && (
                    <span className="text-muted-foreground">
                        {cameraState.lens.name}
                        {cameraState.lens.focalLengthMillimetres != null &&
                            ` · ${formatFocalLength(cameraState.lens.focalLengthMillimetres)}`}
                    </span>
                )}
                {cameraState.connected && cameraState.battery && (
                    <span className="flex items-center gap-1 text-muted-foreground tabular-nums [&_svg]:size-4">
                        <BatteryIcon battery={cameraState.battery} />
                        {batteryLabel(cameraState.battery)}
                    </span>
                )}
                {cameraState.connected && cardSpaceLabel(cameraState) && (
                    <span className="flex items-center gap-1 text-muted-foreground tabular-nums [&_svg]:size-4">
                        <CardSim aria-hidden />
                        {cardSpaceLabel(cameraState)}
                    </span>
                )}
            </PopoverTrigger>
            <PopoverContent className="w-72 gap-3 p-3">
                <PopoverHeader>
                    <PopoverTitle>
                        {cameraState.connected ? cameraName(cameraState) : 'No camera connected'}
                    </PopoverTitle>
                    {!cameraState.connected && (
                        <PopoverDescription>
                            {cameraState.cameras.length > 1
                                ? 'Choose the camera to control.'
                                : 'Connect the camera over USB and set it to PC Remote. Studio connects on its own.'}
                        </PopoverDescription>
                    )}
                </PopoverHeader>
                <CameraDetails cameraState={cameraState} />
                <CameraChooser
                    cameras={cameraState.cameras}
                    disabled={busy || connecting || cameraState.recording}
                    onSelect={onSelectCamera}
                />
                {cameraState.osdOverlay !== null && (
                    <label className="flex items-center justify-between gap-4 leading-none">
                        <span className="text-muted-foreground">Show camera display</span>
                        <Switch checked={cameraState.osdOverlay} onCheckedChange={onOsdOverlayChange} />
                    </label>
                )}
                {cameraState.connected ? (
                    <Button variant="secondary" size="sm" disabled={busy} onClick={onDisconnect}>
                        <Unplug /> Disconnect
                    </Button>
                ) : (
                    <Button variant="secondary" size="sm" disabled={busy || connecting} onClick={onConnect}>
                        {connecting ? <Spinner /> : <PlugZap />} Connect
                    </Button>
                )}
            </PopoverContent>
        </Popover>
    )
}
