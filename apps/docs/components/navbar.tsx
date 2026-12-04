'use client'

import { AssistantButton, currentProduct, NavList, SearchButton } from '@/components/sidebar'
import { useUI } from '@/components/state'
import { ThemeToggle } from '@/components/theme'
import type { NavItem, NavSection, ProductTree } from '@/lib/nav'
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from '@kevinschaich/components/ui/dropdown-menu'
import { Sheet, SheetContent, SheetTitle } from '@kevinschaich/components/ui/sheet'
import { ChevronRight, EllipsisVertical, Menu, Search, Sparkles, Star } from 'lucide-react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import type { ReactNode } from 'react'

export interface NavbarLink {
    label: string
    href: string
    icon: ReactNode
}

interface Props {
    tree: ProductTree[]
    logo: { light: string; dark: string; alt: string }
    links: NavbarLink[]
    primary?: { label: string; href: string; icon: ReactNode; stars?: number }
}

function Logo({ logo }: { logo: Props['logo'] }) {
    return (
        <Link href="/" aria-label={`${logo.alt} home page`} className="flex shrink-0 items-center lg:w-[244px] dark:mark-glow">
            <img
                src={logo.light}
                alt={logo.alt}
                className="nav-logo block h-6 w-auto max-w-[100px] object-contain object-left dark:hidden"
            />
            <img
                src={logo.dark}
                alt={logo.alt}
                className="nav-logo hidden h-6 w-auto max-w-[100px] object-contain object-left dark:block"
            />
        </Link>
    )
}

/** The products as a segmented control: one press to go to the other. */
function ProductSwitcher({ tree }: { tree: ProductTree[] }) {
    const pathname = usePathname()
    const current = currentProduct(tree, pathname)
    if (tree.length < 2) return null
    return (
        <nav
            aria-label="Products"
            className="flex h-8 items-center gap-0.5 rounded-xl bg-gray-950/[0.04] p-0.5 dark:bg-white/[0.06]"
        >
            {tree.map(p => {
                const on = p === current
                return (
                    <Link
                        key={p.name}
                        href={p.href}
                        aria-current={on ? 'page' : undefined}
                        className={`flex h-7 items-center rounded-lg px-3 text-sm font-medium transition-colors ${
                            on
                                ? 'bg-background-light text-gray-900 shadow-[0_1px_2px_rgba(0,0,0,0.06)] ring-1 ring-hair dark:bg-white/[0.08] dark:text-gray-100 dark:shadow-none'
                                : 'text-gray-500 hover:text-gray-900 dark:text-gray-400 dark:hover:text-gray-200'
                        }`}
                    >
                        {p.name}
                    </Link>
                )
            })}
        </nav>
    )
}

function Pill({ link }: { link: NavbarLink }) {
    return (
        <a
            href={link.href}
            aria-label={link.label}
            target="_blank"
            rel="noreferrer"
            className="flex h-8 items-center gap-1.5 rounded-xl border border-hair bg-background-light/70 px-2.5 text-sm font-medium whitespace-nowrap text-gray-600 hover:text-gray-900 dark:bg-white/5 dark:text-white/90 dark:hover:text-white"
        >
            <span className="shrink-0 text-gray-700 dark:text-white/90">{link.icon}</span>
            <span className="@max-[880px]:hidden">{link.label}</span>
        </a>
    )
}

function Primary({ primary }: { primary: NonNullable<Props['primary']> }) {
    return (
        <a
            id="topbar-cta-button"
            href={primary.href}
            aria-label={primary.label}
            target="_blank"
            rel="noreferrer"
            className="flex h-8 items-center gap-2 pl-1 text-sm font-medium whitespace-nowrap text-gray-600 hover:text-gray-900 dark:text-white/90 dark:hover:text-white"
        >
            <span className="text-gray-700 dark:text-white/90">{primary.icon}</span>
            <span className="@max-[880px]:hidden">{primary.label}</span>
            {primary.stars !== undefined && (
                <span className="flex items-center gap-1 text-gray-500 dark:text-white/60">
                    <Star className="size-4" strokeWidth={1.5} />
                    {primary.stars.toLocaleString('en-US')}
                </span>
            )}
        </a>
    )
}

const pagesOf = (items: (NavItem | NavSection)[], trail: string[] = []): { item: NavItem; trail: string[] }[] =>
    items.flatMap(i => (i.kind === 'page' ? [{ item: i, trail }] : pagesOf(i.items, [...trail, i.title])))

