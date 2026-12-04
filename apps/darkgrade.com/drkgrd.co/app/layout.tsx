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
    },
    twitter: {
        card: 'summary_large_image',
        title: TITLE,
        description: DESCRIPTION,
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
