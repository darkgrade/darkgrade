import { Home } from '@/app/components/home/home'
import { JsonLd, ORGANIZATION, SOFTWARE, webPageGraph, WEBSITE } from '@/app/components/jsonld'
import { pageMetadata, SITE_DESCRIPTION, SITE_TITLE } from '@/app/components/page-metadata'

export const metadata = pageMetadata({ title: SITE_TITLE, description: SITE_DESCRIPTION, path: '/' })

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
