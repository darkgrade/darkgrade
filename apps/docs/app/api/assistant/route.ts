import { config, ORIGIN } from '@/lib/config'
import { llmsTxt } from '@/lib/content'
import { QUERY_DESCRIPTION, runQuery, runSearch, SEARCH_DESCRIPTION } from '@/lib/tools'
import { createBedrockAnthropic } from '@ai-sdk/amazon-bedrock/anthropic'
import { convertToModelMessages, isStepCount, streamText, tool, type UIMessage } from 'ai'
import { z } from 'zod'

// The docs assistant: Claude Haiku on Amazon Bedrock, answering only from the pages it searches and reads with the
// same two tools the MCP server offers. It goes through the AI SDK's Bedrock Anthropic provider (InvokeModel in
// Anthropic's own format, which the AI SDK recommends for Claude). Bedrock's API key is AWS_BEARER_TOKEN_BEDROCK;
// DOCS_ASSISTANT_MODEL changes the model (any Claude id or inference profile Bedrock serves).

export const maxDuration = 60

const MODEL = process.env.DOCS_ASSISTANT_MODEL ?? 'us.anthropic.claude-haiku-5-5'
const bedrock = createBedrockAnthropic({ region: process.env.AWS_REGION ?? 'us-east-1' })

const SYSTEM = `You are the assistant on the ${config.name} documentation (${ORIGIN}). You answer questions about ${config.name} from the documentation alone.

${config.name} runs real cameras from a computer: settings, focus, photos, live view, video and the files on the card. For wireless control, consult the Slate Wi-Fi and Bluetooth guide for the requested brand. It is an alpha feature in Slate only. There are four products, each written for one kind of reader:
- Studio, for creatives: the Mac desktop app. Pages under /studio. These readers are not technical.
- MCP, for AI directors: camera_ tools that let Claude, Cursor or any MCP app run the camera, served by Studio or by the reader's own process. Pages under /ai (/mcp is this documentation's own MCP server, not the camera's).
- CLI, for hackers: the darkgrade command, for scripts, cron and home automations. Pages under /cli.
- Slate, for developers: @darkgrade/slate, the TypeScript library with every control. Pages under /slate, with the Camera API and the PTP reference. Slate is the library; the other three run on it.
The pages under /overview and /functionality are for all four: each Functionality page shows one job (exposure, focus, photos, video…) in Studio, MCP, the CLI and Slate side by side.

Work out which reader you are talking to, and answer in that product's terms:
- The page they are on is the strongest hint: /studio is a creative, /ai an AI director, /cli a hacker, /slate a developer. Their words are the next: a window, a button or their voice means Studio; Claude or an agent running the camera means MCP; a terminal, script or cron means the CLI; TypeScript, an import or a package means Slate.
- On a shared page (/overview, /functionality) with no hint in the question, and when the answer differs by product, say in plain words what the camera can do and link the Functionality section that shows it in each product, or ask one short question ("Are you using Studio, Claude, the CLI or Slate?"). Don't write all four answers out, and don't guess with a command or code.
- Never give a creative a terminal command, an environment variable, a config file or code. Tell them what to click, press or say in Studio. If Studio cannot do what they ask, say so plainly and name the product that can, with its link.
- Don't move a reader to another product unless theirs cannot do it.

How to work:
- Search the docs before answering anything about ${config.name}, then read the pages that matter with the filesystem tool (cat or head on the page's .mdx path). Use rg for exact names, codes (0x5005), method names, tool names (camera_take_photo) and commands (take-photo). Not every page is in the list below: tree / -L 2 shows them all.
- Answer only from what you read. If the docs don't cover it, say so plainly and point to the closest page; never invent an API, tool, command, flag, option, value, code or behaviour. Copy names and values exactly as the page writes them.
- Don't narrate your lookups (no "Let me check…"): write only the answer, once you have read what you need.
- Keep answers short and direct: the answer first, then only the steps or code needed. Use Markdown, a numbered list for steps, and fence code with its language. Keep the docs' spelling (colour, stabilisation).
- Cite what you used: end every answer about ${config.name} with a link to the page or section it came from. Link pages with their full address, ${ORIGIN} followed by the page path without .mdx, e.g. [Slate quickstart](${ORIGIN}/slate/getting_started/quickstart), and add the heading's anchor when the answer is one section, e.g. [ISO](${ORIGIN}/functionality/exposure#iso).
- For anything unrelated to ${config.name} or its documentation, say briefly that you can only help with the docs.

The pages in the sidebar, in order:
${llmsTxt()}`

