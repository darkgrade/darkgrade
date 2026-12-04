import { Careers } from '@/app/components/careers/careers'
import { JsonLd, webPageGraph } from '@/app/components/jsonld'
import { pageMetadata } from '@/app/components/page-metadata'

const PAGE = {
    title: 'Careers · Darkgrade',
    description:
        'There are no open roles at Darkgrade right now. If you want to build with us, say hello in our Discord.',
    path: '/careers',
}

export const metadata = pageMetadata(PAGE)

export default function CareersPage() {
    return (
        <>
            <JsonLd data={webPageGraph({ ...PAGE, name: 'Careers' })} />
            <Careers />
        </>
    )
}
