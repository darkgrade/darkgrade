'use client'

import { useUI } from '@/components/state'
import { BASE_PATH } from '@/lib/config-client'
import { indexOptions, queryOptions, terms, type SearchDoc } from '@/lib/search-options'
import { Command, CommandDialog, CommandItem, CommandList } from '@kevinschaich/components/ui/command'
import { ArrowDown, ArrowUp, ChevronRight, CornerDownLeft, FileText, Hash, Search as SearchIcon } from 'lucide-react'
import MiniSearch from 'minisearch'
import { useRouter } from 'next/navigation'
import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react'

let loading: Promise<MiniSearch<SearchDoc>> | undefined
/**
 * The index, fetched and built once. It starts when the reader points at the search button or first holds ⌘ or
 * Ctrl (components/panels.tsx), so it is usually ready by the time the box opens; the box never waits for it.
 * It is built a few hundred sections at a time, so typing stays smooth while it builds.
 */
export function loadIndex() {
    loading ??= fetch(`${BASE_PATH}/search.json`)
        .then(r => {
            if (!r.ok) throw new Error(`search.json: ${r.status}`)
            return r.json() as Promise<SearchDoc[]>
        })
        .then(async docs => {
            const idx = new MiniSearch<SearchDoc>(indexOptions)
            await idx.addAllAsync(docs, { chunkSize: 400 })
            return idx
        })
        .catch(error => {
            // A failed fetch is tried again the next time search is opened.
            loading = undefined
            throw error
        })
    return loading
}

