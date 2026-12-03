import { ORIGIN, ROOT } from '@/lib/config'
import { orderedPages } from '@/lib/content'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'

export const dynamic = 'force-static'

/** When a page last changed, from git, where the build has its history. */
// A shallow clone (Vercel's builds may be one) knows only its newest commit, which would date every page the same.
const shallow = (() => {
    try {
        return (
            execFileSync('git', ['rev-parse', '--is-shallow-repository'], {
                cwd: ROOT,
                encoding: 'utf8',
                stdio: ['ignore', 'pipe', 'ignore'],
            }).trim() !== 'false'
        )
    } catch {
        return true
    }
})()

function lastmod(path: string) {
    if (shallow) return undefined
    for (const ext of ['.mdx', '.md']) {
        try {
            const out = execFileSync('git', ['log', '-1', '--format=%cI', '--', join(ROOT, path + ext)], {
                cwd: ROOT,
                encoding: 'utf8',
                stdio: ['ignore', 'pipe', 'ignore'],
            }).trim()
            if (out) return new Date(out).toISOString()
        } catch {}
    }
    return undefined
}

export function GET() {
    const urls = orderedPages().map(p => {
        const mod = lastmod(p.path)
        return `  <url>\n    <loc>${ORIGIN}${p.href}</loc>${mod ? `\n    <lastmod>${mod}</lastmod>` : ''}\n  </url>`
    })
    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`
    return new Response(xml, { headers: { 'content-type': 'text/xml' } })
}
