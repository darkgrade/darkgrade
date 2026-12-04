import { GET as markdown } from '@/app/md/[...slug]/route'
import { GET as robots } from '@/app/robots.txt/route'
import { GET as sitemap } from '@/app/sitemap.xml/route'
import { ORIGIN, SITE } from '@/lib/config'
import { resolve } from '@/lib/content'
import { DISCOVERY, middleware } from '@/middleware'
import { describe, expect, test } from 'bun:test'
import loadCustomRoutes from 'next/dist/lib/load-custom-routes'
import { getRedirectStatus } from 'next/dist/lib/redirect-status'
import { getPathMatch } from 'next/dist/shared/lib/router/utils/path-match'
import { prepareDestination } from 'next/dist/shared/lib/router/utils/prepare-destination'
import { NextRequest } from 'next/server'
import { existsSync } from 'node:fs'
import nextConfig from '../next.config'

// What answers an address, worked out as Next does it and without a server: next.config.ts's redirects and headers
// loaded and matched by Next's own code (what a build writes to routes-manifest.json), then middleware.ts, then
// whether the page, markdown copy or file it lands on exists.

// The 56 pages of the Mintlify site's sitemap (2026-12), below /docs. Their .md copies and the entries of its
// llms.txt are derived from them.
const OLD = `/slate /studio
/slate/getting_started/camera /slate/getting_started/camera-compatibility /slate/getting_started/controls
/slate/getting_started/installation /slate/getting_started/ptp-ip /slate/getting_started/quickstart
/slate/getting_started/vocabulary /slate/getting_started/what-is-ptp
/slate/ptp-reference/datasets/codecs/variable-value-codec /slate/ptp-reference/datasets/device-info-dataset
/slate/ptp-reference/datasets/device-prop-desc-dataset /slate/ptp-reference/datasets/object-info-dataset
/slate/ptp-reference/datasets/storage-info-dataset
/slate/ptp-reference/datasets/vendors/canon/canon-event-data-dataset
/slate/ptp-reference/datasets/vendors/canon/canon-extended-device-info-dataset
/slate/ptp-reference/datasets/vendors/canon/canon-image-format-dataset
/slate/ptp-reference/datasets/vendors/canon/canon-live-view-dataset
/slate/ptp-reference/datasets/vendors/canon/canon-movie-format-dataset
/slate/ptp-reference/datasets/vendors/nikon/nikon-event-list-dataset
/slate/ptp-reference/datasets/vendors/nikon/nikon-live-view-dataset
/slate/ptp-reference/datasets/vendors/sony/sdi-ext-device-info-dataset
/slate/ptp-reference/datasets/vendors/sony/sdi-ext-device-prop-info-dataset
/slate/ptp-reference/datasets/vendors/sony/sony-live-view-dataset
/slate/ptp-reference/datasets/vendors/sony/sony-osd-image-dataset
/slate/ptp-reference/datatype-definitions /slate/ptp-reference/event-definitions
/slate/ptp-reference/format-definitions /slate/ptp-reference/operation-definitions
/slate/ptp-reference/property-definitions /slate/ptp-reference/response-definitions
/slate/ptp-reference/types/codec /slate/ptp-reference/types/datatype /slate/ptp-reference/types/event
/slate/ptp-reference/types/format /slate/ptp-reference/types/operation /slate/ptp-reference/types/parameter
/slate/ptp-reference/types/property /slate/ptp-reference/types/response /slate/ptp-reference/types/type-helpers
/slate/ptp-reference/vendor-ids
/slate/ptp-reference/vendors/canon/canon-event-definitions
/slate/ptp-reference/vendors/canon/canon-operation-definitions
/slate/ptp-reference/vendors/canon/canon-property-definitions
/slate/ptp-reference/vendors/canon/canon-response-definitions
/slate/ptp-reference/vendors/nikon/nikon-event-definitions
/slate/ptp-reference/vendors/nikon/nikon-operation-definitions
/slate/ptp-reference/vendors/nikon/nikon-property-definitions
/slate/ptp-reference/vendors/nikon/nikon-response-definitions
/slate/ptp-reference/vendors/nikon/nikon-shooting-property-definitions
/slate/ptp-reference/vendors/sony/sony-event-definitions /slate/ptp-reference/vendors/sony/sony-format-definitions
/slate/ptp-reference/vendors/sony/sony-operation-definitions
/slate/ptp-reference/vendors/sony/sony-property-definitions
/slate/ptp-reference/vendors/sony/sony-response-definitions`.split(/\s+/)

