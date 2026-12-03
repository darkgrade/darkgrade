import { config } from '@/lib/config'
import {
    INSTRUCTIONS,
    QUERY_DESCRIPTION,
    runQuery,
    runSearch,
    SEARCH_DESCRIPTION,
    skillDescription,
    skillMarkdown,
    SLUG,
    submitFeedback,
} from '@/lib/tools'

// The docs' MCP server, stateless over streamable HTTP: the tools and resource Mintlify's had, under the same names.

const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']
const SKILL_URI = `mintlify://skills/${SLUG}`
const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }

const TOOLS = [
    {
        name: `search_${SLUG}`,
        title: 'Search documentation',
        description: SEARCH_DESCRIPTION,
        inputSchema: {
            type: 'object',
            properties: { query: { type: 'string', description: 'Search query' } },
            required: ['query'],
            additionalProperties: false,
        },
        annotations: { title: 'Search documentation', ...readOnly },
    },
    {
        name: `query_docs_filesystem_${SLUG}`,
        title: 'Query documentation filesystem',
        description: QUERY_DESCRIPTION,
        inputSchema: {
            type: 'object',
            properties: {
                command: {
                    type: 'string',
                    description:
                        'A shell command to run against the virtualized documentation filesystem (e.g., `rg -il "keyword" /`, `tree / -L 2`, `head -80 /path/file.mdx`).',
                },
            },
            required: ['command'],
            additionalProperties: false,
        },
        annotations: { title: 'Query documentation filesystem', ...readOnly },
    },
    {
        name: 'submit_feedback',
        title: 'Submit documentation feedback',
        description:
            'Report a problem with the documentation: a page that is incorrect, outdated, confusing, or incomplete.',
        inputSchema: {
            type: 'object',
            properties: {
                path: {
                    type: 'string',
                    minLength: 1,
                    description:
                        'The URL path of the documentation page the feedback is about (the page you were reading, without the `.mdx` extension).',
                },
                feedback: {
                    type: 'string',
                    minLength: 1,
                    description:
                        'A clear description of the documentation issue or suggestion — what is incorrect, outdated, missing, or confusing.',
                },
            },
            required: ['path', 'feedback'],
            additionalProperties: false,
        },
        annotations: {
            title: 'Submit documentation feedback',
            readOnlyHint: false,
            destructiveHint: false,
            idempotentHint: false,
            openWorldHint: false,
        },
    },
]

interface Rpc {
    jsonrpc: '2.0'
    id?: string | number | null
    method: string
    params?: Record<string, any>
}

const fail = (id: Rpc['id'], code: number, message: string) => ({
    jsonrpc: '2.0',
    id: id ?? null,
    error: { code, message },
})
const ok = (id: Rpc['id'], result: unknown) => ({ jsonrpc: '2.0', id, result })
const text = (t: string, isError = false) => ({ content: [{ type: 'text', text: t }], ...(isError && { isError }) })

async function handle(msg: Rpc) {
    const { id, method, params = {} } = msg
    switch (method) {
        case 'initialize':
            return ok(id, {
                protocolVersion: VERSIONS.includes(params.protocolVersion) ? params.protocolVersion : VERSIONS[1],
                capabilities: { tools: { listChanged: false }, resources: { listChanged: false } },
                serverInfo: { name: config.name, version: '1.0.0' },
                instructions: INSTRUCTIONS,
            })
        case 'ping':
            return ok(id, {})
        case 'tools/list':
            return ok(id, { tools: TOOLS })
        case 'tools/call': {
            const args = (params.arguments ?? {}) as Record<string, unknown>
            const str = (k: string) => {
                const v = args[k]
                return typeof v === 'string' ? v : ''
            }
            if (params.name === `search_${SLUG}`) {
                if (!str('query').trim()) return ok(id, text('query is required', true))
                return ok(id, text(runSearch(str('query')).text))
            }
            if (params.name === `query_docs_filesystem_${SLUG}`) {
                if (!str('command').trim()) return ok(id, text('command is required', true))
                return ok(id, text(runQuery(str('command')).text))
            }
            if (params.name === 'submit_feedback') {
                if (!str('path') || !str('feedback')) return ok(id, text('path and feedback are required', true))
                return ok(id, text(await submitFeedback(str('path'), str('feedback'))))
            }
            return fail(id, -32602, `Unknown tool: ${params.name}`)
        }
        case 'resources/list':
            return ok(id, {
                resources: [{ uri: SKILL_URI, name: SLUG, description: skillDescription(), mimeType: 'text/markdown' }],
            })
        case 'resources/read':
            if (params.uri !== SKILL_URI) return fail(id, -32002, `Resource not found: ${params.uri}`)
            return ok(id, { contents: [{ uri: SKILL_URI, mimeType: 'text/markdown', text: skillMarkdown() }] })
        case 'resources/templates/list':
            return ok(id, { resourceTemplates: [] })
        default:
            return fail(id, -32601, 'Method not found')
    }
}

const CORS = {
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'POST, GET, OPTIONS',
    'access-control-allow-headers': 'content-type, accept, mcp-protocol-version, mcp-session-id, authorization',
}

export async function POST(req: Request) {
    let body: Rpc | Rpc[]
    try {
        body = await req.json()
    } catch {
        return Response.json(fail(null, -32700, 'Parse error'), { status: 400, headers: CORS })
    }
    const batch = Array.isArray(body)
    const calls = ((batch ? body : [body]) as Rpc[]).filter(m => m && typeof m.method === 'string')
    const replies = (await Promise.all(calls.filter(m => m.id !== undefined).map(handle))).filter(Boolean)
    if (!replies.length) return new Response(null, { status: 202, headers: CORS })
    const payload = batch ? replies : replies[0]
    const accept = req.headers.get('accept') ?? ''
    if (accept.includes('text/event-stream') && !accept.includes('application/json'))
        return new Response(`event: message\ndata: ${JSON.stringify(payload)}\n\n`, {
            headers: { ...CORS, 'content-type': 'text/event-stream', 'cache-control': 'no-cache' },
        })
    return Response.json(payload, { headers: CORS })
}

export function GET() {
    return Response.json(fail(null, -32000, 'Method not allowed. Use POST for MCP requests.'), {
        status: 405,
        headers: { ...CORS, allow: 'POST' },
    })
}

export function OPTIONS() {
    return new Response(null, { status: 204, headers: CORS })
}
