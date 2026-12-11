'use client'

import { useUI } from '@/components/state'
import { usePathname } from 'next/navigation'
import { useEffect, useRef, type CSSProperties, type ReactNode } from 'react'

/** Makes room for the assistant on wide screens, and starts each page at its top. */
export function Frame({ children }: { children: ReactNode }) {
    const { assistantOpen, maximized, panelWidth, setAssistantOpen } = useUI()

    const pathname = usePathname()
    // On a phone the assistant covers the page: a link followed from an answer shows the page.
    useEffect(() => {
        if (!matchMedia('(min-width: 1024px)').matches) setAssistantOpen(false)
    }, [pathname, setAssistantOpen])
    // The page scrolls inside its card on wide screens, so the browser can't restore it: Back and Forward return to
    // where the reader was, a new page starts at its top (or its anchor).
    const popped = useRef(false)
    useEffect(() => {
        const onPop = () => (popped.current = true)
        window.addEventListener('popstate', onPop)
        return () => window.removeEventListener('popstate', onPop)
    }, [])
    useEffect(() => {
        const box = document.getElementById('content-container')
        if (!box) return
        const key = `docs-scroll:${pathname}`
        if (popped.current) {
            popped.current = false
            const y = Number(sessionStorage.getItem(key) ?? 0)
            requestAnimationFrame(() => box.scrollTo({ top: y }))
        } else if (!location.hash) box.scrollTo({ top: 0 })
        let pending = 0
        const save = () => {
            cancelAnimationFrame(pending)
            pending = requestAnimationFrame(() => sessionStorage.setItem(key, String(box.scrollTop)))
        }
        box.addEventListener('scroll', save, { passive: true })
        return () => box.removeEventListener('scroll', save)
    }, [pathname])
    const width = assistantOpen ? `${panelWidth}px` : '0px'
    return (
        <div
            data-assistant={assistantOpen ? (maximized ? 'max' : 'open') : undefined}
            style={{ '--assistant-gap': assistantOpen ? `calc(${width} + 8px)` : '0px' } as CSSProperties}
        >
            {children}
        </div>
    )
}

export function AskBar() {
    const { assistantOpen, ask } = useUI()
    if (assistantOpen) return null
    return (
        <div className="pointer-events-none sticky bottom-0 z-10 bg-[linear-gradient(to_top,var(--surface)_28px,transparent)] pt-6 pb-3 sm:bg-[linear-gradient(to_top,var(--surface)_40px,transparent)] sm:pt-10 sm:pb-4 lg:pb-6 [@media(max-height:500px)]:bg-[linear-gradient(to_top,var(--surface)_20px,transparent)] [@media(max-height:500px)]:pt-3 [@media(max-height:500px)]:pb-2">
            {/* Nothing is pressed through the bar's edge: the band over it and everything behind it takes the press, so a
                link the bar half covers is not a target until the reader scrolls it clear. */}
            <div aria-hidden className="pointer-events-auto absolute inset-x-0 top-0 bottom-0 sm:top-4" />
            <form
                className="pointer-events-auto relative rounded-2xl border border-hair bg-background-light focus-within:border-gray-400 dark:bg-background-dark dark:focus-within:border-primary-light"
                onSubmit={e => {
                    e.preventDefault()
                    const input = e.currentTarget.elements.namedItem('q') as HTMLTextAreaElement
                    if (input.value.trim()) ask(input.value.trim())
                    input.value = ''
                }}
            >
                <textarea
                    name="q"
                    rows={1}
                    aria-label="Ask a question"
                    placeholder="Ask a question"
                    onKeyDown={e => {
                        if (e.key === 'Enter' && !e.shiftKey) {
                            e.preventDefault()
                            e.currentTarget.form?.requestSubmit()
                        }
                    }}
                    // One line on a phone, where the bar would otherwise cover a fifth of the page, upright or on its side (under 500 pixels tall); 16px there, so iOS does not zoom.
                    className="block h-11 w-full resize-none bg-transparent px-3.5 pt-2.5 pr-12 text-base leading-6 text-gray-900 outline-none placeholder:text-gray-600 sm:h-[60px] sm:pr-20 sm:text-sm sm:leading-5 [@media(max-height:500px)]:h-11 [@media(max-height:500px)]:text-base [@media(max-height:500px)]:leading-6 dark:text-gray-100 dark:placeholder:text-gray-400"
                />
                <div className="absolute right-2.5 bottom-2.5 flex items-center gap-2 sm:right-3">
                    <span className="text-xs text-gray-500 [@media(hover:none)]:hidden dark:text-gray-400">⌘I</span>
                    <button
                        type="submit"
                        aria-label="Send"
                        className="flex size-6 items-center justify-center rounded-full bg-gray-900/25 text-white hover:bg-gray-900 dark:bg-primary-light/30 dark:text-gray-950 dark:hover:bg-primary-light"
                    >
                        <svg
                            viewBox="0 0 16 16"
                            className="size-3.5"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="1.75"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                        >
                            <path d="M8 13V3M3.5 7.5 8 3l4.5 4.5" />
                        </svg>
                    </button>
                </div>
            </form>
        </div>
    )
}
