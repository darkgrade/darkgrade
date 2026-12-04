// What a search engine reads on each page the sitemap lists: the head and the JSON-LD. By default the pages are the
// prerendered HTML of the last `next build` (.next/server/app); with SEO_ORIGIN=http://localhost:3335 they are fetched
// from a running server instead, as a crawler that does not run JavaScript. Without either there is nothing to read
// and the tests are skipped: run `bun run build` first. A build older than the source is not read either.
import { beforeAll, describe, expect, test } from 'bun:test'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import sitemap from '../app/sitemap'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const SITE = 'https://darkgrade.com'
const BUILT = join(ROOT, '.next', 'server', 'app')
const ORIGIN = process.env.SEO_ORIGIN?.replace(/\/$/, '')
/** Google reads the first 2 MB of a page and Brave drops a page over 2 MB; this leaves room. */
const MAX_BYTES = 1_500_000
/** A crawler that does not run JavaScript (next.config.js htmlLimitedBots), so a server puts the metadata in <head>. */
const CRAWLER = 'Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)'

process.chdir(ROOT)
const urls = sitemap().map(entry => entry.url)
const path = (url: string) => url.slice(SITE.length) || '/'
const built = (url: string) => join(BUILT, path(url) === '/' ? 'index.html' : `${path(url).slice(1)}.html`)
/** A build says something about the pages only if it holds every listed page and is newer than the site's source. */
function fresh(): boolean {
    const id = join(ROOT, '.next', 'BUILD_ID')
    if (!existsSync(id) || !urls.every(url => existsSync(built(url)))) return false
    const at = statSync(id).mtimeMs
    const sources = (readdirSync(join(ROOT, 'app'), { recursive: true }) as string[])
        .filter(file => /\.tsx?$/.test(file))
        .map(file => join('app', file))
    return [...sources, 'next.config.js'].every(file => statSync(join(ROOT, file)).mtimeMs <= at)
}
const available = Boolean(ORIGIN) || fresh()
if (!available)
    console.warn('seo: no SEO_ORIGIN and no build newer than the source; run `bun run build` first. Skipping.')

async function read(url: string): Promise<string> {
    if (ORIGIN) {
        const response = await fetch(`${ORIGIN}${path(url)}`, { headers: { 'User-Agent': CRAWLER } })
        expect(response.status, url).toBe(200)
        return response.text()
    }
    return readFileSync(built(url), 'utf8')
}

