import GithubSlugger from 'github-slugger'
import matter from 'gray-matter'
import type { Blockquote, Heading, Html, Link, Paragraph, Root, RootContent } from 'mdast'
import { toString } from 'mdast-util-to-string'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import remarkGfm from 'remark-gfm'
import remarkMdx from 'remark-mdx'
import remarkParse from 'remark-parse'
import remarkStringify from 'remark-stringify'
import { unified } from 'unified'
import { visit } from 'unist-util-visit'
import { AGENT_PROMPTS, type AgentProduct } from './agent-prompts'
import { hrefOf, navFor, navPages, ORIGIN, ROOT, type NavPage } from './config'
import { lastModified } from './dates'

export interface Page {
    path: string
    href: string
    title: string
    /** The title for search results and link previews, when it differs from the h1 (`title`). */
    seoTitle?: string
    description?: string
    sidebarTitle?: string
    frontmatter: Record<string, unknown>
    body: string
}

const SKIP = new Set(['node_modules', '.next', '.vercel', 'assets', 'app', 'components', 'lib', 'public', 'tests'])

function walk(dir: string, out: string[]) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.name.startsWith('.') || SKIP.has(entry.name)) continue
        const full = join(dir, entry.name)
        if (entry.isDirectory()) walk(full, out)
        else if (/\.mdx?$/.test(entry.name) && !['README.md', 'skill.md'].includes(entry.name)) out.push(full)
    }
}

let files: string[] | undefined
/** Every page on disk, nav or not: Mintlify serves hidden pages too. Paths without the extension. */
export function allPaths(): string[] {
    // Cached in production only, so a page added while a dev server runs is served.
    if (files && process.env.NODE_ENV === 'production') return files
    const found: string[] = []
    walk(ROOT, found)
    files = found.map(f => relative(ROOT, f).replace(/\.mdx?$/, '')).sort()
    return files
}

const cache = new Map<string, Page | null>()
export function loadPage(path: string): Page | null {
    if (cache.has(path)) return cache.get(path)!
    const file = ['.mdx', '.md'].map(ext => join(ROOT, path + ext)).find(existsSync)
    let page: Page | null = null
    if (file) {
        const { data, content } = matter(readFileSync(file, 'utf8'))
        page = {
            path,
            href: hrefOf(path),
            title: String(data.title ?? path.split('/').pop()),
            seoTitle: data.seoTitle ? String(data.seoTitle) : undefined,
            description: data.description ? String(data.description) : undefined,
            sidebarTitle: data.sidebarTitle ? String(data.sidebarTitle) : undefined,
            frontmatter: data,
            body: content,
        }
    }
    if (process.env.NODE_ENV === 'production') cache.set(path, page)
    return page
}

/** A URL slug to its page path: `slate` is `slate/index`, and `slate/index` is served as well. */
export function resolve(slug: string[]): string | null {
    const joined = slug.join('/')
    const paths = allPaths()
    if (paths.includes(joined)) return joined
    if (paths.includes(`${joined}/index`)) return `${joined}/index`
    return null
}

/** Mintlify's ids: GitHub's slug, and a repeat numbered from 2 (`valid-values`, `valid-values-2`). */
export function slugger() {
    const gh = new GithubSlugger()
    const seen = new Map<string, number>()
    return (text: string) => {
        gh.reset()
        const base = gh.slug(text) || 'section'
        const n = seen.get(base) ?? 0
        seen.set(base, n + 1)
        return n === 0 ? base : `${base}-${n + 1}`
    }
}

// Components that are blocks even when written on consecutive lines, which MDX reads as one paragraph of inline elements.
const BLOCKS = new Set([
    'AgentSetup',
    'CameraFilter',
    'CameraSeries',
    'SupportKey',
    'Button',
    'Persona',
    'Personas',
    'Card',
    'CardGroup',
    'Columns',
    'Note',
    'Tip',
    'Warning',
    'Info',
    'Check',
    'Danger',
    'Callout',
    'Accordion',
    'AccordionGroup',
    'Steps',
    'Step',
    'Tabs',
    'Tab',
    'CodeGroup',
    'Frame',
    'Expandable',
    'ParamField',
    'ResponseField',
    'Update',
    'Mermaid',
])

