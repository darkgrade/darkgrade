import { JsonLd, webPageGraph } from '@/app/components/jsonld'
import { pageMetadata } from '@/app/components/page-metadata'
import { Privacy } from '@/app/components/privacy/privacy'

const PAGE = {
    title: 'Privacy · Darkgrade',
    description: 'Data we collect, why we collect it, which services we use, and the controls you have.',
    path: '/privacy',
}

export const metadata = pageMetadata(PAGE)

export default function PrivacyPage() {
    return (
        <>
            <JsonLd data={webPageGraph({ ...PAGE, name: 'Privacy' })} />
            <Privacy />
        </>
    )
}
