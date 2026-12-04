import { DEV_FONT_BOOTSTRAP_SCRIPT } from '@/app/components/dev-font-chooser/dev-fonts'
import { DevTools } from '@/app/components/dev-font-chooser/dev-tools'
import { SITE_DESCRIPTION, SITE_TITLE } from '@/app/components/page-metadata'
import type { Metadata, Viewport } from 'next'
import { Fragment_Mono, Public_Sans } from 'next/font/google'
import './globals.css'

/* The font chooser exists only under `next dev`; the component additionally
   checks for a localhost hostname, so it never shows on a LAN address. */
const IS_DEVELOPMENT = process.env.NODE_ENV === 'development'

// Public Sans for headings and running text alike, and Fragment Mono for labels, readings and
// code. Fragment Mono has one weight, so nothing set in it may ask for a bold.
const siteSans = Public_Sans({ subsets: ['latin'], variable: '--font-site-sans', display: 'swap' })
const siteMono = Fragment_Mono({ subsets: ['latin'], weight: '400', variable: '--font-site-mono', display: 'swap' })

export const metadata: Metadata = {
    metadataBase: new URL('https://darkgrade.com'),
    // What a page without its own says: each page states its own title, address and share text with pageMetadata,
    // because Next replaces openGraph and twitter whole in each segment. No canonical here, so the 404 has none.
    title: SITE_TITLE,
    description: SITE_DESCRIPTION,
    applicationName: 'Darkgrade',
    // Search results may show a large picture from a page; without this rule Google keeps to a thumbnail.
    robots: { 'max-image-preview': 'large', googleBot: { 'max-image-preview': 'large' } },
    // Ownership tags for Search Console and Bing Webmaster Tools, present only when their values are set.
    verification: {
        google: process.env.GOOGLE_SITE_VERIFICATION,
        other: process.env.BING_SITE_VERIFICATION ? { 'msvalidate.01': process.env.BING_SITE_VERIFICATION } : undefined,
    },
    // Google picks the search-result icon from this page and lists PNG and ICO, not SVG, so a PNG leads; iOS reads
    // the touch icon. `bun run favicons` draws the set from darkgrade_favicon_dark.svg.
    icons: {
        icon: [
            { url: '/favicon-96x96.png', sizes: '96x96', type: 'image/png' },
            { url: '/darkgrade_favicon_dark.svg', sizes: 'any', type: 'image/svg+xml' },
            { url: '/favicon-48x48.png', sizes: '48x48', type: 'image/png' },
            { url: '/favicon-32x32.png', sizes: '32x32', type: 'image/png' },
            { url: '/favicon-16x16.png', sizes: '16x16', type: 'image/png' },
        ],
        shortcut: '/favicon.ico',
        apple: { url: '/apple-touch-icon.png', sizes: '180x180' },
    },
    // The site's name, which Google reads (with the WebSite data on the home page) to name it in results. The
    // share picture is app/opengraph-image.tsx, or a page's own.
    openGraph: { siteName: 'Darkgrade', type: 'website' },
    twitter: { card: 'summary_large_image', site: '@darkgradehq' },
}

export const viewport: Viewport = {
    width: 'device-width',
    initialScale: 1,
    themeColor: '#0A0A0B',
    colorScheme: 'dark',
}

/* CSS hides content that animates in ([data-rise]) only under html.js, so a visitor without JavaScript still gets the whole
   page. This has to land before first paint, which means before hydration,
   which means <html>'s class attribute is deliberately not what the server
   sent: hence suppressHydrationWarning on it below. That opts out one
   element's own attributes, nothing nested. */
const JS_FLAG = "document.documentElement.classList.add('js')"

export default function RootLayout({ children }: { children: React.ReactNode }) {
    return (
        <html lang="en" className={`${siteSans.variable} ${siteMono.variable}`} suppressHydrationWarning>
            <head>
                <script dangerouslySetInnerHTML={{ __html: JS_FLAG }} />
                {IS_DEVELOPMENT && <script dangerouslySetInnerHTML={{ __html: DEV_FONT_BOOTSTRAP_SCRIPT }} />}
            </head>
            <body>
                {children}
                {IS_DEVELOPMENT && <DevTools />}
            </body>
        </html>
    )
}
