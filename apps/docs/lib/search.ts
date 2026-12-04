import MiniSearch from 'minisearch'
import { ORIGIN } from './config'
import { orderedPages, sections } from './content'
import { indexOptions, meaning, namesHeading, pointers, queryOptions, type SearchDoc } from './search-options'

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

/** How many times its score a section counts for when the query names its heading in full. */
const NAMED = 4
/** And when it holds every word of the query, not only some. */
const EVERY = 2
/** A short query is its words: one of a word or two that points at pages is answered with those pages first. */
const SHORT = 2

/**
 * The best sections for a query, as tool output. Sections holding every word come first, with those whose heading
 * the query names in full ("how do I change ISO from the terminal" names ISO) ranked up, wherever its other words
 * are; when fewer than five hold every word, the best holding some follow. Pages the query's own words point to
 * (`pointers`) lead a short query, after any section it names, and follow a long one.
 */
export function search(query: string, limit = 8): Hit[] {
    const idx = getIndex()
    const asked = meaning(query)
    const every = new Set(idx.search(query, queryOptions).map(r => r.id))
    let found = idx
        .search(query, { ...queryOptions, combineWith: 'OR' })
        .map(r => {
            const doc = r as unknown as SearchDoc
            const named = namesHeading(asked, doc.heading)
            return {
                doc,
                named,
                all: every.has(r.id),
                score: r.score * (named ? NAMED : 1) * (every.has(r.id) ? EVERY : 1),
            }
        })
        .filter(x => x.all || x.named || every.size < 5)
        .sort((a, b) => Number(b.all || b.named) - Number(a.all || a.named) || b.score - a.score)
        .map(x => x.doc)
    const leads = pointers(query)
        .map(path => searchDocs().find(d => d.id === path))
        .filter((d): d is SearchDoc => !!d)
        .slice(0, 2)
    if (leads.length) {
        const rest = found.filter(d => !leads.includes(d))
        // A section the query names is the answer; the pages its words point to come after it.
        const named = rest.findIndex(d => !namesHeading(asked, d.heading))
        const first = named < 0 ? rest.length : named
        found =
            asked.length <= SHORT
                ? [...rest.slice(0, first), ...leads, ...rest.slice(first)]
                : [...rest.slice(0, limit - leads.length), ...leads]
    }
    return found.slice(0, limit).map(doc => ({
        title: doc.heading ? `${doc.page} › ${doc.heading}` : doc.page,
        url: `${ORIGIN}${doc.href}`,
        path: `/${doc.id.split('#')[0]}`,
        content: doc.text.slice(0, 600),
    }))
}
