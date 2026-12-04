/* Who the site is and what each page is, for search engines, as schema.org JSON-LD. A page states only what a
   visitor can read on it: the home page carries the short Organization, /about the same one (same @id) with its
   address and people. The docs' pages (apps/docs/lib/jsonld.ts) point at these @ids. */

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

/** The four products, in the site's order: Studio, MCP, CLI, Slate. Each points at its docs. */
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
    description: string
    type?: 'WebPage' | 'AboutPage' | 'CollectionPage'
    /** The @id of the thing the page is chiefly about; its node goes in `extra` unless it is the organization or site. */
    mainEntity?: string
    /** More nodes for the same block. */
    extra?: Node[]
}

/** One page's block: the page itself, as part of the site and about the company, and its trail from the home page. */
export function webPageGraph({ path, name, description, type = 'WebPage', mainEntity, extra = [] }: WebPageGraph) {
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
                      { '@type': 'ListItem', position: 2, name, item: url },
                  ],
              },
          ]
    return { '@context': 'https://schema.org', '@graph': [page, ...trail, ...extra] }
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
