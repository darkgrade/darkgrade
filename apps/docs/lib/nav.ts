import { hrefOf, navFor, productNav, type NavGroup } from './config'
import { loadPage } from './content'

export interface NavItem {
    kind: 'page'
    href: string
    title: string
    /** The page's own title, where the sidebar shows a shorter one. */
    page?: string
    icon?: string
}
export interface NavSection {
    kind: 'group'
    title: string
    icon?: string
    items: (NavItem | NavSection)[]
}
export interface ProductTree {
    name: string
    icon?: string
    description?: string
    href: string
    /** The first segment every page of the product shares (`slate`), used to tell which product a path is in. */
    prefix: string
    pages: NavItem[]
    groups: NavSection[]
}

/** A page in a product's sidebar; one that belongs to another product (a quickstart under Docs) shows as that product. */
function item(path: string, product: string): NavItem {
    const page = loadPage(path)
    const icon = page?.frontmatter.icon
    const owner = navFor(path)?.product
    const elsewhere = owner && owner !== product ? productNav.find(p => p.name === owner) : undefined
    return {
        kind: 'page',
        href: hrefOf(path),
        title: elsewhere?.name ?? page?.sidebarTitle ?? page?.title ?? path,
        page: page?.title,
        icon: elsewhere?.icon ?? (typeof icon === 'string' ? icon : undefined),
    }
}

function section(g: NavGroup, product: string): NavSection {
    return {
        kind: 'group',
        title: g.group,
        icon: g.icon,
        items: g.pages.map(e => (typeof e === 'string' ? item(e, product) : section(e, product))),
    }
}

export function navTree(): ProductTree[] {
    return productNav.map(p => ({
        name: p.name,
        icon: p.icon,
        description: p.description,
        href: hrefOf(p.first),
        prefix: p.first.split('/')[0],
        pages: p.pages.map(path => item(path, p.name)),
        groups: p.groups.map(g => section(g, p.name)),
    }))
}
