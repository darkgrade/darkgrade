/* `bun run call <tool> ['{"json": "arguments"}']`: one tool call on the running bench server, printed. */
export {}

const endpoint = `http://127.0.0.1:${process.env.MCP_HTTP_PORT ?? 8790}/mcp`
let session: string | undefined

async function send(message: object) {
    const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream',
            ...(session ? { 'Mcp-Session-Id': session } : {}),
        },
        body: JSON.stringify({ jsonrpc: '2.0', ...message }),
    })
    session = response.headers.get('Mcp-Session-Id') ?? session
    const body = await response.text()
    const events = body.split('\n').filter(line => line.startsWith('data:'))
    const last = events.length ? events.at(-1)!.slice(5) : body
    return last.trim() ? (JSON.parse(last) as { result?: any; error?: { message: string } }) : undefined
}

const [tool, input] = process.argv.slice(2)
if (!tool) throw new Error('Usage: bun run call <tool> [json arguments], or bun run call --list')
const client = { name: 'bench-call', version: '0.1.0' }
await send({
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: client },
})
await send({ method: 'notifications/initialized' })
if (tool === '--list') {
    const listed = await send({ id: 2, method: 'tools/list' })
    console.log(listed?.result.tools.map((entry: { name: string }) => entry.name).join('\n'))
} else {
    const reply = await send({
        id: 2,
        method: 'tools/call',
        params: { name: tool, arguments: JSON.parse(input ?? '{}') },
    })
    const text =
        reply?.result?.content?.map((part: { text?: string }) => part.text ?? '').join('') ?? reply?.error?.message
    console.log(reply?.result?.isError ? `ERROR: ${text}` : text)
    if (reply?.result?.isError || reply?.error) process.exitCode = 1
}
