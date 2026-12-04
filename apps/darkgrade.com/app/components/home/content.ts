import { CLI, MCP, PRODUCTS, SLATE, STUDIO } from '@/app/components/products'
import { DOCS, LINKS, NPM_INSTALL } from '@/app/components/site-links'

/* The words of the home page. */

export { CLI, DOCS, LINKS, MCP, NPM_INSTALL, PRODUCTS, SLATE, STUDIO }

export const HERO = {
    eyebrow: 'Camera control for Sony, Canon and Nikon',
    headline: ['Shoot more.', 'Edit less.'],
    lede: 'Darkgrade runs your Sony, Canon or Nikon camera from your Mac: settings, focus, photos, live view, video and the files on the card. Soon it returns a first cut, on your own machine. You stay the director.',
    /** The button that plays the page through from its start. */
    watch: 'Watch it in action',
    /** The waitlist is kept on the Discord until it has a form of its own. */
    secondary: { label: 'Join the alpha waitlist', href: LINKS.discord },
} as const

export const MANIFESTO = ['Record is one button.', 'The rest are in your way.', 'We’re deleting the rest.'] as const

export const PRINCIPLES = [
    {
        index: '/01',
        title: 'You stay the director',
        body: 'We don’t generate footage or people. We make your real footage move faster — and give you back your evenings.',
    },
    {
        index: '/02',
        title: 'Local-first & private',
        body: 'Camera control, speech recognition and text models run on your machine by default. We don’t train on your footage.',
    },
    {
        index: '/03',
        title: 'Open & fair',
        body: 'Slate is open source and free to use. Studio will be a paid app, and we’ll publish the price before we charge for it.',
        /** A line of its own under the body, all of it a link. */
        link: { label: 'Our code is on GitHub. Read it here.', href: LINKS.github },
    },
    {
        index: '/04',
        title: 'Better tools, better stories',
        body: 'We believe good taste can’t be automated, and authentic human connection can’t be engineered. Our mission is to build better tools, so creators can tell better stories.',
    },
] as const

export const DREAM = {
    eyebrow: 'The point of all this',
    line: 'Somewhere, two people have a podcast in their heads',
    turn: 'humanity will never hear.',
    punch: 'The world is still waiting on what you haven’t made yet.',
    /** The one button under the closing words: it goes to the Discord. */
    action: 'Help shape our future',
} as const

/** How many cameras Darkgrade works with, by maker: the list is the documentation's camera compatibility page. */
export const CAMERAS = {
    total: 97,
    line: 'Works with 97 Sony, Canon and Nikon cameras.',
    /** The words that link to the list. */
    ask: 'Is my camera supported?',
    href: DOCS.cameras,
    /** What the title block rolls through. */
    byMaker: ['30 Sony cameras', '52 Canon cameras', '15 Nikon cameras'],
} as const

/** The link to the film, in words that say what it shows. */
export const DEMO = { label: 'Watch the demo: Darkgrade running a camera', href: LINKS.youtube } as const

/** The four products as a block of their own, under the film of the page. */
export const PRODUCT_BLOCK = {
    eyebrow: 'Products',
    title: 'Four ways to run your camera.',
    /** The links under the four, into the documentation. */
    more: [
        { label: CAMERAS.ask, href: DOCS.cameras },
        { label: 'What is PTP?', href: DOCS.ptp },
        { label: 'Read the documentation', href: LINKS.docs },
    ],
} as const

/** What people ask first, each answered in a sentence or two that stands alone. The answers are the documentation's. */
export const QUESTIONS: readonly { ask: string; answer: string; link?: { label: string; href: string } }[] = [
    {
        ask: 'What is Darkgrade?',
        answer: 'Darkgrade is camera control for Sony, Canon and Nikon cameras. It runs the camera from your computer over USB: settings, focus, photos, live view, video and the files on the card. It comes as four products: Studio, MCP, the CLI and Slate.',
    },
    {
        ask: 'Which cameras work with Darkgrade?',
        answer: 'Darkgrade works with 97 Sony, Canon and Nikon cameras: 30 Sony, 52 Canon and 15 Nikon. What a camera offers also depends on its firmware, mode and lens.',
        link: { label: 'See all 97 supported cameras', href: DOCS.cameras },
    },
    {
        ask: 'Do I need the manufacturer’s SDK?',
        answer: 'No. Over USB, Darkgrade talks to the camera in PTP, the protocol it already speaks, with a driver of its own for Sony, for Canon and for Nikon. Close the maker’s own app first: only one program can hold a camera’s USB connection.',
        link: { label: 'How PTP camera control works', href: DOCS.ptp },
    },
    {
        ask: 'Can Claude or Cursor run my camera?',
        answer: 'Yes. Darkgrade gives Claude, Cursor and any other MCP app a tool for every camera operation, so you ask in your own words and it sets the camera, focuses and shoots. Studio serves the tools with no code; from the next CLI release, so does one command, npx darkgrade mcp.',
        link: { label: 'MCP quickstart for Claude and Cursor', href: DOCS.mcp },
    },
    {
        ask: 'Is this tethered shooting?',
        answer: 'Yes. Tethering is shooting with the camera connected to a computer, which controls it and receives each photo as it is taken. Darkgrade does that, and also runs live view, focus, video recording and the files on the card.',
    },
    {
        ask: 'What does it run on?',
        answer: 'Studio runs on a Mac with Apple silicon. The CLI and Slate run on macOS or Linux with Node.js 22.18 or later.',
        link: { label: 'CLI quickstart', href: DOCS.cli },
    },
    {
        ask: 'How does it connect to the camera?',
        answer: 'Over USB, with a data cable. Slate can also reach Canon and Nikon cameras over Wi-Fi.',
        link: { label: 'Wi-Fi with PTP/IP', href: DOCS.wifi },
    },
]

/** The library's earlier name, said once so the two are known to be one. */
export const RENAMED = 'Slate was previously called Link (@darkgrade/link).'

/** Everyone who has backed the company, the four who led first. `site` is the page where they say so. */
export const BACKERS = [
    { name: 'Y Combinator', site: LINKS.yCombinator },
    { name: 'Orange Collective', site: 'https://www.orangecollective.vc/portfolio/darkgrade' },
    { name: 'Forward Deployed VC', site: 'https://fdvc.com/#portfolio' },
    { name: 'Transpose Platform', site: 'https://www.transposeplatform.vc/portfolio/darkgrade' },
    { name: 'Coughdrop Capital' },
    { name: 'Tango.vc' },
    { name: 'DTX Ventures' },
    { name: 'Imagination Capital' },
    { name: 'Good AI Capital' },
    { name: '5x5 Studio' },
    { name: 'NewAlpha VC' },
] as const

/** Their names alone, for the title block, which rolls through them. */
export const BACKED_BY = BACKERS.map(backer => backer.name)

export const EXPERIMENTS = [
    { name: 'Toolbench', description: 'Local models that make tool calls', href: '/toolbench/' },
    { name: 'Voicebench', description: 'Speech models on real voices', href: '/voicebench/' },
    { name: 'Cambench', description: 'Camera specs, verified across sources', href: '/cambench/' },
] as const