const BASE = '/docs'
const routes = await loadCustomRoutes(nextConfig)
// Next's own matcher for a redirect's or a header's source.
const matcher = (source: string) => getPathMatch(source, { removeUnnamedParams: true, strict: true, sensitive: false })
const redirects = routes.redirects
    .filter(r => !(r as { internal?: boolean }).internal)
    .map(r => ({ ...r, match: matcher(r.source) }))
const headerRules = routes.headers.map(r => ({ ...r, match: matcher(r.source) }))

/** The first redirect of next.config.ts that matches a full path (with /docs), as Next applies it. */
function redirectOf(full: string): { status: number; to: string } | null {
    for (const r of redirects) {
        const params = r.match(full)
        if (!params) continue
        const { parsedDestination } = prepareDestination({
            appendParamsToQuery: false,
            destination: r.destination,
            params,
            query: {},
        })
        return { status: getRedirectStatus(r), to: parsedDestination.pathname ?? '' }
    }
    return null
}

/** The headers next.config.ts sends for a full path; for one key the last matching rule wins. */
function configHeaders(full: string) {
    const out: Record<string, string> = {}
    for (const rule of headerRules) {
        const params = rule.match(full) as Record<string, string | string[]> | false
        if (!params) continue
        for (const h of rule.headers) {
            out[h.key.toLowerCase()] = h.value.replace(/:([a-z]+)\*?/gi, (all, n) =>
                n in params ? [params[n]].flat().join('/') : all
            )
        }
    }
    return out
}

function run(path: string, headers: Record<string, string> = {}, host = 'darkgrade.com') {
    const req = new NextRequest(`https://${host}${BASE}${path}`, { headers, nextConfig: { basePath: BASE } } as never)
    return middleware(req)
}

/** Whether something is served at an app path the middleware leaves alone or rewrites to. */
function served(path: string): boolean {
    if (['/llms.txt', '/llms-full.txt', '/robots.txt', '/sitemap.xml', '/search.json', '/mcp'].includes(path))
        return true
    if (path === '/md/skill') return true
    if (path.startsWith('/md/')) return resolve(path.slice(4).split('/')) !== null
    if (path.startsWith('/llms-full/')) return ['studio', 'ai', 'cli', 'slate'].includes(path.slice(11))
    if (path.startsWith('/well-known/')) {
        const file = path.slice(12).replace(/(^|\/)darkgrade(\/|$)/, '$1[name]$2')
        return existsSync(`app/well-known/${file}/route.ts`)
    }
    if (path.startsWith('/files/')) return existsSync(path.slice(7))
    return resolve(path.slice(1).split('/')) !== null
}

/** Follow an address to what answers it: how many redirects it took and whether it ended on something served. */
function follow(path: string, headers: Record<string, string> = {}) {
    let hops = 0
    for (;;) {
        const redirect = redirectOf(BASE + path)
        if (redirect) {
            hops++
            path = redirect.to.slice(BASE.length) || '/'
        } else {
            const res = run(path, headers)
            const location = res?.headers.get('location')
            if (location) {
                hops++
                path = new URL(location, 'https://darkgrade.com').pathname.slice(BASE.length) || '/'
            } else {
                if (res && res.status === 404) return { hops, ok: false, path }
                const rewrite = res?.headers.get('x-middleware-rewrite')
                const at = rewrite ? new URL(rewrite).pathname.slice(BASE.length) : path
                return { hops, ok: served(at), path, at, res }
            }
        }
        if (hops > 5) return { hops, ok: false, path }
    }
}

