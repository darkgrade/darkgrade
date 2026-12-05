import type { Metadata, Viewport } from 'next'
import { Fragment_Mono, Public_Sans } from 'next/font/google'
import './globals.css'

// The same two faces darkgrade.com is set in: Public Sans for headings and running text,
// Fragment Mono for labels. Fragment Mono has one weight, so nothing set in it may ask for a bold.
const siteSans = Public_Sans({ subsets: ['latin'], variable: '--font-site-sans', display: 'swap' })
const siteMono = Fragment_Mono({ subsets: ['latin'], weight: '400', variable: '--font-site-mono', display: 'swap' })

// The same title and description as darkgrade.com's home page (app/components/page-metadata.ts there).
const TITLE = 'Darkgrade — Camera control for Sony, Canon and Nikon'
const DESCRIPTION =
    'Darkgrade runs a Sony, Canon or Nikon camera from your computer: Studio for Mac, MCP tools for Claude and Cursor, the darkgrade CLI and Slate, a TypeScript library.'

// darkgrade.com's moving link card, copied here by its `bun run motion-card`: iMessage plays the video, and the
// still is its first frame. Next resolves only pictures against metadataBase, so the video's address is whole.
const MOTION_STILL = {
    url: '/darkgrade_opengraph_motion.png',
    type: 'image/png',
    width: 1200,
    height: 630,
    alt: 'Darkgrade: run Sony, Canon and Nikon cameras from your computer',
}
const MOTION_CARD = { url: 'https://drkgrd.co/darkgrade_opengraph_motion.mp4', type: 'video/mp4', width: 1200, height: 630 }

export const metadata: Metadata = {
    metadataBase: new URL('https://drkgrd.co'),
    title: TITLE,
    description: DESCRIPTION,
    applicationName: 'Darkgrade',
    alternates: { canonical: 'https://darkgrade.com' },
    icons: {
        icon: [{ url: '/darkgrade_favicon_dark.svg', type: 'image/svg+xml' }],
    },
    openGraph: {
        title: TITLE,
        siteName: 'Darkgrade',
        description: DESCRIPTION,
        type: 'website',
        url: 'https://drkgrd.co',
        images: [MOTION_STILL],
        videos: [{ ...MOTION_CARD, secureUrl: MOTION_CARD.url }],
    },
    twitter: {
        card: 'summary_large_image',
        title: TITLE,
        description: DESCRIPTION,
        images: [MOTION_STILL],
    },
}

export const viewport: Viewport = {
    width: 'device-width',
    initialScale: 1,
    themeColor: '#0A0A0B',
    colorScheme: 'dark',
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
    return (
        <html lang="en" className={`${siteSans.variable} ${siteMono.variable}`}>
            <body>{children}</body>
        </html>
    )
}
