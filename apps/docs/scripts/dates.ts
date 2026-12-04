// Writes when each page last changed (.dates.json, read by lib/dates.ts) before a build. Vercel builds from a shallow
// clone, which knows only recent commits, so the history is fetched first; without it every page would carry the build's
// date, or none, in the sitemap and in each page's dateModified.
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const git = (args: string[]) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 << 20 })

try {
    if (git(['rev-parse', '--is-shallow-repository']).trim() === 'true')
        git(['fetch', '--unshallow', '--filter=blob:none', '--quiet'])
} catch {
    console.warn('dates: could not fetch the full history; pages changed before it get no date')
}

const dates: Record<string, string> = {}
try {
    const top = git(['rev-parse', '--show-toplevel']).trim()
    let when = ''
    for (const line of git(['log', '--format=@%cI', '--name-only', '--', '.']).split('\n')) {
        if (line.startsWith('@')) when = new Date(line.slice(1)).toISOString()
        else if (/\.mdx?$/.test(line)) {
            const path = relative(root, join(top, line)).replace(/\.mdx?$/, '')
            if (!path.startsWith('..') && !(path in dates)) dates[path] = when
        }
    }
} catch {
    console.warn('dates: no git history here; pages get no date')
}
writeFileSync(join(root, '.dates.json'), JSON.stringify(dates))
console.log(`dates: ${Object.keys(dates).length} pages`)
