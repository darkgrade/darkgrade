import { skillMarkdown, SLUG } from '@/lib/tools'

export const dynamic = 'force-static'
export const dynamicParams = false
export const generateStaticParams = () => [{ name: SLUG }]

// The file skills/index.json lists (`files: ['SKILL.md']`); the same text as agent-skills/<name>/skill.md.
export function GET() {
    return new Response(skillMarkdown(), { headers: { 'content-type': 'text/markdown; charset=utf-8' } })
}