/** A paragraph made only of block components (and the spaces between them) becomes those components as blocks. */
export function remarkBlocks() {
    return (tree: Root) => {
        visit(tree, 'paragraph', (node: Paragraph, index, parent) => {
            if (!parent || index === undefined) return
            const kids = node.children as (RootContent & { name?: string; value?: string })[]
            const isBlock = (k: (typeof kids)[number]) => k.type === 'mdxJsxTextElement' && BLOCKS.has(k.name ?? '')
            if (!kids.some(isBlock) || !kids.every(k => isBlock(k) || (k.type === 'text' && !k.value?.trim()))) return
            const blocks = kids.filter(isBlock).map(k => ({ ...k, type: 'mdxJsxFlowElement' }))
            parent.children.splice(index, 1, ...(blocks as RootContent[]))
            return index + blocks.length
        })
    }
}

const parser = unified().use(remarkParse).use(remarkMdx).use(remarkGfm)
const parse = (body: string) => {
    const tree = parser.parse(body)
    remarkBlocks()(tree)
    return tree
}

export interface TocItem {
    id: string
    text: string
    depth: 2 | 3
}

export function headings(page: Page): TocItem[] {
    const tree = parse(page.body)
    const slug = slugger()
    const out: TocItem[] = []
    visit(tree, 'heading', (node: Heading) => {
        const text = toString(node)
        const id = slug(text)
        if (node.depth <= 3) out.push({ id, text, depth: node.depth === 3 ? 3 : 2 })
    })
    return out
}

// LLM markdown, as Mintlify's `.md` pages give it: components as blockquotes, links absolute and to `.md`.
const CALLOUTS: Record<string, string> = {
    Note: 'NOTE',
    Tip: 'TIP',
    Warning: 'WARNING',
    Info: 'INFO',
    Check: 'CHECK',
    Danger: 'DANGER',
    Callout: 'NOTE',
}

const absolute = (url: string, md = true) => {
    if (!url.startsWith('/') || url.startsWith('//')) return url
    const [path, hash] = url.split('#')
    const clean = path.replace(/^\/docs(?=\/|$)/, '') || '/'
    return `${ORIGIN}${clean}${md && clean !== '/' ? '.md' : ''}${hash ? `#${hash}` : ''}`
}

type Jsx = RootContent & {
    name?: string | null
    attributes?: { name?: string; value?: unknown }[]
    children?: RootContent[]
}
const attr = (node: Jsx, name: string) => {
    const a = node.attributes?.find(x => x.name === name)
    return typeof a?.value === 'string' ? a.value : undefined
}

function quote(children: RootContent[]): Blockquote {
    return { type: 'blockquote', children: children as Blockquote['children'] }
}
const para = (text: string, url?: string): Paragraph => ({
    type: 'paragraph',
    children: url
        ? [{ type: 'link', url, children: [{ type: 'text', value: text }] } as Link]
        : [{ type: 'text', value: text }],
})

const code = (value: string): RootContent => ({ type: 'inlineCode', value })
const words = (value: string): RootContent => ({ type: 'text', value })

/** Where `lower` is in the page: the heading it is under, and the step it is on inside `<Steps>`. */
interface Place {
    /** The depth of the heading above (1 is the page's title). */
    depth: number
    step: number
    /** Search keeps titled blocks (accordions, tabs) below h3, so they stay inside their section. */
    flat?: boolean
}

