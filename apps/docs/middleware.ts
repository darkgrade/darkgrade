import { ORIGIN, SITE } from '@/lib/config-client'
import { NextResponse, type NextRequest } from 'next/server'

// The one skill's folder name under /.well-known (SLUG in lib/tools.ts, which reads files and cannot be loaded here).
const SKILL = 'darkgrade'

// Mintlify's addresses that a folder in app/ cannot name: `<page>.md`, `/.well-known/…`, and files beside the pages.
const ROUTES = new Set(['/llms.txt', '/llms-full.txt', '/robots.txt', '/sitemap.xml', '/search.json'])
const FILE = /\.[a-z0-9]{2,5}$/i
// A product's pages in full: /slate/llms-full.txt is served by app/llms-full/[product].
const PRODUCT_FULL = /^\/(studio|ai|cli|slate)\/llms-full\.txt$/
// What the rewrites below point at. None is an address: fetched directly it would be a duplicate of the real one.
const TARGETS = ['/md/', '/files/', '/well-known/', '/llms-full/']

// Where agents find the machine-readable versions; next.config.ts sends the same on every page, and a header set here
// replaces that one.
export const DISCOVERY = [
    '</docs/llms.txt>; rel="llms-txt"',
    '</docs/llms-full.txt>; rel="llms-full-txt"',
    '</docs/.well-known/mcp/server-card.json>; rel="mcp-server-card"',
    '</docs/.well-known/agent-skills/index.json>; rel="agent-skills"',
].join(', ')

const MARKDOWN = ['text/markdown', 'text/x-markdown']
// The first folder of a markdown copy sent as text/markdown (app/md/[...slug]/route.ts); without it, text/plain.
const TYPED = 'as-markdown'
// An address copied out of a sentence with the punctuation that followed it: /cli/commands.md. or /llms.txt,
const TRAILING = /(\.md|\.txt)[.,);]+$/
const HTML = ['text/html', 'application/xhtml+xml']

/** The media types of an Accept header with their q-values, in the order the client listed them. */
function accepted(accept: string) {
    return accept
        .split(',')
        .map((part, i) => {
            const [type, ...params] = part.trim().split(';')
            const q = Number(params.find(p => p.trim().startsWith('q='))?.split('=')[1] ?? 1)
            return { type: type.trim().toLowerCase(), q: Number.isFinite(q) ? q : 1, i }
        })
        .filter(r => r.type && r.q > 0)
}

/** Markdown when it is asked for ahead of HTML: by q-value, then by the order the client listed them. `text/plain`
 *  counts as asking for it, as on Mintlify. */
function prefersMarkdown(accept: string) {
    const ranked = accepted(accept)
    const md = ranked.find(r => MARKDOWN.includes(r.type) || r.type === 'text/plain')
    if (!md) return false
    const html = ranked.find(r => HTML.includes(r.type))
    return !html || md.q > html.q || (md.q === html.q && md.i < html.i)
}

/** A client that lists HTML and no markdown wants the page itself, whatever its name is. */
function asksForHtml(accept: string) {
    const types = accepted(accept).map(r => r.type)
    return types.some(t => HTML.includes(t)) && !types.some(t => MARKDOWN.includes(t))
}

/** Where a markdown copy is: the text/markdown one for a client whose Accept names markdown, else the text/plain
 *  one. ChatGPT's fetcher refuses text/markdown ("400 Unsupported content-type") and never asks for it. */
const namesMarkdown = (accept: string) => accepted(accept).some(r => MARKDOWN.includes(r.type))
const copy = (path: string, accept: string) => (namesMarkdown(accept) ? `/md/${TYPED}${path}` : `/md${path}`)

// Programs that fetch one page because a person asked them something get its markdown, unless they ask for HTML.
// Crawlers that build an index (Googlebot, bingbot, OAI-SearchBot, Claude-SearchBot, PerplexityBot, DuckAssistBot)
// and training crawlers (GPTBot, ClaudeBot) are not listed: they get the page itself, with its title, canonical,
// JSON-LD and navigation. Anyone gets markdown by asking for it (`Accept: text/markdown`).
const USER_AGENTS =
    /\b(ChatGPT-User|Claude-User|Perplexity-User|claude-code|MistralAI-User|cohere-ai|meta-externalfetcher|Google-NotebookLM|codex_cli_rs)\b/i

