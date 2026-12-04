import { pageMetadata } from '@/app/components/page-metadata'
import { ProductSheet, type ProductSheetWords } from '@/app/components/sheet-page'

const DOCS = '/docs/ai'

/* The words of the MCP page. Each line is what the MCP docs (apps/docs/ai, apps/docs/cli/mcp.mdx) say today. */
const WORDS: ProductSheetWords = {
    id: 'mcp',
    document: 'DG-MC-001',
    title: 'Darkgrade MCP: a camera MCP server for Claude and Cursor',
    description:
        'Darkgrade MCP is a camera MCP server: Claude, Cursor or any MCP app gets a tool for every operation on a Sony, Canon or Nikon camera, from Studio or one command.',
    definition:
        'Darkgrade MCP is a Model Context Protocol server that gives Claude, Cursor or any MCP app a tool for every camera operation on a Sony, Canon or Nikon camera over USB: set the ISO, focus on a point, take a photo, start recording, list the card. You describe the shot and the AI app runs the camera. It is for the photo and video cameras Sony, Canon and Nikon make (mirrorless, DSLR and cinema), not webcams or security cameras.',
    facts: [
        { name: 'For', value: 'AI directors' },
        { name: 'Works with', value: 'Claude, Cursor, any MCP app' },
        { name: 'Served by', value: 'Studio, the CLI or Slate' },
        { name: 'Status', value: 'In alpha' },
    ],
    does: [
        {
            name: 'Read the camera',
            detail: '“What camera is connected, and what are its settings right now?” The AI app reads what the camera offers first, and sets only values the camera lists.',
            href: '/docs/functionality/connection',
        },
        {
            name: 'Set exposure and colour',
            detail: '“Manual, 1/250, f/2.8, ISO 400.” “Daylight white balance.” Each setting is a tool, and each reply carries the value the camera read back.',
            href: '/docs/functionality/exposure',
        },
        {
            name: 'Focus',
            detail: '“Focus on the face on the left.” The AI app looks at a frame of the live picture, then focuses on a point in it.',
            href: '/docs/functionality/focus',
        },
        {
            name: 'Shoot and record',
            detail: '“Take a photo.” “Start recording.” “Cut.”',
            href: '/docs/functionality/photos',
        },
        {
            name: 'Review the card',
            detail: '“Show me the last three shots.” The AI app lists the photos and clips on the card and previews them.',
            href: '/docs/functionality/media',
        },
    ],
    start: {
        name: 'Start',
        title: 'Three ways to serve the camera tools',
        steps: [
            {
                name: 'Studio, with no code',
                text: 'On a Mac, open Darkgrade Studio with your camera plugged in, open Settings and turn on Let AI apps control the camera under Integrations. Then add Studio’s server to Claude Code with this line; every change shows in Studio as it happens.',
                code: 'claude mcp add --transport http darkgrade-studio \\\n  http://127.0.0.1:7461/mcp',
                link: { label: 'MCP quickstart', href: DOCS },
            },
            {
                name: 'One CLI command',
                text: 'No Studio and no code: the darkgrade command serves the tools itself and holds the attached camera, anywhere the CLI runs.',
                code: 'claude mcp add darkgrade -- npx -y darkgrade mcp',
                link: { label: 'Serve your camera to an AI app', href: '/docs/cli/mcp' },
            },
            {
                name: 'Your own server, with Slate',
                text: 'For several cameras, HTTP or your own rules, serve the same tools from a short Node.js script written with Slate.',
                link: { label: 'Serve the tools yourself', href: `${DOCS}/server` },
            },
        ],
        note: 'Then ask: “Set ISO to 800 and take a photo.” Claude calls camera_set_iso, then camera_take_photo, and tells you the ISO the camera read back and the new photo’s file name.',
    },
    docs: [
        { name: 'MCP quickstart', detail: 'From Studio’s switch to a first photo by asking.', href: DOCS },
        {
            name: 'Connect your AI app',
            detail: 'Exact setup for Claude Code, Claude Desktop, Cursor and VS Code, with Studio or one command, and how to check it.',
            href: `${DOCS}/clients`,
        },
        {
            name: 'What to ask',
            detail: 'Prompts for setting a look, focusing, shooting, recording and reviewing the card.',
            href: `${DOCS}/prompts`,
        },
        {
            name: 'Tool reference',
            detail: 'Every camera tool with its arguments and their types.',
            href: `${DOCS}/tools`,
        },
        {
            name: 'Results and safety',
            detail: 'What comes back from a tool, which tools change the camera, and how to undo a change.',
            href: `${DOCS}/results`,
        },
        {
            name: 'Troubleshooting',
            detail: 'The app can’t connect, tools don’t appear, or a tool fails or refuses a value.',
            href: `${DOCS}/troubleshooting`,
        },
        {
            name: 'Errors and fixes',
            detail: 'What each camera error means and how to fix it, from a camera that is not found to PTP Device Busy.',
            href: '/docs/overview/errors',
        },
    ],
    closing: {
        line: 'Ready to direct by asking?',
        detail: 'The quickstart takes you from a plugged-in camera to a photo taken by Claude.',
        action: { label: 'Read the MCP quickstart', href: DOCS },
    },
}

export const metadata = pageMetadata({ title: WORDS.title, description: WORDS.description, path: '/mcp' })

export default function McpPage() {
    return <ProductSheet words={WORDS} />
}
