'use client'

import { IntentLink } from '@/components/intent-link'
import { warmAssistant, warmSearch } from '@/components/panels'
import { useUI } from '@/components/state'
import { ThemeToggle } from '@/components/theme'
import type { NavItem, NavSection, ProductTree } from '@/lib/nav'
import { Kbd } from '@kevinschaich/components/ui/kbd'
import { ChevronRight, Search, Sparkles } from 'lucide-react'
import { usePathname } from 'next/navigation'
import { useEffect, useRef, useState, type ReactNode } from 'react'

const pagesOf = (items: (NavItem | NavSection)[]): NavItem[] =>
    items.flatMap(i => (i.kind === 'page' ? [i] : pagesOf(i.items)))

export function currentProduct(tree: ProductTree[], pathname: string) {
    const holds = (p: ProductTree) => [...p.pages, ...pagesOf(p.groups)].some(i => i.href === pathname)
    const holding = tree.filter(holds)
    const prefixed = (p: ProductTree) => pathname.split('/')[1] === p.prefix
    return holding.find(prefixed) ?? holding[0] ?? tree.find(prefixed) ?? tree[0]
}

function Item({ item, depth, onNavigate }: { item: NavItem; depth: number; onNavigate?: () => void }) {
    const pathname = usePathname()
    const active = pathname === item.href || pathname === `${item.href}/index`
    return (
        <li>
            <IntentLink
                href={item.href}
                onClick={onNavigate}
                aria-current={active ? 'page' : undefined}
                data-active={active || undefined}
                className={`flex items-center gap-x-3 rounded-xl py-1.5 pr-3 text-sm transition-colors ${
                    active
                        ? 'bg-gray-950/[0.05] text-gray-900 [text-shadow:-0.2px_0_0_currentColor,0.2px_0_0_currentColor] dark:bg-primary-light/10 dark:text-primary-light dark:[text-shadow:-0.2px_0_0_currentColor,0.2px_0_0_currentColor,0_0_14px_rgb(245_205_138/0.35)]'
                        : 'text-gray-700 hover:bg-gray-600/5 hover:text-gray-900 dark:text-gray-400 dark:hover:bg-gray-200/5 dark:hover:text-gray-300'
                }`}
                style={{ paddingLeft: 16 + depth * 12 }}
            >
                <div className="flex min-w-0 flex-1 items-center gap-x-2.5">{item.title}</div>
            </IntentLink>
        </li>
    )
}

function Nested({ section, depth, onNavigate }: { section: NavSection; depth: number; onNavigate?: () => void }) {
    const pathname = usePathname()
    const holds = pagesOf(section.items).some(i => i.href === pathname)
    const [open, setOpen] = useState(holds)
    useEffect(() => {
        if (holds) setOpen(true)
    }, [holds])
    return (
        <li>
            <button
                onClick={() => setOpen(o => !o)}
                aria-expanded={open}
                className="flex w-full items-center justify-between gap-x-3 rounded-xl py-1.5 pr-3 text-left text-sm text-gray-700 hover:bg-gray-600/5 hover:text-gray-900 dark:text-gray-400 dark:hover:bg-gray-200/5 dark:hover:text-gray-300"
                style={{ paddingLeft: 16 + depth * 12 }}
            >
                {section.title}
                <ChevronRight className={`size-3 shrink-0 transition-transform ${open ? 'rotate-90' : ''}`} />
            </button>
            {/* A closed section's links stay in the HTML, hidden: a crawler follows them without opening anything. */}
            <Items items={section.items} depth={depth + 1} onNavigate={onNavigate} hidden={!open} />
        </li>
    )
}

function Items({
    items,
    depth,
    onNavigate,
    hidden,
}: {
    items: (NavItem | NavSection)[]
    depth: number
    onNavigate?: () => void
    hidden?: boolean
}) {
    return (
        <ul className="space-y-px" hidden={hidden}>
            {items.map((i, n) =>
                i.kind === 'page' ? (
                    <Item key={i.href} item={i} depth={depth} onNavigate={onNavigate} />
                ) : (
                    <Nested key={`${i.title}-${n}`} section={i} depth={depth} onNavigate={onNavigate} />
                )
            )}
        </ul>
    )
}

