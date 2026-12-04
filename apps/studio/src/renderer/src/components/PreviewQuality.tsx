import { Button } from '@kevinschaich/components'
import { HoverTip } from '@renderer/components/HoverTip'
import { liveFrameRate, liveFrameSize } from '@renderer/lib/live-frame-store'
import type { CameraControl } from '@shared/ipc'

/** The readouts subscribe on their own, so a new rate re-renders these words alone, not the toolbar. */
function FrameRate(): React.JSX.Element {
    const rate = liveFrameRate.use()
    return <>{rate !== null ? `${rate.toFixed(1)} fps` : '—'}</>
}

function FrameSize(): React.JSX.Element {
    const size = liveFrameSize.use()
    return <>{size ? `${size.width}×${size.height}` : '—'}</>
}

export interface PreviewQualityProps {
    /** Live view is running: the details show its frame rate and size. */
    live: boolean
    /** The camera's live-view quality with the qualities it offers (Low, Medium, High); null when the camera has none. */
    quality: CameraControl | null
    disabled: boolean
    onQualityChange: (value: string) => void
}

/** The toolbar's two letters for a quality: HQ, MQ, LQ; any other word the camera uses is shown as it is. */
export function previewQualityLabel(value: string): string {
    return { High: 'HQ', Medium: 'MQ', Low: 'LQ' }[value] ?? value
}

/**
 * The quality a click switches to: the next of the camera's own options after the current one, round again from the
 * last. Null when the camera offers no other (none, one, or a control it has switched off).
 */
export function nextPreviewQuality(quality: CameraControl): string | null {
    const others = quality.options.filter(option => option !== quality.value)
    if (!quality.enabled || others.length === 0) return null
    const current = quality.value === null ? -1 : quality.options.indexOf(quality.value)
    return quality.options.slice(current + 1).find(option => option !== quality.value) ?? others[0]
}

/**
 * The live preview's quality in the toolbar, as the camera currently sends it (HQ, LQ): a click switches to the next
 * quality the camera offers, and it is off where the camera offers no other. Hovering shows what the preview is,
 * with its frame rate and resolution.
 */
export function PreviewQuality(props: PreviewQualityProps & { className: string }): React.JSX.Element | null {
    const { quality } = props
    if (!quality?.value) return null
    const label = previewQualityLabel(quality.value)
    const next = nextPreviewQuality(quality)
    const choices = quality.options.map(previewQualityLabel)
    const tip = (
        <div className="flex w-72 flex-col gap-2.5 py-1">
            <p className="font-medium">About the preview</p>
            <p className="text-muted-foreground">
                This is a live preview, not what your camera records. Photos and video are saved at the camera's full
                resolution. To stream a preview while you control the camera, the camera sends a smaller picture.{' '}
                {next
                    ? `This camera offers ${choices.join(', ')}: a higher quality is sharper, a lower one lighter on the connection. Click to switch to ${previewQualityLabel(next)}.`
                    : 'This camera sends it at one quality.'}
            </p>
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-6 gap-y-1.75 tabular-nums">
                <dt className="text-muted-foreground">Quality</dt>
                <dd className="text-right">{label}</dd>
                <dt className="text-muted-foreground">Frame rate</dt>
                <dd className="text-right">{props.live ? <FrameRate /> : '—'}</dd>
                <dt className="text-muted-foreground">Resolution</dt>
                <dd className="text-right">{props.live ? <FrameSize /> : '—'}</dd>
            </dl>
            <p className="text-[11px] text-muted-foreground">Frame rate is averaged over the last 10 seconds.</p>
        </div>
    )
    const button = {
        variant: 'ghost',
        className: `${props.className} w-auto! px-2! text-[13px] font-semibold tracking-wide`,
        disabled: props.disabled || next === null,
        onClick: () => next !== null && props.onQualityChange(next),
        'aria-label': next
            ? `Preview quality: ${label}. Switch to ${previewQualityLabel(next)}`
            : `Preview quality: ${label}`,
    } as const
    if (next !== null)
        return (
            <HoverTip tip={tip} render={<Button {...button} />}>
                {label}
            </HoverTip>
        )
    // A disabled button takes no pointer events, so a tip of its own never opens: the element around it shows it.
    return (
        <HoverTip tip={tip} render={<span className="inline-flex" />}>
            <Button {...button}>{label}</Button>
        </HoverTip>
    )
}
