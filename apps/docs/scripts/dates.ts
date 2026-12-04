// Writes when each page was first published and when its words last changed (.dates.json, read by lib/dates.ts)
// before a build. Vercel builds from a shallow clone, which knows only recent commits, so the history is fetched
// first; without it every page would carry the build's date, or none, in the sitemap, on the page and in its JSON-LD.
//
// A date is only worth publishing when it is true: Google and Bing stop reading a sitemap's lastmod once it moves
// without the page changing. So a commit counts as changing a page only when it changed the page's text (one that
// only moved whitespace or blank lines does not); a commit that swept over the site (more than BULK pages) counts
// only for the pages it changed by SWEEP_LINES lines or more, so a pass that rewrote forty pages and touched a
// line in eighty more dates the forty; and a commit named in IGNORED_REVISIONS never counts.
import { execFileSync } from 'node:child_process'
import { realpathSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Commits that changed how pages are written without changing what they say (a reformat, a rename applied
 *  everywhere, a component swapped on every page): they never move a page's date. Full or abbreviated hashes.
 *  Not listed: the docs passes of 2026-12-03 (73c06931, 9a37d703, ddb2d14b). They touched every page, but they
 *  rewrote them (115 and 116 pages by ten lines or more), so leaving them out would date rewritten pages to
 *  September; the sweep rule below dates only the pages each one really changed. */
export const IGNORED_REVISIONS: string[] = []
const BULK = 60
const SWEEP_LINES = 10

// DOCS_DATES_ROOT and DOCS_DATES_OUT let the test run this against a repository of its own.
// The real path: git names its top folder by it, and pages are named from there.
const root = realpathSync(process.env.DOCS_DATES_ROOT ?? join(dirname(fileURLToPath(import.meta.url)), '..'))
const out = process.env.DOCS_DATES_OUT ?? join(root, '.dates.json')
const git = (args: string[]) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 << 20 })

try {
    if (git(['rev-parse', '--is-shallow-repository']).trim() === 'true')
        git(['fetch', '--unshallow', '--filter=blob:none', '--quiet'])
} catch {
    console.warn('dates: could not fetch the full history; pages changed before it get no date')
}

interface Commit {
    hash: string
    when: string
    /** Page path to the file's path from the repository's top, for the pages this commit touched. */
    files: Map<string, string>
    added: Set<string>
    /** How many lines of a page must have changed for this commit to count: 1, or SWEEP_LINES for a sweep. */
    least: number
}

const dates: Record<string, { published: string; modified: string }> = {}
try {
    const top = git(['rev-parse', '--show-toplevel']).trim()
    // Newest first. Names and statuses come from trees alone, so a clone without file contents answers this at once.
    const commits: Commit[] = []
    for (const line of git(['log', '--format=@%H %cI', '--name-status', '--no-renames', '--', '.']).split('\n')) {
        if (line.startsWith('@')) {
            const [hash, when] = line.slice(1).split(' ')
            commits.push({ hash, when, files: new Map(), added: new Set(), least: 1 })
            continue
        }
        const [status, file] = line.split('\t')
        if (!file || !/\.mdx?$/.test(file)) continue
        const path = relative(root, join(top, file)).replace(/\.mdx?$/, '')
        if (path.startsWith('..')) continue
        const commit = commits.at(-1)!
        commit.files.set(path, file)
        if (status === 'A') commit.added.add(path)
    }

    const published: Record<string, string> = {}
    const candidates: Record<string, Commit[]> = {}
    for (const commit of commits) {
        const ignored = IGNORED_REVISIONS.some(r => commit.hash.startsWith(r) || r.startsWith(commit.hash))
        if (commit.files.size > BULK) commit.least = SWEEP_LINES
        for (const path of commit.files.keys()) {
            published[path] = commit.when // the oldest commit that names the page wins: the list runs newest first
            if (!ignored) (candidates[path] ??= []).push(commit)
        }
    }

    // A page's newest candidate is checked for a change of text; one that changed too little falls to the next.
    // Only those commits are diffed, so a clone without file contents fetches a handful of them, not the history.
    const modified: Record<string, string> = {}
    for (let pending = Object.keys(candidates); pending.length;) {
        const byCommit = new Map<Commit, string[]>()
        for (const path of pending) {
            const commit = candidates[path][0]
            byCommit.set(commit, [...(byCommit.get(commit) ?? []), path])
        }
        const next: string[] = []
        for (const [commit, paths] of byCommit) {
            const diffed = paths.filter(p => !commit.added.has(p))
            const changed = new Set(
                diffed.length
                    ? git([
                          'show',
                          '--numstat',
                          '-w',
                          '--ignore-blank-lines',
                          '--no-renames',
                          '--format=',
                          commit.hash,
                          '--',
                          ...diffed.map(p => join(top, commit.files.get(p)!)),
                      ])
                          .split('\n')
                          .map(l => l.split('\t'))
                          .filter(([plus, minus]) => Number(plus) + Number(minus) >= commit.least)
                          .map(l => l[2])
                    : []
            )
            for (const path of paths) {
                if (commit.added.has(path) || changed.has(commit.files.get(path)!)) modified[path] = commit.when
                else if (candidates[path].shift() && candidates[path].length) next.push(path)
            }
        }
        pending = next
    }

    for (const [path, first] of Object.entries(published)) {
        const last = modified[path]
        // A page whose only commits were sweeps was last changed when it was published.
        dates[path] = { published: first, modified: last && Date.parse(last) > Date.parse(first) ? last : first }
    }
} catch {
    console.warn('dates: no git history here; pages get no date')
}
writeFileSync(out, JSON.stringify(dates))
console.log(`dates: ${Object.keys(dates).length} pages`)
