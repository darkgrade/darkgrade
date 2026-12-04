import { config, hrefOf, navFor, navPages, ORIGIN, SITE } from './config'
import type { Page } from './content'
import { lastModified } from './dates'

// What a page is, for search engines: the same graph Mintlify published (Organization, WebSite, WebPage,
// BreadcrumbList, TechArticle), with the same @ids, so nothing a crawler had learned about these pages changes.

const ORG = `${SITE}/#organization`
const WEBSITE = `${ORIGIN}#website`

/** The repository's owner on GitHub (github.com/darkgrade), the organization's one official profile we can name. */
function sameAs(): string[] {
    const href = config.navbar?.primary?.type === 'github' ? config.navbar.primary.href : undefined
    const owner = href?.match(/^(https:\/\/github\.com\/[^/]+)/)?.[1]
    return owner ? [owner] : []
}

/** The trail Mintlify gave a page: its group, linked to the group's first page, then the page; a group's first page
 *  hangs off the docs' home instead. */
function breadcrumb(page: Page) {
    const nav = navFor(page.path)
    const url = `${ORIGIN}${page.href}`
    const trail: { name: string; item: string }[] = []
    const group = nav?.groups[0]
    const first = group && navPages.find(p => p.product === nav.product && p.groups[0] === group)?.path
    if (group && first && first !== page.path) trail.push({ name: group, item: `${ORIGIN}${hrefOf(first)}` })
    else if (group) trail.push({ name: config.name, item: ORIGIN })
    trail.push({ name: page.title, item: url })
    return trail.map((t, i) => ({ '@type': 'ListItem', position: i + 1, name: t.name, item: t.item }))
}

export function pageGraph(page: Page) {
    const url = `${ORIGIN}${page.href}`
    const modified = lastModified(page.path)
    const crumbs = breadcrumb(page)
    return {
        '@context': 'https://schema.org',
        '@graph': [
            {
                '@type': 'Organization',
                '@id': ORG,
                name: config.name,
                url: SITE,
                logo: { '@type': 'ImageObject', url: `${ORIGIN}/assets/darkgrade_combo_light.png` },
                ...(sameAs().length && { sameAs: sameAs() }),
            },
            {
                '@type': 'WebSite',
                '@id': WEBSITE,
                name: config.name,
                url: ORIGIN,
                publisher: { '@id': ORG },
                isPartOf: { '@id': `${SITE}/#website` },
            },
            {
                '@type': 'WebPage',
                '@id': `${url}#webpage`,
                url,
                name: page.title,
                ...(page.description && { description: page.description }),
                ...(modified && { dateModified: modified }),
                isPartOf: { '@id': WEBSITE },
                ...(crumbs.length > 1 && { breadcrumb: { '@id': `${url}#breadcrumb` } }),
            },
            ...(crumbs.length > 1
                ? [{ '@type': 'BreadcrumbList', '@id': `${url}#breadcrumb`, itemListElement: crumbs }]
                : []),
            {
                '@type': ['Article', 'TechArticle'],
                '@id': `${url}#article`,
                headline: page.title,
                name: page.title,
                ...(page.description && { description: page.description }),
                url,
                mainEntityOfPage: { '@id': `${url}#webpage` },
                image: `${ORIGIN}/og?path=${encodeURIComponent(page.path)}`,
                ...(modified && { dateModified: modified }),
                author: { '@id': ORG },
                publisher: { '@id': ORG },
                isPartOf: { '@id': WEBSITE },
            },
        ],
    }
}

/** JSON for a <script> element: nothing in it can close the element. */
export const scriptJson = (data: unknown) => JSON.stringify(data).replace(/</g, '\\u003c')
