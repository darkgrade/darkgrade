'use client'

import Link from 'next/link'
import { useState, type ComponentProps } from 'react'

/**
 * A link whose page is fetched ahead only once the reader points at it, touches it or tabs to it. A plain Link
 * fetches every page linked from the screen as it loads (the whole sidebar), which competes with the page itself.
 */
export function IntentLink({ onMouseEnter, onTouchStart, onFocus, ...props }: ComponentProps<typeof Link>) {
    const [wanted, setWanted] = useState(false)
    return (
        <Link
            {...props}
            prefetch={wanted ? null : false}
            onMouseEnter={event => {
                setWanted(true)
                onMouseEnter?.(event)
            }}
            onTouchStart={event => {
                setWanted(true)
                onTouchStart?.(event)
            }}
            onFocus={event => {
                setWanted(true)
                onFocus?.(event)
            }}
        />
    )
}
