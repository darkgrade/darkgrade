import { About } from '@/app/components/about/about'
import { TEAM } from '@/app/components/about/team'
import { JsonLd, ORG_ID, ORGANIZATION, webPageGraph } from '@/app/components/jsonld'
import { pageMetadata } from '@/app/components/page-metadata'

const PAGE = {
    title: 'About · Darkgrade',
    description:
        'The people behind Darkgrade: a small team in Denver, Colorado, making software that runs Sony, Canon and Nikon cameras from a computer.',
    path: '/about',
}

export const metadata = pageMetadata(PAGE)

/** Someone on the page, as the page shows them: name, role and their own links. */
const people = TEAM.map(person => ({
    '@type': 'Person',
    name: person.name,
    jobTitle: person.role,
    image: `https://darkgrade.com${person.portrait}`,
    sameAs: person.links.map(link => link.href),
    worksFor: { '@id': ORG_ID },
}))
const isFounder = (person: { jobTitle: string }) => person.jobTitle.includes('Founder')

// The company in full, under the same @id as the home page's: this page shows where it is and who is in it.
const ABOUT_DATA = webPageGraph({
    ...PAGE,
    name: 'About',
    type: 'AboutPage',
    mainEntity: ORG_ID,
    extra: [
        {
            ...ORGANIZATION,
            address: { '@type': 'PostalAddress', addressLocality: 'Denver', addressRegion: 'CO', addressCountry: 'US' },
            founder: people.filter(isFounder),
            employee: people.filter(person => !isFounder(person)),
        },
    ],
})

export default function AboutPage() {
    return (
        <>
            <JsonLd data={ABOUT_DATA} />
            <About />
        </>
    )
}
