import { JsonLd, webPageGraph } from '@/app/components/jsonld'
import { pageMetadata } from '@/app/components/page-metadata'
import { Pricing } from '@/app/components/pricing/pricing'

const PAGE = {
    title: 'Pricing · Darkgrade',
    description:
        'Camera control in Darkgrade Studio is free. The rest of Studio is one purchase, $99, with thirty days to try it first. Plans for teams and for companies that build on Slate.',
    path: '/pricing',
}

export const metadata = pageMetadata(PAGE)

export default function PricingPage() {
    return (
        <>
            <JsonLd data={webPageGraph({ ...PAGE, name: 'Pricing' })} />
            <Pricing />
        </>
    )
}
