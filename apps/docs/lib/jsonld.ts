import { hrefOf, navFor, ORIGIN, SITE } from './config'
import { loadPage, type Page } from './content'
import { firstPublished, lastModified } from './dates'

// What a page is, for search engines: Organization, WebSite, WebPage, BreadcrumbList and TechArticle, with the @ids
// Mintlify published, so nothing a crawler had learned about these pages changes. The page's <title>, the trail
// drawn above its heading and the date under it are built here too, so the markup and the page cannot disagree.

const WEBSITE = `${ORIGIN}#website`
/** The docs' first page. /docs itself redirects here, so nothing in a page's markup names /docs. */
const HOME = `${ORIGIN}/overview`
export const DOCS_NAME = 'Darkgrade Docs'

// The organization exactly as darkgrade.com's home page states it (ORGANIZATION in
// apps/darkgrade.com/app/components/jsonld.tsx): two definitions of one @id must agree, and tests/head.test.ts
// compares them field for field.
export const ORGANIZATION = {
    '@type': 'Organization',
    '@id': 'https://darkgrade.com/#organization',
    name: 'Darkgrade',
    legalName: 'Darkgrade, Inc.',
    url: 'https://darkgrade.com/',
    logo: {
        '@type': 'ImageObject',
        url: 'https://darkgrade.com/darkgrade_combo_light.png',
        width: 1600,
        height: 242,
    },
    description: 'Darkgrade makes software that runs Sony, Canon and Nikon cameras from a computer.',
    sameAs: [
        'https://github.com/darkgrade',
        'https://x.com/darkgradehq',
        'https://www.linkedin.com/company/darkgrade',
        'https://www.ycombinator.com/companies/darkgrade',
    ],
}
const ORG = ORGANIZATION['@id']

/** The four products, in the site's order, each as darkgrade.com's home page states it (SOFTWARE in the same file,
 *  same @ids, compared by the same test), with the docs page that introduces it. */
export const PRODUCTS = [
    {
        name: 'Studio',
        folder: 'studio',
        landing: ['studio/index'],
        node: {
            '@type': 'SoftwareApplication',
            '@id': 'https://darkgrade.com/#studio',
            name: 'Darkgrade Studio',
            description:
                'The Mac app that runs a Sony, Canon or Nikon camera from your desk: live view, settings, photos, video and files off the card.',
            url: 'https://darkgrade.com/docs/studio',
            operatingSystem: 'macOS',
            applicationCategory: 'MultimediaApplication',
            publisher: { '@id': ORG },
        },
    },
    {
        name: 'MCP',
        folder: 'ai',
        landing: ['ai/index'],
        node: {
            '@type': 'SoftwareApplication',
            '@id': 'https://darkgrade.com/#mcp',
            name: 'Darkgrade MCP',
            description:
                'Camera tools over the Model Context Protocol, so Claude, Cursor and other AI apps can set, focus, shoot and record with a Sony, Canon or Nikon camera.',
            url: 'https://darkgrade.com/docs/ai',
            applicationCategory: 'DeveloperApplication',
            publisher: { '@id': ORG },
        },
    },
    {
        name: 'CLI',
        folder: 'cli',
        landing: ['cli/index'],
        node: {
            '@type': 'SoftwareApplication',
            '@id': 'https://darkgrade.com/#cli',
            name: 'Darkgrade CLI',
            description:
                'The darkgrade command: run a Sony, Canon or Nikon camera from the terminal, one command for each camera operation.',
            url: 'https://darkgrade.com/docs/cli',
            applicationCategory: 'DeveloperApplication',
            downloadUrl: 'https://www.npmjs.com/package/darkgrade',
            publisher: { '@id': ORG },
        },
    },
    {
        name: 'Slate',
        folder: 'slate',
        // The hub once it exists; until then the quickstart is where /docs/slate lands.
        landing: ['slate/index', 'slate/getting_started/quickstart'],
        node: {
            '@type': 'SoftwareSourceCode',
            '@id': 'https://darkgrade.com/#slate',
            name: 'Darkgrade Slate',
            alternateName: '@darkgrade/slate',
            description: 'The TypeScript library for controlling Sony, Canon and Nikon cameras from your own code.',
            url: 'https://darkgrade.com/docs/slate',
            codeRepository: 'https://github.com/darkgrade/darkgrade',
            programmingLanguage: 'TypeScript',
            publisher: { '@id': ORG },
        },
    },
]
type Product = (typeof PRODUCTS)[number]

const landingOf = (product: Product) => product.landing.find(path => loadPage(path)) ?? product.landing[0]

/** The product a page documents: the one whose sidebar lists it, else (a page in no sidebar) the one whose folder
 *  it is in. A page of the Docs section (the overview, Functionality, Help) documents all four, so none. */
export function productOf(path: string): Product | undefined {
    const listed = navFor(path)?.product
    if (listed) return PRODUCTS.find(p => p.name === listed)
    return PRODUCTS.find(p => p.folder === path.split('/')[0])
}

/** What a page is filed under: its product's name, or "Camera control" for the Functionality pages. */
export function sectionOf(path: string): string | undefined {
    return productOf(path)?.name ?? (path.startsWith('functionality/') ? 'Camera control' : undefined)
}

const seoTitle = (page: Page) => {
    const own = (page as { seoTitle?: string }).seoTitle ?? page.frontmatter.seoTitle
    return typeof own === 'string' && own.trim() ? own.trim() : undefined
}

