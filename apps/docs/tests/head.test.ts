import { generateMetadata, generateStaticParams } from '@/app/[[...slug]]/page'
import { ORIGIN } from '@/lib/config'
import { allPaths, loadPage, orderedPages, type Page } from '@/lib/content'
import { firstPublished, lastModified, longDate } from '@/lib/dates'
import {
    CARD_ROOM,
    cardHeight,
    cardText,
    documentTitle,
    fitsResult,
    headTitle,
    ORGANIZATION,
    pageGraph,
    PRODUCTS,
    scriptJson,
    TITLE_MAX,
    trail,
} from '@/lib/jsonld'
import { describe, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
// The main site's own statement of the company and the products: the docs' copy must equal it.
import { ORGANIZATION as SITE_ORGANIZATION, SOFTWARE as SITE_SOFTWARE } from '../../darkgrade.com/app/components/jsonld'

// What a search engine reads in a page's head: its title, its address, its dates and its JSON-LD. The first group
// asks the code that writes them, for every page, with no build. The second reads the HTML itself: a production
// build's (.next/server/app, when it is newer than the code that writes heads), or a running server's when
// DOCS_HEAD_URL names one (DOCS_HEAD_URL=http://localhost:3334/docs bun test tests/head.test.ts).

type Node = Record<string, unknown> & { '@id'?: string; '@type': string | string[] }
const pages = allPaths()
    .map(loadPage)
    .filter((p): p is Page => !!p)
const url = (page: Page) => `${ORIGIN}${page.href}`
const sitemap = new Set(orderedPages().map(url))
const graphOf = (page: Page) => (JSON.parse(scriptJson(pageGraph(page))) as { '@graph': Node[] })['@graph']
const typed = (graph: Node[], type: string) => graph.find(n => [n['@type']].flat().includes(type))
/** @ids stated on darkgrade.com's home page, which a docs page may point at without restating. */
const ELSEWHERE = new Set(['https://darkgrade.com/#website', ...PRODUCTS.map(p => p.node['@id'])])
const HOME = 'overview/index'
const SUFFIX = ' | Darkgrade Docs'
const MAX_BYTES = 1_500_000

/** Every `{"@id": …}` that is only a pointer (nothing but the @id) anywhere in a graph. */
function references(value: unknown, out: string[] = []): string[] {
    if (Array.isArray(value)) value.forEach(v => references(v, out))
    else if (value && typeof value === 'object') {
        const keys = Object.keys(value)
        if (keys.length === 1 && keys[0] === '@id') out.push((value as { '@id': string })['@id'])
        else Object.values(value).forEach(v => references(v, out))
    }
    return out
}

function checkGraph(page: Page, graph: Node[]) {
    const where = page.path
    const own = url(page)
    const ids = new Set(graph.map(n => n['@id']).filter(Boolean))
    for (const ref of references(graph)) expect(ids.has(ref) || ELSEWHERE.has(ref), `${where}: ${ref}`).toBe(true)
    // /docs is a redirect: nothing in a page's markup names it.
    const text = JSON.stringify(graph)
    expect(text.includes(`"${ORIGIN}"`) || text.includes(`"${ORIGIN}/"`), `${where} names /docs`).toBe(false)
    expect(/"(license|offers|aggregateRating|review)"/.test(text), `${where} claims`).toBe(false)

    const crumbs = typed(graph, 'BreadcrumbList')?.itemListElement as
        { position: number; name: string; item: string }[] | undefined
    if (page.path === HOME) expect(crumbs, 'the first page is the root').toBeUndefined()
    else {
        expect(crumbs, `${where} has a trail`).toBeDefined()
        // Docs, then the page; a product's pages have the product between (its first page is the product's step).
        expect(crumbs!.length, where).toBeGreaterThanOrEqual(2)
        expect(
            crumbs!.map(c => c.position),
            where
        ).toEqual(crumbs!.map((_, i) => i + 1))
        expect(crumbs![0], where).toMatchObject({ name: 'Docs', item: `${ORIGIN}/overview` })
        expect(crumbs!.at(-1)!.item, where).toBe(own)
        for (const c of crumbs!) expect(sitemap.has(c.item), `${where}: ${c.item} is not a page`).toBe(true)
        expect((typed(graph, 'WebPage')!.breadcrumb as Node)['@id'], where).toBe(`${own}#breadcrumb`)
    }

    const article = typed(graph, 'Article')!
    expect(article, where).toMatchObject({
        headline: headTitle(page),
        image: expect.stringContaining(`${ORIGIN}/og?path=`),
        author: { '@id': ORGANIZATION['@id'], url: ORGANIZATION.url },
        publisher: { '@id': ORGANIZATION['@id'] },
        inLanguage: 'en',
    })
    // Dates come from git; a page not committed yet has none, on the page or in its markup.
    if (lastModified(page.path)) {
        expect(article.dateModified, where).toBe(lastModified(page.path)!)
        expect(article.datePublished, where).toBe(firstPublished(page.path)!)
        expect(Date.parse(article.datePublished as string), where).toBeLessThanOrEqual(
            Date.parse(article.dateModified as string)
        )
    } else expect(article.dateModified, where).toBeUndefined()
}

describe('every page, as the code writes its head', () => {
    test('titles are unique, say what the page is about, and whose docs these are where that fits', () => {
        const seen = new Map<string, string>()
        const long: string[] = []
        for (const page of pages) {
            const title = documentTitle(page)
            expect(seen.get(title), `${page.path} shares its title "${title}"`).toBeUndefined()
            seen.set(title, page.path)
            // A search result cuts a title off after about 60 characters: one that has room says whose docs
            // these are, and one that has not (a name over 43 characters) stands alone, never cut mid-suffix.
            const own = headTitle(page)
            const roomy = fitsResult(`${own}${SUFFIX}`)
            if (/Darkgrade docs/i.test(own)) expect(title, page.path).toBe(own)
            else expect(title, page.path).toBe(roomy ? `${own}${SUFFIX}` : own)
            // 43 characters of its own is the most a title with the suffix has; a wide one has fewer.
            if (title.endsWith(SUFFIX)) expect(own.length, page.path).toBeLessThanOrEqual(TITLE_MAX - SUFFIX.length)
            if (title.length > TITLE_MAX) long.push(`${page.path} (${title.length}): ${title}`)
            // "Focus | Darkgrade Docs" names neither a product nor a topic.
            expect(own.trim().split(/\s+/).length, `${page.path}: "${title}"`).toBeGreaterThan(1)
        }
        // A title has 60 characters: shorten the page's seoTitle.
        expect(long).toEqual([])
    })

    test('descriptions are there and unique', () => {
        const seen = new Map<string, string>()
        for (const page of pages) {
            expect(page.description, `${page.path} has no description`).toBeTruthy()
            expect(seen.get(page.description!), `${page.path} shares its description`).toBeUndefined()
            seen.set(page.description!, page.path)
        }
    })

    test('a description is as long as a search result shows whole: 100 to 160 characters', () => {
        const wrong = pages.filter(page => page.description!.length < 100 || page.description!.length > 160)
        expect(wrong.map(page => `${page.path}: ${page.description!.length}`)).toEqual([])
    })

    test('the FAQ states each of its questions with its answer', () => {
        const page = loadPage('overview/faq')!
        const webPage = typed(graphOf(page), 'FAQPage')!
        expect(webPage['@id']).toBe(`${url(page)}#webpage`)
        const stated = webPage.mainEntity as { '@type': string; name: string; acceptedAnswer: { text: string } }[]
        const asked = [...page.body.matchAll(/^## (.+\?)$/gm)].map(match => match[1])
        expect(asked.length).toBeGreaterThan(20)
        expect(stated.map(question => question.name)).toEqual(asked)
        for (const question of stated) {
            expect(question['@type']).toBe('Question')
            expect(question.acceptedAnswer.text.length, question.name).toBeGreaterThan(40)
            expect(question.acceptedAnswer.text, question.name).not.toMatch(/[\[\]<>]|\]\(/)
        }
        expect(typed(graphOf(loadPage('overview/help')!), 'FAQPage')).toBeUndefined()
    })

    test('one address a page, the same in the canonical, the share card and the sitemap', async () => {
        const params = generateStaticParams()
        expect(params.length).toBe(pages.length)
        expect(params.some(p => p.slug.at(-1) === 'index')).toBe(false)
        for (const page of pages) {
            const slug = page.href.split('/').filter(Boolean)
            const meta = await generateMetadata({ params: Promise.resolve({ slug }) })
            expect(meta.alternates?.canonical, page.path).toBe(url(page))
            expect(meta.openGraph?.url, page.path).toBe(url(page))
            expect(sitemap.has(url(page)), `${page.path} is not in the sitemap`).toBe(true)
            expect(meta.title, page.path).toEqual({ absolute: documentTitle(page) })
            expect(meta.openGraph?.title, page.path).toBe(headTitle(page))
            expect(meta.openGraph, page.path).toMatchObject({ type: 'article', siteName: 'Darkgrade Docs' })
            expect(meta.twitter, page.path).toMatchObject({ site: '@darkgradehq', title: headTitle(page) })
            // The plain tag for every engine, and Google's own beside it.
            expect(meta.robots, page.path).toEqual({
                'max-image-preview': 'large',
                googleBot: { 'max-image-preview': 'large' },
            })
        }
    })

    test('the markup parses, points only at what exists, and its trail and dates are true', () => {
        for (const page of pages) checkGraph(page, graphOf(page))
    })

    test('a trail step is a page: a product, a folder with a page of its own, then the page', () => {
        const names = (path: string) => trail(loadPage(path)!).map(c => c.name)
        const called = (path: string) => loadPage(path)!.sidebarTitle ?? loadPage(path)!.title
        expect(names('studio/connect')).toEqual(['Docs', 'Studio', called('studio/connect')])
        expect(names('studio/index')).toEqual(['Docs', 'Studio'])
        expect(names('slate/ptp-reference/datatype-definitions')).toEqual([
            'Docs',
            'Slate',
            'PTP reference',
            loadPage('slate/ptp-reference/datatype-definitions')!.title,
        ])
        for (const page of pages) {
            const product = PRODUCTS.find(p => p.folder === page.path.split('/')[0])
            if (product && trail(page).some(c => c.name === product.name) && !product.landing.includes(page.path))
                expect(trail(page).length, page.path).toBeGreaterThanOrEqual(3)
        }
    })

    test('a trail names one product at most, by its short name, and the page as the sidebar does', () => {
        const landings = new Set(PRODUCTS.map(p => `${ORIGIN}${loadPage(p.landing.find(loadPage)!)!.href}`))
        for (const page of pages) {
            const crumbs = trail(page)
            expect(crumbs.filter(c => landings.has(c.item)).length, page.path).toBeLessThanOrEqual(1)
            // A product's step is "Slate", never its first page's heading.
            for (const product of PRODUCTS)
                expect(
                    crumbs.map(c => c.name),
                    page.path
                ).not.toContain(product.node.name)
        }
        const names = (path: string) => trail(loadPage(path)!).map(c => c.name)
        // A page for all four products that lives in Slate's folder is not filed under Slate.
        expect(names('slate/getting_started/camera-compatibility')).toEqual(['Docs', 'Camera compatibility'])
        expect(names('slate/getting_started/vocabulary')).toEqual(['Docs', 'Vocabulary'])
        // A page in MCP's folder that Slate's sidebar lists is under Slate alone.
        const agents = loadPage('ai/docs')!
        expect(names('ai/docs')).toEqual(['Docs', 'Slate', agents.sidebarTitle ?? agents.title])
        // The last step is the sidebar's name for the page, so a longer heading does not lengthen the trail;
        // a page named for its group there ("Standard" under Events) keeps its title.
        for (const page of pages) {
            // The first page is the root, and a product's first page is the product's step.
            const last = trail(page).at(-1)?.name
            if (!last || page.path === HOME || PRODUCTS.some(p => p.name === last)) continue
            expect([page.sidebarTitle, page.title], page.path).toContain(last)
        }
        const standard = loadPage('slate/ptp-reference/event-definitions')!
        expect(names(standard.path).at(-1)).toBe(standard.title)
    })

    test('the share card has room for its words: the title, and the description cut to what fits under it', () => {
        for (const page of pages) {
            const { main, sub } = cardText(page)
            // Taller than this and the logo and the address line are pushed off the card (app/og/route.tsx).
            expect(cardHeight(main, sub), `${page.path}: "${main}" + ${sub?.length ?? 0}`).toBeLessThanOrEqual(
                CARD_ROOM
            )
            expect([page.title, page.sidebarTitle], page.path).toContain(main)
            if (!sub) continue
            // What is kept is the description's own words from its start, cut between words.
            const kept = sub.replace(/…$/, '')
            expect(page.description!.startsWith(kept), `${page.path}: ${sub}`).toBe(true)
            if (sub !== page.description) expect(/[\s.,;:!?]/.test(page.description![kept.length]), sub).toBe(true)
        }
        // The estimate counts lines: a long title leaves less room, and a description is never cut mid-word.
        const long = 'Set shutter speed, aperture and ISO on a Sony, Canon or Nikon camera from your computer. '
        const page = { ...loadPage('studio/connect')!, title: 'Connect', description: long.repeat(4).trim() }
        const short = cardText(page).sub!
        const under = cardText({ ...page, title: 'Control a Canon camera from your own computer today' }).sub!
        expect(short.length).toBeLessThan(page.description.length)
        expect(under.length).toBeLessThan(short.length)
        const four = 'Darkgrade Studio compared with Imaging Edge, EOS Utility and NX Tether'
        expect(cardText({ ...page, title: four }).sub).toBeUndefined()
        // A title too long for the card by itself gives way to the sidebar's name for the page.
        expect(cardText({ ...page, title: `${four} for tethered shooting on a Mac` }).main).toBe(page.sidebarTitle!)
    })

    test('the company and the products are stated exactly as on darkgrade.com', () => {
        expect(ORGANIZATION).toEqual(SITE_ORGANIZATION as typeof ORGANIZATION)
        expect(PRODUCTS.map(p => p.node)).toEqual(SITE_SOFTWARE as never)
        for (const product of PRODUCTS) {
            const path = product.landing.find(loadPage)!
            const graph = graphOf(loadPage(path)!)
            // The docs page that introduces a product is about it, and the node gives that page as its address
            // (darkgrade.com/studio and the other three redirect here).
            expect(typed(graph, 'WebPage')!.about, path).toEqual({ '@id': product.node['@id'] })
            expect(typed(graph, 'WebPage')!.mainEntity, path).toBeUndefined()
            expect(product.node.url, path).toMatch(/^https:\/\/darkgrade\.com\/docs\/(studio|ai|cli|slate)$/)
            expect(
                graph.find(n => n['@id'] === product.node['@id']),
                path
            ).toEqual(product.node as never)
            // Any other page of the product points at it, and does not restate it.
            const other = pages.find(p => p.path.startsWith(`${product.folder}/`) && p.path !== path)!
            const others = graphOf(other)
            if (typed(others, 'Article')!.about) {
                // Named where it is pointed at, so the pointer says something by itself.
                expect(typed(others, 'Article'), other.path).toMatchObject({
                    about: { '@id': product.node['@id'], name: product.node.name },
                    articleSection: product.name,
                })
                expect(
                    others.some(n => n['@id'] === product.node['@id']),
                    other.path
                ).toBe(false)
            }
        }
        const site = typed(graphOf(loadPage(HOME)!), 'WebSite')!
        expect(site).toMatchObject({ '@id': `${ORIGIN}#website`, name: 'Darkgrade Docs', url: `${ORIGIN}/overview` })
    })
})

describe('dates from git (scripts/dates.ts)', () => {
    test('a commit that only moves whitespace changes no date, and a later edit does', () => {
        const repo = mkdtempSync(join(tmpdir(), 'docs-dates-'))
        const git = (args: string[], date: string) =>
            execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
                cwd: repo,
                env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
                stdio: 'ignore',
            })
        const run = () => {
            execFileSync('bun', [join(import.meta.dir, '../scripts/dates.ts')], {
                env: { ...process.env, DOCS_DATES_ROOT: repo, DOCS_DATES_OUT: join(repo, 'out.json') },
                stdio: 'ignore',
            })
            return JSON.parse(readFileSync(join(repo, 'out.json'), 'utf8')).page as Record<string, string>
        }
        try {
            git(['init', '-q'], '')
            writeFileSync(join(repo, 'page.mdx'), '---\ntitle: A\n---\n\nOne line.\nAnother line.\n')
            git(['add', '.'], '')
            git(['commit', '-qm', 'write'], '2026-01-05T10:00:00+00:00')
            writeFileSync(join(repo, 'page.mdx'), '---\ntitle: A\n---\n\n\nOne  line.\n\nAnother line.\n')
            git(['commit', '-qam', 'format'], '2026-02-06T10:00:00+00:00')
            expect(run()).toEqual({ published: '2026-01-05T10:00:00Z', modified: '2026-01-05T10:00:00Z' })
            writeFileSync(join(repo, 'page.mdx'), '---\ntitle: A\n---\n\nOne line.\nA new line.\n')
            git(['commit', '-qam', 'edit'], '2026-03-07T10:00:00-07:00')
            expect(run()).toEqual({ published: '2026-01-05T10:00:00Z', modified: '2026-03-07T10:00:00-07:00' })
        } finally {
            rmSync(repo, { recursive: true, force: true })
        }
    })

    test('the day shown is the day the date names', () => {
        expect(longDate('2026-12-03T21:29:12-07:00')).toBe('3 December 2026')
        expect(longDate('2026-01-31T23:59:59Z')).toBe('31 January 2026')
    })
})

// ---- The HTML itself ----

const BUILT = join(process.cwd(), '.next/server/app')
const SERVER = process.env.DOCS_HEAD_URL?.replace(/\/$/, '')
/** A build older than the code that writes heads says nothing about that code. */
const fresh = () => {
    const built = join(process.cwd(), '.next/BUILD_ID')
    if (!existsSync(built) || !existsSync(join(BUILT, 'overview.html'))) return false
    const sources = ['app/[[...slug]]/page.tsx', 'lib/jsonld.ts', 'lib/dates.ts', 'docs.json']
    return sources.every(f => statSync(join(process.cwd(), f)).mtimeMs <= statSync(built).mtimeMs)
}
const source = SERVER ? 'server' : fresh() ? 'build' : null

async function html(page: Page): Promise<string | null> {
    if (source === 'server') {
        // Read as Googlebot reads: a running server may stream the head's tags into the body for a browser, and
        // must not for a crawler.
        const res = await fetch(`${SERVER}${page.href}`, {
            headers: {
                accept: 'text/html',
                'user-agent': 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
            },
        })
        expect(res.status, page.path).toBe(200)
        return res.text()
    }
    const file = join(BUILT, `${page.href.slice(1)}.html`)
    return existsSync(file) ? readFileSync(file, 'utf8') : null
}
const decode = (s: string) =>
    s
        .replace(/&#x27;|&#39;/g, "'")
        .replace(/&quot;/g, '"')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&')
const meta = (doc: string, key: string) =>
    doc.match(new RegExp(`<meta (?:property|name)="${key}" content="([^"]*)"`))?.[1]

function checkHtml(page: Page, doc: string) {
    const where = page.path
    // A production build is what a crawler downloads; a dev server's HTML carries the dev tools and is larger.
    if (source === 'build')
        expect(Buffer.byteLength(doc), `${where} is too large to index whole`).toBeLessThan(MAX_BYTES)
    // A dev server streams a page's own tags after the shell; a build, which is what is deployed, must not.
    const head = source === 'build' ? doc.slice(0, doc.indexOf('</head>')) : doc
    const titles = [...doc.matchAll(/<title>([^<]*)<\/title>/g)].map(m => decode(m[1]))
    expect(titles, where).toEqual([documentTitle(page)])
    expect(head.includes('<title>'), `${where}: <title> comes after </head>`).toBe(true)
    expect(head.includes('rel="canonical"'), `${where}: the canonical comes after </head>`).toBe(true)
    const canonical = head.match(/<link rel="canonical" href="([^"]*)"/)?.[1]
    expect(canonical, where).toBe(url(page))
    expect(meta(head, 'og:url'), where).toBe(canonical!)
    expect(decode(meta(head, 'og:title') ?? ''), where).toBe(headTitle(page))
    expect(meta(head, 'og:type'), where).toBe('article')
    expect(meta(head, 'twitter:site'), where).toBe('@darkgradehq')

    const blocks = [...doc.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
    expect(blocks.length, `${where}: one JSON-LD block`).toBe(1)
    const graph = (JSON.parse(blocks[0][1]) as { '@graph': Node[] })['@graph']
    checkGraph(page, graph)

    // The trail a reader sees is the trail the markup states.
    const stated = ((typed(graph, 'BreadcrumbList')?.itemListElement ?? []) as { name: string }[]).map(c => c.name)
    const nav = doc.match(/<nav aria-label="Breadcrumb"[\s\S]*?<\/nav>/)?.[0] ?? ''
    const shown = [...nav.matchAll(/<(?:a|span)(?![^>]*aria-hidden)[^>]*>([^<]+)<\/(?:a|span)>/g)].map(m =>
        decode(m[1])
    )
    expect(shown, where).toEqual(stated)

    // The date a reader sees is the markup's, to the day.
    const times = [...doc.matchAll(/<time dateTime="([^"]*)">([^<]*)<\/time>/gi)]
    const modified = typed(graph, 'Article')!.dateModified as string | undefined
    if (modified) {
        expect(times.length, where).toBe(1)
        expect(times[0][1], where).toBe(modified)
        expect(times[0][2], where).toBe(longDate(modified))
        expect(meta(head, 'article:modified_time'), where).toBe(modified)
    } else expect(times.length, where).toBe(0)
    expect(decode(doc.match(/<h1[^>]*>([^<]*)<\/h1>/)?.[1] ?? ''), `${where}: the h1 is the page's title`).toBe(
        page.title
    )
}

describe.skipIf(!source)(`every page, as its HTML reads (${source ?? 'no fresh build; set DOCS_HEAD_URL'})`, () => {
    test('title, address, one JSON-LD block, the trail and the date agree with what the page shows', async () => {
        let read = 0
        // A dev server compiles as it goes: a sample of every kind of page is enough there.
        const sample = [
            'overview/index',
            'studio/index',
            'studio/connect',
            'ai/index',
            'cli/index',
            'functionality/focus',
        ]
        const wanted =
            source === 'server' && !process.env.DOCS_HEAD_ALL ? pages.filter(p => sample.includes(p.path)) : pages
        for (const page of wanted) {
            const doc = await html(page)
            if (!doc) continue
            read++
            checkHtml(page, doc)
        }
        expect(read).toBe(wanted.length)
    }, 120_000)

    test.skipIf(source !== 'build')('an index page is built at one address', () => {
        const walk = (dir: string): string[] =>
            readdirSync(dir, { withFileTypes: true }).flatMap(e =>
                e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]
            )
        expect(walk(BUILT).filter(f => /\/index\.html$/.test(f) && !f.endsWith('/app/index.html'))).toEqual([])
    })
})