function lower(nodes: RootContent[], at: Place = { depth: 1, step: 0 }): RootContent[] {
    const out: RootContent[] = []
    for (const node of nodes as Jsx[]) {
        if (node.type !== 'mdxJsxFlowElement' && node.type !== 'mdxJsxTextElement') {
            if (node.type === 'heading') at.depth = (node as Heading).depth
            if (node.children) node.children = lower(node.children, { ...at })
            out.push(node)
            continue
        }
        const name = node.name ?? ''
        // A titled block's heading sits one level below the heading it is under, and its own content below that.
        const titled = ['Tab', 'Accordion', 'Step', 'Expandable'].includes(name) && attr(node, 'title')
        const depth = !titled
            ? at.depth
            : name === 'Step'
              ? Math.min(6, Math.max(4, at.depth + 1))
              : at.flat
                ? 5
                : Math.min(6, Math.max(3, at.depth + 1))
        if (name === 'Step') at.step++
        const kids = lower(node.children ?? [], { ...at, depth, step: 0 })
        if (CALLOUTS[name])
            out.push(
                quote([
                    { type: 'paragraph', children: [{ type: 'html', value: `[!${CALLOUTS[name]}]` }] } as Paragraph,
                    ...kids,
                ])
            )
        else if (name === 'Card' || name === 'Update') {
            const title = attr(node, 'title') ?? attr(node, 'label') ?? ''
            const href = attr(node, 'href')
            out.push(
                quote([
                    {
                        type: 'paragraph',
                        children: [{ type: 'html', value: '[card] ' }, ...para(title, href && absolute(href)).children],
                    } as Paragraph,
                    ...kids,
                ])
            )
        } else if (name === 'Hero') {
            const title = [attr(node, 'title'), attr(node, 'accent')].filter(Boolean).join(' ')
            out.push({ type: 'heading', depth: 2, children: [{ type: 'text', value: title }] } as Heading, ...kids)
        } else if (name === 'Section') {
            out.push(
                {
                    type: 'heading',
                    depth: 2,
                    children: [{ type: 'text', value: attr(node, 'title') ?? '' }],
                } as Heading,
                ...kids
            )
        } else if (name === 'CameraSeries') {
            const models = (attr(node, 'models') ?? '')
                .split('|')
                .map(m => m.trim())
                .filter(Boolean)
            const name = attr(node, 'name')
            out.push(para(`${name ? `${name}: ` : ''}${models.join(', ')}`))
        } else if (name === 'Yes' || name === 'Partly' || name === 'No') {
            // A mark of the compatibility tables, in words: "Yes", "Partly: read only", "No: not over USB".
            const note = kids
                .map(k => toString(k))
                .join(' ')
                .trim()
            out.push(words(note ? `${name}: ${note}` : name))
        } else if (name === 'SupportKey') {
            // The key explains icons; the markdown says each mark in words.
        } else if (name === 'CameraFilter') {
            // The search box is for the page; the markdown lists every camera.
        } else if (name === 'AgentSetup') {
            const which = (attr(node, 'product') ?? 'darkgrade') as AgentProduct
            const { title, prompt } = AGENT_PROMPTS[which] ?? AGENT_PROMPTS.darkgrade
            out.push(para(`${title}. Paste this prompt into Claude, ChatGPT or your coding agent:`), {
                type: 'html',
                value: `> ${prompt}`,
            } as Html)
        } else if (name === 'Button') {
            const href = attr(node, 'href')
            const note = attr(node, 'note')
            out.push(para(kids.map(k => toString(k)).join(' '), href && absolute(href)), ...(note ? [para(note)] : []))
        } else if (name === 'Persona') {
            const href = attr(node, 'href')
            out.push(
                {
                    type: 'heading',
                    depth: 3,
                    children: [
                        { type: 'text', value: `For ${attr(node, 'who') ?? ''}: ${attr(node, 'product') ?? ''}` },
                    ],
                } as Heading,
                ...kids,
                ...(href
                    ? [para(attr(node, 'cta') ?? `${attr(node, 'product') ?? ''} quickstart`, absolute(href))]
                    : [])
            )
        } else if (name === 'Product') {
            const href = attr(node, 'href')
            out.push(
                {
                    type: 'heading',
                    depth: 3,
                    children: [{ type: 'text', value: `${attr(node, 'name') ?? ''}: ${attr(node, 'tagline') ?? ''}` }],
                } as Heading,
                para(attr(node, 'kind') ?? ''),
                ...kids,
                ...(href ? [para(`Read the ${attr(node, 'name') ?? ''} docs`, absolute(href))] : [])
            )
        } else if (name === 'SpecItem') {
            out.push({
                type: 'html',
                value: `\n- ${attr(node, 'label') ?? ''}: ${kids.map(k => toString(k)).join(' ')}`,
            } as Html)
        } else if (name === 'Feature') {
            out.push({
                type: 'html',
                value: `\n- ${node.attributes?.some(a => 'name' in a && a.name === 'next') ? 'Next' : 'Today'}: ${kids.map(k => toString(k)).join(' ')}`,
            } as Html)
        } else if (name === 'FlowStep') {
            out.push({
                type: 'html',
                value: `\n- **${attr(node, 'title') ?? ''}:** ${kids.map(k => toString(k)).join(' ')}`,
            } as Html)
        } else if (['Tab', 'Accordion', 'Step', 'Expandable'].includes(name)) {
            const title = attr(node, 'title')
            // A tab headed with its own name needs no extra heading. Search would put it in the previous section.
            const repeatsTitle =
                name === 'Tab' && kids[0]?.type === 'heading' && title && toString(kids[0]).startsWith(title)
            out.push(
                ...(title && !repeatsTitle
                    ? [
                          {
                              type: 'heading',
                              depth,
                              children: [words(name === 'Step' ? `${at.step}. ${title}` : title)],
                          } as Heading,
                      ]
                    : []),
                ...kids
            )
        } else if (name === 'br') {
            out.push({ type: 'text', value: ' ' } as RootContent)
        } else if (name === 'ParamField' || name === 'ResponseField') {
            // **`name`** · `type` · required · default `x`: the type and default as code, so `<` and `|` stay as written.
            const field =
                attr(node, 'path') ??
                attr(node, 'query') ??
                attr(node, 'body') ??
                attr(node, 'header') ??
                attr(node, 'name') ??
                ''
            const type = attr(node, 'type')
            const fallback = attr(node, 'default')
            out.push(
                {
                    type: 'paragraph',
                    children: [
                        { type: 'strong', children: [code(field)] },
                        ...(type ? [words(' · '), code(type)] : []),
                        ...(node.attributes?.some(a => 'name' in a && a.name === 'required')
                            ? [words(' · required')]
                            : []),
                        ...(fallback !== undefined ? [words(' · default '), code(fallback)] : []),
                    ],
                } as Paragraph,
                ...kids
            )
        } else out.push(...kids)
    }
    return out
}

