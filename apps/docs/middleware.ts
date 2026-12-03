import { NextResponse, type NextRequest } from 'next/server'

// Mintlify's addresses that a folder in app/ cannot name: `<page>.md`, `/.well-known/…`, and files beside the pages.
const ROUTES = new Set(['/llms.txt', '/llms-full.txt', '/robots.txt', '/sitemap.xml', '/search.json'])

export function middleware(req: NextRequest) {
    const url = req.nextUrl.clone()
    const path = url.pathname
    if (path.startsWith('/.well-known/')) {
        // Skill files are asked for as SKILL.md and skill.md alike.
        url.pathname = path.replace('/.well-known/', '/well-known/').replace(/\/SKILL\.md$/, '/skill.md')
        return NextResponse.rewrite(url)
    }
    // An agent that asks for markdown gets the page's markdown at the page's own address, as on Mintlify.
    const accept = req.headers.get('accept') ?? ''
    if (
        accept.includes('text/markdown') &&
        !accept.includes('text/html') &&
        path !== '/' &&
        !/\.[a-z0-9]{2,5}$/i.test(path) &&
        !path.startsWith('/api/') &&
        path !== '/mcp'
    ) {
        url.pathname = `/md${path}`
        return NextResponse.rewrite(url)
    }
    if (ROUTES.has(path) || path.startsWith('/md/') || path.startsWith('/files/') || path.startsWith('/api/')) return
    if (path.endsWith('.md')) {
        url.pathname = `/md${path.slice(0, -3)}`
        return NextResponse.rewrite(url)
    }
    if (/\.[a-z0-9]{2,5}$/i.test(path)) {
        url.pathname = `/files${path}`
        return NextResponse.rewrite(url)
    }
}

export const config = { matcher: ['/((?!_next/).*)'] }
