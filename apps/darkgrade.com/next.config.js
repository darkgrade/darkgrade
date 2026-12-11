/** Separate Vercel apps served under darkgrade.com at /<path>/. */
const EXPERIMENTS = [
    { path: 'toolbench', origin: 'https://toolbench-gilt.vercel.app' },
    { path: 'voicebench', origin: 'https://voicebench-six.vercel.app' },
    { path: 'cambench', origin: 'https://cambench.vercel.app' },
]

/** This site's own pages below the home page. Each answers at one address: its slash-suffixed form redirects. */
const PAGES = ['about', 'blog', 'careers', 'changelog', 'press-kit', 'privacy']

/** Docs pages that were merged into the camera compatibility page. */
const MERGED = 'vendor-features|feature-compatibility|sony-wifi-wip'

/** PTP reference pages renamed to <vendor>-property-definitions: the vendor's folder and the page's old name. */
const RENAMED_PROPERTY_PAGES = [
    ['sony', 'sony-device-property-definitions'],
    ['sony', 'sony-device-properties'],
    ['nikon', 'nikon-device-properties'],
]

/**
 * Crawlers that do not run JavaScript get each page's metadata inside <head> (never streamed into the body).
 * Setting this replaces Next's own list, so that list (next/dist/shared/lib/router/utils/html-bots.js, 15.5) comes
 * first; the AI search and assistant crawlers follow.
 */
const HTML_LIMITED_BOTS = new RegExp(
    [
        '[\\w-]+-Google|Google-[\\w-]+|Chrome-Lighthouse|Slurp|DuckDuckBot|baiduspider|yandex|sogou|bitlybot|tumblr|vkShare',
        'quora link preview|redditbot|ia_archiver|Bingbot|BingPreview|applebot|facebookexternalhit|facebookcatalog|Twitterbot',
        'LinkedInBot|Slackbot|Discordbot|WhatsApp|SkypeUriPreview|Yeti|googleweblight',
        'GPTBot|OAI-SearchBot|ChatGPT-User|ClaudeBot|Claude-SearchBot|Claude-User|PerplexityBot|Perplexity-User',
        'Amazonbot|meta-externalagent|DuckAssistBot|CCBot',
    ].join('|'),
    'i'
)

/** @type {import('next').NextConfig} */
const nextConfig = {
    // The experiments' canonical URLs end in a slash; Next's default slash-stripping redirect would bounce them.
    skipTrailingSlashRedirect: true,
    htmlLimitedBots: HTML_LIMITED_BOTS,
    // Keep indexed documentation addresses working after the Slate rename. The first rule that matches wins, so each
    // exact rule sits above the wildcard it would otherwise fall into, and each points at the address the docs
    // finally answer at (one hop, not two).
    async redirects() {
        return [
            { source: '/docs/', destination: '/docs/overview', permanent: true },
            { source: '/docs/link', destination: '/docs/slate', permanent: true },
            ...['/docs/getting_started', '/docs/link/getting_started'].flatMap(section => [
                { source: section, destination: '/docs/slate/getting_started/quickstart', permanent: true },
                {
                    source: `${section}/:page(${MERGED})`,
                    destination: '/docs/slate/getting_started/camera-compatibility',
                    permanent: true,
                },
            ]),
            // Pages that moved again inside the docs (apps/docs/docs.json): straight to where they are now.
            { source: '/docs/link/guides', destination: '/docs/slate/getting_started/controls', permanent: true },
            {
                source: '/docs/link/guides/entry-points',
                destination: '/docs/slate/reference/entry-points',
                permanent: true,
            },
            { source: '/docs/link/reference', destination: '/docs/slate/getting_started/camera', permanent: true },
            ...['/docs/link', '/docs'].flatMap(prefix =>
                RENAMED_PROPERTY_PAGES.map(([vendor, was]) => ({
                    source: `${prefix}/ptp-reference/vendors/${vendor}/${was}`,
                    destination: `/docs/slate/ptp-reference/vendors/${vendor}/${vendor}-property-definitions`,
                    permanent: true,
                }))
            ),
            { source: '/docs/link/:page*', destination: '/docs/slate/:page*', permanent: true },
            ...['getting_started', 'ptp-reference'].map(section => ({
                source: `/docs/${section}/:page*`,
                destination: `/docs/slate/${section}/:page*`,
                permanent: true,
            })),
            { source: `/:page(${PAGES.join('|')})/`, destination: '/:page', permanent: true },
            // The four products' pages are the docs' own: one place to keep current.
            ...Object.entries({ studio: 'studio', mcp: 'ai', cli: 'cli', slate: 'slate' }).map(([page, docs]) => ({
                source: `/${page}`,
                destination: `/docs/${docs}`,
                permanent: true,
            })),
            // A docs page asked for without /docs. The docs' pages carry their sidebar's addresses that way in their
            // own data, and search engines try every address they read.
            {
                source: '/:folder(studio|ai|cli|slate|functionality|cameras|overview)/:page+',
                destination: '/docs/:folder/:page+',
                permanent: true,
            },
            // Slate's pages under its first name, likewise.
            { source: '/link/:page*', destination: '/docs/slate/:page*', permanent: true },
            // Temporary until there is a download to point at.
            { source: '/download', destination: '/docs/studio', permanent: false },
            // The roadmap page is gone; its address is still linked from outside.
            { source: '/roadmap', destination: '/', permanent: false },
        ]
    },
    async headers() {
        return [
            {
                source: '/:path*',
                headers: [
                    { key: 'X-Content-Type-Options', value: 'nosniff' },
                    { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
                    { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
                ],
            },
            // Vercel's own addresses for this site stay out of search results. A header, not a redirect, so
            // preview deployments keep working.
            {
                source: '/:path*',
                has: [{ type: 'host', value: '.*\\.vercel\\.app' }],
                headers: [{ key: 'X-Robots-Tag', value: 'noindex' }],
            },
            // The site in brief for AI apps is read by them, never listed as a search result (as the docs' own is).
            { source: '/llms.txt', headers: [{ key: 'X-Robots-Tag', value: 'noindex' }] },
            {
                source: '/models/:path*',
                headers: [{ key: 'Cache-Control', value: 'public, max-age=604800, stale-while-revalidate=86400' }],
            },
        ]
    },
    async rewrites() {
        return EXPERIMENTS.flatMap(({ path, origin }) => [
            { source: `/${path}`, destination: `${origin}/${path}/` },
            { source: `/${path}/`, destination: `${origin}/${path}/` },
            { source: `/${path}/:rest*`, destination: `${origin}/${path}/:rest*` },
        ])
    },
}

export default nextConfig
