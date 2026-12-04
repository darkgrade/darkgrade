'use client'

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'

interface UI {
    assistantOpen: boolean
    setAssistantOpen: (open: boolean) => void
    maximized: boolean
    setMaximized: (max: boolean) => void
    panelWidth: number
    /** The widest the panel may be in this window. */
    panelMax: number
    setPanelWidth: (width: number) => void
    /** A question waiting for the assistant to send it (from search, a code block or the bar). */
    pending: string | null
    ask: (question: string) => void
    takePending: () => string | null
    searchOpen: boolean
    setSearchOpen: (open: boolean) => void
    navOpen: boolean
    setNavOpen: (open: boolean) => void
}

export const PANEL_WIDTH = 360
export const PANEL_MIN = 320
/** The widest the panel may be: the sidebar (272px) and a card of at least 520px always stay beside it. */
const maxPanel = (viewport: number) => Math.max(PANEL_MIN, Math.min(900, viewport - 272 - 520 - 16))

const Context = createContext<UI | null>(null)

export function UIProvider({ children }: { children: ReactNode }) {
    const [assistantOpen, setOpen] = useState(false)
    const [maximized, setMaximized] = useState(false)
    const [chosen, setChosen] = useState(PANEL_WIDTH)
    const [viewport, setViewport] = useState(1440)
    useEffect(() => {
        const saved = Number(localStorage.getItem('docs-assistant-width'))
        if (saved) setChosen(saved)
        const measure = () => setViewport(window.innerWidth)
        measure()
        window.addEventListener('resize', measure)
        return () => window.removeEventListener('resize', measure)
    }, [])
    // The width chosen is kept as chosen; what shows is that, within what this window leaves room for.
    const panelWidth = maximized ? maxPanel(viewport) : Math.min(Math.max(chosen, PANEL_MIN), maxPanel(viewport))
    const setPanelWidth = useCallback((width: number) => {
        const w = Math.round(Math.min(Math.max(width, PANEL_MIN), maxPanel(window.innerWidth)))
        localStorage.setItem('docs-assistant-width', String(w))
        setChosen(w)
        setMaximized(false)
    }, [])
    const [pending, setPending] = useState<string | null>(null)
    const [searchOpen, setSearchOpen] = useState(false)
    const [navOpen, setNavOpen] = useState(false)

    // Reopened after a reload only beside the page; on a phone it would cover it.
    useEffect(
        () =>
            setOpen(sessionStorage.getItem('docs-assistant-open') === '1' && matchMedia('(min-width: 1024px)').matches),
        []
    )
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
            if (
                e.key === 'Escape' &&
                assistantOpen &&
                !searchOpen &&
                !document.querySelector('[data-slot=dropdown-menu-content]')
            ) {
                setAssistantOpen(false)
                return
            }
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
    }, [assistantOpen, searchOpen, setAssistantOpen])

    const value = useMemo(
        () => ({
            assistantOpen,
            setAssistantOpen,
            maximized,
            setMaximized,
            panelWidth,
            panelMax: maxPanel(viewport),
            setPanelWidth,
            pending,
            ask,
            takePending,
            searchOpen,
            setSearchOpen,
            navOpen,
            setNavOpen,
        }),
        [
            assistantOpen,
            setAssistantOpen,
            maximized,
            panelWidth,
            setPanelWidth,
            pending,
            ask,
            takePending,
            searchOpen,
            navOpen,
        ]
    )
    return <Context.Provider value={value}>{children}</Context.Provider>
}

export function useUI() {
    const ui = useContext(Context)
    if (!ui) throw new Error('useUI outside UIProvider')
    return ui
}
