import type { NextConfig } from 'next'
import { readFileSync } from 'node:fs'

interface Docs {
    redirects?: { source: string; destination: string; permanent?: boolean }[]
    navigation: { products?: { groups?: { pages: unknown[] }[]; pages?: unknown[] }[] }
}
const docs: Docs = JSON.parse(readFileSync('./docs.json', 'utf8'))

const firstPage = (entries: unknown[]): string | undefined => {
    for (const e of entries) {
        if (typeof e === 'string') return e
        const nested = firstPage((e as { pages: unknown[] }).pages)
        if (nested) return nested
    }
}
const product = docs.navigation.products?.[0]
// The first folder of every page in the navigation (slate, studio): where pages live, for the headers below.
const sections = [
    ...new Set(
        JSON.stringify(docs.navigation)
            .match(/"[a-z0-9_-]+\/[^"]*"/gi)
            ?.map(m => m.slice(1).split('/')[0]) ?? []
    ),
]
const home =
    '/' + (firstPage([...(product?.pages ?? []), ...(product?.groups ?? [])]) ?? '').replace(/(^|\/)index$/, '')

const site = process.env.NEXT_PUBLIC_DOCS_SITE_URL ?? 'https://darkgrade.com'

const nextConfig: NextConfig = {
    basePath: '/docs',
    // A second output folder lets a dev server run beside a production build (DOCS_DIST=.next-dev next dev).
    distDir: process.env.DOCS_DIST ?? '.next',
    // Server functions (the MCP server, the assistant, .md pages) read the pages and docs.json at run time.
    outputFileTracingIncludes: {
        '/**': [
            './slate/**/*',
            './studio/**/*',
            './overview/**/*',
            './functionality/**/*',
            './ai/**/*',
            './cli/**/*',
            './*.mdx',
            './docs.json',
            './skill.md',
            './.dates.json',
            './assets/**/*',
        ],
    },
    // Where agents find the machine-readable versions, on every page (Mintlify sends the same Link headers).
    async headers() {
        const agents = [
            '</docs/llms.txt>; rel="llms-txt"',
            '</docs/llms-full.txt>; rel="llms-full-txt"',
            '</docs/.well-known/mcp/server-card.json>; rel="mcp-server-card"',
            '</docs/.well-known/agent-card.json>; rel="agent-card"',
            '</docs/.well-known/agent-skills/index.json>; rel="agent-skills"',
        ].join(', ')
        return [
            {
                source: `/:path((?:${sections.join('|')})(?:/[^.]*)?)`,
                headers: [
                    { key: 'Link', value: `${agents}, </docs/:path.md>; rel="alternate"; type="text/markdown"` },
                    { key: 'X-Llms-Txt', value: '/docs/llms.txt' },
                ],
            },
            // A page's markdown copy is for agents: kept out of search results, pointing back to the page it copies.
            {
                source: '/:path*',
                headers: [
                    { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains' },
                    { key: 'X-Content-Type-Options', value: 'nosniff' },
                    { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
                    {
                        key: 'Content-Security-Policy',
                        value: "frame-ancestors 'self'; object-src 'none'; base-uri 'self'",
                    },
                    { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
                ],
            },
            {
                source: '/:path((?!skill$)(?!\\.well-known/).+)\\.md',
                headers: [
                    { key: 'X-Robots-Tag', value: 'noindex' },
                    { key: 'Link', value: `<${site}/docs/:path>; rel="canonical"` },
                    { key: 'X-Llms-Txt', value: '/docs/llms.txt' },
                    { key: 'Content-Disposition', value: 'inline' },
                ],
            },
            // Discovery files are read from other origins (agents in browsers, registries).
            {
                source: '/.well-known/:path*',
                headers: [{ key: 'Access-Control-Allow-Origin', value: '*' }],
            },
        ]
    },
    async redirects() {
        return [
            { source: '/', destination: home, permanent: true },
            { source: '/index.md', destination: `${home}.md`, permanent: false },
            // The app lives under /docs; a deployment's bare address (a Vercel preview) goes there too.
            { source: '/', destination: '/docs', basePath: false, permanent: false },
            ...(docs.redirects ?? []).map(r => ({
                source: r.source,
                destination: r.destination,
                permanent: r.permanent ?? true,
            })),
        ]
    },
}

export default nextConfig
