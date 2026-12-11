import { DOCS, LINKS } from '@/app/components/site-links'

/*
 * The words and numbers of the Pricing page, written once: the four plans, the table that compares
 * them, what is never charged for, and the questions. A feature marked `next` is not in Studio yet
 * and is shown as Next, as the home page marks what is coming.
 */

export interface PlanFeature {
    /** The few words that name the feature, set bold so a list can be read down its first words. */
    lead?: string
    /** The rest of the line, as it follows the lead: it starts with its own space or comma. */
    text?: string
    next?: boolean
}

export interface Plan {
    name: string
    /** Who it is for, in the slate's capitals. */
    audience: string
    /** What it is, in a sentence. */
    line: string
    price: string
    /** How the price is paid: once, a year. */
    per: string
    /** The one thing to know about the price. */
    note: string
    /** What the list of features adds to: "Everything in Free, and". */
    adds?: string
    features: readonly PlanFeature[]
    /** The plan most people buy: its price is the one that is lit. */
    lit?: boolean
}

const next = (feature: PlanFeature): PlanFeature => ({ ...feature, next: true })

export const PLANS: readonly Plan[] = [
    {
        name: 'Free',
        audience: 'For trying it',
        line: 'Run your camera from your Mac.',
        price: '$0',
        per: 'forever',
        note: 'Thirty days of everything in Creator when you first open Studio. No card.',
        adds: 'Camera control',
        features: [
            { lead: 'Live view', text: ' from the camera' },
            { lead: 'Every setting', text: ' the camera offers' },
            { lead: 'Photos and video recording' },
            { lead: 'AI apps run your camera', text: ' over MCP, with no meter' },
            { lead: 'Local models', text: ', unlimited' },
            next({ text: 'Cloud models on your own key' }),
        ],
    },
    {
        name: 'Creator',
        audience: 'For one person',
        line: 'Everything one person can use. Yours to keep.',
        price: '$99',
        per: 'once',
        note: '$199 from the day First Cut ships. Buy before then and First Cut is included.',
        adds: 'Everything in Free, and',
        lit: true,
        features: [
            { lead: 'Histogram, waveform and vectorscope' },
            { lead: 'Zebras and focus peaking' },
            { lead: 'Voice control', text: ' and the assistant' },
            { lead: 'Card browser:', text: ' search, preview, download' },
            next({ lead: 'First Cut' }),
            { text: 'A year of updates, then $99 a year. You can switch renewal off' },
            { text: 'One person, two Macs. The key works offline' },
        ],
    },
    {
        name: 'Team',
        audience: 'For a studio',
        line: 'Seats your company owns.',
        price: '$199',
        per: 'a seat, a year',
        note: 'One invoice. Move a seat when someone leaves.',
        adds: 'Everything in Creator, and',
        features: [
            { lead: 'Seats the company owns', text: ' and can reassign' },
            { lead: 'One admin, one invoice' },
            { lead: 'Priority support' },
            { text: 'Every update while the plan is active' },
            next({ lead: 'Shared footage and assets' }),
            next({ text: 'Shared presets and scenes' }),
            next({ text: 'Several operators on one shoot' }),
            next({ text: 'A view for the client' }),
        ],
    },
    {
        name: 'Enterprise',
        audience: 'For product builders',
        line: 'For companies that ship Slate inside a product.',
        price: '$3,000+',
        per: 'a year',
        note: 'Priced by company size.',
        adds: 'Slate, MCP and the CLI, and',
        features: [
            { lead: 'A certified camera list', text: ', tested on our bench' },
            { lead: 'A support SLA' },
            { lead: 'Priority drivers', text: ' for the cameras you ship with' },
            { lead: 'Long-term-support builds' },
            { lead: 'Engineer hours', text: ', a fixed number in the contract' },
            { text: 'Team seats included' },
        ],
    },
]

/** A cell of the comparison: in the plan, not in it, or a few words. */
export type Cell = true | false | string

export interface CompareGroup {
    name: string
    /** Each row is what is compared, then a cell for each plan in the plans' order. */
    rows: readonly (readonly [string, Cell, Cell, Cell, Cell])[]
}

const TRIAL = '30 days'
/** What a cell says of something that is not in Studio yet. */
export const NEXT = 'Next'
const all = (name: string, cell: Cell = true) => [name, cell, cell, cell, cell] as const
const paid = (name: string) => [name, TRIAL, true, true, true] as const

