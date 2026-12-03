'use client'

import { useEffect, useId, useState } from 'react'

/** Draws a diagram in the page's theme, and again when the theme changes. */
export function Mermaid({ chart }: { chart: string }) {
    const id = `mermaid-${useId().replace(/[^a-zA-Z0-9]/g, '')}`
    const [svg, setSvg] = useState('')
    const [dark, setDark] = useState(false)

    useEffect(() => {
        const read = () => setDark(document.documentElement.classList.contains('dark'))
        read()
        const watch = new MutationObserver(read)
        watch.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
        return () => watch.disconnect()
    }, [])

    useEffect(() => {
        let gone = false
        void import('mermaid').then(async ({ default: mermaid }) => {
            mermaid.initialize({
                startOnLoad: false,
                theme: dark ? 'dark' : 'default',
                fontFamily: 'var(--font-sans)',
                securityLevel: 'strict',
            })
            const { svg } = await mermaid.render(`${id}-${dark ? 'd' : 'l'}`, chart)
            if (!gone) setSvg(svg)
        })
        return () => {
            gone = true
        }
    }, [chart, dark, id])

    return (
        <div
            data-slot="mermaid"
            className="not-typeset mt-5 mb-8 flex justify-center overflow-x-auto [&_svg]:max-w-full"
            dangerouslySetInnerHTML={{ __html: svg }}
        />
    )
}
