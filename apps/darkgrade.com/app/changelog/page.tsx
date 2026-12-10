import { Changelog } from '@/app/components/changelog/changelog'
import { JsonLd, webPageGraph } from '@/app/components/jsonld'
import { pageMetadata } from '@/app/components/page-metadata'

const PAGE = {
    title: 'Changelog · Darkgrade',
    description:
        'A record of what ships in Studio, MCP, the CLI and Slate. Coming soon; until then, changes to Slate, MCP and the CLI are public on GitHub as they merge.',
    path: '/changelog',
}

export const metadata = pageMetadata({ ...PAGE, index: false })

export default function ChangelogPage() {
    return (
        <>
            <JsonLd data={webPageGraph({ ...PAGE, name: 'Changelog' })} />
            <Changelog />
        </>
    )
}
