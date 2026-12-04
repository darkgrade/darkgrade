import { Kbd, KbdGroup } from '@kevinschaich/components'
import { acceleratorSymbols, type ShortcutStatus } from '@shared/shortcuts'
import { useEffect, useState } from 'react'

/** The keycap's fill on a card or a button, where the components' own muted fill would vanish. */
const KEYCAP_CLASS = 'bg-foreground/10 text-foreground/85'

/** Keys drawn as keycaps, one per key: ⌃ ⌥ ⌘ V. */
export function Keycaps({ symbols, className }: { symbols: string[]; className?: string }): React.JSX.Element {
    return (
        <KbdGroup className={className}>
            {symbols.map(symbol => (
                <Kbd key={symbol} className={KEYCAP_CLASS}>
                    {symbol}
                </Kbd>
            ))}
        </KbdGroup>
    )
}

/** A shortcut's combination as macOS draws it, modifiers first. */
export function ShortcutKeys({
    accelerator,
    className,
}: {
    accelerator: string
    className?: string
}): React.JSX.Element {
    return <Keycaps symbols={acceleratorSymbols(accelerator)} className={className} />
}

/** Which system-wide shortcuts are claimed, kept current; null until the main process answers. */
export function useShortcutStatus(): ShortcutStatus | null {
    const api = window.studio
    const [status, setStatus] = useState<ShortcutStatus | null>(null)
    useEffect(() => {
        void api.getShortcutStatus().then(result => result.ok && setStatus(result.data))
        return api.onShortcutStatus(setStatus)
    }, [api])
    return status
}
