import { searchDocs } from '@/lib/search'

export const dynamic = 'force-static'

/** The browser's search index: every section, its text cut short (the server's tools search the whole of it). */
export function GET() {
    return Response.json(searchDocs().map(d => ({ ...d, text: d.text.slice(0, 360) })))
}
