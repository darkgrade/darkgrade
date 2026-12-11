import { hrefOf, navFor, ORIGIN, SITE } from './config'
import { loadPage, sections, type Page } from './content'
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

/** The four products, in the site's order, each as darkgrade.com states it (SOFTWARE in the same file, same @ids,
 *  compared by the same test), with the docs page that introduces it. A node's `url` is the product's own page on
 *  darkgrade.com, which states it as its main entity; the docs page that introduces it is about it. */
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

/** The page of questions and answers, which search engines read as an FAQPage. */
const FAQ_PATH = 'overview/faq'

/** A page's questions, each with the text under it as its answer: every heading that ends in a question mark. */
function questions(page: Page) {
    return sections(page)
        .filter(section => section.heading?.endsWith('?') && section.text)
        .map(section => ({
            '@type': 'Question',
            name: section.heading,
            acceptedAnswer: { '@type': 'Answer', text: section.text },
        }))
}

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

/** The longest <title> a search result shows whole: 60 characters, and 580 px as a result's line is drawn. */
export const TITLE_MAX = 60
const TITLE_MAX_PX = 580

/** Whether a search result shows a title whole. Its width is counted in the docs' own face at a result's 20 px,
 *  which runs a little wider than the Arial a result is drawn in, so a title that fits here fits there. */
export const fitsResult = (title: string) =>
    title.length <= TITLE_MAX && (advance(title, SUB_WIDTHS) / 100) * 20 <= TITLE_MAX_PX

/** The <title>: the name above, then whose docs these are where both fit a search result's line. A longer name
 *  stands alone (a result shows the site's name beside it anyway), not cut off in the middle of "Darkgrade Docs". */
export function documentTitle(page: Page): string {
    const base = headTitle(page)
    if (base.toLowerCase().includes(DOCS_NAME.toLowerCase())) return base
    const whole = `${base} | ${DOCS_NAME}`
    return fitsResult(whole) ? whole : base
}

export interface Crumb {
    name: string
    /** The page's address within the docs (`/studio/connect`), for the link drawn on the page. */
    href: string
    /** The same address in full, for the markup. */
    item: string
}

/** A page's name as a step of a trail: its sidebar's name for it, which stays short when its heading grows. A page
 *  in a group within a group is named there for its group ("Standard" under Events), so it keeps its title. */
function stepName(page: Page): string {
    const nested = (navFor(page.path)?.groups.length ?? 0) > 1
    return (!nested && page.sidebarTitle?.trim()) || page.title
}

/**
 * Where a page sits: Docs, its product, any folder above it that has a page of its own (PTP reference), then the
 * page. Every step is a page that exists and is in the sitemap: a sidebar group with no page of its own ("Guides",
 * "Reference") is not a step, since a trail step is a link. The docs' first page has no trail: it is the root.
 * The only product in a trail is the one whose sidebar lists the page: a page that is for all four (camera
 * compatibility, in Slate's folder) or listed by another product is not filed under its folder's product.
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
        const landing = PRODUCTS.find(p => landingOf(p) === index)
        if (hub && (!landing || landing === product)) steps.push({ name: hub.title, path: index })
    }
    steps.push({ name: stepName(page), path: page.path })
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
    // The page that introduces a product states the product and is about it (the product's main page is its own on
    // darkgrade.com); every other page of it names the product and points at that statement.
    const introduces = product && landingOf(product) === page.path
    const dates = {
        ...(published && { datePublished: published }),
        ...(modified && { dateModified: modified }),
    }
    const faq = page.path === FAQ_PATH ? questions(page) : []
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
                '@type': faq.length > 0 ? ['WebPage', 'FAQPage'] : 'WebPage',
                '@id': `${url}#webpage`,
                url,
                name: headline,
                ...(page.description && { description: page.description }),
                inLanguage: 'en',
                ...dates,
                isPartOf: { '@id': WEBSITE },
                ...(introduces && { about: { '@id': product.node['@id'] } }),
                ...(faq.length > 0 && { mainEntity: faq }),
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
                ...(product && { about: { '@id': product.node['@id'], name: product.node.name } }),
                author: { '@type': 'Organization', '@id': ORG, name: ORGANIZATION.name, url: ORGANIZATION.url },
                publisher: { '@id': ORG },
                isPartOf: { '@id': WEBSITE },
            },
        ],
    }
}

// ---- The share card (app/og/route.tsx) ----

// The card is 630 px tall and its words are centred in it: the logo, the title at 76 px in lines of 720 px, the
// description at 32 px in lines of 640 px, the address (OgCard in @kevinschaich/components). What does not fit
// pushes the logo and the address off the card, so the words are fitted here, where a test can ask for every
// page (tests/head.test.ts).
const TITLE_LINE = 76 * 1.15
const SUB_LINE = 32 * 1.4
/** The logo, the gaps between the four parts, and the address. */
const CARD_FIXED = 38 + 54 + 40 + 22
const SUB_GAP = 22
/** The tallest the words may stand: taller, and the logo or the address comes within 30 px of the card's edge. */
export const CARD_ROOM = 575
/** A line's room in hundredths of an em. */
const TITLE_ROOM = (720 / 76) * 100
const SUB_ROOM = (640 / 32) * 100
/** OgCard sets the title tighter than the face is drawn. */
const TITLE_TRACKING = -4.5

