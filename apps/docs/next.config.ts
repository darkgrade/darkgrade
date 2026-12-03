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
const home =
    '/' + (firstPage([...(product?.pages ?? []), ...(product?.groups ?? [])]) ?? '').replace(/(^|\/)index$/, '')

const nextConfig: NextConfig = {
    basePath: '/docs',
    // Server functions (the MCP server, the assistant, .md pages) read the pages and docs.json at run time.
    outputFileTracingIncludes: {
        '/**': ['./slate/**/*', './studio/**/*', './*.mdx', './docs.json', './skill.md', './assets/**/*'],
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
                source: '/:path((?!_next|api|mcp|md|files|og|well-known|\\.well-known)[^.]+)',
                headers: [{ key: 'Link', value: `${agents}, </docs/:path.md>; rel="alternate"; type="text/markdown"` }],
            },
        ]
    },
    async redirects() {
        return [
            { source: '/', destination: home, permanent: true },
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