export const COMPARE: readonly CompareGroup[] = [
    {
        name: 'Camera control',
        rows: [all('Live view'), all('Every camera setting'), all('Photos and video recording')],
    },
    {
        name: 'On set',
        rows: [
            paid('Histogram, waveform, vectorscope'),
            paid('Zebras and focus peaking'),
            paid('Voice control'),
            paid('The assistant'),
            paid('Card browser and downloads'),
        ],
    },
    { name: 'The edit', rows: [all('First Cut', NEXT)] },
    {
        name: 'For AI apps and developers',
        rows: [
            all('Slate, MCP and the CLI, open source'),
            all('AI apps run your camera over MCP', 'Unlimited'),
            paid('AI apps use Studio’s scopes and card'),
            all('Local models', 'Unlimited'),
            all('Cloud models on your own key', NEXT),
            all('Cloud models and Relay, through us', NEXT),
        ],
    },
    {
        name: 'For companies',
        rows: [
            ['Seats the company owns and can reassign', false, false, true, true],
            ['One admin, one invoice', false, false, true, true],
            ['Priority support', false, false, true, true],
            ['Shared footage and assets', false, false, NEXT, NEXT],
            ['Shared presets, several operators, client view', false, false, NEXT, NEXT],
            ['Certified camera list, SLA, engineer hours', false, false, false, true],
        ],
    },
    {
        name: 'Terms',
        rows: [
            ['How you pay', 'Nothing', 'Once', 'Per seat, yearly', 'Yearly contract'],
            ['Updates', 'Always', 'One year, then $99 a year', 'While active', 'While active'],
            ['Refund', false, '30 days', '30 days', 'By contract'],
        ],
    },
]

export const PRICING = {
    headline: { first: 'Free to shoot.', second: 'Buy it', lit: 'once.' },
    lede: 'Camera control in Studio is free. The rest of Studio is one purchase, not a subscription. Slate, MCP and the CLI are open source.',
    facts: [
        { name: 'Camera control', value: 'Free' },
        { name: 'Creator', value: '$99, once' },
        { name: 'Trial', value: '30 days, no card' },
        { name: 'Status', value: 'In alpha' },
    ],
    /** Under the plans: what can be bought today. */
    alpha: 'Studio is in alpha and its download is not public yet, so nothing is for sale today. These are the prices it opens with. Prices are in US dollars.',
    never: [
        {
            name: 'Calls to your camera',
            detail: 'An AI app can call the camera tools as often as it likes. No key, no meter.',
        },
        { name: 'Models on your Mac', detail: 'Local models are unlimited on every plan.' },
        {
            name: 'The version you bought',
            detail: 'A Creator license is yours to keep. Switch renewal off and Studio keeps working at the version you have.',
        },
    ],
    questions: [
        {
            name: 'Can I buy it today?',
            detail: 'Not yet. Studio is in alpha and its download is not public. Ask for a build on Discord, and we’ll say there when checkout opens.',
            href: LINKS.discord,
        },
        {
            name: 'Is Creator a subscription?',
            detail: 'No. You buy it once and that version is yours to keep. It comes with a year of updates. After that, updates renew at $99 a year. A switch at checkout turns that off, and you can turn it off later. If you do, nothing stops working.',
        },
        {
            name: 'What happens after the thirty days?',
            detail: 'Camera control keeps working, free. Scopes, zebras, focus peaking, voice, the assistant and the card browser ask for a Creator license. When First Cut ships, everyone on Free gets a fresh thirty days to try it.',
        },
        {
            name: 'Why $99 now and $199 later?',
            detail: 'Because First Cut isn’t finished. Until it ships, Creator is $99. From that day it is $199. If you buy before then, First Cut is yours when it arrives, at no extra cost. We’ll give thirty days’ notice before the price changes.',
        },
        {
            name: 'I work at a company. Can I buy Creator?',
            detail: 'Creator is for one person, in their own name. If the company is paying, or the seat should stay when you leave, that is what Team is for.',
        },
        {
            name: 'Do I pay for MCP?',
            detail: 'No. On every plan, Free included, an AI app can run your camera as often as it likes. Studio’s paid tools are open to AI apps on the same terms as to you: thirty days on Free, then with a license.',
            href: DOCS.mcp,
        },
        {
            name: 'What will cloud models cost?',
            detail: 'Studio runs local models today, and they stay unlimited on every plan. Cloud models are next. On your own key, we charge nothing. Through us, cloud models and Relay, which lets an AI app reach your camera from another room, are billed at what they cost us plus 20%, in packs from $25 that never expire.',
        },
        {
            name: 'What is open source?',
            detail: 'Slate, MCP and the CLI. Their code is on GitHub, and they are free to use with or without Studio. Studio is the Mac app we sell.',
            href: LINKS.github,
        },
        { name: 'Can I get a refund?', detail: 'Yes, within thirty days of your first purchase.' },
    ],
    closing: {
        line: 'Try all of it for thirty days.',
        detail: 'Studio is in alpha. Ask for a build on Discord and tell us what you shoot.',
    },
} as const
