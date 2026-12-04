// Stands in for the network in the IndexNow tests: every request is written to NETWORK_LOG and answered 200, so
// nothing leaves this machine.
import { appendFileSync } from 'node:fs'

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    appendFileSync(
        process.env.NETWORK_LOG!,
        `${JSON.stringify({ url: String(input), method: init?.method, body: init?.body })}\n`
    )
    return new Response('', { status: 200 })
}) as typeof fetch
