'use client'

import { useUI } from '@/components/state'
import { useEffect, useReducer, useState, type ComponentType } from 'react'

/*
 * The assistant and search are fetched the first time each is opened, or a moment sooner: when its button is pointed
 * at or focused, and for search when ⌘ or Ctrl is first held. A page's first load carries neither them nor what
 * they bring: the chat client, the markdown renderer, the search index.
 *
 * Each is kept here once fetched and drawn as an ordinary component. Drawn through React.lazy (next/dynamic), a
 * panel whose code was already here still waited about 300 ms to show: React holds back a boundary that has just
 * shown its fallback.
 */

const fetched: { assistant?: ComponentType; search?: ComponentType } = {}
const loadAssistant = () =>
    import('@/components/assistant').then(m => {
        fetched.assistant = m.Assistant
        return m
    })
const loadSearch = () =>
    import('@/components/search').then(m => {
        fetched.search = m.Search
        return m
    })
export const warmAssistant = () => void loadAssistant().catch(() => {})
/** Search's code and its index (search.json), so both are there when the box opens. */
export const warmSearch = () =>
    void loadSearch()
        .then(m => m.loadIndex())
        .catch(() => {})

export function Panels() {
    const { assistantOpen, setAssistantOpen, searchOpen, setSearchOpen } = useUI()
    // Once opened, a panel stays mounted: the assistant keeps its conversation and slides shut.
    const [assistant, setAssistant] = useState(false)
    const [search, setSearch] = useState(false)
    const [, redraw] = useReducer((n: number) => n + 1, 0)
    // A panel whose code could not be fetched is closed again, so the next press tries once more.
    useEffect(() => {
        if (!assistantOpen) return
        setAssistant(true)
        if (!fetched.assistant) loadAssistant().then(redraw, () => setAssistantOpen(false))
    }, [assistantOpen, setAssistantOpen])
    useEffect(() => {
        if (!searchOpen) return
        setSearch(true)
        if (!fetched.search) loadSearch().then(redraw, () => setSearchOpen(false))
    }, [searchOpen, setSearchOpen])
    // ⌘K and Ctrl+K open search: the first press of ⌘ or Ctrl starts fetching it, before the K.
    useEffect(() => {
        const warm = (event: KeyboardEvent) => {
            if (event.key !== 'Meta' && event.key !== 'Control') return
            window.removeEventListener('keydown', warm)
            warmSearch()
        }
        window.addEventListener('keydown', warm)
        return () => window.removeEventListener('keydown', warm)
    }, [])
    const Assistant = fetched.assistant
    const Search = fetched.search
    return (
        <>
            {assistant && Assistant && <Assistant />}
            {search && Search && <Search />}
        </>
    )
}
