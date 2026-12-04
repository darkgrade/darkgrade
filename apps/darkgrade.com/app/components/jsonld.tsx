/* Who the site is and what each page is, for search engines, as schema.org JSON-LD. Every page states the site and
   the short Organization, so a reader of one page alone knows whose it is; /about states the same Organization (same
   @id) with its address and people. The docs' pages (apps/docs/lib/jsonld.ts) repeat these nodes under the same @ids. */

const ORIGIN = 'https://darkgrade.com'

export const ORG_ID = `${ORIGIN}/#organization`
export const SITE_ID = `${ORIGIN}/#website`

type Node = Record<string, unknown>

/** The site, named as Google names it in results. */
export const WEBSITE: Node = {
    '@type': 'WebSite',
    '@id': SITE_ID,
    name: 'Darkgrade',
    alternateName: ['darkgrade.com'],
    url: `${ORIGIN}/`,
    publisher: { '@id': ORG_ID },
}

/** The company. The legal name is the footer's; the profiles are the organization's own pages on other sites. */
export const ORGANIZATION: Node = {
    '@type': 'Organization',
    '@id': ORG_ID,
    name: 'Darkgrade',
    legalName: 'Darkgrade, Inc.',
    url: `${ORIGIN}/`,
    logo: { '@type': 'ImageObject', url: `${ORIGIN}/darkgrade_combo_light.png`, width: 1600, height: 242 },
    description: 'Darkgrade makes software that runs Sony, Canon and Nikon cameras from a computer.',
    sameAs: [
        'https://github.com/darkgrade',
        'https://x.com/darkgradehq',
        'https://www.linkedin.com/company/darkgrade',
        'https://www.ycombinator.com/companies/darkgrade',
    ],
}

/** The four products, in the site's order: Studio, MCP, CLI, Slate. Each node's `url` is where its documentation starts. */
export const SOFTWARE: Node[] = [
    {
        '@type': 'SoftwareApplication',
        '@id': `${ORIGIN}/#studio`,
        name: 'Darkgrade Studio',
        description:
            'The Mac app that runs a Sony, Canon or Nikon camera from your desk: live view, settings, photos, video and files off the card.',
        url: `${ORIGIN}/docs/studio`,
        operatingSystem: 'macOS',
        applicationCategory: 'MultimediaApplication',
        publisher: { '@id': ORG_ID },
    },
    {
        '@type': 'SoftwareApplication',
        '@id': `${ORIGIN}/#mcp`,
        name: 'Darkgrade MCP',
        description:
            'Camera tools over the Model Context Protocol, so Claude, Cursor and other AI apps can set, focus, shoot and record with a Sony, Canon or Nikon camera.',
        url: `${ORIGIN}/docs/ai`,
        applicationCategory: 'DeveloperApplication',
        publisher: { '@id': ORG_ID },
    },
    {
        '@type': 'SoftwareApplication',
        '@id': `${ORIGIN}/#cli`,
        name: 'Darkgrade CLI',
        description:
            'The darkgrade command: run a Sony, Canon or Nikon camera from the terminal, one command for each camera operation.',
        url: `${ORIGIN}/docs/cli`,
        applicationCategory: 'DeveloperApplication',
        downloadUrl: 'https://www.npmjs.com/package/darkgrade',
        publisher: { '@id': ORG_ID },
    },
    {
        '@type': 'SoftwareSourceCode',
        '@id': `${ORIGIN}/#slate`,
        name: 'Darkgrade Slate',
        alternateName: '@darkgrade/slate',
        description: 'The TypeScript library for controlling Sony, Canon and Nikon cameras from your own code.',
        url: `${ORIGIN}/docs/slate`,
        codeRepository: 'https://github.com/darkgrade/darkgrade',
        programmingLanguage: 'TypeScript',
        publisher: { '@id': ORG_ID },
    },
]

interface WebPageGraph {
    /** The page's address from the site's root: '/', '/about'. */
    path: string
    name: string
    /** The page's name in its trail from the home page, in a word or two: 'Studio', 'Press kit'. Without it, `name`. */
    crumb?: string
    description: string
    type?: 'WebPage' | 'AboutPage' | 'CollectionPage'
    /** The @id of the thing the page is chiefly about; its node goes in `extra` unless it is the organization or site. */
    mainEntity?: string
    /** More nodes for the same block. One with the site's or the organization's @id stands in for the shared node. */
    extra?: Node[]
}

/**
 * One page's block: the page itself, as part of the site and about the company, its trail from the home page, and the
 * site and the company themselves, so nothing in the block points at a node the page does not state.
 */
export function webPageGraph({
    path,
    name,
    crumb = name,
    description,
    type = 'WebPage',
    mainEntity,
    extra = [],
}: WebPageGraph) {
    const home = path === '/'
    const url = `${ORIGIN}${path}`
    const page: Node = {
        '@type': type,
        '@id': `${url}#webpage`,
        url,
        name,
        description,
        inLanguage: 'en',
        isPartOf: { '@id': SITE_ID },
        about: { '@id': ORG_ID },
        ...(mainEntity ? { mainEntity: { '@id': mainEntity } } : {}),
        ...(home ? {} : { breadcrumb: { '@id': `${url}#breadcrumb` } }),
    }
    // The home page is the trail's root, so it has no trail of its own.
    const trail: Node[] = home
        ? []
        : [
              {
                  '@type': 'BreadcrumbList',
                  '@id': `${url}#breadcrumb`,
                  itemListElement: [
                      { '@type': 'ListItem', position: 1, name: 'Darkgrade', item: `${ORIGIN}/` },
                      { '@type': 'ListItem', position: 2, name: crumb, item: url },
                  ],
              },
          ]
    const stated = new Set(extra.map(node => node['@id']))
    const shared = [WEBSITE, ORGANIZATION].filter(node => !stated.has(node['@id']))
    return { '@context': 'https://schema.org', '@graph': [page, ...trail, ...shared, ...extra] }
}

/** The block as a script element. '<' is written as its escape, so no text in the data can close the element. */
export function JsonLd({ data }: { data: unknown }) {
    return (
        <script
            type="application/ld+json"
            dangerouslySetInnerHTML={{ __html: JSON.stringify(data).replace(/</g, '\\u003c') }}
        />
    )
}
