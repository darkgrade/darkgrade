import { Assistant } from '@/components/assistant'
import { Frame } from '@/components/frame'
import { Icon } from '@/components/icon'
import { Navbar } from '@/components/navbar'
import { Search } from '@/components/search'
import { Sidebar } from '@/components/sidebar'
import { UIProvider } from '@/components/state'
import { THEME_SCRIPT } from '@/components/theme'
import { BASE_PATH, config, ORIGIN } from '@/lib/config'
import { navTree } from '@/lib/nav'
import { TooltipProvider } from '@kevinschaich/components/ui/tooltip'
import type { Metadata, Viewport } from 'next'
import { Fragment_Mono } from 'next/font/google'
import type { ReactNode } from 'react'
import './globals.css'
// The docs' own stylesheet, which Mintlify loads after its theme.
import '../style.css'

// Public Sans comes with the components' theme; Fragment Mono is darkgrade.com's face for code and readings.
const mono = Fragment_Mono({ subsets: ['latin'], weight: '400', variable: '--font-site-mono', display: 'swap' })

export const metadata: Metadata = {
    metadataBase: new URL(ORIGIN),
    applicationName: config.name,
    // Search engines take PNG and ICO (Google lists no SVG), iOS a PNG touch icon; browsers prefer the SVG.
    icons: {
        icon: [
            { url: `${BASE_PATH}${config.favicon}`, type: 'image/svg+xml' },
            ...[16, 32, 48, 96].map(size => ({
                url: `${BASE_PATH}/assets/favicons/favicon-${size}x${size}.png`,
                sizes: `${size}x${size}`,
                type: 'image/png',
            })),
            { url: `${BASE_PATH}/assets/favicons/android-chrome-192x192.png`, sizes: '192x192', type: 'image/png' },
        ],
        shortcut: `${BASE_PATH}/assets/favicons/favicon.ico`,
        apple: { url: `${BASE_PATH}/assets/favicons/apple-touch-icon.png`, sizes: '180x180' },
    },
    appleWebApp: { title: config.name },
}

export const viewport: Viewport = {
    viewportFit: 'cover',
    themeColor: [
        { media: '(prefers-color-scheme: light)', color: '#f8f8f8' },
        { media: '(prefers-color-scheme: dark)', color: '#0a0a0b' },
    ],
}

async function stars(href?: string): Promise<number | undefined> {
    const repo = href?.match(/github\.com\/([^/]+\/[^/?#]+)/)?.[1]
    if (!repo) return undefined
    try {
        const res = await fetch(`https://api.github.com/repos/${repo}`, {
            next: { revalidate: 3600 },
            headers: { accept: 'application/vnd.github+json' },
        })
        return res.ok ? ((await res.json()) as { stargazers_count: number }).stargazers_count : undefined
    } catch {
        return undefined
    }
}

export default async function RootLayout({ children }: { children: ReactNode }) {
    const tree = navTree()
    const primary = config.navbar?.primary
    const links = (config.navbar?.links ?? []).map(l => ({
        label: l.label,
        href: l.href,
        icon: <Icon icon={l.icon ?? 'link'} size={16} />,
    }))
    return (
        <html lang="en" className={mono.variable} suppressHydrationWarning>
            <head>
                <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
            </head>
            <body className="font-sans antialiased">
                <UIProvider>
                    <TooltipProvider>
                        <a
                            href="#content"
                            className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-lg focus:bg-white focus:px-3 focus:py-2"
                        >
                            Skip to main content
                        </a>
                        <Frame>
                            <Navbar
                                tree={tree}
                                logo={{
                                    light: `${BASE_PATH}${config.logo.light}`,
                                    dark: `${BASE_PATH}${config.logo.dark}`,
                                    alt: config.name,
                                }}
                                links={links}
                                primary={
                                    primary && {
                                        label: primary.label,
                                        href: primary.href,
                                        icon: <Icon icon={primary.type === 'github' ? 'github' : 'link'} size={16} />,
                                        stars: primary.type === 'github' ? await stars(primary.href) : undefined,
                                    }
                                }
                            />
                            <Sidebar tree={tree} />
                            <main
                                id="content-container"
                                className="scroll-thin mx-2 mb-2 rounded-2xl border border-gray-200/70 bg-background-light px-4 pt-6 sm:px-8 sm:pt-8 lg:fixed lg:top-14 lg:right-[calc(var(--assistant-gap)+8px)] lg:bottom-2 lg:left-[264px] lg:mx-0 lg:mb-0 lg:ml-2 lg:overflow-y-auto lg:px-16 lg:pt-12 dark:border-white/[0.07] dark:bg-background-dark"
                            >
                                {children}
                            </main>
                            <Assistant />
                            <Search />
                        </Frame>
                    </TooltipProvider>
                </UIProvider>
            </body>
        </html>
    )
}
