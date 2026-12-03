import { allPaths, loadPage, pageMarkdown, resolve } from '@/lib/content'
import { skillMarkdown } from '@/lib/tools'

export const dynamic = 'force-static'
export const dynamicParams = false

export function generateStaticParams() {
    return [
        { slug: ['skill'] },
        ...allPaths().flatMap(path => {
            const slug = path.split('/')
            return path.endsWith('/index') ? [{ slug }, { slug: slug.slice(0, -1) }] : [{ slug }]
        }),
    ]
}

const MARKDOWN = { 'content-type': 'text/markdown; charset=utf-8' }

export async function GET(_: Request, { params }: { params: Promise<{ slug: string[] }> }) {
    const { slug } = await params
    if (slug.join('/') === 'skill') return new Response(skillMarkdown(), { headers: MARKDOWN })
    const path = resolve(slug)
    const page = path && loadPage(path)
    if (!page) return new Response('Not found', { status: 404 })
    return new Response(pageMarkdown(page), { headers: MARKDOWN })
}
