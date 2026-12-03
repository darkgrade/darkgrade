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
    async redirects() {
        return [
            { source: '/', destination: home, permanent: true },
            ...(docs.redirects ?? []).map(r => ({
                source: r.source,
                destination: r.destination,
                permanent: r.permanent ?? true,
            })),
        ]
    },
}

export default nextConfig