// Two quotes in a row stay two quotes (a card group's cards), not one run-together quote.
const apart = (left: { type: string }, right: { type: string }) =>
    left.type === 'blockquote' && right.type === 'blockquote' ? 1 : undefined
// Table cells are not padded to line up: the padding is a tenth of a page's bytes and says nothing to a reader of markdown.
const stringify = unified()
    .use(remarkGfm, { tablePipeAlign: false })
    .use(remarkStringify, { bullet: '-', fences: true, rule: '-', join: [apart] })

export function markdownBody(page: Page): string {
    const tree = parse(page.body)
    tree.children = lower(tree.children).filter(n => n.type !== 'mdxjsEsm' && n.type !== 'mdxFlowExpression')
    visit(tree, node => {
        if (node.type === 'link' || node.type === 'image') node.url = absolute(node.url, node.type === 'link')
    })
    // remark escapes & in text and link addresses; a reader copying the raw markdown wants it as written.
    return stringify.stringify(tree).trim().replace(/\\&/g, '&')
}

export const INDEX_NOTE = `> ## Documentation Index\n> Fetch the complete documentation index at: ${ORIGIN}/llms.txt\n> Use this file to discover all available pages before exploring further.`

/**
 * A page for an agent: YAML frontmatter (the address to cite is `url`, the page itself, never this `.md` copy), the
 * title and description, then where the index is, then the page.
 */
