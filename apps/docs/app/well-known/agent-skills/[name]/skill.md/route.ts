import { skillMarkdown, SLUG } from '@/lib/tools'

export const dynamic = 'force-static'
export const dynamicParams = false
export const generateStaticParams = () => [{ name: SLUG }]

export function GET() {
    return new Response(skillMarkdown(), { headers: { 'content-type': 'text/markdown; charset=utf-8' } })
}