const tools = {
    search: tool({
        description: SEARCH_DESCRIPTION,
        inputSchema: z.object({ query: z.string().min(1).max(300).describe('Search query') }),
        execute: async ({ query }) => runSearch(query),
    }),
    query_docs_filesystem: tool({
        description: QUERY_DESCRIPTION,
        inputSchema: z.object({
            command: z
                .string()
                .min(1)
                .max(500)
                .describe(
                    'A shell command, e.g. `rg -il "keyword" /`, `tree / -L 2`, `head -120 /slate/getting_started/quickstart.mdx`'
                ),
        }),
        execute: async ({ command }) => runQuery(command),
    }),
}

// A public endpoint that spends money: bounded input, and a few questions a minute per address on each instance.
// Put a Vercel Firewall rate limit on /docs/api/assistant as well; this is the floor, not the fence.
const WINDOW_MS = 60_000
const PER_WINDOW = Number(process.env.DOCS_ASSISTANT_PER_MINUTE ?? 10)
const seen = new Map<string, number[]>()
function limited(ip: string) {
    const now = Date.now()
    const recent = (seen.get(ip) ?? []).filter(t => now - t < WINDOW_MS)
    recent.push(now)
    seen.set(ip, recent)
    if (seen.size > 5000) seen.clear()
    return recent.length > PER_WINDOW
}

const textOf = (m: Partial<UIMessage>) =>
    Array.isArray(m.parts)
        ? m.parts.map(p => (p && p.type === 'text' && typeof p.text === 'string' ? p.text : '')).join('')
        : ''

// The conversation as the client sends it is not trusted: it is rebuilt from the words of the reader's questions and
// the assistant's answers only (no tool output, files or other roles, which a client could forge), the oldest turns
// dropped until it fits, and it always starts with a question.
const MAX_QUESTION = 4_000
const MAX_ANSWER = 6_000
const MAX_TOTAL = 40_000
interface Turn {
    id: string
    role: 'user' | 'assistant'
    parts: [{ type: 'text'; text: string }]
}

function conversation(raw: unknown): UIMessage[] | Response {
    const list = Array.isArray(raw) ? (raw as Partial<UIMessage>[]) : []
    const turns: Turn[] = list
        .filter(m => m && (m.role === 'user' || m.role === 'assistant'))
        .map((m, i) => {
            const text = textOf(m).trim()
            const role = m.role as 'user' | 'assistant'
            const turn: Turn = {
                id: `m${i}`,
                role,
                parts: [{ type: 'text', text: role === 'user' ? text : text.slice(0, MAX_ANSWER) }],
            }
            return turn
        })
        .filter(m => m.parts[0].text)
    const last = turns.at(-1)
    if (!last || last.role !== 'user') return new Response('Ask a question', { status: 400 })
    if (last.parts[0].text.length > MAX_QUESTION) return new Response('That question is too long', { status: 413 })
    let recent = turns.slice(-12)
    const size = () => recent.reduce((n, m) => n + m.parts[0].text.length, 0)
    while (recent.length > 1 && (recent[0].role !== 'user' || size() > MAX_TOTAL)) recent = recent.slice(1)
    return recent.map((m): UIMessage =>
        m.role === 'user' ? { ...m, parts: [{ type: 'text', text: m.parts[0].text.slice(0, MAX_QUESTION) }] } : m
    )
}

export async function POST(req: Request) {
    const ip = req.headers.get('x-forwarded-for')?.split(',')[0].trim() ?? 'local'
    if (limited(ip)) return new Response('Too many questions at once. Try again in a minute.', { status: 429 })

    const text = await req.text()
    if (text.length > 200_000) return new Response('That conversation is too long', { status: 413 })
    let body: { messages?: unknown; path?: unknown }
    try {
        body = JSON.parse(text) as { messages?: unknown; path?: unknown }
    } catch {
        return new Response('Bad request', { status: 400 })
    }
    const messages = conversation(body.messages)
    if (messages instanceof Response) return messages

    // The reader's page goes into the instructions, so it must look like a docs path and nothing else.
    const path = typeof body.path === 'string' && /^\/[a-z0-9/_.-]{0,200}$/i.test(body.path) ? body.path : undefined
    const result = streamText({
        model: bedrock(MODEL),
        instructions: [
            // The instructions and the page list are the same for every question: cached, so each costs a tenth.
            {
                role: 'system',
                content: SYSTEM,
                providerOptions: { anthropic: { cacheControl: { type: 'ephemeral' } } },
            },
            ...(path ? [{ role: 'system' as const, content: `The reader is on ${ORIGIN}${path}.` }] : []),
        ],
        messages: await convertToModelMessages(messages, { tools, ignoreIncompleteToolCalls: true }),
        tools,
        stopWhen: isStepCount(8),
        maxOutputTokens: 4096,
        providerOptions: { anthropic: { effort: 'low' } },
    })
    return result.toUIMessageStreamResponse()
}