export function pageMarkdown(page: Page): string {
    const updated = lastModified(page.path)?.slice(0, 10)
    const front = [
        '---',
        `title: ${JSON.stringify(page.title)}`,
        page.description && `description: ${JSON.stringify(page.description)}`,
        `url: ${ORIGIN}${page.href}`,
        updated && `last_updated: ${updated}`,
        `docs_index: ${ORIGIN}/llms.txt`,
        '---',
    ]
        .filter(Boolean)
        .join('\n')
    const head = [`# ${page.title}`, page.description && `> ${page.description}`].filter(Boolean).join('\n\n')
    return `${front}\n\n${head}\n\n${INDEX_NOTE}\n\n${markdownBody(page)}\n`
}

/** Pages in navigation order, then any page not listed (they are still served and searchable). */
export function orderedPages(): Page[] {
    const listed = navPages.map(p => p.path)
    const rest = allPaths().filter(p => !listed.includes(p))
    return [...listed, ...rest].map(loadPage).filter((p): p is Page => !!p)
}

// llms.txt and llms-full.txt: what a coding agent reads first. Structured as https://llmstxt.org asks: a title, a
// summary in a blockquote, notes, then one H2 per part of the site with a link per page, the skippable ones last
// under "Optional".

/** What Darkgrade is, in one sentence: the same sentence the main site's llms.txt opens with. */
const DEFINITION =
    'Darkgrade is software that runs Sony, Canon and Nikon cameras from a computer: settings, focus, photos, live view, video and the files on the card.'

/** The four products in their fixed order, by the folder their pages are in, with their one line. */
const PRODUCTS: { name: string; folder: string; line: string }[] = [
    {
        name: 'Studio',
        folder: 'studio',
        line: 'for creatives: the Mac app, with the live picture, every setting, the shutter and voice control. In alpha: the download is not public yet, ask for a build on Discord (https://discord.com/invite/fbDbdJv9dX).',
    },
    {
        name: 'MCP',
        folder: 'ai',
        line: 'for AI directors: `camera_` tools that let Claude, Cursor or any MCP app direct the camera. Three ways to serve them: Studio (Mac, no code), one CLI command (`npx -y darkgrade mcp`), or your own server written with Slate.',
    },
    { name: 'CLI', folder: 'cli', line: 'for hackers: the `darkgrade` command, for scripts, cron and automations.' },
    {
        name: 'Slate',
        folder: 'slate',
        line: 'for developers: the TypeScript library `@darkgrade/slate`, with every control. Studio, MCP and the CLI run on it.',
    },
]

const CAMERAS = `It works with Sony, Canon and Nikon cameras: ${ORIGIN}/slate/getting_started/camera-compatibility`

const isTable = (path: string) => path.includes('/ptp-reference/') && !path.endsWith('/ptp-reference/index')
/** Reference: every method, setting, type and word, and the PTP background. Long, and read one entry at a time. */
const isReference = (n: NavPage) =>
    /reference$/i.test(n.groups[0] ?? '') ||
    n.path.startsWith('slate/reference/') ||
    ['slate/getting_started/vocabulary', 'overview/glossary'].includes(n.path)

/**
 * Every page, as the sitemap has them: in navigation order, then any page the navigation does not list yet, under
 * the product whose folder it is in.
 */
