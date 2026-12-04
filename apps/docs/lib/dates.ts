import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT } from './config'

// When a page was first published and when its words last changed: the sitemap's lastmod, the date shown under the
// page's heading, and the page's datePublished and dateModified all read these, so the three always agree. Written
// from git by scripts/dates.ts before each build (which fetches the history a shallow clone lacks). Each is the
// commit's own time with its offset (2026-12-03T21:29:12-07:00), so its first ten characters are the day it was made.
type Dates = { published?: string; modified?: string }
let dates: Record<string, Dates | string> | undefined
function read(path: string): Dates {
    if (!dates) {
        try {
            dates = JSON.parse(readFileSync(join(ROOT, '.dates.json'), 'utf8')) as Record<string, Dates | string>
        } catch {
            dates = {}
        }
    }
    const entry = dates[path]
    // A file written before pages had two dates holds one string a page.
    return typeof entry === 'string' ? { modified: entry } : (entry ?? {})
}

export const lastModified = (path: string): string | undefined => read(path).modified
export const firstPublished = (path: string): string | undefined => read(path).published

/** "3 December 2026", from the day the date itself names (never shifted into another timezone). */
export function longDate(iso: string): string {
    const [year, month, day] = iso.slice(0, 10).split('-').map(Number)
    return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
        new Date(Date.UTC(year, month - 1, day))
    )
}
