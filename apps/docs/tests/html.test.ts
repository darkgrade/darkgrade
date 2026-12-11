import { knownIcon } from '@/components/icon'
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

    test('hides every tab panel but one until found, and names each for its tab', async () => {
        const wrong = await each(tabbed, (path, page) => {
            const served = markup(page)
            const lists = served.match(/role="tablist"/g)?.length ?? 0
            const tabs = served.match(/role="tab"/g)?.length ?? 0
            const panels = served.match(/<[a-z-]+\b[^>]*role="tabpanel"[^>]*>/g) ?? []
            // `hidden="until-found"` and nothing else: a plain `hidden` is out of reach of find-in-page and of a
            // link to a piece of text, and a class or style on the panel could give a hidden panel a box.
            const hidden = panels.filter(panel => /\shidden="until-found"/.test(panel)).length
            const showing = panels.filter(panel => !/\shidden\b/.test(panel)).length
            const bare = panels.every(panel => !/\s(class|style)=/.test(panel))
            const labelled = panels.every(panel => /aria-labelledby="[^"]+"/.test(panel))
            return tabs === panels.length && showing === lists && hidden === panels.length - lists && bare && labelled
                ? undefined
                : `${path}: ${lists} tab lists, ${tabs} tabs, ${panels.length} panels, ${showing} showing, ${hidden} hidden until found`
        })
        expect(wrong).toEqual([])
    }, 120_000)

    test('writes steps as a numbered list, each titled step a heading with its own address', async () => {
        const stepped = allPaths().filter(path => /<Steps\b/.test(loadPage(path)?.body ?? ''))
        expect(stepped.length).toBeGreaterThan(0)
        const wrong = await each(stepped, (path, page) => {
            const body = loadPage(path)!.body
            const lists = body.match(/<Steps\b/g)?.length ?? 0
            const steps = body.match(/<Step\b/g)?.length ?? 0
            const titled = body.match(/<Step\b[^>]*\stitle=/g)?.length ?? 0
            const served = markup(page)
            const ols = served.match(/<ol\b[^>]*class="steps\b/g)?.length ?? 0
            const items = served.match(/<li\b[^>]*class="step\b/g)?.length ?? 0
            const headings = served.match(/<h[2-6]\b(?=[^>]*\sid="[^"]+")[^>]*class="step-title\b/g)?.length ?? 0
            return ols === lists && items === steps && headings === titled
                ? undefined
                : `${path}: ${lists} <Steps> as ${ols} <ol>, ${steps} <Step> as ${items} <li>, ${titled} titles as ${headings} headings`
        })
        expect(wrong).toEqual([])
    }, 120_000)

    test('gives no two elements of a page the same id', async () => {
        const twice = await each(allPaths(), (path, page) => {
            const seen = new Set<string>()
            const again = new Set<string>()
            for (const [, id] of markup(page).matchAll(/<[a-z][^>]*\sid="([^"]*)"/g))
                (seen.has(id) ? again : seen).add(id)
            return again.size ? `${path}: ${[...again].join(', ')}` : undefined
        })
        expect(twice).toEqual([])
    }, 120_000)

    test('sends the script in <head> as text, not as a reference to code still to load', async () => {
        // Hydration waits inside <head> for such a reference, and on a slow connection React loses its place there
        // and redraws the page (error 418). A value from a 'use client' file is sent as one: keep it in lib/.
        const page = (await html('overview'))!
        const head =
            /\\"head\\",null,\{\\"children\\":\[\\"\$\\",\\"script\\",null,\{\\"dangerouslySetInnerHTML\\":\{\\"__html\\":\\"(.{12})/.exec(
                page
            )
        expect(head?.[1]).toBe('(function(){')
    })

    test('skips no heading level, and names the rows of a table with nothing in its corner', async () => {
        const wrong = await each(allPaths(), (path, page) => {
            const served = markup(page)
            const levels = [...served.matchAll(/<h([1-6])\b/g)].map(match => Number(match[1]))
            const skipped = levels.filter((level, index) => index > 0 && level > levels[index - 1] + 1).length
            // A table whose head opens with an empty cell is read across: each row's first cell heads it.
            const unnamed = [...served.matchAll(/<table\b[\s\S]*?<\/table>/g)]
                .filter(([table]) => /<thead><tr><td\b[^>]*><\/td>/.test(table))
                .flatMap(([table]) => table.split('<tbody>')[1]?.match(/<tr\b[^>]*><td\b[^>]*>/g) ?? [])
                .filter(cell => !cell.includes('role="rowheader"')).length
            return skipped || unnamed ? `${path}: ${skipped} skipped levels, ${unnamed} unnamed rows` : undefined
        })
        expect(wrong).toEqual([])
    }, 120_000)

    test('breaks no name with a tag, and heads no column with an empty header cell', async () => {
        const wrong = await each(allPaths(), (path, page) => {
            const served = markup(page)
            const breaks = served.match(/<wbr\b/g)?.length ?? 0
            const empty = served.match(/<th\b[^>]*>\s*<\/th>/g)?.length ?? 0
            return breaks || empty ? `${path}: ${breaks} <wbr>, ${empty} empty <th>` : undefined
        })
        expect(wrong).toEqual([])
    }, 120_000)

    test('lists every camera on the compatibility page', async () => {
        const path = 'slate/getting_started/camera-compatibility'
        const page = await html(path)
        expect(page).not.toBeNull()
        const served = markup(page!)
        expect(served).toContain('ILCE-7M4')
        // The list is the page's own: every model named in a <CameraSeries> is a chip in the HTML.
        const total = [...loadPage(path)!.body.matchAll(/<CameraSeries[^>]*\smodels="([^"]*)"/g)]
            .flatMap(([, models]) => models.split('|'))
            .filter(model => model.trim()).length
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

/*
 * Icons are drawn from a short list (components/icon.tsx), not from all of Lucide, so a name outside it would draw
 * a plain circle. This reads the sources, so it runs with or without a build.
 */
describe('the icons the pages name', () => {
    const named = new Map<string, string>()
    const collect = (value: unknown, where: string) => {
        if (Array.isArray(value)) value.forEach(item => collect(item, where))
        else if (value && typeof value === 'object')
            for (const [key, inner] of Object.entries(value))
                if (key === 'icon' && typeof inner === 'string') named.set(inner, where)
                else collect(inner, where)
    }
    collect(JSON.parse(readFileSync(join(ROOT, 'docs.json'), 'utf8')), 'docs.json')
    for (const path of allPaths())
        for (const [, name] of (loadPage(path)?.body ?? '').matchAll(/<[A-Z]\w*\b[^>]*?\sicon="([^"]+)"/g))
            named.set(name, `${path}.mdx`)

    test('are all drawn', () => {
        expect(named.size).toBeGreaterThan(0)
        const unknown = [...named].filter(([name]) => !knownIcon(name)).map(([name, where]) => `${name} (${where})`)
        expect(unknown).toEqual([])
    })
})
