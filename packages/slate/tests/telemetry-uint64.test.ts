import { afterEach, expect, it, vi } from 'vitest'

/*
 * Now that the parity codes are in the protocol allowlist, a UINT64 Nikon 0xD0A0 descriptor and
 * write above 2^53 survive validation and JSON as exact decimal strings.
 */
afterEach(() => {
    vi.unstubAllGlobals()
})

it('carries 64-bit values exactly through capture, JSON and batch validation once allowlisted', async () => {
    const { configureSlateTelemetry } = await import('@core/telemetry')
    const { createApplicationDiagnostics } = await import('@contribute/application')
    const { BATCH_SCHEMA } = await import('@contribute/batch')
    const validateBatch: (value: unknown) => void = (await import('@contribute/batch')).validateBatch
    const { Logger } = await import('@core/logger')
    const { concatenate } = await import('@tests/fixtures/camera-fixtures')
    const { answeringTransport, ptpContainer } = await import('@tests/fixtures/ptp-wire')
    const { NikonCamera } = await import('@vendors/nikon/nikon-camera')
    vi.stubGlobal('__SLATE_TELEMETRY_REVISION__', 'abcdef0')
    vi.stubGlobal('__SLATE_TELEMETRY_DIRTY__', false)
    const saved: any[] = []
    const client = await createApplicationDiagnostics({
        endpoint: 'https://telemetry.example',
        store: { read: async () => null, write: async () => {} },
        localRecord: (camera, entry) => saved.push({ camera, entry }),
    })
    configureSlateTelemetry(client)
    const uint = (bytes: number, value: bigint | number) => {
        const out = new Uint8Array(bytes)
        let rest = BigInt(value)
        for (let index = 0; index < bytes; index++, rest >>= 8n) out[index] = Number(rest & 0xffn)
        return out
    }
    const before = (3840n << 48n) | (2160n << 32n) | (30n << 16n)
    const after = (3840n << 48n) | (2160n << 32n) | (24n << 16n)
    let command: any
    const { transport } = answeringTransport(container => {
        if (container.type === 1) command = container
        if (command.code === 0x1016 && container.type !== 2) return
        const data = command.code === 0x1014
            ? [ptpContainer(2, 0x1014, command.transactionId, concatenate([uint(2, 0xd0a0), uint(2, 8), uint(1, 1), uint(8, before), uint(8, before), uint(1, 0)]))]
            : []
        return [...data, ptpContainer(3, 0x2001, command.transactionId)]
    }, { connected: false })
    const camera = new NikonCamera(transport, new Logger({ captureConsole: false, renderInTerminal: false }))
    try {
        await camera.connectTransport()
        await camera.send(camera.registry.operations.GetDevicePropDesc, { DevicePropCode: 0xd0a0 })
        await camera.send(camera.registry.operations.SetDevicePropValue, { DevicePropCode: 0xd0a0 }, uint(8, after))
        const entries = saved.map(item => item.entry)
        const batch = { schema: BATCH_SCHEMA, id: crypto.randomUUID(), contributions: [{ schema: 'darkgrade.diagnostics/v1',
            disclosure: 'protocol-metadata-only/v1', id: crypto.randomUUID(), camera: saved.at(-1).camera, entries, droppedEntries: 0 }] }
        const payload = JSON.stringify(batch)
        // The server's validator and Matrix export load from dist (package imports), which this mock does not
        // reach; Matrix keeps its own copy of the allowlist and must admit the codes first.
        const uploaded = JSON.parse(payload)
        validateBatch(uploaded)
        expect(uploaded.contributions[0].entries.map((entry: any) => entry.protocol).filter(Boolean)).toEqual(expect.arrayContaining([
            expect.objectContaining({ type: 'descriptor', property: 0xd0a0, dataType: 8, current: before.toString() }),
            expect.objectContaining({ type: 'property-write', property: 0xd0a0, dataType: 8, requested: after.toString() }),
        ]))
    } finally {
        client.close()
        configureSlateTelemetry(undefined)
    }
})
