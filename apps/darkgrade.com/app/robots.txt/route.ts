const ORIGIN = 'https://darkgrade.com'

const SITEMAPS = [`${ORIGIN}/sitemap.xml`, `${ORIGIN}/docs/sitemap.xml`, ...['toolbench', 'voicebench', 'cambench'].map(path => `${ORIGIN}/${path}/sitemap.xml`)]

/**
 * Everything may be crawled, and the Content-Signal line says what it may be used for. Crawlers read
 * only this file (not /docs/robots.txt, which Mintlify serves), so the signals must be here;
 * `MetadataRoute.Robots` cannot express them, hence a route handler. Keep them equal to the docs' own.
 * The experiments under this domain publish their own sitemaps.
 */
const ROBOTS = ['User-agent: *', 'Content-Signal: ai-train=yes, search=yes, ai-input=yes', 'Allow: /', '', ...SITEMAPS.map(sitemap => `Sitemap: ${sitemap}`), ''].join('\n')

export const dynamic = 'force-static'

export function GET(): Response {
    return new Response(ROBOTS, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } })
}
