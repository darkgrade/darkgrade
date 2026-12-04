import { ORIGIN } from '@/lib/config'

export const dynamic = 'force-static'

export function GET() {
    const url = `${ORIGIN}/mcp`
    return Response.json({
        version: '1.0.0',
        transport: 'http',
        url,
        servers: [{ name: 'public', url, transport: 'http', authentication: 'none' }],
    })
}
