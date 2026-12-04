import type { Metadata } from 'next'

import { SheetHeadline, SheetPage, SheetSection } from '@/app/components/sheet-page'
import { DOCS, LINKS } from '@/app/components/site-links'

// A missing page says so in its own title and names no canonical address; Next itself marks every 404 noindex.
export const metadata: Metadata = {
    title: 'Page not found · Darkgrade',
    description: 'There is no page at this address. Start from the home page or the docs.',
}

const DOCUMENT_NUMBER = 'DG-404'

/** Where someone who landed on a dead address most likely meant to go: the site, then the docs by product. */
const PLACES = [
    { label: 'Home', detail: 'What Darkgrade is', href: '/' },
    { label: 'Docs', detail: 'Start here', href: '/docs/overview' },
    { label: 'Studio', detail: 'For creatives: the Mac app', href: '/docs/studio' },
    { label: 'MCP', detail: 'For AI directors: Claude and Cursor direct the camera', href: '/docs/ai' },
    { label: 'CLI', detail: 'For hackers: the darkgrade command', href: '/docs/cli' },
    { label: 'Slate', detail: 'For developers: the TypeScript library', href: '/docs/slate' },
    { label: 'Supported cameras', detail: 'Sony, Canon and Nikon cameras, by model', href: DOCS.cameras },
    { label: 'FAQ', detail: 'Questions, answered', href: '/docs/overview/faq' },
    { label: 'GitHub', detail: 'The source', href: LINKS.github },
    { label: 'Discord', detail: 'Ask us', href: LINKS.discord },
]

/** The page for an address that has nothing at it: it says so, and offers the places people look for. */
export default function NotFound() {
    return (
        <SheetPage name="404" title="Page not found" document={DOCUMENT_NUMBER}>
            <SheetHeadline
                first="Nothing at"
                second="this"
                lit="address."
                lede="The page may have moved, or the link was mistyped. Everything on the site is one step from here."
            />
            <SheetSection name="Go to" title="Where to look">
                <ul className="pt-[clamp(24px,4vh,44px)] pb-[clamp(72px,14vh,160px)]">
                    {PLACES.map(place => (
                        <li key={place.href} className="border-b border-hair">
                            <a
                                href={place.href}
                                {...(place.href.startsWith('http') ? { target: '_blank', rel: 'noopener' } : {})}
                                className="group flex items-baseline justify-between gap-5 py-[13px] text-body"
                            >
                                <span className="text-ink transition-colors duration-300 group-hover:text-gold">
                                    {place.label}
                                </span>
                                <span className="text-right text-ink-66">{place.detail}</span>
                            </a>
                        </li>
                    ))}
                </ul>
            </SheetSection>
        </SheetPage>
    )
}
