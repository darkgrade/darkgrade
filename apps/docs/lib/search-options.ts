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
        const words = text.match(/0x[0-9a-f]+|[\p{L}\p{N}_]+(?:[-/][\p{L}\p{N}_]+)*/giu) ?? []
        return words.flatMap(w => {
            // Wi-Fi is also wifi, wi and fi; take-photo also takephoto, take and photo.
            const joined = w.split(/[-/]/)
            const whole = joined.length > 1 ? [joined.join(''), ...joined] : [w]
            return whole.flatMap(each => {
                const parts = each.split(/(?<=[a-z0-9])(?=[A-Z])|_/).filter(Boolean)
                return parts.length > 1 ? [each, ...parts] : [each]
            })
        })
    },
}

/** Words that carry no meaning in a question ("how do I take a photo" is "take photo"). */
const STOP = new Set(
    'a an and are as at be can do does for from how i in is it my of on or that the this to what when where which who why will with you your'.split(
        ' '
    )
)

export const queryOptions: SearchOptions = {
    processTerm: term => (STOP.has(term.toLowerCase()) ? null : term.toLowerCase()),
    boost: { heading: 3, page: 2, text: 1 },
    // Guides before the generated reference, as Mintlify ranks them: a reader typing "shutter" wants the concept first.
    boostDocument: (_id, _term, doc) => (String(doc?.href ?? '').includes('/ptp-reference/') ? 1 : 1.6),
    prefix: true,
    fuzzy: term => (term.length > 4 ? 0.2 : false),
    combineWith: 'AND',
}

export const terms = (query: string) => query.toLowerCase().match(/0x[0-9a-f]+|[\p{L}\p{N}_]+/giu) ?? []
