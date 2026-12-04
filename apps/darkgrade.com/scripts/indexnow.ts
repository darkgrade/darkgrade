// Tells IndexNow (Bing, Yandex, Naver, Seznam and others, in one call) which pages were added or changed since the last
// run. It reads the live sitemaps, compares each page's <lastmod> with the copy the previous run saved, and submits
// only the difference: IndexNow asks not to be sent pages that did not change.
//
// Sending is switched off. Without INDEXNOW=1 this prints what it would send, sends nothing and saves nothing:
//
//   bun scripts/indexnow.ts                      what would be sent now
//   INDEXNOW=1 bun scripts/indexnow.ts           send it, and save the sitemaps' state for the next run
//
//   --sitemap <address or file>   a sitemap to read instead of the live ones (repeat for several)
//   --state <file>                where the previous run's copy is kept
//   --all                         on a first run (no saved copy), submit every page instead of only recording them
//
// A first run has nothing to compare with, so it records the sitemaps and submits nothing unless --all is given.
// The key is public: public/<key>.txt proves to IndexNow that whoever submits also controls the site.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const HOST = 'darkgrade.com'
const KEY = 'c3007658d63b7045ace01d5b4c880674'
const ENDPOINT = 'https://api.indexnow.org/indexnow'
const SITEMAPS = [`https://${HOST}/sitemap.xml`, `https://${HOST}/docs/sitemap.xml`]
const STATE = join(root, 'node_modules', '.cache', 'darkgrade.com', 'indexnow.json')
/** IndexNow takes at most this many addresses in one request. */
const BATCH = 10_000

/** Each page's address and when it last changed ('' when the sitemap gives no date). */
export type Pages = Record<string, string>

const text = (xml: string, tag: string) =>
    xml
        .match(new RegExp(`<${tag}>\\s*([^<]*?)\\s*</${tag}>`))?.[1]
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")

/** The pages one sitemap lists. */
export function parse(xml: string): Pages {
    const pages: Pages = {}
    for (const [, entry] of xml.matchAll(/<url>([\s\S]*?)<\/url>/g)) {
        const address = text(entry, 'loc')
        if (address) pages[address] = text(entry, 'lastmod') ?? ''
    }
    return pages
}

/**
 * The pages that are new, or whose date moved, since `before`. A page without a date can be seen arriving but not
 * changing. A page that left the sitemap is not reported.
 */
export function changed(before: Pages, now: Pages): string[] {
    return Object.keys(now).filter(
        address => !(address in before) || (now[address] !== '' && now[address] !== before[address])
    )
}

async function readSitemap(source: string): Promise<string> {
    if (!/^https?:/.test(source)) return readFileSync(source, 'utf8')
    const response = await fetch(source)
    if (!response.ok) throw new Error(`${source} answered ${response.status}`)
    return response.text()
}

async function main(argv: string[]): Promise<number> {
    const sitemaps: string[] = []
    let state = process.env.INDEXNOW_STATE ?? STATE
    let all = false
    for (let index = 0; index < argv.length; index++) {
        if (argv[index] === '--sitemap' && argv[index + 1]) sitemaps.push(argv[++index])
        else if (argv[index] === '--state' && argv[index + 1]) state = argv[++index]
        else if (argv[index] === '--all') all = true
        else {
            console.error(`indexnow: unknown argument ${argv[index]}`)
            return 2
        }
    }
    const send = process.env.INDEXNOW === '1'

    const now: Pages = {}
    for (const source of sitemaps.length ? sitemaps : SITEMAPS) Object.assign(now, parse(await readSitemap(source)))
    if (!Object.keys(now).length) {
        console.error('indexnow: the sitemaps list no pages; nothing sent, nothing saved')
        return 1
    }
    // IndexNow refuses a request holding an address of another host.
    const ours = (address: string) => new URL(address).hostname === HOST

    const first = !existsSync(state)
    const before: Pages = first ? {} : (JSON.parse(readFileSync(state, 'utf8')) as Pages)
    const list = (first && !all ? [] : changed(before, now)).filter(ours)

    if (first && !all)
        console.log(
            `indexnow: no previous run to compare with (${state}). ${Object.keys(now).length} pages would be recorded and none submitted; --all submits them.`
        )
    for (const address of list) console.log(address)

    if (!send) {
        console.log(`indexnow: ${list.length} to submit. Dry run: nothing sent, nothing saved. INDEXNOW=1 sends.`)
        return 0
    }
    for (let start = 0; start < list.length; start += BATCH) {
        const response = await fetch(ENDPOINT, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json; charset=utf-8' },
            body: JSON.stringify({
                host: HOST,
                key: KEY,
                keyLocation: `https://${HOST}/${KEY}.txt`,
                urlList: list.slice(start, start + BATCH),
            }),
        })
        // 200: accepted. 202: accepted, the key is still being checked.
        if (response.status !== 200 && response.status !== 202) {
            console.error(
                `indexnow: refused with ${response.status} ${await response.text()}; nothing saved, so the next run sends these again`
            )
            return 1
        }
    }
    mkdirSync(dirname(state), { recursive: true })
    writeFileSync(state, JSON.stringify(now, null, 4))
    console.log(`indexnow: ${list.length} submitted; ${Object.keys(now).length} pages recorded in ${state}`)
    return 0
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exit(await main(process.argv.slice(2)))
