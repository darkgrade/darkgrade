import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT } from './config'

// When a page last changed, for the sitemap's lastmod and the page's dateModified: written from git by
// scripts/dates.ts before each build (which fetches the history a shallow clone lacks).
let dates: Record<string, string> | undefined
export function lastModified(path: string): string | undefined {
    if (!dates) {
        try {
            dates = JSON.parse(readFileSync(join(ROOT, '.dates.json'), 'utf8')) as Record<string, string>
        } catch {
            dates = {}
        }
    }
    return dates[path]
}