function sitePages(): NavPage[] {
    const listed = new Set(navPages.map(n => n.path))
    const rest = allPaths()
        .filter(path => !listed.has(path))
        .map(path => ({
            path,
            product: PRODUCTS.find(p => p.folder === path.split('/')[0])?.name ?? 'Docs',
            groups: [],
        }))
    return [...navPages, ...rest]
}

const link = (p: Page) => `- [${p.title}](${ORIGIN}${hrefOf(p.path)}.md)${p.description ? `: ${p.description}` : ''}`
const loaded = (list: NavPage[]) => list.map(n => loadPage(n.path)).filter((p): p is Page => !!p)

/** The parts of the site in order: Overview, What you can control, each product, then the PTP tables. */
function parts(): { title: string; pages: NavPage[] }[] {
    const named = new Set(PRODUCTS.map(p => p.name))
    const all = sitePages()
    const rest = all.filter(n => !isTable(n.path))
    const shared = rest.filter(n => !named.has(n.product))
    return [
        { title: 'Overview', pages: shared.filter(n => n.groups[0] !== 'Functionality') },
        { title: 'What you can control', pages: shared.filter(n => n.groups[0] === 'Functionality') },
        ...PRODUCTS.map(p => ({ title: p.name, pages: rest.filter(n => n.product === p.name) })),
        { title: 'Optional', pages: all.filter(n => isTable(n.path)) },
    ].filter(part => part.pages.length)
}

export function llmsTxt(): string {
    const summary = [DEFINITION, CAMERAS, 'Four products:', ...PRODUCTS.map(p => `- ${p.name}, ${p.line}`)]
    const notes = [
        `Every page has a markdown copy: add \`.md\` to its address, or ask for the page with \`Accept: text/markdown\`. The docs' own MCP server searches and reads these pages and does not run a camera: its endpoint is \`${ORIGIN}/mcp\` (an MCP client posts to it; it is not a page), and [Build with an AI coding agent](${ORIGIN}/ai/docs.md) says how to add it. The guides in one file: ${ORIGIN}/llms-full.txt. One product in full: ${PRODUCTS.map(p => `${ORIGIN}/${p.folder}/llms-full.txt`).join(', ')}.`,
    ]
    const sections = parts().map(part => {
        const note =
            part.title === 'Optional'
                ? 'The PTP reference tables: every operation, property, event, response and format code Slate knows, one page each. Skip them unless you need a code.\n\n'
                : ''
        return `## ${part.title}\n\n${note}${loaded(part.pages).map(link).join('\n')}`
    })
    return `# Darkgrade\n\n${summary.map(l => `> ${l}`).join('\n')}\n\n${notes.join('\n\n')}\n\n${sections.join('\n\n')}\n`
}

const full = (p: Page) =>
    `# ${p.title}\nSource: ${ORIGIN}${p.href}\n\n${p.description ? `${p.description}\n\n` : ''}${markdownBody(p)}`

const linked = (title: string, note: string, pages: Page[]) =>
    pages.length ? `\n\n\n# ${title}\n\n${note}\n\n${pages.map(link).join('\n')}` : ''

/** The guides in full. The references and the PTP code tables (most of the site by size) are links, read on demand. */
export function llmsFullTxt(): string {
    const all = sitePages()
    const pages = all.filter(n => !isTable(n.path))
    const guides = loaded(pages.filter(n => !isReference(n)))
    return (
        `# Darkgrade\n\n> ${DEFINITION}\n\n${CAMERAS}\n\nThis file holds the guides in full. The references are linked at the end, and each product's pages are also in one file: ${PRODUCTS.map(p => `${ORIGIN}/${p.folder}/llms-full.txt`).join(', ')}.\n\n\n` +
        guides.map(full).join('\n\n\n') +
        linked(
            'References',
            'Every tool, command, method, setting, type and word, one page each as markdown:',
            loaded(pages.filter(isReference))
        ) +
        linked(
            'PTP reference tables',
            'Every code Slate knows, one page each as markdown:',
            loaded(all.filter(n => isTable(n.path)))
        ) +
        '\n'
    )
}

