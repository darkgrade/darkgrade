import { Alert, AlertAction, AlertDescription, AlertTitle, Button, Spinner } from '@kevinschaich/components'
import type { ConnectionNotice as Notice } from '@shared/ipc'
import { CircleCheck, Info, TriangleAlert, X } from 'lucide-react'
import { useEffect } from 'react'

/** Good news needs no answer: it puts itself away. */
const SUCCESS_LINGER_MS = 6000

interface ConnectionNoticeProps {
    notice: Notice | null
    /** Offer Try again: no camera is held and none is being opened. */
    canRetry: boolean
    onRetry: () => void
    onDismiss: (id: number) => void
}

function NoticeIcon({ tone }: { tone: Notice['tone'] }): React.JSX.Element {
    if (tone === 'progress') return <Spinner aria-hidden />
    if (tone === 'success') return <CircleCheck className="text-live!" aria-hidden />
    if (tone === 'info') return <Info aria-hidden />
    return <TriangleAlert className="text-destructive!" aria-hidden />
}

/**
 * What happened to the camera connection and what to do about it, under the camera pill: a failed
 * connection, an unplugged camera, a recovery and how it ended. Shown without Developer Mode; the
 * Activity log keeps the technical detail.
 */
export function ConnectionNotice({ notice, canRetry, onRetry, onDismiss }: ConnectionNoticeProps): React.JSX.Element | null {
    const id = notice?.id
    const lingers = notice?.tone === 'success'
    useEffect(() => {
        if (id === undefined || !lingers) return
        const timer = setTimeout(() => onDismiss(id), SUCCESS_LINGER_MS)
        return () => clearTimeout(timer)
    }, [id, lingers, onDismiss])

    if (!notice) return null
    return (
        <Alert
            role={notice.tone === 'error' ? 'alert' : 'status'}
            className="w-104 max-w-[calc(100cqw-3rem)] border-foreground/10 bg-black/75 text-[13px] shadow-lg backdrop-blur-md has-data-[slot=alert-action]:pr-10"
            // The notice floats over the picture, where a click focuses the camera there.
            onClick={event => event.stopPropagation()}
        >
            <NoticeIcon tone={notice.tone} />
            <AlertTitle>{notice.title}</AlertTitle>
            <AlertDescription className="flex flex-col gap-1 text-[13px] text-pretty">
                {notice.steps.map(step => (
                    <span key={step}>{step}</span>
                ))}
                {notice.detail && (
                    <span className="selectable text-xs break-words text-muted-foreground/70">{notice.detail}</span>
                )}
                {canRetry && notice.tone === 'error' && (
                    <Button variant="secondary" size="xs" className="mt-1 self-start" onClick={onRetry}>
                        Try again
                    </Button>
                )}
            </AlertDescription>
            <AlertAction className="top-1.5 right-1.5">
                <Button
                    variant="ghost"
                    size="icon-xs"
                    className="quiet-control"
                    aria-label="Dismiss"
                    onClick={() => onDismiss(notice.id)}
                >
                    <X />
                </Button>
            </AlertAction>
        </Alert>
    )
}
