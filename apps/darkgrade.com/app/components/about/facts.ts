import { TEAM } from '@/app/components/about/team'
import { LINKS } from '@/app/components/site-links'

/*
 * What Darkgrade says of itself, written once: the sentence and the paragraph that define it, its
 * four products in their order, and the facts a writer needs. The About page, the Press kit (on
 * the page and as boilerplate.md in its zip), Careers and the four product pages all read from
 * here, so they cannot disagree.
 */

const DOCS = '/docs'

/** The docs page that lists every camera Darkgrade works with. */
export const CAMERAS = {
    count: 97,
    brands: 'Sony, Canon and Nikon',
    byBrand: '30 Sony, 52 Canon, 15 Nikon',
    href: `${DOCS}/slate/getting_started/camera-compatibility`,
} as const

export const DOCS_HOME = `${DOCS}/overview`

/** Darkgrade in one sentence. */
export const DEFINITION = 'Darkgrade makes software that runs Sony, Canon and Nikon cameras from a computer.'

/** Darkgrade in one paragraph. */
export const DESCRIPTION =
    'Darkgrade is software that runs Sony, Canon and Nikon cameras from a computer: settings, focus, photos, live view, video and the files on the card. It comes as four products: Darkgrade Studio, a Mac app; Darkgrade MCP, camera tools for Claude, Cursor and other AI apps; Darkgrade CLI, the darkgrade command; and Darkgrade Slate, a TypeScript library. It works with 97 Sony, Canon and Nikon cameras and is in alpha. Darkgrade, Inc. is based in Denver, Colorado, and went through Y Combinator’s F24 batch.'

export const RENAME = 'Slate was previously called Link (@darkgrade/link).'

export type ProductId = 'studio' | 'mcp' | 'cli' | 'slate'

export interface ProductFact {
    id: ProductId
    /** Its full name, as it is written the first time on a page. */
    name: string
    short: string
    /** What kind of thing it is. */
    kind: string
    /** Who it is for. */
    audience: string
    /** What it is, in one line. */
    line: string
    /** Its page on this site, and the first page of its docs. */
    href: string
    docs: string
}

/** The four products, always in this order. */
export const PRODUCTS: readonly ProductFact[] = [
    {
        id: 'studio',
        name: 'Darkgrade Studio',
        short: 'Studio',
        kind: 'Mac app',
        audience: 'For creatives',
        line: 'A Mac app for tethered shooting: live view, every setting, photos, video and the card on one screen, by mouse, keyboard or voice.',
        href: `${DOCS}/studio`,
        docs: `${DOCS}/studio`,
    },
    {
        id: 'mcp',
        name: 'Darkgrade MCP',
        short: 'MCP',
        kind: 'MCP server',
        audience: 'For AI directors',
        line: 'A camera MCP server: Claude, Cursor or any MCP app sets the camera, focuses, shoots and records when you ask.',
        href: `${DOCS}/ai`,
        docs: `${DOCS}/ai`,
    },
    {
        id: 'cli',
        name: 'Darkgrade CLI',
        short: 'CLI',
        kind: 'Command line',
        audience: 'For hackers',
        line: 'The darkgrade command: every camera operation is one command, with JSON output for scripts and cron.',
        href: `${DOCS}/cli`,
        docs: `${DOCS}/cli`,
    },
    {
        id: 'slate',
        name: 'Darkgrade Slate',
        short: 'Slate',
        kind: 'TypeScript library',
        audience: 'For developers',
        line: 'The TypeScript library (@darkgrade/slate) that Studio, MCP and the CLI are built on: every control in your own code.',
        href: `${DOCS}/slate`,
        docs: `${DOCS}/slate`,
    },
]

export function productFact(id: ProductId): ProductFact {
    const product = PRODUCTS.find(candidate => candidate.id === id)
    if (!product) throw new Error(`No product ${id}`)
    return product
}

/** The facts a writer checks first. Each one is shown somewhere else on the site too. */
export const FACT_SHEET = [
    { name: 'Name', value: 'Darkgrade' },
    { name: 'Company', value: 'Darkgrade, Inc.' },
    { name: 'Headquarters', value: 'Denver, Colorado' },
    { name: 'Accelerator', value: 'Y Combinator, F24 batch' },
    ...TEAM.map(person => ({ name: person.role, value: person.name })),
    { name: 'Cameras', value: `${CAMERAS.count} ${CAMERAS.brands} cameras (${CAMERAS.byBrand})` },
    { name: 'Status', value: 'In alpha' },
] as const

/** How the names are written. */
export const NAMING = [
    'Darkgrade is one word with a capital D: not DarkGrade or Dark Grade.',
    'Lowercase darkgrade is only for the command you type and the CLI’s npm package.',
    'The products are Darkgrade Studio, Darkgrade MCP, Darkgrade CLI and Darkgrade Slate, in that order. After the first mention: Studio, MCP, the CLI and Slate.',
    RENAME,
] as const

const SITE = 'https://darkgrade.com'

export const OFFICIAL_LINKS = [
    { name: 'Website', href: SITE },
    { name: 'About', href: `${SITE}/about` },
    { name: 'Docs', href: `${SITE}${DOCS_HOME}` },
    { name: 'Supported cameras', href: `${SITE}${CAMERAS.href}` },
    { name: 'GitHub', href: LINKS.github },
    { name: 'X', href: LINKS.x },
    { name: 'LinkedIn', href: LINKS.linkedin },
    { name: 'Discord', href: LINKS.discord },
    { name: 'Y Combinator', href: LINKS.yCombinator },
] as const

/** The Press kit's words as a Markdown file, for the zip. */
export function boilerplateMarkdown(): string {
    return [
        '# Darkgrade',
        '',
        '## In one sentence',
        '',
        DEFINITION,
        '',
        '## In one paragraph',
        '',
        DESCRIPTION,
        '',
        '## Fact sheet',
        '',
        ...FACT_SHEET.map(fact => `- ${fact.name}: ${fact.value}`),
        '',
        '## Products',
        '',
        ...PRODUCTS.map(
            (product, index) =>
                `${index + 1}. ${product.name} (${product.kind}): ${product.line} ${SITE}${product.href}`
        ),
        '',
        '## Writing the names',
        '',
        ...NAMING.map(rule => `- ${rule}`),
        '',
        '## Links',
        '',
        ...OFFICIAL_LINKS.map(link => `- ${link.name}: ${link.href}`),
        '',
    ].join('\n')
}
