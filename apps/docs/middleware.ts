import { ORIGIN, SITE } from '@/lib/config-client'
import { NextResponse, type NextRequest } from 'next/server'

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

// Programs that fetch one page because a person asked them something get its markdown, unless they ask for HTML.
// Crawlers that build an index (Googlebot, bingbot, OAI-SearchBot, Claude-SearchBot, PerplexityBot, DuckAssistBot)
// and training crawlers (GPTBot, ClaudeBot) are not listed: they get the page itself, with its title, canonical,
// JSON-LD and navigation. Anyone gets markdown by asking for it (`Accept: text/markdown`).
const USER_AGENTS =
    /\b(ChatGPT-User|Claude-User|Perplexity-User|claude-code|MistralAI-User|cohere-ai|meta-externalfetcher|Google-NotebookLM|codex_cli_rs)\b/i

function route(req: NextRequest): NextResponse | undefined {
    const url = req.nextUrl.clone()
    const path = url.pathname
    if (path.startsWith('/.well-known/')) {
        // Skill files are asked for as SKILL.md and skill.md alike.
        url.pathname = path.replace('/.well-known/', '/well-known/').replace(/\/SKILL\.md$/, '/skill.md')
        return NextResponse.rewrite(url)
    }
    if (TARGETS.some(p => path.startsWith(p))) return new NextResponse('Not found', { status: 404 })
    // One address per page: /docs/Slate/Getting_Started goes to /docs/slate/getting_started, as on Mintlify. Behind
    // darkgrade.com's proxy this app sees its own deployment's name, and a permanent redirect must never send anyone
    // there, so the Location is on the site's own address whatever host asked. (Next refuses a Location without a
    // host from middleware.) A local server keeps its own address, which Next then sends as a bare path.
    if (/[A-Z]/.test(path) && (!FILE.test(path) || path.endsWith('.md'))) {
        const to = `${url.basePath}${path.toLowerCase()}${url.search}`
        const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
        return NextResponse.redirect(local ? new URL(to, url) : new URL(to, SITE), 308)
    }
    const product = path.match(PRODUCT_FULL)
    if (product) {
        url.pathname = `/llms-full/${product[1]}`
        return NextResponse.rewrite(url)
    }
    const internal = ['/api/', '/og'].some(p => path.startsWith(p))
    const page = path !== '/' && !FILE.test(path) && !internal && path !== '/mcp' && !ROUTES.has(path)
    if (page) {
        const accept = req.headers.get('accept') ?? ''
        const agent = USER_AGENTS.test(req.headers.get('user-agent') ?? '')
        if (prefersMarkdown(accept) || (agent && !asksForHtml(accept))) {
            // The page's own address answered in markdown: it names the page as its canonical; only the .md address
            // is marked noindex (next.config.ts).
            url.pathname = `/md${path}`
            const res = NextResponse.rewrite(url)
            // Never stored by a shared cache under the page's address: a browser or Googlebot must never get it there.
            res.headers.set('Vary', 'Accept, User-Agent')
            res.headers.set('Cache-Control', 'public, max-age=0, must-revalidate')
            res.headers.set('Content-Disposition', 'inline')
            res.headers.set('Link', `<${ORIGIN}${path}>; rel="canonical", ${DISCOVERY}`)
            return res
        }
        // The same address answers HTML or markdown by Accept and User-Agent: caches must keep them apart. (Next sets
        // its own Vary on pages, so this is added here rather than in next.config.ts.)
        const res = NextResponse.next()
        res.headers.set('Vary', 'Accept, User-Agent')
        return res
    }
    if (ROUTES.has(path) || path.startsWith('/api/')) return
    if (path.endsWith('.md')) {
        url.pathname = `/md${path.slice(0, -3)}`
        return NextResponse.rewrite(url)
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
