import type { Options, SearchOptions } from 'minisearch'

export interface SearchDoc {
    id: string
    href: string
    page: string
    heading?: string
    trail: string[]
    text: string
}

export const indexOptions: Options<SearchDoc> = {
    fields: ['heading', 'page', 'text'],
    storeFields: ['href', 'page', 'heading', 'trail', 'text'],
    // Codes are searched as written (0x5005), and camelCase names by their words too (ShutterSpeed → shutter, speed).
    tokenize: text => {
        const words = text.match(/0x[0-9a-f]+|[\p{L}\p{N}_]+/giu) ?? []
        return words.flatMap(w => {
            const parts = w.split(/(?<=[a-z0-9])(?=[A-Z])|_/).filter(Boolean)
            return parts.length > 1 ? [w, ...parts] : [w]
        })
    },
}

export const queryOptions: SearchOptions = {
    boost: { heading: 3, page: 2, text: 1 },
    // Guides before the generated reference, as Mintlify ranks them: a reader typing "shutter" wants the concept first.
    boostDocument: (_id, _term, doc) => (String(doc?.href ?? '').includes('/ptp-reference/') ? 1 : 1.6),
    prefix: true,
    fuzzy: term => (term.length > 4 ? 0.2 : false),
    combineWith: 'AND',
}

export const terms = (query: string) => query.toLowerCase().match(/0x[0-9a-f]+|[\p{L}\p{N}_]+/giu) ?? []