const kind = (res: ReturnType<typeof run>) =>
    res?.headers.get('x-middleware-rewrite')?.includes('/md/') ? 'markdown' : 'html'

describe('old addresses', () => {
    test('every Mintlify page, its .md copy and its llms.txt entry answers, at most one redirect away', () => {
        const addresses = [
            ...OLD,
            ...OLD.map(p => `${p}.md`),
            '/slate/index.md',
            '/studio/index.md',
            '/slate/index',
            '/llms.txt',
            '/llms-full.txt',
        ]
        expect(OLD.length).toBe(56)
        const bad = addresses.map(a => ({ a, ...follow(a) })).filter(r => !r.ok || r.hops > 1)
        expect(bad.map(r => `${r.a}: ${r.hops} redirects, ${r.ok ? 'served' : 'not served'} at ${r.path}`)).toEqual([])
    })

    test('the Link names and the pages once outside /slate arrive in one redirect', () => {
        const legacy = [
            '/link',
            ...OLD.filter(p => p.startsWith('/slate/')).map(p => p.replace('/slate/', '/link/')),
            ...OLD.filter(p => p.startsWith('/slate/getting_started/')).map(p => p.replace('/slate/', '/')),
            '/slate/getting_started/vendor-features',
            '/slate/getting_started/feature-compatibility',
        ]
        const bad = legacy.map(a => ({ a, ...follow(a) })).filter(r => !r.ok || r.hops !== 1)
        expect(bad.map(r => `${r.a}: ${r.hops} redirects, ${r.ok ? 'served' : 'not served'} at ${r.path}`)).toEqual([])
    })

    test('a folder page has one address, and its markdown copy keeps both', () => {
        expect(redirectOf('/docs/studio/index')).toEqual({ status: 308, to: '/docs/studio' })
        expect(redirectOf('/docs/index')).toEqual({ status: 308, to: '/docs/overview' })
        expect(redirectOf('/docs/studio/index.md')).toBeNull()
        expect(follow('/studio/index.md')).toMatchObject({ hops: 0, ok: true, at: '/md/studio/index' })
        expect(follow('/studio.md')).toMatchObject({ hops: 0, ok: true, at: '/md/studio' })
    })
})

