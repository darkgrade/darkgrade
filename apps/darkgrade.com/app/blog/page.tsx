import { Blog } from '@/app/components/blog/blog'
import { JsonLd, webPageGraph } from '@/app/components/jsonld'
import { pageMetadata } from '@/app/components/page-metadata'

const PAGE = {
    title: 'Blog · Darkgrade',
    description:
        'What we are learning about cameras, local models and the cut. Coming soon; until then we write in the open on GitHub and in Discord.',
    path: '/blog',
}

export const metadata = pageMetadata({ ...PAGE, index: false })

export default function BlogPage() {
    return (
        <>
            <JsonLd data={webPageGraph({ ...PAGE, name: 'Blog' })} />
            <Blog />
        </>
    )
}
