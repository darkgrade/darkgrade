'use client'

import {
    Children,
    createElement,
    isValidElement,
    useEffect,
    useId,
    useLayoutEffect,
    useRef,
    useState,
    type ReactElement,
    type ReactNode,
    type RefObject,
} from 'react'
import { CodeBlock, metaTitle } from './code-block'

interface TabProps {
    title: string
    icon?: ReactNode
    children?: ReactNode
}

export function Tab({ children }: TabProps) {
    return <>{children}</>
}

/*
 * Every panel of a tab set is in the page's HTML: a crawler or a coding agent reads the CLI command and the MCP tool
 * as well as the first tab, without running a script. The panels not showing are `hidden="until-found"`, so the
 * browser's find-in-page and a link to a piece of text (#:~:text=) reach into them: the browser shows the panel
 * and tells the page (`beforematch`), which makes that tab the chosen one. A browser that does not know
 * until-found treats the panel as plainly hidden.
 *
 * React knows `hidden` only as a yes or no and would write `hidden=""`. It writes a custom element's attributes as
 * given, in the HTML and in the browser, so a panel is a <tab-panel>: an element of no behaviour, set as a block
 * in globals.css.
 */
const PANEL = 'tab-panel'

function Panel({
    id,
    index,
    showing,
    className,
    children,
}: {
    id: string
    index: number
    showing: boolean
    className?: string
    children: ReactNode
}) {
    // No padding or border on the panel itself: a panel hidden until found keeps its own box, and must take no room.
    return createElement(
        PANEL,
        {
            role: 'tabpanel',
            id: `${id}-panel-${index}`,
            'aria-labelledby': `${id}-tab-${index}`,
            hidden: showing ? undefined : 'until-found',
        },
        <div className={className}>{children}</div>
    )
}

/** The browser found text in (or was sent to) a panel that is not showing: make its tab the one showing. */
function useFound(box: RefObject<HTMLElement | null>, show: (i: number) => void) {
    useEffect(() => {
        const el = box.current
        if (!el) return
        const found = (event: Event) => {
            const panels = [...el.querySelectorAll(':scope > [role=tabpanel]')]
            const i = panels.findIndex(panel => panel === event.target)
            if (i >= 0) show(i)
        }
        el.addEventListener('beforematch', found)
        return () => el.removeEventListener('beforematch', found)
    }, [])
}

function TabBar({
    id,
    titles,
    active,
    onSelect,
}: {
    id: string
    titles: string[]
    active: number
    onSelect: (i: number) => void
}) {
    return (
        <div role="tablist" className="flex gap-6 overflow-x-auto border-b border-hair text-sm font-semibold">
            {titles.map((title, i) => (
                <button
                    key={`${title}-${i}`}
                    type="button"
                    role="tab"
                    id={`${id}-tab-${i}`}
                    aria-controls={`${id}-panel-${i}`}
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
    const [{ active, target }, select] = useState<{ active: number; target?: HTMLElement }>({ active: 0 })
    const setActive = (active: number) => select({ active })
    const id = useId()
    const box = useRef<HTMLDivElement>(null)
    // A link to a heading inside a tab that is not showing opens that tab, so the heading can be scrolled to.
    useEffect(() => {
        const reveal = () => {
            const target =
                location.hash.length > 1 && document.getElementById(decodeURIComponent(location.hash.slice(1)))
            if (!target) return
            const panels = [...(box.current?.querySelectorAll(':scope > [role=tabpanel]') ?? [])]
            const i = panels.findIndex(panel => panel.contains(target))
            // The browser may have revealed the target before React attached the beforematch listener.
            if (i < 0) return
            select({ active: i, target })
        }
        reveal()
        window.addEventListener('hashchange', reveal)
        return () => window.removeEventListener('hashchange', reveal)
    }, [])
    // Scroll after the old panel has collapsed, even if the browser revealed both during navigation.
    useLayoutEffect(() => {
        target?.scrollIntoView()
    }, [target])
    useFound(box, setActive)
    return (
        <div ref={box} className="tabs mt-5 mb-8">
            <TabBar id={id} titles={tabs.map(t => t.props.title)} active={active} onSelect={setActive} />
            {tabs.map((tab, i) => (
                <Panel key={i} id={id} index={i} showing={i === active} className="mdx-body pt-4">
                    {tab.props.children}
                </Panel>
            ))}
        </div>
    )
}

type Pre = ReactElement<{ 'data-meta'?: string; 'data-language'?: string; children?: ReactNode }>

const CHOSEN = 'docs:code-tab'
const CHOSEN_EVENT = 'docs:code-tab'

/** The tab a reader last picked in any code group (TypeScript, CLI, MCP…), kept across pages. */
function useChosenTab(titles: string[]): [number, (i: number) => void, (i: number) => void] {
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
    // The third sets this group alone: text found in a tab shows it here without changing the reader's choice.
    return [active, choose, setActive]
}

/**
 * Several fences as one block with a tab per fence, each titled by its meta (or its language). Choosing a tab
 * chooses it in every group on the page that has one by that name, and on later pages too.
 */
export function CodeGroup({ children }: { children: ReactNode }) {
    const blocks = Children.toArray(children).filter(isValidElement) as Pre[]
    // An untitled TypeScript fence is the Slate tab: Slate's own check compiles the untitled TypeScript fences of
    // some pages, so those cannot carry a title.
    const titles = blocks.map(b => {
        const language = b.props['data-language']
        return metaTitle(b.props['data-meta']) ?? (language === 'typescript' || language === 'ts' ? 'Slate' : language) ?? 'Code'
    })
    const [active, setActive, show] = useChosenTab(titles)
    const id = useId()
    const box = useRef<HTMLDivElement>(null)
    useFound(box, show)
    return (
        <div ref={box} data-slot="code-group" className="mt-5 mb-8 overflow-hidden rounded-2xl border border-hair">
            <div
                role="tablist"
                className="flex gap-1 overflow-x-auto border-b border-hair px-2 pt-1 text-xs font-medium"
            >
                {titles.map((title, i) => (
                    <button
                        key={`${title}-${i}`}
                        type="button"
                        role="tab"
                        id={`${id}-tab-${i}`}
                        aria-controls={`${id}-panel-${i}`}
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
            {blocks.map((block, i) => (
                <Panel key={i} id={id} index={i} showing={i === active}>
                    <CodeBlock {...(block.props as object)} inGroup />
                </Panel>
            ))}
        </div>
    )
}
