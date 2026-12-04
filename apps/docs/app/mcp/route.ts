import { VERSIONS } from '@/app/mcp/versions'
import { OLD_SKILL_URI, SERVER_NAME, SKILL_URI, TOOLS } from '@/lib/mcp'
import { INSTRUCTIONS, runQuery, runSearch, skillDescription, skillMarkdown, SLUG, submitFeedback } from '@/lib/tools'

// The docs' MCP server, stateless over streamable HTTP: the tools Mintlify's had, under the same names, and the skill
// as a resource.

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
                // A version this server does not speak is answered with the latest it does, as the specification asks.
                protocolVersion: VERSIONS.includes(params.protocolVersion) ? params.protocolVersion : VERSIONS[0],
                capabilities: { tools: { listChanged: false }, resources: { listChanged: false } },
                serverInfo: { name: SERVER_NAME, title: SERVER_NAME, version: '1.0.0' },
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
            if (params.uri !== SKILL_URI && params.uri !== OLD_SKILL_URI)
                return fail(id, -32002, `Resource not found: ${params.uri}`)
            return ok(id, { contents: [{ uri: params.uri, mimeType: 'text/markdown', text: skillMarkdown() }] })
        case 'resources/templates/list':
            return ok(id, { resourceTemplates: [] })
        default:
            return fail(id, -32601, 'Method not found')
    }
}

const CORS = {
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'POST, OPTIONS',
    'access-control-allow-headers': 'content-type, accept, mcp-protocol-version, mcp-session-id, authorization',
}

// One request is at most 64 kB and 20 calls: anyone may call this server, and each call can return 30 kB.
const MAX_BODY = 64_000
const MAX_BATCH = 20

export const maxDuration = 10

export async function POST(req: Request) {
    const text = await req.text()
    if (text.length > MAX_BODY)
        return Response.json(fail(null, -32600, 'Request too large'), { status: 413, headers: CORS })
    let body: Rpc | Rpc[]
    try {
        body = JSON.parse(text) as Rpc | Rpc[]
    } catch {
        return Response.json(fail(null, -32700, 'Parse error'), { status: 400, headers: CORS })
    }
    const batch = Array.isArray(body)
    const list: Rpc[] = Array.isArray(body) ? body : [body]
    if (list.length > MAX_BATCH)
        return Response.json(fail(null, -32600, `At most ${MAX_BATCH} calls in a batch`), {
            status: 413,
            headers: CORS,
        })
    const calls = list.filter(m => m && typeof m.method === 'string')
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

// This server keeps no stream open for a client to listen on, so a GET is answered 405, as the specification asks of
// a server without one. Its card is at /mcp/server-card (and, in an older shape, /.well-known/mcp/server-card.json).
export function GET() {
    return Response.json(fail(null, -32000, 'Method not allowed: send JSON-RPC requests with POST'), {
        status: 405,
        headers: { ...CORS, allow: 'POST, OPTIONS' },
    })
}

export function OPTIONS() {
    return new Response(null, { status: 204, headers: CORS })
}
