import { pageMetadata } from '@/app/components/page-metadata'
import { ProductSheet, type ProductSheetWords } from '@/app/components/sheet-page'

const DOCS = '/docs/cli'

/* The words of the CLI page. Each line is what the CLI docs (apps/docs/cli) say today. */
const WORDS: ProductSheetWords = {
    id: 'cli',
    document: 'DG-CL-002',
    title: 'Darkgrade CLI: control a camera from the command line',
    description:
        'Darkgrade CLI is the darkgrade command: control a Sony, Canon or Nikon camera over USB from the terminal on macOS or Linux, with JSON output for scripts and cron.',
    definition:
        'Darkgrade CLI is the darkgrade command, a command-line tool that controls a Sony, Canon or Nikon camera over USB, on macOS or Linux with Node.js 22.18 or later. Every camera operation is one command, run with npx darkgrade: change a setting, focus, take a photo, record a clip, copy files off the card.',
    facts: [
        { name: 'For', value: 'Hackers' },
        { name: 'Runs on', value: 'macOS or Linux, Node.js 22.18+' },
        { name: 'Connects over', value: 'USB' },
        { name: 'Status', value: 'In alpha' },
    ],
    does: [
        {
            name: 'Read and change settings',
            detail: 'Every setting has a get- and a set- command, such as darkgrade camera set-shutter-speed 1/250. A setter prints the value the camera read back.',
            href: '/docs/functionality/exposure',
        },
        {
            name: 'Focus, shoot and record',
            detail: 'darkgrade camera set-focus-point 0.5 0.4, darkgrade camera take-photo, darkgrade camera start-recording --duration 10s.',
            href: `${DOCS}/commands`,
        },
        {
            name: 'Work with the card',
            detail: 'darkgrade camera list-media lists what is on the card, and files copy off it to your computer.',
            href: '/docs/functionality/media',
        },
        {
            name: 'Feed scripts',
            detail: 'Add --json and a command prints one JSON document on one line, so it drops into a shell script, a cron job or a home automation.',
            href: `${DOCS}/output`,
        },
        {
            name: 'Check the setup',
            detail: 'darkgrade doctor checks Node, the USB driver and the camera, and says how to fix what it finds.',
            href: `${DOCS}/install`,
        },
        {
            name: 'Serve an AI app',
            detail: 'darkgrade mcp gives Claude, Cursor or any MCP app the camera tools from one command.',
            href: `${DOCS}/mcp`,
        },
    ],
    compared: {
        text: 'Coming from gphoto2? The CLI covers only Sony, Canon and Nikon cameras, and gives each setting one name and one spelling on all three.',
        link: { label: 'How they compare', href: '/docs/slate/getting_started/compared' },
    },
    start: {
        name: 'Start',
        title: 'Your first photo',
        steps: [
            {
                text: 'There is nothing to install: npx fetches the CLI the first time. Plug in the camera, switch it on, and check your setup. A Sony needs its USB mode set to PC Remote.',
                code: 'npx darkgrade doctor',
            },
            {
                text: 'Read a setting, then change it.',
                code: "npx darkgrade camera get-iso\nnpx darkgrade camera set-iso 'ISO 800'",
            },
            {
                text: 'Take a photo. It is saved to the card and copied to photo.jpg.',
                code: 'npx darkgrade camera take-photo \\\n  --destination computer --output photo.jpg',
                link: { label: 'CLI quickstart', href: DOCS },
            },
        ],
        note: 'Only one program can hold the camera: close Studio and the maker’s own utility before you run a command.',
    },
    docs: [
        {
            name: 'CLI quickstart',
            detail: 'Check your setup, find the camera, change a setting, take a photo.',
            href: DOCS,
        },
        {
            name: 'Install and setup',
            detail: 'Run it with npx or install it globally, with tab completion, doctor and the manual page.',
            href: `${DOCS}/install`,
        },
        {
            name: 'Scripts and automations',
            detail: 'A cron timelapse, a photo on a trigger, shoot setup, card backups and jq patterns to copy.',
            href: `${DOCS}/scripting`,
        },
        {
            name: 'Output, JSON and exit codes',
            detail: 'What every command prints, where files are saved, and what a failure looks like.',
            href: `${DOCS}/output`,
        },
        { name: 'Command reference', detail: 'Every command with its arguments and flags.', href: `${DOCS}/commands` },
        {
            name: 'Serve your camera to an AI app',
            detail: 'darkgrade mcp: the camera tools for Claude and Cursor, with no Studio and no code.',
            href: `${DOCS}/mcp`,
        },
        {
            name: 'Slate compared: gphoto2 and the makers’ SDKs',
            detail: 'Slate beside gphoto2, Sony’s Camera Remote SDK, Canon’s EDSDK and CCAPI and Nikon’s SDKs, and when to choose each.',
            href: '/docs/slate/getting_started/compared',
        },
        {
            name: 'Errors and fixes',
            detail: 'What each camera error means and how to fix it, from a camera that is not found to PTP Device Busy.',
            href: '/docs/overview/errors',
        },
    ],
    closing: {
        line: 'Camera plugged in?',
        detail: 'Run npx darkgrade doctor, then follow the quickstart to a first photo.',
        action: { label: 'Read the CLI quickstart', href: DOCS },
    },
}

export const metadata = pageMetadata({ title: WORDS.title, description: WORDS.description, path: '/cli' })

export default function CliPage() {
    return <ProductSheet words={WORDS} />
}
