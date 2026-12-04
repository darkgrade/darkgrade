import { NextResponse, type NextRequest } from 'next/server'

// Mintlify's addresses that a folder in app/ cannot name: `<page>.md`, `/.well-known/…`, and files beside the pages.
const ROUTES = new Set(['/llms.txt', '/llms-full.txt', '/robots.txt', '/sitemap.xml', '/search.json'])
const FILE = /\.[a-z0-9]{2,5}$/i

/** Markdown when it is asked for ahead of HTML: by q-value, then by the order the client listed them. `text/plain`
 *  counts as asking for it, as on Mintlify. */
function prefersMarkdown(accept: string) {
    const ranked = accept.split(',').map((part, i) => {
        const [type, ...params] = part.trim().split(';')
        const q = Number(params.find(p => p.trim().startsWith('q='))?.split('=')[1] ?? 1)
        return { type: type.trim().toLowerCase(), q: Number.isFinite(q) ? q : 1, i }
    })
    const md = ranked.find(r => (r.type === 'text/markdown' || r.type === 'text/plain') && r.q > 0)
    if (!md) return false
    const html = ranked.find(r => r.type === 'text/html' || r.type === 'application/xhtml+xml')
    return !html || md.q > html.q || (md.q === html.q && md.i < html.i)
}

// Assistants fetching a page to answer someone get its markdown, as Mintlify serves them. Search and training crawlers
// (Googlebot, Bingbot, GPTBot, ClaudeBot) get the page itself.
const ANSWER_AGENTS =
    /\b(ChatGPT-User|OAI-SearchBot|Claude-User|Claude-SearchBot|PerplexityBot|Perplexity-User|claude-code|DuckAssistBot|MistralAI-User|cohere-ai)\b/i

export function middleware(req: NextRequest) {
    const url = req.nextUrl.clone()
    const path = url.pathname
    if (path.startsWith('/.well-known/')) {
        // Skill files are asked for as SKILL.md and skill.md alike.
        url.pathname = path.replace('/.well-known/', '/well-known/').replace(/\/SKILL\.md$/, '/skill.md')
        return NextResponse.rewrite(url)
    }
    // The rewrites' own targets are not addresses: fetched directly they would be duplicates of the pages.
    if (['/md/', '/files/', '/well-known/'].some(p => path.startsWith(p))) return new NextResponse('Not found', { status: 404 })
    // One address per page: /docs/Slate/Getting_Started goes to /docs/slate/getting_started, as on Mintlify.
    if (/[A-Z]/.test(path) && (!FILE.test(path) || path.endsWith('.md'))) {
        url.pathname = path.toLowerCase()
        return NextResponse.redirect(url, 308)
    }
    const internal = ['/api/', '/md/', '/files/', '/well-known/', '/og'].some(p => path.startsWith(p))
    const page = path !== '/' && !FILE.test(path) && !internal && path !== '/mcp' && !ROUTES.has(path)
    if (
        page &&
        (prefersMarkdown(req.headers.get('accept') ?? '') || ANSWER_AGENTS.test(req.headers.get('user-agent') ?? ''))
    ) {
        // The page's own address answered in markdown; only the .md address is marked noindex (next.config.ts).
        url.pathname = `/md${path}`
        const res = NextResponse.rewrite(url)
        // Never stored by a shared cache under the page's address: a browser or Googlebot must never get it there.
        res.headers.set('Vary', 'Accept, User-Agent')
        res.headers.set('Cache-Control', 'public, max-age=0, must-revalidate')
        res.headers.set('Content-Disposition', 'inline')
        return res
    }
    if (page) {
        // The same address answers HTML or markdown by Accept and User-Agent: caches must keep them apart. (Next sets its
        // own Vary on pages, so this is added here rather than in next.config.ts.)
        const res = NextResponse.next()
        res.headers.set('Vary', 'Accept, User-Agent')
        return res
    }
    if (ROUTES.has(path) || path.startsWith('/md/') || path.startsWith('/files/') || path.startsWith('/api/')) return
    if (path.endsWith('.md')) {
        url.pathname = `/md${path.slice(0, -3)}`
        return NextResponse.rewrite(url)
    }
    if (FILE.test(path)) {
        url.pathname = `/files${path}`
        return NextResponse.rewrite(url)
    }
}

export const config = { matcher: ['/((?!_next/).*)'] }
