import { ORIGIN } from '@/lib/config'

export const dynamic = 'force-static'

// Crawlers read only darkgrade.com/robots.txt; this keeps the same Content-Signal for anything that asks here. No
// Disallow: on a host where the docs sit at the root, blocking /_next/ would block the pages' own styles and scripts.
export function GET() {
    const body = [
        'User-agent: *',
        'Content-Signal: ai-train=yes, search=yes, ai-input=yes',
        'Allow: /',
        '',
        `Sitemap: ${ORIGIN}/sitemap.xml`,
        '',
    ].join('\n')
    return new Response(body, { headers: { 'content-type': 'text/plain; charset=utf-8' } })
}
