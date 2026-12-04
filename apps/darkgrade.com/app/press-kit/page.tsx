import { JsonLd, webPageGraph } from '@/app/components/jsonld'
import { pageMetadata } from '@/app/components/page-metadata'
import { PressKit } from '@/app/press-kit/press-kit'

const PAGE = {
    title: 'Press kit · Darkgrade',
    description:
        'Darkgrade logos and images, drawn by the site itself at the size each platform asks for. Take one, or the whole set as a zip.',
    path: '/press-kit',
}

export const metadata = pageMetadata(PAGE)

export default function PressKitPage() {
    return (
        <>
            <JsonLd data={webPageGraph({ ...PAGE, name: 'Press kit' })} />
            <PressKit />
        </>
    )
}
