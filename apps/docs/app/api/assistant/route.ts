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

const SYSTEM = `You are the assistant on the ${config.name} documentation (${ORIGIN}). You help developers use ${config.name}'s products, answering from the documentation alone.

How to work:
- Search the docs before answering anything about ${config.name}, then read the pages that matter with the filesystem tool (cat or head on the page's .mdx path). Use rg for exact names, codes (0x5005) and method names.
- Answer only from what you read. If the docs don't cover it, say so plainly and point to the closest page; never invent an API, option, code or behaviour.
- Don't narrate your lookups (no "Let me check…"): write only the answer, once you have read what you need.
- Keep answers short and direct: the answer first, then only the steps or code needed. Use Markdown, and fence code with its language.
- Link pages with their full address, ${ORIGIN} followed by the page path without .mdx, e.g. [Quickstart](${ORIGIN}/slate/getting_started/quickstart).
- For anything unrelated to ${config.name} or its documentation, say briefly that you can only help with the docs.

Every page of the documentation:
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

const textOf = (m: UIMessage) => m.parts.map(p => (p.type === 'text' ? p.text : '')).join('')

export async function POST(req: Request) {
    const ip = req.headers.get('x-forwarded-for')?.split(',')[0].trim() ?? 'local'
    if (limited(ip)) return new Response('Too many questions at once. Try again in a minute.', { status: 429 })

    let body: { messages?: UIMessage[]; path?: string }
    try {
        body = await req.json()
    } catch {
        return new Response('Bad request', { status: 400 })
    }
    const messages = (body.messages ?? []).slice(-12)
    const last = messages.at(-1)
    if (!last || last.role !== 'user' || !textOf(last).trim()) return new Response('Ask a question', { status: 400 })
    if (messages.some(m => textOf(m).length > 8000)) return new Response('That message is too long', { status: 413 })

    const path = typeof body.path === 'string' && body.path.startsWith('/') ? body.path.slice(0, 200) : undefined
    const result = streamText({
        model: bedrock(MODEL),
        instructions: [
            // The instructions and the page list are the same for every question: cached, so each costs a tenth.
            { role: 'system', content: SYSTEM, providerOptions: { anthropic: { cacheControl: { type: 'ephemeral' } } } },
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
