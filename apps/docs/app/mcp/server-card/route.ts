import { VERSIONS } from '@/app/mcp/versions'
import { config, ORIGIN } from '@/lib/config'
import { SERVER_NAME } from '@/lib/mcp'
import { createHash } from 'node:crypto'

// The docs' MCP server's card, where the Server Card extension reserves a place for it: `GET <streamable-http-url>
// /server-card` (modelcontextprotocol/ext-server-card, docs/discovery.md and schema.ts, read 2026-12-03; SEP-2127).
// Identity and how to connect only: a card does not list tools. The older file at /.well-known/mcp/server-card.json
// stays for whoever reads that.

const TYPE = 'application/mcp-server-card+json'

// What `initialize` answers, so the card never contradicts the server (app/mcp/route.ts).
const card = {
    $schema: 'https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json',
    name: 'io.github.darkgrade/docs',
    version: '1.0.0',
    description: `Search and retrieve ${config.name} documentation`,
    title: SERVER_NAME,
    websiteUrl: ORIGIN,
    repository: { url: 'https://github.com/darkgrade/darkgrade', source: 'github', subfolder: 'apps/docs' },
    remotes: [{ type: 'streamable-http', url: `${ORIGIN}/mcp`, supportedProtocolVersions: VERSIONS }],
}
const body = JSON.stringify(card, null, 2)
const etag = `"${createHash('sha256').update(body).digest('base64url').slice(0, 27)}"`

// The headers the extension's discovery document asks of a hosted card.
const HEADERS = {
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET',
    'access-control-allow-headers': 'Content-Type, If-None-Match',
    'access-control-expose-headers': 'ETag',
    'cache-control': 'public, max-age=3600',
    etag,
}

export function GET(req: Request) {
    const known = (req.headers.get('if-none-match') ?? '').split(',').map(t => t.trim().replace(/^W\//, ''))
    if (known.includes(etag) || known.includes('*')) return new Response(null, { status: 304, headers: HEADERS })
    return new Response(body, { headers: { ...HEADERS, 'content-type': TYPE } })
}

export function OPTIONS() {
    return new Response(null, { status: 204, headers: HEADERS })
}