function route(req: NextRequest): NextResponse | undefined {
    const url = req.nextUrl.clone()
    const path = url.pathname
    const accept = req.headers.get('accept') ?? ''
    if (path.startsWith('/.well-known/')) {
        // Skill files are asked for as SKILL.md and skill.md alike. They are sent as text/plain; a client that asks
        // for markdown by name gets the same text as text/markdown (the skill's copy under /md).
        const skill = new RegExp(`^/\\.well-known/(agent-skills|skills)/${SKILL}/skill\\.md$`, 'i').test(path)
        url.pathname =
            skill && namesMarkdown(accept)
                ? `/md/${TYPED}/skill`
                : path.replace('/.well-known/', '/well-known/').replace(/\/SKILL\.md$/, '/skill.md')
        const res = NextResponse.rewrite(url)
        if (skill) res.headers.set('Vary', 'Accept')
        return res
    }
    if (TARGETS.some(p => path.startsWith(p))) return new NextResponse('Not found', { status: 404 })
    // The site's own address for a permanent redirect. Behind darkgrade.com's proxy this app sees its own
    // deployment's name, and a permanent redirect must never send anyone there, so the Location is on the site's
    // address whatever host asked. (Next refuses a Location without a host from middleware.) A local server keeps
    // its own address, which Next then sends as a bare path.
    const permanent = (to: string) => {
        const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
        const full = `${url.basePath}${to}${url.search}`
        return NextResponse.redirect(local ? new URL(full, url) : new URL(full, SITE), 308)
    }
    // /cli/commands.md. goes to /cli/commands.md: a fetcher that kept a sentence's full stop still arrives.
    if (TRAILING.test(path)) return permanent(path.replace(TRAILING, '$1').toLowerCase())
    // One address per page: /docs/Slate/Getting_Started goes to /docs/slate/getting_started, as on Mintlify.
    if (/[A-Z]/.test(path) && (!FILE.test(path) || path.endsWith('.md'))) return permanent(path.toLowerCase())
    const product = path.match(PRODUCT_FULL)
    if (product) {
        url.pathname = `/llms-full/${product[1]}`
        return NextResponse.rewrite(url)
    }
    const internal = ['/api/', '/og'].some(p => path.startsWith(p))
    // /mcp is the docs' MCP server and /mcp/server-card its card: neither is a page with a markdown copy.
    const mcp = path === '/mcp' || path.startsWith('/mcp/')
    const page = path !== '/' && !FILE.test(path) && !internal && !mcp && !ROUTES.has(path)
    if (page) {
        const agent = USER_AGENTS.test(req.headers.get('user-agent') ?? '')
        if (prefersMarkdown(accept) || (agent && !asksForHtml(accept))) {
            // The page's own address answered in markdown: it names the page as its canonical; only the .md address
            // is marked noindex (next.config.ts).
            url.pathname = copy(path, accept)
            const res = NextResponse.rewrite(url)
            // Never stored by a shared cache under the page's address: a browser or Googlebot must never get it there.
            res.headers.set('Vary', 'Accept, User-Agent')
            res.headers.set('Cache-Control', 'public, max-age=0, must-revalidate')
            res.headers.set('Content-Disposition', 'inline')
            res.headers.set('Link', `<${ORIGIN}${path}>; rel="canonical", ${DISCOVERY}`)
            return res
        }
        // The same address answers HTML or markdown by Accept and User-Agent, and a cache should keep them apart.
        // Next's own server does not send this on a page: its page handler sets Vary itself (the router headers) and
        // replaces what middleware and next.config.ts set (next/dist/build/templates/app-page.js). It is kept for a
        // host that merges the two; what keeps a shared cache from mixing them up is the proxy's own rule.
        const res = NextResponse.next()
        res.headers.set('Vary', 'Accept, User-Agent')
        return res
    }
    if (ROUTES.has(path) || path.startsWith('/api/')) return
    if (path.endsWith('.md')) {
        // One address, two media types: text/plain unless markdown is asked for by name.
        url.pathname = copy(path.slice(0, -3), accept)
        const res = NextResponse.rewrite(url)
        res.headers.set('Vary', 'Accept')
        return res
    }
    if (FILE.test(path)) {
        url.pathname = `/files${path}`
        return NextResponse.rewrite(url)
    }
}

export function middleware(req: NextRequest) {
    const res = route(req)
    // Both switches are off unless set. Which host this app is shown behind darkgrade.com's proxy has to be read
    // (DOCS_DEBUG_HOST=1, then the X-Docs-Seen-Host header through the proxy) before DOCS_NOINDEX_ALIAS=1 marks the
    // deployment's own *.vercel.app name noindex. A header only: nothing is ever redirected by host.
    const debug = process.env.DOCS_DEBUG_HOST === '1'
    const alias = process.env.DOCS_NOINDEX_ALIAS === '1'
    if (!debug && !alias) return res
    const forwarded = req.headers.get('x-forwarded-host')
    const host = req.headers.get('host')
    const out = res ?? NextResponse.next()
    if (debug) out.headers.set('X-Docs-Seen-Host', `x-forwarded-host=${forwarded ?? ''}; host=${host ?? ''}`)
    const seen = (forwarded ?? host ?? '').split(',')[0].trim().toLowerCase().replace(/:\d+$/, '')
    if (alias && seen.endsWith('.vercel.app')) out.headers.set('X-Robots-Tag', 'noindex')
    return out
}

export const config = { matcher: ['/((?!_next/).*)'] }
