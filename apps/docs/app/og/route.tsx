import { config, navFor, SITE } from '@/lib/config'
import { loadPage } from '@/lib/content'
import { backdropDataURI, darkgradeMark, OgCard } from '@kevinschaich/components/og'
import { ImageResponse } from 'next/og'

// Each page's card: the brand backdrop, the mark, the page's title and description. It takes a page's path and reads
// the words from the page, so nobody can put their own words on the brand's card.
export async function GET(req: Request) {
    const path = new URL(req.url).searchParams.get('path') ?? ''
    const page = /^[a-z0-9/_.-]{1,200}$/i.test(path) ? loadPage(path) : null
    const division = page ? navFor(page.path)?.groups.at(-1) : undefined
    return new ImageResponse(
        <OgCard
            background={await backdropDataURI()}
            logo={{ mark: darkgradeMark.dark, name: config.name }}
            main={page?.title ?? config.name}
            sub={page?.description}
            address={`${new URL(SITE).host}/docs${division ? ` · ${division}` : ''}`}
        />,
        { width: 1200, height: 630, headers: { 'cache-control': 'public, max-age=86400, s-maxage=604800' } }
    )
}