describe('who gets markdown', () => {
    const at = (headers: Record<string, string>) => kind(run('/cli', headers))

    test('index crawlers and browsers get the page', () => {
        for (const agent of [
            'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
            'Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)',
            'OAI-SearchBot/1.4; +https://openai.com/searchbot',
            'Claude-SearchBot/1.0',
            'PerplexityBot/1.0',
            'DuckAssistBot/1.2',
            'GPTBot/1.3',
            'ClaudeBot/1.0',
            'Mozilla/5.0 (Macintosh) Safari/605.1.15',
        ]) {
            expect([agent, at({ 'user-agent': agent })]).toEqual([agent, 'html'])
        }
        expect(at({ accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' })).toBe('html')
    })

    test('programs fetching a page for someone get markdown, unless they ask for HTML', () => {
        for (const agent of [
            'ChatGPT-User/1.0',
            'Claude-User/1.0',
            'Perplexity-User/1.0',
            'claude-code/2.1',
            'MistralAI-User/1.0',
            'cohere-ai',
            'meta-externalfetcher/1.1',
            'Google-NotebookLM',
            'codex_cli_rs/0.50',
        ]) {
            expect([agent, at({ 'user-agent': agent })]).toEqual([agent, 'markdown'])
            expect([agent, at({ 'user-agent': agent, accept: '*/*' })]).toEqual([agent, 'markdown'])
            expect([agent, at({ 'user-agent': agent, accept: 'text/html' })]).toEqual([agent, 'html'])
            expect([agent, at({ 'user-agent': agent, accept: 'text/html, text/markdown' })]).toEqual([
                agent,
                'markdown',
            ])
        }
    })

    test('anyone gets markdown by asking for it, with the page named as canonical', () => {
        expect(at({ accept: 'text/markdown' })).toBe('markdown')
        expect(at({ accept: 'text/x-markdown' })).toBe('markdown')
        expect(at({ accept: 'text/plain' })).toBe('markdown')
        expect(at({ accept: 'text/markdown, text/html;q=0.9' })).toBe('markdown')
        expect(at({ accept: 'text/html, text/markdown;q=0.5' })).toBe('html')
        const res = run('/cli', { accept: 'text/markdown' })!
        expect(res.headers.get('link')).toBe(`<https://darkgrade.com/docs/cli>; rel="canonical", ${DISCOVERY}`)
        expect(res.headers.get('vary')).toBe('Accept, User-Agent')
        expect(res.headers.get('cache-control')).toContain('must-revalidate')
        // The same discovery links next.config.ts sends with the page itself.
        expect(configHeaders('/docs/cli').link).toBe(
            `${DISCOVERY}, </docs/cli.md>; rel="alternate"; type="text/markdown"`
        )
        expect(DISCOVERY).not.toContain('agent-card')
    })

    test('an address with no page answers 404 in markdown with pages to try', async () => {
        expect(follow('/nope/nothing.md')).toMatchObject({ ok: false, at: '/md/nope/nothing' })
        const res = await markdown(new Request('http://x'), { params: Promise.resolve({ slug: ['nope', 'nothing'] }) })
        expect(res.status).toBe(404)
        expect(res.headers.get('content-type')).toContain('text/markdown')
        const body = await res.text()
        expect(body).toContain(`${ORIGIN}/llms.txt`)
        expect(body.match(/^- \[/gm)?.length).toBeGreaterThanOrEqual(1)
        const near = await markdown(new Request('http://x'), {
            params: Promise.resolve({ slug: ['link', 'camera-compatibility'] }),
        })
        expect(await near.text()).toContain(`(${ORIGIN}/slate/getting_started/camera-compatibility.md)`)
    })
})

describe('one host', () => {
    test('an address with capitals goes to its lowercase form on the site, whatever host asked', () => {
        const res = run('/Slate/Guides/Errors?x=1', {}, 'docs-abc123.vercel.app')!
        expect(res.status).toBe(308)
        expect(res.headers.get('location')).toBe(`${SITE}/docs/slate/guides/errors?x=1`)
        expect(run('/CLI/Commands.md', {}, 'darkgrade.com')!.headers.get('location')).toBe(
            `${SITE}/docs/cli/commands.md`
        )
        // A local server keeps its own address (Next then sends it as a bare path).
        const local = run('/CLI/Commands', {}, 'localhost:3333')!
        expect(local.headers.get('location')).toBe('https://localhost:3333/docs/cli/commands')
        // Files keep their case.
        expect(run('/assets/Logo.svg')!.status).not.toBe(308)
    })

    test('the deployment’s own name is marked noindex only when switched on, and never redirected', () => {
        const alias = { 'x-forwarded-host': 'docs-abc123.vercel.app' }
        const proxied = { 'x-forwarded-host': 'darkgrade.com', host: 'docs-abc123.vercel.app' }
        const tag = (headers: Record<string, string>, path = '/overview') =>
            run(path, headers)?.headers.get('x-robots-tag') ?? null
        expect(tag(alias)).toBeNull()
        expect(run('/overview', alias)?.headers.get('x-docs-seen-host') ?? null).toBeNull()
        process.env.DOCS_NOINDEX_ALIAS = '1'
        process.env.DOCS_DEBUG_HOST = '1'
        try {
            expect(tag(alias)).toBe('noindex')
            expect(tag(alias, '/llms.txt')).toBe('noindex')
            expect(tag(proxied)).toBeNull()
            expect(tag({ 'x-forwarded-host': 'darkgrade.com' })).toBeNull()
            const res = run('/overview', proxied)!
            expect(res.headers.get('x-docs-seen-host')).toBe(
                'x-forwarded-host=darkgrade.com; host=docs-abc123.vercel.app'
            )
            expect(res.headers.get('location')).toBeNull()
            expect(run('/overview', alias)!.headers.get('location')).toBeNull()
        } finally {
            delete process.env.DOCS_NOINDEX_ALIAS
            delete process.env.DOCS_DEBUG_HOST
        }
    })
})

describe('what is indexable', () => {
    test('copies of the pages are noindex; pages, skill files and discovery files are not', () => {
        for (const path of [
            '/llms.txt',
            '/llms-full.txt',
            '/slate/llms-full.txt',
            '/search.json',
            '/.well-known/llms.txt',
        ]) {
            expect([path, configHeaders(BASE + path)['x-robots-tag']]).toEqual([path, 'noindex'])
        }
        const copy = configHeaders('/docs/slate/guides/errors.md')
        expect(copy['x-robots-tag']).toBe('noindex')
        expect(copy.link).toBe('<https://darkgrade.com/docs/slate/guides/errors>; rel="canonical"')
        expect(configHeaders('/docs/studio/index.md').link).toBe('<https://darkgrade.com/docs/studio>; rel="canonical"')
        for (const path of [
            '/skill.md',
            '/.well-known/agent-skills/darkgrade/skill.md',
            '/.well-known/skills/darkgrade/SKILL.md',
            '/overview',
            '/slate/getting_started/camera-compatibility',
            '/robots.txt',
            '/sitemap.xml',
        ]) {
            const headers = configHeaders(BASE + path)
            expect([path, headers['x-robots-tag'] ?? 'none']).toEqual([path, 'none'])
            expect([path, headers.link?.includes('canonical') ?? false]).toEqual([path, false])
        }
    })

    test('the discovery files answer at their /.well-known addresses, and nothing describes an agent that is not there', () => {
        for (const path of [
            '/.well-known/llms.txt',
            '/.well-known/mcp',
            '/.well-known/mcp.json',
            '/.well-known/mcp/server-card.json',
            '/.well-known/agent-skills/index.json',
            '/.well-known/agent-skills/darkgrade/skill.md',
            '/.well-known/skills/index.json',
            '/.well-known/skills/darkgrade/SKILL.md',
            '/skill.md',
            '/slate/llms-full.txt',
        ]) {
            expect([path, follow(path).ok]).toEqual([path, true])
            expect(configHeaders(BASE + path)['access-control-allow-origin'] ?? 'none').toBe(
                path.startsWith('/.well-known/') ? '*' : 'none'
            )
        }
        expect(follow('/.well-known/agent-card.json').ok).toBe(false)
        // No agents.txt: several incompatible proposals share the name and no agent reads any of them.
        expect(follow('/agents.txt').ok).toBe(false)
        // What a rewrite points at is not an address of its own.
        for (const path of ['/md/cli', '/llms-full/slate', '/well-known/llms.txt', '/files/docs.json']) {
            expect([path, run(path)?.status]).toEqual([path, 404])
        }
    })

    test('robots.txt blocks nothing and names the sitemap; every sitemap address is a page on the site', async () => {
        const text = await robots().text()
        expect(text).not.toContain('Disallow')
        expect(text.split('\n').filter(Boolean)).toEqual([
            'User-agent: *',
            'Content-Signal: ai-train=yes, search=yes, ai-input=yes',
            'Allow: /',
            'Sitemap: https://darkgrade.com/docs/sitemap.xml',
        ])
        const locs = [...(await sitemap().text()).matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => m[1])
        expect(locs.length).toBeGreaterThan(100)
        expect(new Set(locs).size).toBe(locs.length)
        const bad = locs.filter(loc => {
            if (!loc.startsWith(`${ORIGIN}/`) || /\/index$|\.md$/.test(loc)) return true
            const { hops, ok } = follow(loc.slice(ORIGIN.length))
            return hops !== 0 || !ok
        })
        expect(bad).toEqual([])
    })
})
