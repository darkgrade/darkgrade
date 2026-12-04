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
                // The site's palette: bone on obsidian, or ink on paper, with hairline edges and a gold line.
                theme: 'base',
                // Flat hairline boxes, as every other frame on the page: no drawn shadows.
                look: 'classic',
                flowchart: { nodeSpacing: 24, rankSpacing: 40, padding: 10 },
                fontFamily: 'var(--font-sans)',
                themeVariables: dark
                    ? {
                          background: '#101012',
                          primaryColor: '#16161a',
                          primaryTextColor: '#eae6dc',
                          primaryBorderColor: 'rgba(234,230,220,0.28)',
                          lineColor: 'rgba(245,205,138,0.7)',
                          secondaryColor: '#16161a',
                          tertiaryColor: '#101012',
                          edgeLabelBackground: '#101012',
                          fontSize: '14px',
                      }
                    : {
                          background: '#fcfcfb',
                          primaryColor: '#ffffff',
                          primaryTextColor: '#0b0b0c',
                          primaryBorderColor: 'rgba(11,11,12,0.22)',
                          lineColor: 'rgba(11,11,12,0.45)',
                          secondaryColor: '#f6f6f5',
                          tertiaryColor: '#fcfcfb',
                          edgeLabelBackground: '#fcfcfb',
                          fontSize: '14px',
                      },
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
            className="not-typeset mt-5 mb-8 min-h-[240px] overflow-x-auto rounded-2xl border border-hair p-6 text-center [&_svg]:inline-block [&_svg]:max-w-full sm:[&_svg]:min-w-[520px]"
            dangerouslySetInnerHTML={{ __html: svg }}
        />
    )
}