/** A page's name in a search result or a shared link: its `seoTitle` where the page has one, else its title with
 *  its product, unless the title already names it ("Slate quickstart") or Darkgrade. The h1 stays `page.title`. */
export function headTitle(page: Page): string {
    const own = seoTitle(page)
    if (own) return own
    // A one-word title in the Docs section ("Vocabulary") still says whose word it is: its folder's product.
    const lone = !/\s/.test(page.title.trim())
        ? PRODUCTS.find(p => p.folder === page.path.split('/')[0])?.name
        : undefined
    const section = sectionOf(page.path) ?? lone
    const named = (word: string) => page.title.toLowerCase().includes(word.toLowerCase())
    return section && !named(section) && !named('Darkgrade') ? `${page.title} · ${section}` : page.title
}

/** The <title>: the name above, then whose docs these are. */
export function documentTitle(page: Page): string {
    const base = headTitle(page)
    return base.toLowerCase().includes(DOCS_NAME.toLowerCase()) ? base : `${base} | ${DOCS_NAME}`
}

export interface Crumb {
    name: string
    /** The page's address within the docs (`/studio/connect`), for the link drawn on the page. */
    href: string
    /** The same address in full, for the markup. */
    item: string
}

/**
 * Where a page sits: Docs, its product, any folder above it that has a page of its own (PTP reference), then the
 * page. Every step is a page that exists and is in the sitemap: a sidebar group with no page of its own ("Guides",
 * "Reference") is not a step, since a trail step is a link. The docs' first page has no trail: it is the root.
 */
export function trail(page: Page): Crumb[] {
    // A page drawn as its own card (Mintlify's custom mode) shows no trail, so its markup states none.
    if (page.frontmatter.mode === 'custom') return []
    const steps: { name: string; path: string }[] = [{ name: 'Docs', path: 'overview/index' }]
    const product = productOf(page.path)
    if (product) steps.push({ name: product.name, path: landingOf(product) })
    const folders = page.path.split('/').slice(0, -1)
    for (let depth = 1; depth <= folders.length; depth++) {
        const index = `${folders.slice(0, depth).join('/')}/index`
        const hub = loadPage(index)
        if (hub) steps.push({ name: hub.title, path: index })
    }
    steps.push({ name: page.title, path: page.path })
    // A step is named once: a product's first page is the product's step, a folder's own page the folder's.
    const seen = new Set<string>()
    const unique = steps.filter(s => s.path !== page.path && !seen.has(s.path) && seen.add(s.path))
    const own = steps.find(s => s.path === page.path)!
    // The page's own step keeps the trail's name for it (a product's first page reads "Studio", not its title).
    return [...unique, own].map(s => ({ name: s.name, href: hrefOf(s.path), item: `${ORIGIN}${hrefOf(s.path)}` }))
}

export function pageGraph(page: Page) {
    const url = `${ORIGIN}${page.href}`
    const published = firstPublished(page.path)
    const modified = lastModified(page.path)
    const crumbs = trail(page)
    const headline = headTitle(page)
    const product = productOf(page.path)
    const section = sectionOf(page.path)
    // The page that introduces a product states the product; every other page of it points at that statement.
    const introduces = product && landingOf(product) === page.path
    const dates = {
        ...(published && { datePublished: published }),
        ...(modified && { dateModified: modified }),
    }
    return {
        '@context': 'https://schema.org',
        '@graph': [
            ORGANIZATION,
            {
                '@type': 'WebSite',
                '@id': WEBSITE,
                name: DOCS_NAME,
                url: HOME,
                inLanguage: 'en',
                publisher: { '@id': ORG },
                isPartOf: { '@id': `${SITE}/#website` },
            },
            {
                '@type': 'WebPage',
                '@id': `${url}#webpage`,
                url,
                name: headline,
                ...(page.description && { description: page.description }),
                inLanguage: 'en',
                ...dates,
                isPartOf: { '@id': WEBSITE },
                ...(introduces && { mainEntity: { '@id': product.node['@id'] } }),
                ...(crumbs.length > 1 && { breadcrumb: { '@id': `${url}#breadcrumb` } }),
            },
            ...(crumbs.length > 1
                ? [
                      {
                          '@type': 'BreadcrumbList',
                          '@id': `${url}#breadcrumb`,
                          itemListElement: crumbs.map((c, i) => ({
                              '@type': 'ListItem',
                              position: i + 1,
                              name: c.name,
                              item: c.item,
                          })),
                      },
                  ]
                : []),
            ...(introduces ? [product.node] : []),
            {
                '@type': ['Article', 'TechArticle'],
                '@id': `${url}#article`,
                headline,
                name: page.title,
                ...(page.description && { description: page.description }),
                url,
                mainEntityOfPage: { '@id': `${url}#webpage` },
                image: `${ORIGIN}/og?path=${encodeURIComponent(page.path)}`,
                inLanguage: 'en',
                ...dates,
                ...(section && { articleSection: section }),
                ...(product && { about: { '@id': product.node['@id'] } }),
                author: { '@type': 'Organization', '@id': ORG, name: ORGANIZATION.name, url: ORGANIZATION.url },
                publisher: { '@id': ORG },
                isPartOf: { '@id': WEBSITE },
            },
        ],
    }
}

/** JSON for a <script> element: nothing in it can close the element. */
export const scriptJson = (data: unknown) => JSON.stringify(data).replace(/</g, '\\u003c')