function Breadcrumbs({ tree }: { tree: ProductTree[] }) {
    const pathname = usePathname()
    const product = currentProduct(tree, pathname)
    const all = [...pagesOf(product.pages), ...product.groups.flatMap(g => pagesOf(g.items, [g.title]))]
    const hit = all.find(p => p.item.href === pathname)
    if (!hit) return null
    return (
        <div className="flex min-w-0 items-center gap-2 text-sm">
            {hit.trail.map(t => (
                <span key={t} className="flex shrink-0 items-center gap-2 text-gray-500 dark:text-gray-400">
                    {t}
                    <ChevronRight className="size-3.5" />
                </span>
            ))}
            <span className="truncate font-semibold text-gray-900 dark:text-gray-200">
                {hit.item.page ?? hit.item.title}
            </span>
        </div>
    )
}

export function Navbar({ tree, logo, links, primary }: Props) {
    const { setSearchOpen, assistantOpen, setAssistantOpen, navOpen, setNavOpen } = useUI()
    return (
        <>
            <header
                id="navbar"
                className="navbar fixed top-0 right-0 left-0 z-30 h-14 bg-[var(--ground)] lg:right-[var(--assistant-gap)] lg:bg-transparent"
            >
                <div className="@container flex h-full items-center gap-x-4 px-4 lg:px-7">
                    <div className="flex min-w-0 flex-1 items-center gap-x-9 lg:gap-x-0">
                        <Logo logo={logo} />
                        <div className="hidden lg:block">
                            <ProductSwitcher tree={tree} />
                        </div>
                    </div>
                    <nav className="hidden shrink-0 items-center gap-x-2 lg:flex @max-[600px]:!hidden">
                        {links.map(l => (
                            <Pill key={l.href} link={l} />
                        ))}
                        {primary && <Primary primary={primary} />}
                    </nav>
                    <div className="flex items-center gap-1 lg:hidden">
                        <button
                            id="search-bar-entry-mobile"
                            aria-label="Search"
                            onClick={() => setSearchOpen(true)}
                            className="flex size-8 items-center justify-center rounded-lg text-gray-500 hover:text-gray-700 dark:text-gray-400"
                        >
                            <Search className="size-[18px]" />
                        </button>
                        <button
                            id="assistant-entry-mobile"
                            aria-label="Toggle assistant panel"
                            onClick={() => setAssistantOpen(!assistantOpen)}
                            className="flex size-8 items-center justify-center rounded-lg text-gray-500 hover:text-gray-700 dark:text-gray-400"
                        >
                            <Sparkles className="size-[18px]" />
                        </button>
                        <DropdownMenu>
                            <DropdownMenuTrigger
                                render={
                                    <button
                                        aria-label="More actions"
                                        className="flex size-8 items-center justify-center rounded-lg text-gray-500 hover:text-gray-700 dark:text-gray-400"
                                    />
                                }
                            >
                                <EllipsisVertical className="size-[18px]" />
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end" className="min-w-[200px] rounded-2xl p-1">
                                {[...links, ...(primary ? [primary] : [])].map(l => (
                                    <DropdownMenuItem
                                        key={l.href}
                                        onClick={() => window.open(l.href, '_blank', 'noreferrer')}
                                        className="gap-2 rounded-xl px-2.5 py-2 text-sm"
                                    >
                                        {l.icon}
                                        {l.label}
                                    </DropdownMenuItem>
                                ))}
                            </DropdownMenuContent>
                        </DropdownMenu>
                    </div>
                </div>
            </header>
            <div className="h-14 lg:hidden" />
            <div className="sticky top-14 z-20 flex h-14 items-center gap-3 bg-[var(--ground)] px-4 lg:hidden">
                <button
                    aria-label="Open navigation"
                    onClick={() => setNavOpen(true)}
                    className="flex size-8 shrink-0 items-center justify-center text-gray-500 hover:text-gray-700 dark:text-gray-400"
                >
                    <Menu className="size-[18px]" />
                </button>
                <Breadcrumbs tree={tree} />
            </div>
            <Sheet open={navOpen} onOpenChange={setNavOpen}>
                <SheetContent side="left" className="w-[300px] max-w-[85vw] overflow-y-auto bg-[var(--ground)] p-0">
                    <SheetTitle className="sr-only">Navigation</SheetTitle>
                    <div className="flex flex-col gap-4 px-4 pt-14 pb-6">
                        <div className="flex gap-2.5 px-2">
                            <SearchButton />
                            <AssistantButton id="assistant-entry-drawer" />
                        </div>
                        <div className="px-2 lg:hidden">
                            <ProductSwitcher tree={tree} />
                        </div>
                        <NavList tree={tree} onNavigate={() => setNavOpen(false)} />
                        <div className="px-2 pt-2">
                            <ThemeToggle />
                        </div>
                    </div>
                </SheetContent>
            </Sheet>
        </>
    )
}
