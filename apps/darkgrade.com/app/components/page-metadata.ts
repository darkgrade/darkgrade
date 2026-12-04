import type { Metadata } from 'next'

/** The home page's title and description; the layout uses the same pair for any page without its own. */
export const SITE_TITLE = 'Darkgrade — Camera control for Sony, Canon and Nikon'
export const SITE_DESCRIPTION =
    'Darkgrade runs a Sony, Canon or Nikon camera from your computer: Studio for Mac, MCP tools for Claude and Cursor, the darkgrade CLI and Slate, a TypeScript library.'

/** The account link previews credit on X. */
const X_SITE = '@darkgradehq'

interface PageMetadata {
    /** The whole <title>, as a search result shows it. */
    title: string
    description: string
    /** The page's address from the site's root: '/', '/about'. */
    path: string
    /** False for a page with nothing on it yet: it is kept out of search results while its links are still followed. */
    index?: boolean
}

/**
 * What one page says about itself in <head>. Next replaces `openGraph` and `twitter` whole in each segment and
 * never fills them from `title`, so a page that sets only its title shares the home page's name and address;
 * every page states all of them here. The share picture is the segment's own opengraph-image, which Next adds to both.
 */
export function pageMetadata({ title, description, path, index = true }: PageMetadata): Metadata {
    return {
        title,
        description,
        alternates: { canonical: path },
        openGraph: { title, description, url: path, siteName: 'Darkgrade', type: 'website' },
        twitter: { card: 'summary_large_image', site: X_SITE, title, description },
        ...(index ? {} : { robots: { index: false, follow: true } }),
    }
}
