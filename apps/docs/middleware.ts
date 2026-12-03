import { NextResponse, type NextRequest } from 'next/server'

// Mintlify's addresses that a folder in app/ cannot name: `<page>.md`, `/.well-known/…`, and files beside the pages.
const ROUTES = new Set(['/llms.txt', '/llms-full.txt', '/robots.txt', '/sitemap.xml', '/search.json'])

export function middleware(req: NextRequest) {
    const url = req.nextUrl.clone()
    const path = url.pathname
    if (path.startsWith('/.well-known/')) {
        url.pathname = path.replace('/.well-known/', '/well-known/')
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
