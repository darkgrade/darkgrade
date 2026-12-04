import { pageMetadata } from '@/app/components/page-metadata'
import { ProductSheet, type ProductSheetWords } from '@/app/components/sheet-page'
import { LINKS } from '@/app/components/site-links'

const DOCS = '/docs/studio'

/* The words of the Studio page. Each line is what the Studio docs (apps/docs/studio) say today. */
const WORDS: ProductSheetWords = {
    id: 'studio',
    document: 'DG-ST-001',
    title: 'Darkgrade Studio: tethered shooting and camera control on a Mac',
    description:
        'Darkgrade Studio is a Mac app for tethered shooting: it controls a Sony, Canon or Nikon camera over USB, with live view, settings, photos, video and the card on one screen.',
    definition:
        'Darkgrade Studio is a Mac app for tethered shooting: it controls a Sony, Canon or Nikon camera over USB, with live view, every setting, photos, video and the card on one screen, by mouse, keyboard or voice.',
    facts: [
        { name: 'For', value: 'Creatives' },
        { name: 'Runs on', value: 'A Mac with Apple silicon' },
        { name: 'Connects over', value: 'USB' },
        { name: 'Status', value: 'In alpha' },
    ],
    does: [
        {
            name: 'See what the camera sees',
            detail: 'Live view with a histogram, waveform or vectorscope, zebras, focus peaking and click to focus.',
            href: `${DOCS}/live-view`,
        },
        {
            name: 'Change settings',
            detail: 'Exposure, focus, lens, and photo and video formats, from one sidebar. The camera changes straight away and the picture follows.',
            href: `${DOCS}/window`,
        },
        {
            name: 'Take photos and record video',
            detail: 'One key for a photo, one button to record, with the take’s running time on screen.',
            href: `${DOCS}/shooting`,
        },
        {
            name: 'Copy files off the card',
            detail: 'Browse the card, preview a photo or clip, download one file or all of them.',
            href: `${DOCS}/card`,
        },
        {
            name: 'Run the camera by voice',
            detail: 'Say “set ISO to 800” or “a bit brighter”; Studio carries it out and answers under your words.',
            href: `${DOCS}/voice`,
        },
        {
            name: 'Hand the camera to Claude',
            detail: 'Let Claude or another AI app set, focus and shoot while you watch.',
            href: `${DOCS}/claude`,
        },
    ],
    compared: {
        text: 'Using Imaging Edge Desktop, EOS Utility or NX Tether today? Studio is one app for all three brands.',
        link: { label: 'See how they compare', href: `${DOCS}/compared` },
    },
    start: {
        name: 'Start',
        title: 'Your first photo',
        steps: [
            {
                text: 'Get Studio. It is in alpha and the download is not public yet: ask for a build on Discord.',
                link: { label: 'Ask on Discord', href: LINKS.discord },
            },
            {
                text: 'Open Studio, connect a Sony, Canon or Nikon camera to your Mac with a USB cable and switch it on. Studio finds it and connects by itself, then shows the camera’s live picture. On a Sony camera, set USB Connection Mode to PC Remote first.',
                link: { label: 'Connect a camera', href: `${DOCS}/connect` },
            },
            {
                text: 'Press Return, or click the shutter button under the picture. Studio focuses, takes the photo and saves it to the Darkgrade Studio folder in your Pictures folder. The photo is on the camera’s card too.',
                link: { label: 'Studio quickstart', href: DOCS },
            },
        ],
    },
    docs: [
        {
            name: 'Studio quickstart',
            detail: 'From opening the app to a first photo, a setting and a spoken command.',
            href: DOCS,
        },
        {
            name: 'Connect a camera',
            detail: 'Get each brand ready, and read the camera’s status.',
            href: `${DOCS}/connect`,
        },
        { name: 'The Studio window', detail: 'Every part of the screen and every control.', href: `${DOCS}/window` },
        { name: 'Voice control', detail: 'What you can say, and what Studio does with it.', href: `${DOCS}/voice` },
        {
            name: 'Keyboard shortcuts',
            detail: 'Keys and mouse gestures: take a photo, autofocus, step exposure by scroll wheel.',
            href: `${DOCS}/shortcuts`,
        },
        {
            name: 'Troubleshooting',
            detail: 'A camera that is not found, paused live view, a greyed-out setting or an unconfirmed shot.',
            href: `${DOCS}/troubleshooting`,
        },
        {
            name: 'Studio compared: Imaging Edge, EOS Utility, NX Tether',
            detail: 'Studio beside each camera maker’s own tethering app, and when the maker’s app is the better choice.',
            href: `${DOCS}/compared`,
        },
    ],
    closing: {
        line: 'Want Studio on your Mac?',
        detail: 'Studio is in alpha. Ask for a build in Discord, and read the quickstart while you wait.',
        action: { label: 'Read the Studio quickstart', href: DOCS },
    },
}

export const metadata = pageMetadata({ title: WORDS.title, description: WORDS.description, path: '/studio' })

export default function StudioPage() {
    return <ProductSheet words={WORDS} />
}