/** The folders that have a file of their own at `/<folder>/llms-full.txt`. */
export const fullTextProducts = () => PRODUCTS.map(p => p.folder)

/** How large a product's file may grow before its reference pages are linked instead of included. */
const ROOM = 250_000

/**
 * One product's pages in full, for an agent working in that product: its guides, then as much of its reference as
 * fits in 250 kB, in navigation order. Reference pages that do not fit (most of Slate's generated API reference) and
 * the PTP tables are links.
 */
export function productFullTxt(folder: string): string | null {
    const product = PRODUCTS.find(p => p.folder === folder)
    if (!product) return null
    const all = sitePages().filter(n => n.product === product.name)
    const pages = all
        .filter(n => !isTable(n.path))
        .flatMap(n => loaded([n]).map(page => ({ page, text: full(page), reference: isReference(n) })))
    let size = pages.filter(p => !p.reference).reduce((sum, p) => sum + Buffer.byteLength(p.text), 0)
    const long = new Set<string>()
    for (const p of pages.filter(p => p.reference)) {
        const bytes = Buffer.byteLength(p.text)
        if (size + bytes > ROOM) long.add(p.page.path)
        else size += bytes
    }
    const short = pages.filter(p => !long.has(p.page.path))
    return (
        `# Darkgrade ${product.name}\n\n> ${DEFINITION}\n\n${product.name} is ${product.line}\n\n${CAMERAS}\n\nEvery page: ${ORIGIN}/llms.txt. The guides for all four products: ${ORIGIN}/llms-full.txt.\n\n\n` +
        short.map(p => p.text).join('\n\n\n') +
        linked(
            'More reference',
            'Not included here for their length, one page each as markdown:',
            pages.filter(p => long.has(p.page.path)).map(p => p.page)
        ) +
        linked(
            'PTP reference tables',
            'Every code Slate knows, one page each as markdown:',
            loaded(all.filter(n => isTable(n.path)))
        ) +
        '\n'
    )
}

/** A node's words for search: cells, rows and list items kept apart, so words at their edges are not fused. */
function plain(node: unknown): string {
    const n = node as { type?: string; value?: string; children?: unknown[] }
    if (typeof n.value === 'string') return n.value
    const apart = n.type === 'tableRow' || n.type === 'table' || n.type === 'list' || n.type === 'listItem' ? ' ' : ''
    return (n.children ?? []).map(plain).join(apart)
}

/** Search sections: a page's lead and each h2/h3 under it, with the text below it. */
export interface Section {
    id: string
    href: string
    page: string
    heading?: string
    trail: string[]
    text: string
}

export function sections(page: Page): Section[] {
    const nav = navFor(page.path)
    const trail = [nav?.product, ...(nav?.groups ?? [])].filter((x): x is string => !!x)
    const tree = parse(page.body)
    tree.children = lower(tree.children, { depth: 1, step: 0, flat: true })
    const slug = slugger()
    const description = page.description ?? ''
    const out: Section[] = [{ id: page.path, href: page.href, page: page.title, trail, text: description }]
    for (const node of tree.children) {
        if (node.type === 'heading') {
            const text = toString(node)
            const id = slug(text)
            if (node.depth <= 3) {
                out.push({
                    id: `${page.path}#${id}`,
                    href: `${page.href}#${id}`,
                    page: page.title,
                    heading: text,
                    trail,
                    text: '',
                })
                continue
            }
        }
        const last = out[out.length - 1]
        if (node.type !== 'code') last.text += ' ' + plain(node)
    }
    for (const s of out) s.text = s.text.replace(/\s+/g, ' ').trim()
    // A page that opens with its own description says it once.
    const opening = out[0].text.slice(description.length).trim()
    if (description && opening.startsWith(description)) out[0].text = opening
    for (const s of out) s.text = s.text.slice(0, 1200)
    return out
}
