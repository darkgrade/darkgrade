import { ORIGIN, productNav } from '@/lib/config'
import { allPaths, loadPage, pageMarkdown, resolve } from '@/lib/content'
import { skillMarkdown } from '@/lib/tools'

export const dynamic = 'force-static'

// Every copy is built twice: as text/plain at /md/<page>, and as text/markdown under this first folder. A route
// built ahead of time cannot read the request, so middleware.ts picks: text/markdown for a client whose Accept names
// it, text/plain for everyone else. ChatGPT's fetcher refuses text/markdown ("400 Unsupported content-type").
const TYPED = 'as-markdown'

export function generateStaticParams() {
    const slugs = [
        ['skill'],
        ...allPaths().flatMap(path => {
            const slug = path.split('/')
            return path.endsWith('/index') ? [slug, slug.slice(0, -1)] : [slug]
        }),
    ]
    return [...slugs, ...slugs.map(slug => [TYPED, ...slug])].map(slug => ({ slug }))
}

const type = (typed: boolean) => ({
    'content-type': `${typed ? 'text/markdown' : 'text/plain'}; charset=utf-8`,
})

const words = (text: string) => text.toLowerCase().match(/[a-z0-9]+/g) ?? []

/** Up to five pages whose address shares the most words with the one asked for; its last words count double. With
 *  nothing in common, each product's first page. */
function suggestions(slug: string[]) {
    const asked = slug.map(words)
    const last = new Set(asked.at(-1) ?? [])
    const all = new Set(asked.flat())
    const near = allPaths()
        .map(path => {
            const have = new Set(words(path))
            let score = 0
            for (const w of all) if (have.has(w)) score += last.has(w) ? 2 : 1
            return { path, score }
        })
        .filter(s => s.score > 0)
        .sort((a, b) => b.score - a.score || a.path.length - b.path.length)
        .map(s => s.path)
    return [...new Set(near.length ? near : productNav.map(p => p.first))]
        .slice(0, 5)
        .map(loadPage)
        .filter(p => !!p)
}

/** An address with no page: say so in markdown, with where the index is and the nearest pages, as Mintlify does. */
function notFound(slug: string[], typed: boolean) {
    const near = suggestions(slug).map(p => `- [${p.title}](${ORIGIN}${p.href}.md)`)
    const body = [
        '# Page not found',
        `No documentation page is at \`/${slug.join('/')}\`.`,
        `Every page is listed in the documentation index: ${ORIGIN}/llms.txt`,
        '## Pages to try',
        near.join('\n'),
    ].join('\n\n')
    return new Response(`${body}\n`, { status: 404, headers: type(typed) })
}

export async function GET(_: Request, { params }: { params: Promise<{ slug: string[] }> }) {
    const { slug: asked } = await params
    const typed = asked[0] === TYPED
    const slug = typed ? asked.slice(1) : asked
    if (slug.join('/') === 'skill') return new Response(skillMarkdown(), { headers: type(typed) })
    const path = resolve(slug)
    const page = path && loadPage(path)
    if (!page) return notFound(slug, typed)
    return new Response(pageMarkdown(page), { headers: type(typed) })
}
