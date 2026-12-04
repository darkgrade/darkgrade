import { redirected, ROOT } from '@/lib/config'
import { allPaths, loadPage, resolve } from '@/lib/content'
import { describe, expect, test } from 'bun:test'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

/*
 * What a crawler that runs no JavaScript reads: the HTML each page is served as. Everything a reader reaches by
 * clicking a tab must be in it (a regression here cannot be seen in a browser), the camera list must be in it, and
 * no link in it may go through a redirect.
 *
 * The pages come from the last build (`bun run build`, then `bun test tests/html.test.ts`), or from a running
 * server when DOCS_HTML_ORIGIN names one (DOCS_HTML_ORIGIN=http://localhost:3334/docs). With neither, or with a
 * build older than the pages, the tests are skipped: they say nothing about pages that were not built.
 */

const BASE = '/docs'
const origin = process.env.DOCS_HTML_ORIGIN?.replace(/\/$/, '')
const built = join(ROOT, process.env.DOCS_DIST ?? '.next', 'server', 'app')
/** A build says something about the pages only if it is newer than every one of them and than docs.json. */
function fresh(): boolean {
    const id = join(ROOT, process.env.DOCS_DIST ?? '.next', 'BUILD_ID')
    if (!existsSync(id) || !existsSync(join(built, 'overview.html'))) return false
    const at = statSync(id).mtimeMs
    const sources = ['docs.json', ...allPaths().map(path => `${path}.mdx`)].map(file => join(ROOT, file))
    return sources.every(file => !existsSync(file) || statSync(file).mtimeMs <= at)
}
const available = Boolean(origin) || fresh()
if (!available) console.warn('tests/html.test.ts skipped: no build newer than the pages, and no DOCS_HTML_ORIGIN')

const urlOf = (path: string) => path.replace(/(^|\/)index$/, '')

const cache = new Map<string, Promise<string | null>>()
/** A page's HTML as served, or null when the build has no file for it. */
function html(path: string): Promise<string | null> {
    if (!cache.has(path))
        cache.set(
            path,
            (async () => {
                if (origin) {
                    const res = await fetch(`${origin}/${urlOf(path)}`, { headers: { accept: 'text/html' } })
                    return res.ok ? res.text() : null
                }
                const file = [`${urlOf(path)}.html`, `${path}.html`].map(f => join(built, f)).find(existsSync)
                return file ? readFileSync(file, 'utf8') : null
            })()
        )
    return cache.get(path)!
}

/** The markup a crawler indexes: no scripts (the page's data for React rides in them) and no styles. */
const markup = (page: string) =>
    page.replace(/<script\b[\s\S]*?<\/script>/g, '').replace(/<style\b[\s\S]*?<\/style>/g, '')

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }
const text = (page: string) =>
    markup(page)
        .replace(/<[^>]+>/g, '')
        .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
        .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
        .replace(/&(\w+);/g, (all, name) => ENTITIES[name] ?? all)
const squash = (s: string) => s.replace(/\s+/g, ' ').trim()

