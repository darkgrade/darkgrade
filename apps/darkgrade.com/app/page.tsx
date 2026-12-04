import { Home } from '@/app/components/home/home'

// Who this site is, for search engines: Google names a site and reads its organization from the home page only.
// The docs' pages (apps/docs/lib/jsonld.ts) point at these same @ids.
const SITE_DATA = {
    '@context': 'https://schema.org',
    '@graph': [
        {
            '@type': 'WebSite',
            '@id': 'https://darkgrade.com/#website',
            name: 'Darkgrade',
            alternateName: ['darkgrade.com'],
            url: 'https://darkgrade.com/',
            publisher: { '@id': 'https://darkgrade.com/#organization' },
        },
        {
            '@type': 'Organization',
            '@id': 'https://darkgrade.com/#organization',
            name: 'Darkgrade',
            url: 'https://darkgrade.com/',
            logo: { '@type': 'ImageObject', url: 'https://darkgrade.com/darkgrade_combo_light.png' },
            sameAs: ['https://github.com/darkgrade', 'https://x.com/darkgradehq'],
        },
    ],
}

export default function HomePage() {
    return (
        <>
            <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(SITE_DATA) }} />
            <Home />
        </>
    )
}
