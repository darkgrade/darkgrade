import { searchDocs } from '@/lib/search'

export const dynamic = 'force-static'

/** How much of a section's text the browser gets: enough for a result's snippet. A PTP code's row is found by its
 *  name and number, which are its heading, so its text is cut shorter (they are nearly half of all sections). */
const TEXT = 360
const TABLE_TEXT = 120

/** The browser's search index: every section with something to read (a heading with only headings under it is found
 *  through them), its text cut short (the server's tools search the whole of it). */
export function GET() {
    return Response.json(
        searchDocs()
            // A page with no description is still found by its title.
            .map(d => ({ ...d, text: d.text || (d.heading ? '' : d.page) }))
            .filter(d => d.text)
            .map(d => ({ ...d, text: d.text.slice(0, d.href.includes('/ptp-reference/') ? TABLE_TEXT : TEXT) }))
    )
}
