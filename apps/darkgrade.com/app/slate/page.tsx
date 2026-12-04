import { RENAME } from '@/app/components/about/facts'
import { pageMetadata } from '@/app/components/page-metadata'
import { ProductSheet, type ProductSheetWords } from '@/app/components/sheet-page'

const DOCS = '/docs/slate'
const START = `${DOCS}/getting_started`

/** The first script of the Slate quickstart, as the docs have it. */
const FIRST_PHOTO = `import fs from 'node:fs'
import { Camera } from '@darkgrade/slate'

const camera = new Camera()
// Finds the camera on USB and picks its driver.
await camera.connect()
try {
    const { model } = await camera.getInfo()
    // Saved on the card, and sent to this script.
    const photo = await camera.takePhoto({
        destination: 'computer',
    })
    fs.writeFileSync(photo.name, photo.data)
    console.log(\`\${model} took \${photo.name}\`)
} finally {
    // Puts the camera back the way it was.
    await camera.disconnect()
}`

/* The words of the Slate page. Each line is what the Slate docs (apps/docs/slate) say today. */
const WORDS: ProductSheetWords = {
    id: 'slate',
    document: 'DG-SL-001',
    title: 'Darkgrade Slate: control a camera from TypeScript',
    description:
        'Darkgrade Slate (@darkgrade/slate) is a TypeScript library that controls Sony, Canon and Nikon cameras in their own protocol, PTP, over USB or Wi-Fi.',
    definition:
        'Darkgrade Slate (@darkgrade/slate) is a TypeScript library that controls Sony, Canon and Nikon cameras in the cameras’ own protocol, PTP, over USB or Wi-Fi. It is the library that Studio, MCP and the CLI are built on, and the same code runs on every supported camera.',
    facts: [
        { name: 'For', value: 'Developers' },
        { name: 'Runs on', value: 'macOS or Linux, Node.js 22.18+' },
        { name: 'Connects over', value: 'USB and Wi-Fi' },
        { name: 'Status', value: 'In alpha' },
    ],
    does: [
        {
            name: 'One Camera class',
            detail: 'Connection, settings, focus, photos, live view, video and the files on the card are methods of one class, the same on every brand.',
            href: `${START}/camera`,
        },
        {
            name: 'Settings with one spelling',
            detail: 'Every setting has the same name and values on every brand, a typed getter and setter, and a list of what the camera offers now.',
            href: `${START}/controls`,
        },
        {
            name: 'Events',
            detail: 'React when a setting changes on the camera, or a new photo or clip lands on the card.',
            href: `${DOCS}/guides/events`,
        },
        {
            name: 'Errors you can act on',
            detail: 'Three errors cover every operation, with the PTP error behind each and when a retry is safe.',
            href: `${DOCS}/guides/errors`,
        },
        {
            name: 'Wi-Fi with PTP/IP',
            detail: 'A Canon or Nikon connects over Wi-Fi or Ethernet with the same methods. Support over Wi-Fi is partial, and USB is the complete path.',
            href: `${START}/ptp-ip`,
        },
        {
            name: 'The protocol itself',
            detail: 'Every PTP operation, property, event, response, format and dataset Slate defines, for the standard and for each camera maker.',
            href: `${DOCS}/ptp-reference`,
        },
    ],
    compared: {
        text: 'Over USB, Slate talks to the camera itself: there is no Sony Camera Remote SDK, no Canon EDSDK and no libgphoto2 to install.',
        link: { label: 'How Slate compares', href: `${START}/compared` },
    },
    start: {
        name: 'Start',
        title: 'Your first photo',
        steps: [
            {
                text: 'Slate is not on npm yet, so npm install @darkgrade/slate does not work today. Until it is, build the package from the repository, which takes a few minutes. You need Node.js 22.18 or later, Git and Bun.',
                code: 'git clone https://github.com/darkgrade/darkgrade.git\ncd darkgrade\nbun install --frozen-lockfile --ignore-scripts\nbun run --cwd packages/slate build\ncd packages/slate\nnpm pack   # writes darkgrade-slate-0.1.0.tgz',
                link: { label: 'Install Slate', href: `${START}/installation` },
            },
            {
                text: 'Install the tarball in your project by its path.',
                code: 'cd ~/your-project\nnpm install \\\n  /path/to/darkgrade/packages/slate/darkgrade-slate-0.1.0.tgz',
            },
            {
                text: 'Connect the camera with a USB data cable, switch it on (PC Remote on a Sony), and save this as first-photo.mts.',
                code: FIRST_PHOTO,
            },
            {
                text: 'Run it. Node runs TypeScript files directly. The camera focuses, fires, and the photo lands next to your script under the camera’s own file name.',
                code: 'node first-photo.mts',
                link: { label: 'Slate quickstart', href: `${START}/quickstart` },
            },
        ],
    },
    notes: {
        name: 'The name',
        title: 'Slate and Link',
        lines: [`${RENAME} The package is now @darkgrade/slate.`],
    },
    docs: [
        {
            name: 'Slate quickstart',
            detail: 'A first photo from TypeScript, then a tour of settings, focus, live view, video, card files, events and errors.',
            href: `${START}/quickstart`,
        },
        {
            name: 'Install Slate',
            detail: 'Build and install @darkgrade/slate, and prepare your camera and computer for USB control.',
            href: `${START}/installation`,
        },
        {
            name: 'The Camera class',
            detail: 'Every Camera method with its signature, parameters, result and errors.',
            href: `${START}/camera`,
        },
        {
            name: 'What is PTP?',
            detail: 'The Picture Transfer Protocol (ISO 15740): sessions, operations, properties, events and vendor extensions.',
            href: `${START}/what-is-ptp`,
        },
        {
            name: 'Settings reference',
            detail: 'Every setting id with its getter and setter, value type and the vendor properties behind it.',
            href: `${DOCS}/reference/settings`,
        },
        {
            name: 'PTP reference',
            detail: 'Operations, properties, events and responses for the standard and for Sony, Canon and Nikon.',
            href: `${DOCS}/ptp-reference`,
        },
        {
            name: 'Slate compared: gphoto2 and the makers’ SDKs',
            detail: 'Slate beside gphoto2, Sony’s Camera Remote SDK, Canon’s EDSDK and CCAPI and Nikon’s SDKs, and when to choose each.',
            href: `${START}/compared`,
        },
    ],
    closing: {
        line: 'Want the camera in your own code?',
        detail: 'Build Slate from source, then take a first photo with one short script.',
        action: { label: 'Read the Slate quickstart', href: `${START}/quickstart` },
    },
}

export const metadata = pageMetadata({ title: WORDS.title, description: WORDS.description, path: '/slate' })

export default function SlatePage() {
    return <ProductSheet words={WORDS} />
}
