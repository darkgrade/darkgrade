import { skillMarkdown, SLUG } from '@/lib/tools'

export const dynamic = 'force-static'
export const dynamicParams = false
export const generateStaticParams = () => [{ name: SLUG }]

// Sent as text/plain, which every fetcher reads; middleware.ts answers a client whose Accept names markdown from
// the skill's text/markdown copy (app/md) instead.
export function GET() {
    return new Response(skillMarkdown(), { headers: { 'content-type': 'text/plain; charset=utf-8' } })
}
