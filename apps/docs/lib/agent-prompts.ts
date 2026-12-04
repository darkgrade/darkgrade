import { ORIGIN } from './config-client'

/**
 * The prompt behind each "set up with your agent" button: what to read, and how to walk the person through it.
 * One per product, and one for someone who has not chosen yet. Shared by the page and its markdown export.
 */
export const AGENT_PROMPTS = {
    darkgrade: {
        title: 'Have your agent set it up',
        blurb: 'Open Claude or ChatGPT with the docs loaded. It asks what camera you have and how you want to work, then walks you through setup.',
        prompt: `I want to run my camera from my computer with Darkgrade. Read ${ORIGIN}/llms.txt first. Ask me which camera I have and how I want to work: the Studio app on a Mac, Claude or another AI app directing the camera over MCP, the darkgrade command in a terminal, or Slate in TypeScript. Then walk me through setting that up one step at a time, and check each step worked before the next.`,
    },
    studio: {
        title: 'Have Claude walk you through it',
        blurb: 'Open Claude or ChatGPT with this guide loaded. It takes you through Studio one step at a time, in plain words.',
        prompt: `Help me set up Darkgrade Studio, the Mac app that runs my camera. Read ${ORIGIN}/studio.md and ${ORIGIN}/studio/connect.md first. I am not technical: give me one step at a time in plain words, with no terminal commands, and ask me what I see on screen before the next step. Start by asking which camera I have.`,
    },
    mcp: {
        title: 'Have Claude set itself up',
        blurb: 'Open Claude with this guide loaded. It works out which app you use and gives you the exact steps to connect it to your camera.',
        prompt: `Set up Darkgrade's camera tools so you can run my camera over MCP. Read ${ORIGIN}/ai.md and ${ORIGIN}/ai/clients.md first. Ask me which AI app I use and whether I have Darkgrade Studio, then give me the exact steps for that app, one at a time. If I have no Studio or am not on a Mac, use the one-command server, npx -y darkgrade mcp, from ${ORIGIN}/cli/mcp.md. When it is connected, check it by asking the camera what it can do.`,
    },
    cli: {
        title: 'Have your agent set it up',
        blurb: 'Open Claude or ChatGPT with this guide loaded, or paste the prompt into the coding agent in your terminal.',
        prompt: `Help me run my camera from the terminal with the darkgrade CLI. Read ${ORIGIN}/cli.md and ${ORIGIN}/cli/install.md first. Check my setup with npx darkgrade doctor, list my cameras, then take a first photo. After that, ask what I want to automate and write the script, using only commands from ${ORIGIN}/cli/commands.md.`,
    },
    slate: {
        title: 'Have your agent set it up',
        blurb: 'Open Claude or ChatGPT with this guide loaded, or paste the prompt into your coding agent to add Slate to your project.',
        prompt: `Add camera control to my project with Darkgrade Slate (@darkgrade/slate). Read ${ORIGIN}/llms.txt and ${ORIGIN}/slate/getting_started/quickstart.md first. Install Slate as ${ORIGIN}/slate/getting_started/installation.md says, then write a script that connects to my camera over USB, prints what it can do, sets ISO to a value the camera offers, and takes a photo to the computer. Use only methods from ${ORIGIN}/slate/getting_started/camera.md.`,
    },
} as const

export type AgentProduct = keyof typeof AGENT_PROMPTS
