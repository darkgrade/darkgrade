const ORIGIN = 'https://darkgrade.com'

const SITEMAPS = [
    `${ORIGIN}/sitemap.xml`,
    `${ORIGIN}/docs/sitemap.xml`,
    ...['toolbench', 'voicebench', 'cambench'].map(path => `${ORIGIN}/${path}/sitemap.xml`),
]

/**
 * Everything may be crawled, and the Content-Signal line says what it may be used for. Crawlers read
 * only this file (a robots.txt below the root, such as the docs' own at /docs/robots.txt, is never
 * consulted), so the signals and every sitemap must be here; `MetadataRoute.Robots` cannot express
 * the signals, hence a route handler. Keep them equal to the docs' own. The docs and the experiments
 * under this domain publish their own sitemaps. Agents that want a summary start at /llms.txt.
 */
const ROBOTS = [
    'User-agent: *',
    'Content-Signal: ai-train=yes, search=yes, ai-input=yes',
    'Allow: /',
    '',
    ...SITEMAPS.map(sitemap => `Sitemap: ${sitemap}`),
    '',
].join('\n')

export const dynamic = 'force-static'

export function GET(): Response {
    return new Response(ROBOTS, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } })
}
