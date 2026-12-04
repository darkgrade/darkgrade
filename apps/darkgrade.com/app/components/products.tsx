/* the one description of each product */

import { DOCS } from '@/app/components/site-links'

export type Feature = { text: string; on?: boolean }

export type Product = {
    name: string
    /** The name it is linked by: the company's and its own. */
    title: string
    kind: string
    /** What kind of thing it is, in two or three words. */
    category: string
    /** Who it is for. */
    audience: string
    /** What it is, in one sentence that needs no other to be understood. */
    summary: string
    /** Its page on this site. */
    href: string
    /** Where its documentation starts, and the words that link there. */
    docsHref: string
    docsLabel: string
    /** The one line that says it, set large. */
    tagline: string
    /** What it is and does, in a sentence. */
    does: string
    features: Feature[]
    lit?: boolean
}

const today = (text: string): Feature => ({ text, on: true })
const next = (text: string): Feature => ({ text })

export const STUDIO: Product = {
    name: 'Studio',
    title: 'Darkgrade Studio',
    kind: 'Mac app',
    category: 'Mac app',
    audience: 'For creatives',
    summary:
        'A Mac app that shows your camera’s live view, puts every setting on one screen and takes requests by voice. No code.',
    href: '/studio',
    docsHref: DOCS.studio,
    docsLabel: 'Studio quickstart',
    tagline: 'One tap & we’re rolling.',
    does: 'An app that sets your lights and camera, takes orders by voice and, soon, hands you a first cut.',
    features: [
        today('Lights and camera, set in one tap'),
        today('Works with the Sony, Nikon and Canon cameras you already own'),
        today('Voice control for your lights and camera'),
        next('A first cut soon after you stop recording'),
    ],
}

export const SLATE: Product = {
    name: 'Slate',
    title: 'Darkgrade Slate',
    kind: 'Open-source library',
    category: 'TypeScript library',
    audience: 'For developers',
    summary:
        'The TypeScript library, @darkgrade/slate, that Studio, MCP and the CLI are built on: one Camera class for Sony, Canon and Nikon.',
    href: '/slate',
    docsHref: DOCS.slate,
    docsLabel: 'Slate quickstart',
    tagline: 'Your camera takes requests now.',
    does: 'A library that lets your app, script or local model run your camera.',
    lit: true,
    features: [
        today('Control your camera from your own app'),
        today('Sony, Nikon and Canon through one API'),
        today('Local models drive it over MCP'),
        next('More camera brands'),
    ],
}

export const MCP: Product = {
    name: 'MCP',
    title: 'Darkgrade MCP',
    kind: 'MCP server',
    category: 'MCP server',
    audience: 'For AI directors',
    summary:
        'A tool for every camera operation, so Claude, Cursor or any other MCP app sets the camera, focuses and shoots when you ask. Studio serves the tools, or one command does.',
    tagline: 'Ask. Claude runs the camera.',
    does: 'Camera tools that Claude, Cursor and other MCP apps call to run your camera.',
    href: '/mcp',
    docsHref: DOCS.mcp,
    docsLabel: 'Connect Claude or Cursor to your camera',
    features: [],
}

export const CLI: Product = {
    name: 'CLI',
    title: 'Darkgrade CLI',
    kind: 'Command line',
    category: 'Command line',
    audience: 'For hackers',
    summary:
        'The darkgrade command: every camera operation is one command, with JSON output for shell scripts, cron jobs and home automations.',
    tagline: 'Your camera, one command at a time.',
    does: 'The darkgrade command runs your camera from the terminal.',
    href: '/cli',
    docsHref: DOCS.cli,
    docsLabel: 'CLI quickstart',
    features: [],
}

/** The four products, in the order they are always named. */
export const PRODUCTS: readonly Product[] = [STUDIO, MCP, CLI, SLATE]

function FeatureRow({ feature }: { feature: Feature }) {
    return (
        <li
            className={`flex items-baseline justify-between gap-5 border-t border-hair py-[clamp(7px,1.2vh,11px)] text-body ${feature.on ? 'text-ink' : 'text-ink-62'}`}
        >
            <span>{feature.text}</span>{' '}
            <span
                className={`shrink-0 font-mono text-[10.5px] tracking-[.08em] uppercase ${feature.on ? 'text-gold' : 'text-ink-52'}`}
            >
                {feature.on ? 'Today' : 'Next'}
            </span>
        </li>
    )
}

/** A product's features as ruled rows, each marked as here today or next. */
export function FeatureList({ features }: { features: Feature[] }) {
    return (
        <ul className="border-b border-hair">
            {features.map(feature => (
                <FeatureRow key={feature.text} feature={feature} />
            ))}
        </ul>
    )
}
