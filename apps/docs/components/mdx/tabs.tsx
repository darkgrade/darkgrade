'use client'

import { Children, isValidElement, useEffect, useState, type ReactElement, type ReactNode } from 'react'
import { CodeBlock, metaTitle } from './code-block'

interface TabProps {
    title: string
    icon?: ReactNode
    children?: ReactNode
}

export function Tab({ children }: TabProps) {
    return <>{children}</>
}

function TabBar({ titles, active, onSelect }: { titles: string[]; active: number; onSelect: (i: number) => void }) {
    return (
        <div role="tablist" className="flex gap-6 overflow-x-auto border-b border-hair text-sm font-semibold">
            {titles.map((title, i) => (
                <button
                    key={`${title}-${i}`}
                    role="tab"
                    aria-selected={i === active}
                    onClick={() => onSelect(i)}
                    className={`-mb-px shrink-0 border-b-2 pt-3 pb-2.5 transition-colors ${
                        i === active
                            ? 'border-gray-900 text-gray-900 dark:border-primary-light dark:text-primary-light'
                            : 'border-transparent text-gray-500 hover:border-hair-strong hover:text-gray-900 dark:text-gray-400 dark:hover:text-gray-200'
                    }`}
                >
                    {title}
                </button>
            ))}
        </div>
    )
}

export function Tabs({ children }: { children: ReactNode }) {
    const tabs = Children.toArray(children).filter(isValidElement) as ReactElement<TabProps>[]
    const [active, setActive] = useState(0)
    return (
        <div className="tabs mt-5 mb-8">
            <TabBar titles={tabs.map(t => t.props.title)} active={active} onSelect={setActive} />
            <div className="mdx-body pt-4">{tabs[active]?.props.children}</div>
        </div>
    )
}

type Pre = ReactElement<{ 'data-meta'?: string; 'data-language'?: string; children?: ReactNode }>

const CHOSEN = 'docs:code-tab'
const CHOSEN_EVENT = 'docs:code-tab'

/** The tab a reader last picked in any code group (TypeScript, CLI, MCP…), kept across pages. */
function useChosenTab(titles: string[]): [number, (i: number) => void] {
    const [active, setActive] = useState(0)
    useEffect(() => {
        const follow = (title: string | null) => {
            const i = title ? titles.indexOf(title) : -1
            if (i >= 0) setActive(i)
        }
        try {
            follow(localStorage.getItem(CHOSEN))
        } catch {}
        const listener = (event: Event) => follow((event as CustomEvent<string>).detail)
        window.addEventListener(CHOSEN_EVENT, listener)
        return () => window.removeEventListener(CHOSEN_EVENT, listener)
    }, [titles.join('|')])
    const choose = (i: number) => {
        setActive(i)
        const title = titles[i]
        if (!title) return
        try {
            localStorage.setItem(CHOSEN, title)
        } catch {}
        window.dispatchEvent(new CustomEvent(CHOSEN_EVENT, { detail: title }))
    }
    return [active, choose]
}

/**
 * Several fences as one block with a tab per fence, each titled by its meta (or its language). Choosing a tab
 * chooses it in every group on the page that has one by that name, and on later pages too.
 */
export function CodeGroup({ children }: { children: ReactNode }) {
    const blocks = Children.toArray(children).filter(isValidElement) as Pre[]
    const titles = blocks.map(b => metaTitle(b.props['data-meta']) ?? b.props['data-language'] ?? 'Code')
    const [active, setActive] = useChosenTab(titles)
    const current = blocks[active]
    return (
        <div data-slot="code-group" className="mt-5 mb-8 overflow-hidden rounded-2xl border border-hair">
            <div
                role="tablist"
                className="flex gap-1 overflow-x-auto border-b border-hair px-2 pt-1 text-xs font-medium"
            >
                {titles.map((title, i) => (
                    <button
                        key={`${title}-${i}`}
                        role="tab"
                        aria-selected={i === active}
                        onClick={() => setActive(i)}
                        className={`relative shrink-0 px-2 pt-2 pb-2.5 ${i === active ? 'text-gray-900 dark:text-primary-light' : 'text-gray-500 hover:text-gray-900 dark:text-gray-400 dark:hover:text-gray-200'}`}
                    >
                        {title}
                        {i === active && (
                            <span className="absolute inset-x-2 bottom-0 h-0.5 rounded-full bg-gray-900 dark:bg-primary-light" />
                        )}
                    </button>
                ))}
            </div>
            {current && <CodeBlock {...(current.props as object)} inGroup />}
        </div>
    )
}
