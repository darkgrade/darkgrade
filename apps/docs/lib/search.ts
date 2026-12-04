import MiniSearch from 'minisearch'
import { ORIGIN } from './config'
import { orderedPages, sections } from './content'
import { indexOptions, queryOptions, type SearchDoc } from './search-options'

let docs: SearchDoc[] | undefined
export function searchDocs(): SearchDoc[] {
    docs ??= orderedPages().flatMap(sections)
    return docs
}

let index: MiniSearch<SearchDoc> | undefined
function getIndex() {
    if (!index) {
        index = new MiniSearch<SearchDoc>(indexOptions)
        index.addAll(searchDocs())
    }
    return index
}

export interface Hit {
    title: string
    url: string
    path: string
    content: string
}

/** The best sections for a query, AND first and OR when that finds nothing, as tool output. */
export function search(query: string, limit = 8): Hit[] {
    const idx = getIndex()
    let found = idx.search(query, queryOptions)
    // Too few pages hold every word: add the best that hold some of them.
    if (found.length < 5) {
        const have = new Set(found.map(r => r.id))
        found = [...found, ...idx.search(query, { ...queryOptions, combineWith: 'OR' }).filter(r => !have.has(r.id))]
    }
    return found.slice(0, limit).map(r => {
        const doc = r as unknown as SearchDoc
        return {
            title: doc.heading ? `${doc.page} › ${doc.heading}` : doc.page,
            url: `${ORIGIN}${doc.href}`,
            path: `/${r.id.split('#')[0]}`,
            content: doc.text.slice(0, 600),
        }
    })
}
