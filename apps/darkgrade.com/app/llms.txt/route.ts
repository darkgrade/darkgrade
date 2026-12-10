const ORIGIN = 'https://darkgrade.com'
const DOCS = `${ORIGIN}/docs`

/**
 * What Darkgrade is, for coding agents that start at the site's root, in the llmstxt.org format: one H1, a blockquote
 * summary, then H2 sections of links ("Optional" is the one a reader short on context may skip). The docs keep their
 * own, page by page, at /docs/llms.txt. The four products are always in this order with these words; the camera
 * counts are the compatibility page's. No licence or privacy statements here.
 */
const LLMS = `# Darkgrade

> Darkgrade is software that runs Sony, Canon and Nikon cameras from a computer: settings, focus, photos, live view, video and the files on the card.

Darkgrade works with Sony, Canon and Nikon cameras and comes as four products: Studio for creatives, MCP for AI directors, the CLI for hackers and Slate for developers. Studio, MCP and the CLI are built on Slate, which speaks the camera's own protocol, PTP.

## Products

- [Studio](${DOCS}/studio): For creatives. A Mac app: plug in a camera, watch its live picture, change settings, take photos, record video and download the card, by hand or by voice. In alpha: the download is not public yet, ask for a build on Discord.
- [MCP](${DOCS}/ai): For AI directors. Camera tools that let Claude, Cursor or any MCP app set, focus, shoot and record. Three ways to serve them: Studio (no code), one CLI command, or your own server written with Slate.
- [CLI](${DOCS}/cli): For hackers. The \`darkgrade\` command runs a camera from the terminal, with JSON output for scripts and cron.
- [Slate](${DOCS}/slate): For developers. The TypeScript library, \`@darkgrade/slate\`, for building your own camera apps, automations and rigs.

## Documentation

- [Documentation index](${DOCS}/llms.txt): Every documentation page with a one-line summary; each page is also served as markdown.
- [Full documentation](${DOCS}/llms-full.txt): The documentation as one text file.
- [Documentation MCP server](${DOCS}/ai/docs): Search and read the documentation from an AI coding agent. The MCP endpoint is \`${DOCS}/mcp\`.
- [Camera compatibility](${DOCS}/slate/getting_started/camera-compatibility): Every supported camera by brand, what each brand supports, and how to check your own camera.
- [How it works](${DOCS}/overview/how-it-works): How a request travels from Studio, MCP, the CLI or your own code through Slate to the camera.
- [Connect your AI app](${DOCS}/ai/clients): Setup for Claude Code, Claude Desktop, Cursor, VS Code or any MCP app.
- [Serve the camera tools yourself](${DOCS}/ai/server): The camera MCP tools without Studio: one CLI command, or a Node.js server written with Slate.

## Optional

- [GitHub repository](https://github.com/darkgrade/darkgrade): Source code and issues.
- [darkgrade on npm](https://www.npmjs.com/package/darkgrade): The CLI's package.
- [Pricing](${ORIGIN}/pricing): What Studio costs: the Free, Creator, Team and Enterprise plans.
- [About](${ORIGIN}/about): The team behind Darkgrade.
- [Press kit](${ORIGIN}/press-kit): Logos and wordmarks.
- [Toolbench](${ORIGIN}/toolbench/): Benchmark of tool calling by local language models.
- [Voicebench](${ORIGIN}/voicebench/): Benchmark of local speech-to-text models on real voices.
- [Cambench](${ORIGIN}/cambench/): Camera specifications checked across sources.
`

export const dynamic = 'force-static'

export function GET(): Response {
    return new Response(LLMS, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } })
}
