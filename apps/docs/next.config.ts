import type { NextConfig } from 'next'
import { existsSync, readFileSync } from 'node:fs'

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

// Until Slate has a page of its own at /slate, its three old addresses go to the quickstart (temporary redirects, so
// nothing remembers them once the page exists).
const slateHub = ['.mdx', '.md'].some(ext => existsSync(`./slate/index${ext}`))

/**
 * Crawlers that do not run JavaScript get each page's metadata inside <head> (never streamed into the body).
 * Setting this replaces Next's own list, so that list (next/dist/shared/lib/router/utils/html-bots.js, 15.5) comes
 * first; the AI search and assistant crawlers follow. The same list as the main site's (apps/darkgrade.com).
 */
const HTML_LIMITED_BOTS = new RegExp(
    [
        '[\\w-]+-Google|Google-[\\w-]+|Chrome-Lighthouse|Slurp|DuckDuckBot|baiduspider|yandex|sogou|bitlybot|tumblr|vkShare',
        'quora link preview|redditbot|ia_archiver|Bingbot|BingPreview|applebot|facebookexternalhit|facebookcatalog|Twitterbot',
        'LinkedInBot|Slackbot|Discordbot|WhatsApp|SkypeUriPreview|Yeti|googleweblight',
        'GPTBot|OAI-SearchBot|ChatGPT-User|ClaudeBot|Claude-SearchBot|Claude-User|PerplexityBot|Perplexity-User',
        'Amazonbot|meta-externalagent|DuckAssistBot|CCBot',
    ].join('|'),
    'i'
)

// Copies of the pages' text, for agents: read by anyone, kept out of search results so a page is never outranked by one.
const COPIES = ['/llms.txt', '/llms-full.txt', '/:product/llms-full.txt', '/search.json', '/.well-known/llms.txt']

const nextConfig: NextConfig = {
    basePath: '/docs',
    // A second output folder lets a dev server run beside a production build (DOCS_DIST=.next-dev next dev).
    distDir: process.env.DOCS_DIST ?? '.next',
    htmlLimitedBots: HTML_LIMITED_BOTS,
    // Server functions (the MCP server, the assistant, .md pages) read the pages and docs.json at run time.
    outputFileTracingIncludes: {
        '/**': [
            './slate/**/*',
            './studio/**/*',
            './overview/**/*',
            './functionality/**/*',
            './ai/**/*',
            './cli/**/*',
            './cameras/**/*',
            './*.mdx',
            './docs.json',
            './skill.md',
            './.dates.json',
            './assets/**/*',
        ],
    },
    // Where agents find the machine-readable versions, on every page (Mintlify sends the same Link headers; middleware.ts
    // repeats the list on a page answered in markdown).
    async headers() {
        const agents = [
            '</docs/llms.txt>; rel="llms-txt"',
            '</docs/llms-full.txt>; rel="llms-full-txt"',
            '</docs/.well-known/mcp/server-card.json>; rel="mcp-server-card"',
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
            // A page's markdown copy is for agents: kept out of search results, pointing back to the page it copies.
            // /skill.md is a file of its own, not a copy of a page, and so are the skill files under /.well-known.
            {
                source: '/:path((?!skill\\.md$)(?!\\.well-known/).+)\\.md',
                headers: [
                    { key: 'X-Robots-Tag', value: 'noindex' },
                    { key: 'Link', value: `<${site}/docs/:path>; rel="canonical"` },
                    { key: 'X-Llms-Txt', value: '/docs/llms.txt' },
                    { key: 'Content-Disposition', value: 'inline' },
                ],
            },
            // A folder's first page is at /studio, so /studio/index.md names that. (For one header, the last rule wins.)
            {
                source: '/:path*/index.md',
                headers: [{ key: 'Link', value: `<${site}/docs/:path*>; rel="canonical"` }],
            },
            ...COPIES.map(source => ({ source, headers: [{ key: 'X-Robots-Tag', value: 'noindex' }] })),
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
            { source: '/index', destination: home, permanent: true },
            { source: '/index.md', destination: `${home}.md`, permanent: false },
            ...(slateHub
                ? []
                : [
                      ...['/slate.md', '/slate/index.md'].map(source => ({
                          source,
                          destination: '/slate/getting_started/quickstart.md',
                          permanent: false,
                      })),
                      { source: '/slate/index', destination: '/slate/getting_started/quickstart', permanent: false },
                  ]),
            // A folder's first page has one address: /studio, never /studio/index. (/studio/index.md is not matched:
            // it is the markdown copy the old llms.txt listed.)
            { source: '/:path*/index', destination: '/:path*', permanent: true },
            // The app lives under /docs; a deployment's bare address (a Vercel preview) goes there too.
            { source: '/', destination: '/docs', basePath: false, permanent: false },
            // A page that moved took its markdown copy with it: /link.md goes to /slate.md. (A rule with a wildcard
            // already carries the .md along.)
            ...(docs.redirects ?? []).flatMap(r => {
                const rule = { source: r.source, destination: r.destination, permanent: r.permanent ?? true }
                const exact = (s: string) => /^\/[a-z0-9/_-]+$/i.test(s)
                if (!exact(r.source) || !exact(r.destination)) return [rule]
                return [rule, { ...rule, source: `${r.source}.md`, destination: `${r.destination}.md` }]
            }),
        ]
    },
}

export default nextConfig
