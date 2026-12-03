import { config, SITE } from '@/lib/config'
import { backdropDataURI, darkgradeMark, OgCard } from '@kevinschaich/components/og'
import { ImageResponse } from 'next/og'

// Each page's card: the brand backdrop, the mark, the page's title and description.
export async function GET(req: Request) {
    const q = new URL(req.url).searchParams
    const title = q.get('title')?.slice(0, 120) || config.name
    const description = q.get('description')?.slice(0, 200) ?? undefined
    const division = q.get('division')
    return new ImageResponse(
        <OgCard
            background={await backdropDataURI()}
            logo={{ mark: darkgradeMark.dark, name: config.name }}
            main={title}
            sub={description}
            address={`${new URL(SITE).host}/docs${division ? ` · ${division}` : ''}`}
        />,
        { width: 1200, height: 630, headers: { 'cache-control': 'public, max-age=86400, immutable' } }
    )
}
