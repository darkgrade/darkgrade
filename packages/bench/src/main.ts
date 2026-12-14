#!/usr/bin/env bun
import { createMcpHandler } from '@modelcontextprotocol/server'
import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { createServer, maintainCanon } from './server.ts'
import { releaseAllCameras } from './slate.ts'

/*
 * bench          serves the bench's tools: to an AI app that started it (standard input and output), or, when a
 *                person runs it in a terminal, over HTTP like `bench serve`
 * bench mcp      on standard input and output (`darkgrade mcp --bench` runs this)
 * bench serve    over HTTP on http://127.0.0.1:8790/mcp, for several clients at once
 */

const [named] = process.argv.slice(2)
const command = named ?? (process.stdin.isTTY ? 'serve' : 'mcp')
const onError = (error: Error) => void process.stderr.write(`bench: ${error.message}\n`)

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
    if (process.env.BENCH_KEEP_CANON_AWAKE) maintainCanon(process.env.BENCH_KEEP_CANON_AWAKE)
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
    process.stderr.write(`bench: serving http://${server.hostname}:${server.port}/mcp\n`)
} else {
    process.stderr.write('Usage: bench [mcp | serve]\n')
    process.exit(64)
}
