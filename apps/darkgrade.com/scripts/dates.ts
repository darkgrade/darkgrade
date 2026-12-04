// Writes when each of this site's pages last changed (read by app/sitemap.ts) before a build: the date of the newest
// commit that touched the page's own files. Vercel builds from a shallow clone, which knows only recent commits, so the
// history is fetched first. A page with no commit (or no history at all) gets no date: the sitemap then leaves its
// <lastmod> out, never the build's time.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

/** Where the dates are kept: under node_modules, so git never sees the file. */
export const DATES_FILE = join(root, 'node_modules', '.cache', 'darkgrade.com', 'dates.json')

/** The pages below the home page, by folder name: app/<name> is the page, app/components/<name> what it draws. */
export const PAGES = ['about', 'careers', 'press-kit', 'privacy', 'studio', 'mcp', 'cli', 'slate']

/** The files that make up each address. */
export const sources = (path: string): string[] =>
    path === '/'
        ? ['app/page.tsx', 'app/components/home', 'app/components/products.tsx']
        : [`app${path}`, `app/components${path}`]

const git = (args: string[]) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    try {
        if (git(['rev-parse', '--is-shallow-repository']) === 'true')
            git(['fetch', '--unshallow', '--filter=blob:none', '--quiet'])
    } catch {
        console.warn('dates: could not fetch the full history; pages changed before it get no date')
    }
    const dates: Record<string, string> = {}
    for (const path of ['/', ...PAGES.map(page => `/${page}`)]) {
        const files = sources(path).filter(file => existsSync(join(root, file)))
        if (!files.length) continue
        try {
            const when = git(['log', '-1', '--format=%cI', '--', ...files])
            if (when) dates[path] = new Date(when).toISOString()
        } catch {
            console.warn(`dates: no git history for ${path}; it gets no date`)
        }
    }
    mkdirSync(dirname(DATES_FILE), { recursive: true })
    writeFileSync(DATES_FILE, JSON.stringify(dates, null, 4))
    console.log(`dates: ${Object.keys(dates).length} pages`)
}
