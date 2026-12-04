import MiniSearch from 'minisearch'
import { ORIGIN } from './config'
import { orderedPages, sections } from './content'
import {
    indexOptions,
    meaning,
    namesHeading,
    namesPage,
    pointers,
    pointsOnly,
    queryOptions,
    type SearchDoc,
} from './search-options'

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
 * are; when fewer than five hold every word, the best holding some follow. A page whose title or product word is
 * all the query asks ("what is Slate") leads with its opening, the passage that says what it is. Pages the query's
 * own words point to (`pointers`) lead a short query, after anything it names; in a longer one the first of them
 * comes second and the other last.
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
    // The page the query names leads, whether or not its opening scored: it is the definition asked for.
    const pages = searchDocs().filter(d => namesPage(query, d))
    const leads = pointers(query)
        .map(path => searchDocs().find(d => d.id === path))
        .filter((d): d is SearchDoc => !!d && !pages.includes(d))
        .slice(0, 2)
    const rest = found.filter(d => !pages.includes(d) && !leads.includes(d))
    if (!leads.length) found = [...pages, ...rest]
    else if (asked.length <= SHORT) {
        // A section the query names is the answer, and the pages its words point to come after it. When those
        // words are the whole query ("install Studio"), only a heading that is the whole query stays ahead.
        const size = new Set(asked).size
        const whole = (d: SearchDoc) => new Set(meaning(d.heading ?? '')).size === size
        const only = pointsOnly(query)
        const named = rest.findIndex(d => !(namesHeading(asked, d.heading) && (!only || whole(d))))
        const first = named < 0 ? rest.length : named
        found = [...pages, ...rest.slice(0, first), ...leads, ...rest.slice(first)]
    } else {
        const head = [...pages, ...rest]
        found = [...head.slice(0, 1), leads[0], ...head.slice(1, limit - leads.length), ...leads.slice(1)]
    }
    return found.slice(0, limit).map(doc => ({
        title: doc.heading ? `${doc.page} › ${doc.heading}` : doc.page,
        url: `${ORIGIN}${doc.href}`,
        path: `/${doc.id.split('#')[0]}`,
        content: doc.text.slice(0, 600),
    }))
}
