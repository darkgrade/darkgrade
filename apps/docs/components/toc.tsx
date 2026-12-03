'use client'

import type { TocItem } from '@/lib/content'
import { AlignLeft } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'

/** The heading the reader is in: the last one whose top has passed under the bar. */
function useActive(ids: string[]) {
    const [active, setActive] = useState(ids[0])
    useEffect(() => {
        setActive(ids[0])
        const els = ids.map(id => document.getElementById(id)).filter((e): e is HTMLElement => !!e)
        if (!els.length) return
        const scroller = document.getElementById('content-container')
        const onScroll = () => {
            const line = 180
            let current = els[0].id
            for (const el of els) if (el.getBoundingClientRect().top <= line) current = el.id
            const box =
                scroller && getComputedStyle(scroller).overflowY === 'auto' ? scroller : document.scrollingElement
            if (box && box.scrollTop + box.clientHeight >= box.scrollHeight - 4) current = els[els.length - 1].id
            setActive(current)
        }
        onScroll()
        scroller?.addEventListener('scroll', onScroll, { passive: true })
        window.addEventListener('scroll', onScroll, { passive: true })
        return () => {
            scroller?.removeEventListener('scroll', onScroll)
            window.removeEventListener('scroll', onScroll)
        }
    }, [ids])
    return active
}

export function TableOfContents({ items }: { items: TocItem[] }) {
    const ids = useMemo(() => items.map(i => i.id), [items])
    const active = useActive(ids)
    if (!items.length) return null
    return (
        <nav id="table-of-contents" aria-label="On this page" className="text-sm leading-6">
            <div className="flex items-center gap-2 font-medium text-gray-700 dark:text-gray-300">
                <AlignLeft className="size-3.5" />
                On this page
            </div>
            <ul className="toc">
                {items.map(item => {
                    const on = item.id === active
                    return (
                        <li key={item.id} className="toc-item" data-depth={item.depth}>
                            <a
                                href={`#${item.id}`}
                                data-active={on || undefined}
                                onClick={e => {
                                    e.preventDefault()
                                    document
                                        .getElementById(item.id)
                                        ?.scrollIntoView({ behavior: 'smooth', block: 'start' })
                                    history.replaceState(null, '', `#${item.id}`)
                                }}
                                className={`block border-l py-1 break-words transition-colors ${item.depth === 3 ? 'pl-7' : 'pl-4'} ${
                                    on
                                        ? 'border-primary text-primary [text-shadow:-0.15px_0_0_currentColor,0.15px_0_0_currentColor] dark:border-primary-light dark:text-primary-light'
                                        : `border-gray-950/5 ${item.depth === 3 ? 'text-gray-500' : 'text-gray-600'} hover:border-gray-950/20 hover:text-gray-900 dark:border-white/10 dark:text-gray-400 dark:hover:border-white/20 dark:hover:text-gray-300`
                                }`}
                            >
                                {item.text}
                            </a>
                        </li>
                    )
                })}
            </ul>
        </nav>
    )
}
