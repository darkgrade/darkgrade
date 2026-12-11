#!/usr/bin/env bun
import { createMcpHandler } from '@modelcontextprotocol/server'
import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { createServer } from './server.ts'
import { releaseAllCameras } from './slate.ts'

/*
 * darkgrade-bench mcp     the bench's tools on standard input and output, for an AI app (`darkgrade mcp --bench` runs this)
 * darkgrade-bench serve   the same tools over HTTP on http://127.0.0.1:8790/mcp, for several clients at once
 */

const [command] = process.argv.slice(2)
const onError = (error: Error) => void process.stderr.write(`darkgrade-bench: ${error.message}\n`)

async function stop() {
    await releaseAllCameras()
    process.exit(0)
}
process.on('SIGINT', () => void stop())
process.on('SIGTERM', () => void stop())

if (command === 'mcp') {
    serveStdio(createServer, { onerror: onError })
    process.stdin.once('end', () => void stop())
    process.stdin.once('close', () => void stop())
} else if (command === 'serve') {
    const handler = createMcpHandler(createServer, { onerror: onError })
    const server = Bun.serve({
        hostname: process.env.MCP_HTTP_HOST ?? '127.0.0.1',
        port: Number(process.env.MCP_HTTP_PORT ?? 8790),
        idleTimeout: 255,
        fetch: request =>
            new URL(request.url).pathname === '/mcp'
                ? handler.fetch(request)
                : new Response('POST /mcp', { status: 404 }),
    })
    process.stderr.write(`darkgrade-bench: http://${server.hostname}:${server.port}/mcp\n`)
} else {
    process.stderr.write('Usage: darkgrade-bench mcp | serve\n')
    process.exit(64)
}
