import type { MetadataRoute } from 'next'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const ORIGIN = 'https://darkgrade.com'

/** Below the home page, in the order the site names them. Keep equal to PAGES in scripts/dates.ts. */
const PAGES = ['about', 'careers', 'press-kit', 'privacy', 'studio', 'mcp', 'cli', 'slate']

/** When each page last changed, by path: written by scripts/dates.ts before a build, from git. */
function dates(): Record<string, string> {
    try {
        const file = join(process.cwd(), 'node_modules', '.cache', 'darkgrade.com', 'dates.json')
        return JSON.parse(readFileSync(file, 'utf8')) as Record<string, string>
    } catch {
        return {}
    }
}

/**
 * This site's own pages that search engines should list. Not here: /blog and /changelog (placeholders, noindex), the
 * docs (/docs/sitemap.xml) and the experiments (each lists its pages in /<experiment>/sitemap.xml; see
 * robots.txt/route.ts). A page is listed only once it exists, and carries a date only when git knows one.
 */
export default function sitemap(): MetadataRoute.Sitemap {
    const changed = dates()
    const paths = [
        '/',
        ...PAGES.filter(page => existsSync(join(process.cwd(), 'app', page, 'page.tsx'))).map(page => `/${page}`),
    ]
    return paths.map(path => ({
        url: `${ORIGIN}${path === '/' ? '' : path}`,
        ...(changed[path] && { lastModified: changed[path] }),
    }))
}
