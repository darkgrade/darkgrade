import { Home } from '@/app/components/home/home'
import { JsonLd, ORGANIZATION, SOFTWARE, webPageGraph, WEBSITE } from '@/app/components/jsonld'
import { pageMetadata, SITE_DESCRIPTION, SITE_TITLE } from '@/app/components/page-metadata'

const homeMetadata = pageMetadata({ title: SITE_TITLE, description: SITE_DESCRIPTION, path: '/' })

// iMessage plays an og:video in place of the picture; X has no video for a summary card and keeps the picture.
// Both are drawn by `bun run motion-card`, the picture being the video's first frame so nothing jumps between them.
// Next resolves only pictures against metadataBase, so the video's address is whole.
const MOTION_STILL = {
    url: '/darkgrade_opengraph_motion.png',
    type: 'image/png',
    width: 1200,
    height: 630,
    alt: 'Darkgrade: run Sony, Canon and Nikon cameras from your computer',
}
const MOTION_CARD = {
    url: 'https://darkgrade.com/darkgrade_opengraph_motion.mp4',
    type: 'video/mp4',
    width: 1200,
    height: 630,
}

export const metadata = {
    ...homeMetadata,
    openGraph: {
        ...homeMetadata.openGraph,
        images: [MOTION_STILL],
        videos: [{ ...MOTION_CARD, secureUrl: MOTION_CARD.url }],
    },
    twitter: { ...homeMetadata.twitter, images: [MOTION_STILL] },
}

// Who this site is, for search engines: Google names a site and reads its organization from the home page, and
// the four products are named here as software with who publishes them.
const SITE_DATA = webPageGraph({
    path: '/',
    name: SITE_TITLE,
    description: SITE_DESCRIPTION,
    extra: [WEBSITE, ORGANIZATION, ...SOFTWARE],
})

export default function HomePage() {
    return (
        <>
            <JsonLd data={SITE_DATA} />
            <Home />
        </>
    )
}
