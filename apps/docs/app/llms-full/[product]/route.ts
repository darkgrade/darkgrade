import { fullTextProducts, productFullTxt } from '@/lib/content'

export const dynamic = 'force-static'
export const dynamicParams = false

// One product's pages in one file, small enough for an agent's context: /docs/<product>/llms-full.txt (the
// middleware sends that address here).
export function generateStaticParams() {
    return fullTextProducts().map(product => ({ product }))
}

export async function GET(_: Request, { params }: { params: Promise<{ product: string }> }) {
    const text = productFullTxt((await params).product)
    if (text === null) return new Response('Not found', { status: 404 })
    return new Response(text, { headers: { 'content-type': 'text/plain; charset=utf-8' } })
}