function highlight(text: string, words: string[]): ReactNode {
    if (!words.length) return text
    const pattern = new RegExp(`(${words.map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi')
    return text.split(pattern).map((part, i) =>
        i % 2 ? (
            <mark key={i} className="search-hit">
                {part}
            </mark>
        ) : (
            <Fragment key={i}>{part}</Fragment>
        )
    )
}

function Hint({ keys, label }: { keys: ReactNode[]; label: string }) {
    return (
        <span className="flex items-center gap-1.5">
            <span className="flex gap-0.5">
                {keys.map((k, i) => (
                    <kbd
                        key={i}
                        className="flex size-4 items-center justify-center rounded bg-gray-950/5 text-[10px] text-gray-500 dark:bg-white/10 dark:text-gray-400"
                    >
                        {k}
                    </kbd>
                ))}
            </span>
            {label}
        </span>
    )
}

export function Search() {
    const { searchOpen, setSearchOpen, ask } = useUI()
    const router = useRouter()
    const [query, setQuery] = useState('')
    const [index, setIndex] = useState<MiniSearch<SearchDoc>>()
    const [selected, setSelected] = useState('')

    useEffect(() => {
        if (searchOpen)
            void loadIndex()
                .then(setIndex)
                .catch(() => {})
        else setQuery('')
    }, [searchOpen])

    const words = useMemo(() => terms(query), [query])
    const results = useMemo(() => {
        if (!index || !query.trim()) return []
        let found = index.search(query, queryOptions)
        if (found.length < 5) {
            const have = new Set(found.map(r => r.id))
            found = [
                ...found,
                ...index.search(query, { ...queryOptions, combineWith: 'OR' }).filter(r => !have.has(r.id)),
            ]
        }
        return found.slice(0, 10) as unknown as SearchDoc[]
    }, [index, query])

    useEffect(() => setSelected(results[0]?.id ?? ''), [results])

    const open = (doc: SearchDoc) => {
        setSearchOpen(false)
        // Native same-page navigation fires hashchange so a result inside a tab opens it.
        const [path, id] = doc.href.split('#')
        if (id && location.pathname === BASE_PATH + path) location.assign(`#${id}`)
        else router.push(doc.href)
    }
    const askAssistant = () => ask(query.trim())

    return (
        <CommandDialog
            open={searchOpen}
            onOpenChange={setSearchOpen}
            title="Search"
            description="Search or ask a question..."
            className="top-[54px] max-w-[640px] rounded-2xl! border-0 bg-background-light ring-1 ring-gray-950/[0.06] sm:max-w-[640px] dark:bg-background-dark dark:ring-white/[0.06]"
        >
            <Command shouldFilter={false} value={selected} onValueChange={setSelected} loop className="bg-transparent">
                <div className="relative h-14 px-1.5 pt-1.5">
                    <div className="relative flex h-full items-center rounded-xl border border-hair bg-background-light py-1.5 pr-2 pl-1.5 dark:bg-background-dark">
                        <SearchIcon className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-gray-500 dark:text-gray-400" />
                        <input
                            id="search-input"
                            autoFocus
                            autoComplete="off"
                            spellCheck={false}
                            value={query}
                            onChange={e => setQuery(e.target.value)}
                            onKeyDown={e => {
                                if (e.key === 'Enter' && e.altKey && query.trim()) {
                                    e.preventDefault()
                                    askAssistant()
                                }
                            }}
                            placeholder="Search or ask a question..."
                            aria-label="Search or ask a question..."
                            className="h-full min-w-0 flex-1 border-0 bg-transparent pl-[30px] text-base leading-6 font-medium tracking-[-0.2px] text-gray-950 outline-none placeholder:text-gray-400 dark:text-white dark:placeholder:text-gray-600"
                        />
                        <button
                            type="button"
                            onClick={askAssistant}
                            disabled={!query.trim()}
                            aria-keyshortcuts="Alt+Enter"
                            className="my-0.5 ml-2 flex shrink-0 items-center gap-1.5 self-stretch rounded-lg bg-gray-950/5 px-2.5 text-sm leading-5 font-medium tracking-[-0.1px] text-gray-500 hover:bg-gray-950/10 hover:text-gray-700 disabled:opacity-60 dark:bg-white/5 dark:text-gray-400 dark:hover:bg-white/10 dark:hover:text-gray-300"
                        >
                            Ask Assistant
                            <span className="hidden items-center gap-0.5 sm:flex" aria-hidden>
                                <kbd className="flex size-3.5 items-center justify-center rounded-[3px] bg-gray-950/10 text-[9px] dark:bg-white/10">
                                    ⌥
                                </kbd>
                                <kbd className="flex size-3.5 items-center justify-center rounded-[3px] bg-gray-950/10 dark:bg-white/10">
                                    <CornerDownLeft className="size-2.5" />
                                </kbd>
                            </span>
                        </button>
                    </div>
                </div>
                {query.trim() && (
                    <>
                        <CommandList className="max-h-[min(60vh,480px)] px-1.5 pt-2 pb-1.5">
                            {!index && <div className="px-3 py-6 text-center text-sm text-gray-500">Searching…</div>}
                            {results.length === 0 && index && (
                                <div className="px-3 py-6 text-center text-sm text-gray-500">
                                    No results for &ldquo;{query}&rdquo;
                                </div>
                            )}
                            {results.map(doc => (
                                <CommandItem
                                    key={doc.id}
                                    value={doc.id}
                                    onSelect={() => open(doc)}
                                    className="cursor-pointer items-start gap-2.5 rounded-xl! px-2.5 py-2 data-selected:bg-gray-950/[0.04] dark:data-selected:bg-white/5"
                                >
                                    {doc.heading ? (
                                        <Hash className="mt-1 size-4 text-gray-400" />
                                    ) : (
                                        <FileText className="mt-1 size-4 text-gray-400" />
                                    )}
                                    <div className="min-w-0 flex-1">
                                        <div className="truncate text-sm font-medium text-gray-900 dark:text-gray-200">
                                            {highlight(doc.heading ?? doc.page, words)}
                                        </div>
                                        <div className="flex min-w-0 items-center gap-1 truncate text-xs text-gray-500 dark:text-gray-400">
                                            {[
                                                ...(doc.heading ? [doc.page] : doc.trail),
                                                ...(doc.heading ? [doc.heading] : []),
                                            ].map((t, i, all) => (
                                                <Fragment key={i}>
                                                    <span className="truncate">{highlight(t, words)}</span>
                                                    {i < all.length - 1 && <ChevronRight className="size-3 shrink-0" />}
                                                </Fragment>
                                            ))}
                                        </div>
                                    </div>
                                </CommandItem>
                            ))}
                        </CommandList>
                        {/* Keys to press: of no use where there is no keyboard. */}
                        <div className="flex items-center justify-between border-t border-hair px-3 py-2.5 text-xs text-gray-500 dark:text-gray-400 [@media(hover:none)]:hidden">
                            <div className="flex items-center gap-4">
                                <Hint
                                    keys={[
                                        <ArrowUp key="u" className="size-2.5" />,
                                        <ArrowDown key="d" className="size-2.5" />,
                                    ]}
                                    label="Select"
                                />
                                <Hint keys={[<CornerDownLeft key="e" className="size-2.5" />]} label="Open" />
                            </div>
                            <Hint keys={['esc']} label="Close" />
                        </div>
                    </>
                )}
            </Command>
        </CommandDialog>
    )
}
