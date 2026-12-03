import { config, ORIGIN } from '@/lib/config'
import { TOOLS } from '@/lib/mcp'

export const dynamic = 'force-static'

export function GET() {
    const name = `${config.name} Docs MCP`
    return Response.json({
        name,
        description: `Search and retrieve ${config.name} documentation`,
        version: '1.0.0',
        serverInfo: { name, version: '1.0.0' },
        url: `${ORIGIN}/mcp`,
        transport: 'http',
        capabilities: { tools: true, resources: true },
        authentication: 'none',
        tools: TOOLS,
    })
}