/** The code fences of a page's source, as the text between their marks. A mermaid fence is a drawing, not code. */
function fences(body: string): string[] {
    const found: string[] = []
    let open: { mark: string; lang: string; lines: string[] } | undefined
    for (const line of body.split('\n')) {
        const m = /^\s*(`{3,}|~{3,})(.*)$/.exec(line)
        if (!open) {
            if (m) open = { mark: m[1], lang: m[2].trim().split(/\s+/)[0] ?? '', lines: [] }
        } else if (m && m[1][0] === open.mark[0] && m[1].length >= open.mark.length && !m[2].trim()) {
            if (open.lang !== 'mermaid') found.push(open.lines.join('\n'))
            open = undefined
        } else open.lines.push(line)
    }
    return found
}

const TABBED = /<(CodeGroup|Tabs|RequestExample|ResponseExample)\b/
const tabbed = allPaths().filter(path => TABBED.test(loadPage(path)?.body ?? ''))

/** Runs `check` over every path, a few at a time (a dev server renders each page on request). */
async function each<T>(paths: string[], check: (path: string, page: string) => T | undefined): Promise<T[]> {
    const out: T[] = []
    const queue = [...paths]
    await Promise.all(
        Array.from({ length: 8 }, async () => {
            for (let path = queue.shift(); path !== undefined; path = queue.shift()) {
                const page = await html(path)
                const result = page === null ? undefined : check(path, page)
                if (result !== undefined) out.push(result)
            }
        })
    )
    return out
}

describe.skipIf(!available)('the HTML a crawler reads', () => {
    test('has every code example of a tabbed page, whichever tab shows first', async () => {
        expect(tabbed.length).toBeGreaterThan(0)
        const missing = await each(tabbed, (path, page) => {
            const blocks = fences(loadPage(path)!.body)
            const served = markup(page)
            const pres = served.match(/<pre\b/g)?.length ?? 0
            const words = squash(text(page))
            const absent = blocks
                .map(block => squash(block.split('\n').find(line => line.trim()) ?? ''))
                .filter(first => first && !words.includes(first))
            if (pres === blocks.length && !absent.length) return undefined
            return `${path}: ${blocks.length} fences, ${pres} <pre>${absent.length ? `; not in the HTML: ${absent.slice(0, 3).join(' | ')}` : ''}`
        })
        expect(missing).toEqual([])
    }, 120_000)

    test('marks every tab panel but one as hidden, and names each for its tab', async () => {
        const wrong = await each(tabbed, (path, page) => {
            const served = markup(page)
            const lists = served.match(/role="tablist"/g)?.length ?? 0
            const tabs = served.match(/role="tab"/g)?.length ?? 0
            const panels = served.match(/<div[^>]*role="tabpanel"[^>]*>/g) ?? []
            const showing = panels.filter(panel => !/\shidden(=""|\s|>)/.test(panel)).length
            const labelled = panels.every(panel => /aria-labelledby="[^"]+"/.test(panel))
            return tabs === panels.length && showing === lists && labelled
                ? undefined
                : `${path}: ${lists} tab lists, ${tabs} tabs, ${panels.length} panels, ${showing} showing`
        })
        expect(wrong).toEqual([])
    }, 120_000)

    test('lists every camera on the compatibility page', async () => {
        const path = 'slate/getting_started/camera-compatibility'
        const page = await html(path)
        expect(page).not.toBeNull()
        const served = markup(page!)
        expect(served).toContain('ILCE-7M4')
        const total = Number(/<CameraFilter\s+total=\{(\d+)\}/.exec(loadPage(path)!.body)?.[1])
        expect(total).toBeGreaterThan(0)
        expect(served.match(/data-camera="/g)?.length).toBe(total)
    }, 120_000)

    test('links to no address that redirects or is not there', async () => {
        const home = redirected('/') === '/' ? null : redirected('/')
        const bad = new Map<string, string>()
        await each(allPaths(), (path, page) => {
            for (const [, href] of markup(page).matchAll(/<a\b[^>]*\shref="([^"]+)"/g)) {
                if (href !== BASE && !href.startsWith(`${BASE}/`)) {
                    // A link that leaves out the base path leaves the docs: every internal link carries it.
                    if (href.startsWith('/') && !href.startsWith('//')) bad.set(href, `${path}: outside ${BASE}`)
                    continue
                }
                const target = href.slice(BASE.length).split(/[?#]/)[0]
                const slug = target.split('/').filter(Boolean)
                if (!slug.length) bad.set(href, `${path}: redirects to the first page${home ? ` (${home})` : ''}`)
                else if (/\.[a-z0-9]{2,5}$/i.test(target) || slug[0] === '_next' || slug[0] === 'mcp') continue
                else if (redirected(target) !== target) bad.set(href, `${path}: redirects to ${redirected(target)}`)
                else if (target !== target.toLowerCase()) bad.set(href, `${path}: redirects to its lower-case address`)
                else if (!resolve(slug)) bad.set(href, `${path}: no such page`)
            }
            return undefined
        })
        expect([...bad].map(([href, why]) => `${href} (${why})`)).toEqual([])
    }, 120_000)
})
