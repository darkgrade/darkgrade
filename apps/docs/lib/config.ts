import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export { BASE_PATH, ORIGIN, SITE } from './config-client'

export const ROOT = process.cwd()

type NavEntry = string | NavGroup
export interface NavGroup {
    group: string
    icon?: string
    pages: NavEntry[]
}
interface Product {
    product: string
    icon?: string
    description?: string
    groups?: NavGroup[]
    pages?: NavEntry[]
}
export interface NavLink {
    label: string
    icon?: string
    href: string
}
export interface DocsConfig {
    name: string
    logo: { light: string; dark: string; href?: string }
    favicon: string
    colors: { primary: string; light?: string; dark?: string }
    redirects?: { source: string; destination: string; permanent?: boolean }[]
    navbar?: { links?: NavLink[]; primary?: { label: string; type?: string; href: string } }
    navigation: { products?: Product[]; groups?: NavGroup[]; pages?: NavEntry[] }
    contextual?: { options: string[] }
    integrations?: { posthog?: { apiKey: string; apiHost?: string } }
    footer?: { socials?: Record<string, string> }
}

export const config: DocsConfig = JSON.parse(readFileSync(join(ROOT, 'docs.json'), 'utf8'))

/** A page in navigation order, with where it sits: its product, its group trail and its neighbours. */
export interface NavPage {
    path: string
    product: string
    groups: string[]
}

export interface ProductNav {
    name: string
    icon?: string
    description?: string
    groups: NavGroup[]
    /** Pages listed straight under a product, outside any group. */
    pages: string[]
    first: string
}

const products: Product[] = config.navigation.products ?? [
    { product: config.name, groups: config.navigation.groups, pages: config.navigation.pages },
]

function flatten(entries: NavEntry[], product: string, trail: string[], out: NavPage[]) {
    for (const entry of entries) {
        if (typeof entry === 'string') out.push({ path: entry, product, groups: trail })
        else flatten(entry.pages, product, [...trail, entry.group], out)
    }
}

const listed: NavPage[] = []
export const productNav: ProductNav[] = products.map(p => {
    const before = listed.length
    flatten(p.pages ?? [], p.product, [], listed)
    for (const g of p.groups ?? []) flatten(g.pages, p.product, [g.group], listed)
    const navPages = listed
    return {
        name: p.product,
        icon: p.icon,
        description: p.description,
        groups: p.groups ?? [],
        pages: (p.pages ?? []).filter((e): e is string => typeof e === 'string'),
        first: navPages[before]?.path ?? '',
    }
})

/**
 * Every page once, in navigation order. A page listed by two products (a product's quickstart, also under the
 * Docs' Quickstarts) belongs to the one whose folder it is in (`studio/index` to Studio), else to the first.
 */
const home = (path: string) => productNav.find(p => p.first.split('/')[0] === path.split('/')[0])?.name
export const navPages: NavPage[] = listed.filter((entry, i) => {
    const all = listed.filter(e => e.path === entry.path)
    const owner = all.find(e => e.product === home(entry.path)) ?? all[0] ?? entry
    return listed.indexOf(owner) === i
})

/** `slate/index` is served at `/slate`, as Mintlify does; every other page at its file path. */
export const hrefOf = (path: string) => '/' + path.replace(/(^|\/)index$/, '')

export const navFor = (path: string) => navPages.find(p => p.path === path)

/** Where a link lands after docs.json's redirects, so a page links straight to it (`/link` → `/slate`). */
export function redirected(href: string): string {
    const [path, hash] = href.split('#')
    for (const r of config.redirects ?? []) {
        const names: string[] = []
        const pattern = r.source
            .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
            .replace(/\/:(\w+)\*/g, (_, n) => (names.push(n), '(?:/(.*))?'))
            .replace(/:(\w+)/g, (_, n) => (names.push(n), '([^/]+)'))
        const m = path.match(new RegExp(`^${pattern}$`))
        if (!m) continue
        let to = r.destination
        names.forEach((n, i) => (to = to.replace(new RegExp(`/?:${n}\\*?`), m[i + 1] ? `/${m[i + 1]}` : '')))
        return to + (hash ? `#${hash}` : '')
    }
    return href
}
