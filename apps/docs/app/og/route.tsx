import { config, SITE } from '@/lib/config'
import { loadPage } from '@/lib/content'
import { cardText, sectionOf } from '@/lib/jsonld'
import { backdropDataURI, CARD_SIZE, darkgradeMark, OgCard } from '@kevinschaich/components/og'
import { ImageResponse } from 'next/og'

// Each page's link preview, drawn the way darkgrade.com draws its pages' cards (drawPageCard in
// apps/darkgrade.com/app/components/page-card.tsx): the shared OgCard over the brand's dust, in the brand's faces.
// It takes a page's path and reads the words from the page, so nobody can put their own words on the card.

/** One face, fetched while the card is drawn; an old user agent makes Google serve the TTF that Satori reads. */
async function face(family: string, weight: 400 | 500 | 600, name: 'body' | 'heading' | 'mono') {
    const stylesheet = await fetch(
        `https://fonts.googleapis.com/css2?family=${encodeURIComponent(family)}:wght@${weight}`,
        {
            headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 6.1) AppleWebKit/534.30' },
            cache: 'force-cache',
        }
    ).then(response => response.text())
    const source = stylesheet.match(/src: url\((.+?)\)/)?.[1]
    if (!source) throw new Error(`No font file for ${family} ${weight}`)
    const data = await fetch(source, { cache: 'force-cache' }).then(response => response.arrayBuffer())
    return { name, weight, style: 'normal' as const, data }
}

export async function GET(req: Request) {
    const path = new URL(req.url).searchParams.get('path') ?? ''
    const page = /^[a-z0-9/_.-]{1,200}$/i.test(path) ? loadPage(path) : null
    if (path && !page) return new Response('Not found', { status: 404 })
    // The card names what the page's title and trail name: its product (Studio, MCP, CLI, Slate), not a sidebar
    // group that every product has ("Guides", "Reference").
    const division = page ? sectionOf(page.path) : undefined
    // The title, and as much of the description as fits under it: what does not fit is cut between words, not
    // left to push the logo and the address off the card.
    const words = page ? cardText(page) : { main: config.name }
    const [fonts, background] = await Promise.all([
        Promise.all([
            face('Public Sans', 400, 'body'),
            face('Public Sans', 500, 'heading'),
            face('Public Sans', 600, 'heading'),
            face('Fragment Mono', 400, 'mono'),
            // Without the faces the card still draws in the renderer's own: a link-preview crawler never gets a 500.
        ]).catch(() => undefined),
        backdropDataURI(),
    ])
    return new ImageResponse(
        <OgCard
            logo={{ mark: darkgradeMark.dark, name: config.name }}
            main={words.main}
            sub={words.sub}
            address={`${new URL(SITE).host}/docs${division ? ` · ${division}` : ''}`}
            background={background}
        />,
        { ...CARD_SIZE, fonts, headers: { 'cache-control': 'public, max-age=86400, s-maxage=604800' } }
    )
}
