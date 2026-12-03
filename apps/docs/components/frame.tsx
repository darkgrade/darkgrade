'use client'

import { useUI } from '@/components/state'
import { usePathname } from 'next/navigation'
import { useEffect, type CSSProperties, type ReactNode } from 'react'

export const PANEL_WIDTH = 360
export const PANEL_WIDTH_MAX = 'min(720px, 55vw)'

/** Makes room for the assistant on wide screens, and starts each page at its top. */
export function Frame({ children }: { children: ReactNode }) {
    const { assistantOpen, maximized } = useUI()
    const pathname = usePathname()
    useEffect(() => {
        if (location.hash) return
        document.getElementById('content-container')?.scrollTo({ top: 0 })
    }, [pathname])
    const width = assistantOpen ? (maximized ? PANEL_WIDTH_MAX : `${PANEL_WIDTH}px`) : '0px'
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
        <div className="pointer-events-none sticky bottom-0 z-10 hidden bg-[linear-gradient(to_top,var(--surface)_24px,transparent)] pt-6 pb-6 lg:block">
            <form
                className="pointer-events-auto relative rounded-2xl border border-gray-950/10 bg-background-light focus-within:border-primary dark:border-white/10 dark:bg-background-dark dark:focus-within:border-primary-light"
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
                    className="block h-[60px] w-full resize-none bg-transparent px-3.5 pt-2.5 pr-20 text-sm text-gray-900 outline-none placeholder:text-gray-600 dark:text-gray-100 dark:placeholder:text-gray-400"
                />
                <div className="absolute right-3 bottom-2.5 flex items-center gap-2">
                    <span className="text-xs text-gray-400 dark:text-gray-500">⌘I</span>
                    <button
                        type="submit"
                        aria-label="Send"
                        className="flex size-6 items-center justify-center rounded-full bg-primary/30 text-white hover:bg-primary dark:bg-primary-light/30 dark:text-gray-950 dark:hover:bg-primary-light"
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