type Tag = Record<string, string>
const tags = (html: string, name: string): Tag[] =>
    [...html.matchAll(new RegExp(`<${name}\\s([^>]*)>`, 'g'))].map(([, attributes]) =>
        Object.fromEntries([...attributes.matchAll(/([\w:-]+)="([^"]*)"/g)].map(([, key, value]) => [key, value]))
    )
const head = (html: string) => html.slice(html.indexOf('<head'), html.indexOf('</head>'))
const meta = (html: string, key: string) =>
    tags(head(html), 'meta')
        .filter(tag => tag.property === key || tag.name === key)
        .map(tag => tag.content)
const jsonLd = (html: string): string[] =>
    [...html.matchAll(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)].map(([, body]) => body)

/** Every object in a JSON-LD document, however deep. */
function* nodes(value: unknown): Generator<Record<string, unknown>> {
    if (Array.isArray(value)) for (const item of value) yield* nodes(item)
    else if (value && typeof value === 'object') {
        yield value as Record<string, unknown>
        for (const item of Object.values(value)) yield* nodes(item)
    }
}
const isReference = (node: Record<string, unknown>) => Object.keys(node).length === 1 && typeof node['@id'] === 'string'

/** The four product pages, each the main entity's own page. */
const PRODUCT_PAGES = ['/studio', '/mcp', '/cli', '/slate']

const pages = new Map<string, string>()
/** Every @id some listed page describes (more than a bare reference to it). */
const described = new Set<string>()

beforeAll(async () => {
    if (!available) return
    for (const url of urls) pages.set(url, await read(url))
    for (const html of pages.values())
        for (const block of jsonLd(html))
            try {
                for (const node of nodes(JSON.parse(block)))
                    if (typeof node['@id'] === 'string' && !isReference(node)) described.add(node['@id'])
            } catch {
                // The page's own test reports a block that does not parse.
            }
})

test('the sitemap lists the home page and nothing twice', () => {
    expect(urls).toContain(SITE)
    expect(new Set(urls).size).toBe(urls.length)
})

describe.skipIf(!available).each(urls)('%s', url => {
    const html = () => pages.get(url)!

    test('has one <title>, and it is inside <head>', () => {
        expect(head(html()).match(/<title>/g)).toHaveLength(1)
        expect(html().indexOf('<title>')).toBeLessThan(html().indexOf('</head>'))
    })

    test('names itself as canonical, and og:url agrees', () => {
        const canonical = tags(head(html()), 'link')
            .filter(tag => tag.rel === 'canonical')
            .map(tag => tag.href)
        expect(canonical).toEqual([url])
        expect(meta(html(), 'og:url')).toEqual([url])
    })

    test('has the same title for og and twitter', () => {
        const [title] = meta(html(), 'og:title')
        expect(title).toBeTruthy()
        expect(meta(html(), 'twitter:title')).toEqual([title])
    })

    test('never says noindex', () => {
        // Brave's discovery drops a page on the string anywhere in it, not only in the robots tag.
        expect(html().toLowerCase()).not.toContain('noindex')
    })

    test('has one JSON-LD block that parses, whose references resolve', () => {
        const blocks = jsonLd(html())
        expect(blocks).toHaveLength(1)
        const references = [...nodes(JSON.parse(blocks[0]))].filter(isReference).map(node => node['@id'] as string)
        expect(references.filter(id => !described.has(id))).toEqual([])
    })

    test('states every node its JSON-LD points at, the site and the organization by name', () => {
        const graph = [...nodes(JSON.parse(jsonLd(html())[0]))]
        const stated = new Map(graph.filter(node => !isReference(node)).map(node => [node['@id'], node]))
        const pointers = graph.filter(isReference).map(node => node['@id'])
        expect(pointers.filter(id => !stated.has(id))).toEqual([])
        expect(stated.get(`${SITE}/#organization`)).toMatchObject({ '@type': 'Organization', name: 'Darkgrade' })
        expect(stated.get(`${SITE}/#website`)).toMatchObject({ '@type': 'WebSite', name: 'Darkgrade' })
    })

    // The home page is the trail's root and has none of its own.
    if (url !== SITE)
        test('names itself in a word or two as the second step of its breadcrumb', () => {
            const trails = [...nodes(JSON.parse(jsonLd(html())[0]))].filter(node => node['@type'] === 'BreadcrumbList')
            expect(trails).toHaveLength(1)
            const [first, second] = trails[0].itemListElement as { name: string; item: string }[]
            expect(first).toMatchObject({ name: 'Darkgrade', item: `${SITE}/` })
            expect(second.item).toBe(url)
            expect(second.name.split(/\s+/).length).toBeLessThanOrEqual(2)
        })

    if (PRODUCT_PAGES.includes(path(url)))
        test('is the page its product node gives as its url', () => {
            const id = `${SITE}/#${path(url).slice(1)}`
            const graph = [...nodes(JSON.parse(jsonLd(html())[0]))]
            expect(graph.find(node => node['@id'] === id && !isReference(node))?.url).toBe(url)
            expect(graph.find(node => node['@id'] === `${url}#webpage`)?.mainEntity).toEqual({ '@id': id })
        })

    test(`is under ${MAX_BYTES.toLocaleString('en-US')} bytes`, () => {
        expect(Buffer.byteLength(html())).toBeLessThan(MAX_BYTES)
    })

    test('declares every og:image as 1200 by 630', () => {
        const images = meta(html(), 'og:image')
        expect(images.length).toBeGreaterThan(0)
        expect(meta(html(), 'og:image:width')).toEqual(images.map(() => '1200'))
        expect(meta(html(), 'og:image:height')).toEqual(images.map(() => '630'))
    })
})
