'use client'

import { useUI } from '@/components/state'
import dynamic from 'next/dynamic'
import { useEffect, useState } from 'react'

/*
 * The assistant and search are fetched the first time each is opened (or its button is pointed at), so a page's
 * first load carries neither them nor what they bring: the chat client, the markdown renderer, the search index.
 */

const loadAssistant = () => import('@/components/assistant')
const loadSearch = () => import('@/components/search')
export const warmAssistant = () => void loadAssistant().catch(() => {})
export const warmSearch = () => void loadSearch().catch(() => {})

const Assistant = dynamic(() => loadAssistant().then(m => m.Assistant), { ssr: false })
const Search = dynamic(() => loadSearch().then(m => m.Search), { ssr: false })

export function Panels() {
    const { assistantOpen, searchOpen } = useUI()
    // Once opened, a panel stays mounted: the assistant keeps its conversation and slides shut.
    const [assistant, setAssistant] = useState(false)
    const [search, setSearch] = useState(false)
    useEffect(() => {
        if (assistantOpen) setAssistant(true)
    }, [assistantOpen])
    useEffect(() => {
        if (searchOpen) setSearch(true)
    }, [searchOpen])
    return (
        <>
            {assistant && <Assistant />}
            {search && <Search />}
        </>
    )
}