export function NavList({ tree, onNavigate }: { tree: ProductTree[]; onNavigate?: () => void }) {
    const pathname = usePathname()
    const product = currentProduct(tree, pathname)
    return (
        <div id="navigation-items" className="text-sm">
            {product.pages.length > 0 && (
                <div className="mb-8">
                    <Items items={product.pages} depth={0} onNavigate={onNavigate} />
                </div>
            )}
            {product.groups.map(g => (
                <div key={g.title} className="mt-8 first:mt-0">
                    <div className="sidebar-group-header label mb-3 flex items-center gap-2.5 pl-4 text-gray-500 dark:text-gray-500">
                        {g.title}
                    </div>
                    <Items items={g.items} depth={0} onNavigate={onNavigate} />
                </div>
            ))}
        </div>
    )
}

export function SearchButton({ className = '' }: { className?: string }) {
    const { setSearchOpen } = useUI()
    return (
        <button
            id="search-bar-entry"
            type="button"
            onClick={() => setSearchOpen(true)}
            onPointerEnter={warmSearch}
            onFocus={warmSearch}
            className={`flex h-9 min-w-0 flex-1 items-center justify-between rounded-xl border border-hair bg-background-light pr-3 pl-3.5 text-sm text-gray-500 shadow-[0_1px_2px_0_rgba(0,0,0,0.03)] hover:border-hair-strong dark:bg-background-dark dark:text-white/50 ${className}`}
        >
            <span className="flex min-w-0 items-center gap-2">
                <Search className="size-4 shrink-0 text-gray-700 dark:text-gray-400" />
                <span className="truncate">Search...</span>
            </span>
            <Kbd className="bg-transparent text-xs font-semibold text-gray-500 dark:text-gray-400">⌘K</Kbd>
        </button>
    )
}

export function AssistantButton({ id = 'assistant-entry' }: { id?: string }) {
    const { assistantOpen, setAssistantOpen } = useUI()
    return (
        <button
            id={id}
            type="button"
            aria-label="Toggle assistant panel"
            aria-pressed={assistantOpen}
            onClick={() => setAssistantOpen(!assistantOpen)}
            onPointerEnter={warmAssistant}
            onFocus={warmAssistant}
            className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-hair bg-background-light text-gray-700 shadow-[0_1px_2px_0_rgba(0,0,0,0.03)] hover:border-hair-strong aria-pressed:text-gray-900 dark:bg-background-dark dark:text-gray-400 dark:aria-pressed:text-primary-light"
        >
            <Sparkles className="size-4" />
        </button>
    )
}

export function Sidebar({ tree, footer }: { tree: ProductTree[]; footer?: ReactNode }) {
    const scroller = useRef<HTMLDivElement>(null)
    const pathname = usePathname()
    useEffect(() => {
        const active = scroller.current?.querySelector('[data-active]') as HTMLElement | null
        const box = scroller.current
        if (!active || !box) return
        const a = active.getBoundingClientRect(),
            b = box.getBoundingClientRect()
        if (a.top < b.top || a.bottom > b.bottom) active.scrollIntoView({ block: 'center' })
    }, [pathname])
    return (
        <aside
            id="sidebar"
            aria-label="Docs navigation"
            className="fixed top-14 bottom-0 left-0 z-20 hidden w-[264px] flex-col lg:flex"
        >
            <div className="flex gap-2.5 pt-2 pr-4 pl-6">
                <SearchButton />
                <AssistantButton />
            </div>
            <div
                ref={scroller}
                id="sidebar-content"
                className="scroll-thin relative flex-1 overflow-y-auto pt-6 pr-2 pb-6 pl-4"
            >
                <NavList tree={tree} />
            </div>
            <div className="mx-6 flex items-center border-t border-hair py-3">
                <ThemeToggle />
                {footer}
            </div>
        </aside>
    )
}
