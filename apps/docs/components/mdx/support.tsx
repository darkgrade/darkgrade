import { Check, CircleDashed, Minus } from 'lucide-react'
import type { ReactNode } from 'react'

/*
 * The marks of the compatibility page's feature tables: supported, supported in part (the note says how), and not
 * supported. A mark is an icon alone, with its meaning and any note as its tooltip and as text for screen readers.
 */

/** One mark. In a table cell its note is the icon's tooltip and a screen reader's words; only the key spells it out. */
function Mark({
    icon,
    label,
    tone,
    spelled,
    children,
}: {
    icon: ReactNode
    label: string
    tone: string
    spelled?: boolean
    children?: ReactNode
}) {
    const note = typeof children === 'string' ? children : undefined
    return (
        <span className="support-mark">
            <span className={`support-icon ${tone}`} title={!spelled && note ? `${label}: ${note}` : label}>
                {icon}
                <span className="sr-only">{!spelled && note ? `${label}: ${note}` : label}</span>
            </span>
            {spelled && children && <span className="support-note">{children}</span>}
        </span>
    )
}

type MarkProps = { spelled?: boolean; children?: ReactNode }

export const Yes = ({ spelled, children }: MarkProps) => (
    <Mark icon={<Check strokeWidth={2.5} />} label="Supported" tone="support-yes" spelled={spelled}>
        {children}
    </Mark>
)

export const Partly = ({ spelled, children }: MarkProps) => (
    <Mark icon={<CircleDashed strokeWidth={2.25} />} label="Supported in part" tone="support-partly" spelled={spelled}>
        {children}
    </Mark>
)

export const No = ({ spelled, children }: MarkProps) => (
    <Mark icon={<Minus strokeWidth={2.25} />} label="Not supported" tone="support-no" spelled={spelled}>
        {children}
    </Mark>
)

/** What the three marks mean, once, above the tables. */
export function SupportKey() {
    return (
        <p className="support-key not-typeset">
            <Yes spelled>Supported</Yes>
            <Partly spelled>Supported in part, or only when the camera offers it</Partly>
            <No spelled>Not supported</No>
        </p>
    )
}

/** The tables of one matrix: the same column widths in every section. */
export const SupportMatrix = ({ children }: { children?: ReactNode }) => (
    <div className="support-matrix">{children}</div>
)
