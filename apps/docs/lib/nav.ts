import { hrefOf, productNav, type NavGroup } from './config'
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
    href: string
    /** The first segment every page of the product shares (`slate`), used to tell which product a path is in. */
    prefix: string
    pages: NavItem[]
    groups: NavSection[]
}

function item(path: string): NavItem {
    const page = loadPage(path)
    const icon = page?.frontmatter.icon
    return {
        kind: 'page',
        href: hrefOf(path),
        title: page?.sidebarTitle ?? page?.title ?? path,
        page: page?.title,
        icon: typeof icon === 'string' ? icon : undefined,
    }
}

function section(g: NavGroup): NavSection {
    return {
        kind: 'group',
        title: g.group,
        icon: g.icon,
        items: g.pages.map(e => (typeof e === 'string' ? item(e) : section(e))),
    }
}

export function navTree(): ProductTree[] {
    return productNav.map(p => ({
        name: p.name,
        icon: p.icon,
        href: hrefOf(p.first),
        prefix: p.first.split('/')[0],
        pages: p.pages.map(item),
        groups: p.groups.map(section),
    }))
}