// Public Sans' advance widths in hundredths of an em for the characters from space to "~", at the description's
// weight (400) and the title's (600), read from the font's own tables. Another character counts as a wide letter.
// prettier-ignore
const SUB_WIDTHS = [
    24, 25, 43, 60, 66, 90, 71, 25, 30, 31, 39, 55, 24, 38, 22, 35, 61, 41, 60, 63, 63, 64, 62, 60, 65, 62, 23,
    24, 55, 55, 55, 52, 83, 71, 67, 69, 69, 62, 59, 73, 77, 28, 39, 68, 58, 89, 75, 73, 64, 75, 68, 67, 59, 70,
    67, 95, 69, 61, 64, 30, 35, 30, 47, 52, 22, 55, 60, 54, 60, 57, 40, 62, 58, 25, 26, 56, 30, 86, 58, 57, 60,
    60, 39, 51, 39, 58, 50, 78, 56, 54, 48, 33, 26, 33, 57,
]
// prettier-ignore
const TITLE_WIDTHS = [
    23, 27, 46, 61, 67, 92, 75, 26, 32, 32, 44, 57, 26, 39, 25, 37, 63, 42, 62, 65, 64, 66, 64, 61, 66, 64, 25,
    26, 56, 57, 56, 53, 83, 72, 68, 70, 71, 63, 60, 75, 77, 30, 40, 70, 58, 90, 77, 75, 64, 76, 69, 68, 61, 71,
    69, 96, 70, 64, 65, 32, 37, 32, 48, 54, 24, 56, 60, 55, 60, 57, 40, 63, 58, 26, 28, 57, 32, 88, 59, 57, 60,
    60, 40, 52, 40, 59, 51, 78, 58, 55, 49, 36, 27, 36, 59,
]
const OTHER_WIDTHS: Record<string, number> = { '…': 84, '—': 113, '–': 58, '’': 25, '·': 25 }

/** A text's width on one line, in hundredths of an em. */
function advance(text: string, widths: number[], tracking = 0): number {
    return [...text].reduce((sum, c) => sum + (widths[c.charCodeAt(0) - 32] ?? OTHER_WIDTHS[c] ?? 70) + tracking, 0)
}

/** How many lines a text takes when it wraps between words in lines of `room`. */
function lines(text: string, widths: number[], room: number, tracking = 0): number {
    const wide = (word: string) => advance(word, widths, tracking)
    const space = widths[0] + tracking
    let count = 0
    let used = 0
    for (const word of text.trim().split(/\s+/).filter(Boolean)) {
        const width = wide(word)
        if (count && used + space + width <= room) used += space + width
        else {
            // A word longer than a line is broken across as many as it needs.
            count += Math.max(1, Math.ceil(width / room))
            used = width > room ? width % room || room : width
        }
    }
    return count
}
const titleLines = (text: string) => lines(text, TITLE_WIDTHS, TITLE_ROOM, TITLE_TRACKING)
const subLines = (text: string) => lines(text, SUB_WIDTHS, SUB_ROOM)

/** How tall a card's words stand, in px: tests/head.test.ts holds every page's to CARD_ROOM. */
export function cardHeight(main: string, sub?: string): number {
    return CARD_FIXED + titleLines(main) * TITLE_LINE + (sub ? SUB_GAP + subLines(sub) * SUB_LINE : 0)
}

/** `text` cut to `rows` lines of the card: at the end of a sentence where that keeps most of what fits, else
 *  between words with an ellipsis. */
function clamp(text: string, rows: number): string | undefined {
    const fits = (s: string) => subLines(s) <= rows
    const whole = text.trim().replace(/\s+/g, ' ')
    if (fits(whole)) return whole
    const words = whole.split(' ')
    while (words.length > 1) {
        words.pop()
        const kept = words.join(' ')
        const cut = `${kept.replace(/[\s.,;:!?(—-]+$/, '')}…`
        if (!fits(cut)) continue
        // Whole sentences, where the cut would leave only a few words of the next one.
        const end = Math.max(kept.lastIndexOf('. '), kept.lastIndexOf('? '), kept.lastIndexOf('! '))
        const ended = /[.!?]$/.test(kept) ? kept : kept.slice(0, end + 1)
        return ended.length >= kept.length * 0.6 ? ended : cut
    }
    return undefined
}

/**
 * The words on a page's share card: its title, and as much of its description as the card has room for under a
 * title of that many lines (five lines, about 190 characters, under one or two; three, about 110, under three;
 * none under four, where one line would be a fragment). A title too long for the card by itself (five lines)
 * gives way to the page's name in the sidebar.
 */
export function cardText(page: Page): { main: string; sub?: string } {
    const short = page.sidebarTitle?.trim()
    const main = titleLines(page.title) > 4 && short ? short : page.title
    const title = titleLines(main)
    const rows = title > 3 ? 0 : Math.floor((CARD_ROOM - CARD_FIXED - SUB_GAP - title * TITLE_LINE) / SUB_LINE)
    const sub = page.description && rows > 0 ? clamp(page.description, rows) : undefined
    return { main, ...(sub && { sub }) }
}

/** JSON for a <script> element: nothing in it can close the element. */
export const scriptJson = (data: unknown) => JSON.stringify(data).replace(/</g, '\\u003c')
