'use client'

import { Children, isValidElement, useState, type ReactElement, type ReactNode } from 'react'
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
        <div
            role="tablist"
            className="flex gap-6 overflow-x-auto border-b border-gray-950/10 text-sm font-semibold dark:border-white/10"
        >
            {titles.map((title, i) => (
                <button
                    key={`${title}-${i}`}
                    role="tab"
                    aria-selected={i === active}
                    onClick={() => onSelect(i)}
                    className={`-mb-px shrink-0 border-b-2 pt-3 pb-2.5 transition-colors ${
                        i === active
                            ? 'border-primary text-primary dark:border-primary-light dark:text-primary-light'
                            : 'border-transparent text-gray-900 hover:border-gray-300 dark:text-gray-200 dark:hover:border-gray-700'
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

/** Several fences as one block with a tab per fence, each titled by its meta (or its language). */
export function CodeGroup({ children }: { children: ReactNode }) {
    const blocks = Children.toArray(children).filter(isValidElement) as Pre[]
    const [active, setActive] = useState(0)
    const titles = blocks.map(b => metaTitle(b.props['data-meta']) ?? b.props['data-language'] ?? 'Code')
    const current = blocks[active]
    return (
        <div
            data-slot="code-group"
            className="mt-5 mb-8 overflow-hidden rounded-2xl border border-gray-950/10 dark:border-white/10"
        >
            <div className="flex gap-1 border-b border-gray-950/5 px-2 pt-1 text-xs font-medium dark:border-white/5">
                {titles.map((title, i) => (
                    <button
                        key={`${title}-${i}`}
                        onClick={() => setActive(i)}
                        className={`relative px-2 pt-2 pb-2.5 ${i === active ? 'text-primary dark:text-primary-light' : 'text-gray-500 hover:text-gray-900 dark:text-gray-400 dark:hover:text-gray-200'}`}
                    >
                        {title}
                        {i === active && (
                            <span className="absolute inset-x-2 bottom-0 h-0.5 rounded-full bg-primary dark:bg-primary-light" />
                        )}
                    </button>
                ))}
            </div>
            {current && <CodeBlock {...(current.props as object)} inGroup />}
        </div>
    )
}
