'use client'

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'

interface UI {
    assistantOpen: boolean
    setAssistantOpen: (open: boolean) => void
    maximized: boolean
    setMaximized: (max: boolean) => void
    /** A question waiting for the assistant to send it (from search, a code block or the bar). */
    pending: string | null
    ask: (question: string) => void
    takePending: () => string | null
    searchOpen: boolean
    setSearchOpen: (open: boolean) => void
    navOpen: boolean
    setNavOpen: (open: boolean) => void
}

const Context = createContext<UI | null>(null)

export function UIProvider({ children }: { children: ReactNode }) {
    const [assistantOpen, setOpen] = useState(false)
    const [maximized, setMaximized] = useState(false)
    const [pending, setPending] = useState<string | null>(null)
    const [searchOpen, setSearchOpen] = useState(false)
    const [navOpen, setNavOpen] = useState(false)

    useEffect(() => setOpen(sessionStorage.getItem('docs-assistant-open') === '1'), [])
    const setAssistantOpen = useCallback((open: boolean) => {
        sessionStorage.setItem('docs-assistant-open', open ? '1' : '0')
        setOpen(open)
        if (!open) setMaximized(false)
    }, [])
    const ask = useCallback(
        (question: string) => {
            setPending(question)
            setSearchOpen(false)
            setAssistantOpen(true)
        },
        [setAssistantOpen]
    )
    const takePending = useCallback(() => {
        const q = pending
        if (q) setPending(null)
        return q
    }, [pending])

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (!(e.metaKey || e.ctrlKey)) return
            if (e.key.toLowerCase() === 'k') {
                e.preventDefault()
                setSearchOpen(o => !o)
            } else if (e.key.toLowerCase() === 'i') {
                e.preventDefault()
                setAssistantOpen(!assistantOpen)
            }
        }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
    }, [assistantOpen, setAssistantOpen])

    const value = useMemo(
        () => ({
            assistantOpen,
            setAssistantOpen,
            maximized,
            setMaximized,
            pending,
            ask,
            takePending,
            searchOpen,
            setSearchOpen,
            navOpen,
            setNavOpen,
        }),
        [assistantOpen, setAssistantOpen, maximized, pending, ask, takePending, searchOpen, navOpen]
    )
    return <Context.Provider value={value}>{children}</Context.Provider>
}

export function useUI() {
    const ui = useContext(Context)
    if (!ui) throw new Error('useUI outside UIProvider')
    return ui
}
