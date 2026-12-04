import type { Options, SearchOptions } from 'minisearch'

export interface SearchDoc {
    id: string
    href: string
    page: string
    heading?: string
    trail: string[]
    text: string
}

/**
 * Words readers use for the words the pages use, so a question in the reader's own words finds the page
 * ("plug in my camera" finds Connect a camera). Applied to the pages and to the query alike.
 */
const SAME: Record<string, string> = Object.create(null) as Record<string, string>
for (const [word, others] of Object.entries({
    photo: 'photos picture pictures pic pics image images still stills shot shots',
    video: 'videos movie movies film footage',
    clip: 'clips',
    record: 'recording records recorded',
    connect: 'connecting connected connection plug plugged attach attached hook hooked',
    camera: 'cameras body bodies',
    multiple: 'several two both many',
    cli: 'terminal shell command commandline line',
    download: 'downloads downloading copy copying transfer import save',
    card: 'sd storage memory',
    setting: 'settings option options',
    supported: 'support supports compatible compatibility work works',
    install: 'installing installation setup',
    focus: 'focusing af',
    zoom: 'zooming',
    error: 'errors fail fails failed failing broken problem problems issue issues',
    brightness: 'brighter darker exposure',
    voice: 'speak speaking say talk talking microphone mic',
}))
    for (const other of others.split(' ')) SAME[other] = word

const canonical = (term: string) => {
    const lower = term.toLowerCase()
    return SAME[lower] ?? lower
}

export const indexOptions: Options<SearchDoc> = {
    processTerm: canonical,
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
    processTerm: term => (STOP.has(term.toLowerCase()) ? null : canonical(term)),
    boost: { heading: 3, page: 2, text: 1 },
    // The pages for everyone first, then each product's guides, then the generated references: a reader typing
    // "shutter speed" wants the concept before the type.
    boostDocument: (_id, _term, doc) => {
        const href = String(doc?.href ?? '')
        if (href.includes('/ptp-reference/')) return 1
        if (/\/(functionality|overview)\//.test(href)) return 2.2
        return href.includes('/slate/reference/') || href.endsWith('/getting_started/camera') ? 1.3 : 1.6
    },
    prefix: true,
    fuzzy: term => (term.length > 4 ? 0.2 : false),
    combineWith: 'AND',
}

export const terms = (query: string) => query.toLowerCase().match(/0x[0-9a-f]+|[\p{L}\p{N}_]+/giu) ?? []
