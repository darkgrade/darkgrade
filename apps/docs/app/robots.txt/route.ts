import { ORIGIN } from '@/lib/config'

export const dynamic = 'force-static'

// Crawlers read only darkgrade.com/robots.txt; this keeps the same Content-Signal for anything that asks here.
export function GET() {
    const body = [
        'User-agent: *',
        'Content-Signal: ai-train=yes, search=yes, ai-input=yes',
        'Disallow: /cdn-cgi/',
        'Allow: /_next/image',
        'Disallow: /_next/',
        `Sitemap: ${ORIGIN}/sitemap.xml`,
    ].join('\n')
    return new Response(body, { headers: { 'content-type': 'text/plain' } })
}
