import { HoverTip } from '@renderer/components/HoverTip'

interface ReasonTipProps {
    /** Why the control inside is off; nothing is added around it without one. */
    reason: string | null | undefined
    className?: string
    children: React.ReactElement
}

/**
 * Says why a control is off. A disabled button takes no pointer events, so a tip of its own never
 * opens: this wraps it in an element that does, and shows the reason there.
 */
export function ReasonTip({ reason, className = 'inline-flex', children }: ReasonTipProps): React.JSX.Element {
    if (!reason) return children
    return (
        <HoverTip tip={reason} render={<span className={className} />}>
            {children}
        </HoverTip>
    )
}
