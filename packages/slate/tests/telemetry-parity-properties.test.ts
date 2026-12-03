import { configureSlateTelemetry } from '@core/telemetry'
import { createApplicationDiagnostics } from '@contribute/application'
import { isSafeProtocolProperty } from '@contribute/protocol'
import { validateContribution } from '@contribute/schema'
import { Logger } from '@core/logger'
import { concatenate } from '@tests/fixtures/camera-fixtures'
import { answeringTransport, ptpContainer, type SentContainer } from '@tests/fixtures/ptp-wire'
import { capturePropertyCodes } from '@vendors/capture-properties'
import { nikonMovieFrame } from '@vendors/nikon/control-views'
import { NikonCamera } from '@vendors/nikon/nikon-camera'
import { afterEach, describe, expect, it, vi } from 'vitest'

/*
 * protocol evidence (descriptor, property-write, state snapshot) for the properties this
 * branch added. Telemetry and Matrix keep evidence only for the codes in contribute/protocol-properties.ts,
 * which was frozen from capturePropertyCodes at ae8fa41; the parity controls were added to
 * capturePropertyCodes (tests/capture-properties.test.ts) but not to it.
 */

afterEach(() => {
    configureSlateTelemetry(undefined)
    vi.unstubAllGlobals()
})

async function telemetryClient() {
    vi.stubGlobal('__SLATE_TELEMETRY_REVISION__', 'abcdef0')
    vi.stubGlobal('__SLATE_TELEMETRY_DIRTY__', false)
    const saved: any[] = []
    const client = await createApplicationDiagnostics({
        endpoint: 'https://telemetry.example',
        store: { read: async () => null, write: async () => {} },
        localRecord: (camera, entry) => saved.push({ camera, entry }),
    })
    configureSlateTelemetry(client)
    return { client, saved }
}

/** Copied from tests/telemetry.test.ts: a wire-level Nikon body answering every command with `answer`. */
function nikonOnTheWire(answer: (sent: SentContainer) => { code?: number; data?: Uint8Array } | undefined) {
    let command: SentContainer | undefined
    const { transport, sent } = answeringTransport(container => {
        if (container.type === 1) command = container
        if (command?.code === 0x1016 || command?.code === 0x943c) {
            if (container.type !== 2) return
        }
        const reply = answer(command!) ?? {}
        const replies = reply.data ? [ptpContainer(2, command!.code, command!.transactionId, reply.data)] : []
        return [...replies, ptpContainer(3, reply.code ?? 0x2001, command!.transactionId)]
    }, { connected: false })
    const camera = new NikonCamera(transport, new Logger({ captureConsole: false, renderInTerminal: false }))
    return { camera, sent }
}
const uint = (bytes: number, value: bigint | number) => {
    const out = new Uint8Array(bytes)
    let rest = BigInt(value)
    for (let index = 0; index < bytes; index++, rest >>= 8n) out[index] = Number(rest & 0xffn)
    return out
}
/** A descriptor with no form: code, datatype, get/set, default and current value. */
const descriptor = (code: number, dataType: number, size: number, current: bigint | number, extended = false) =>
    concatenate([uint(extended ? 4 : 2, code), uint(2, dataType), uint(1, 1), uint(size, current), uint(size, current), uint(1, 0)])

/** Image size/frame rate (0xD0A0): width 48–63, height 32–47, rate 16–23. */
const frame = (width: number, height: number, rate: number) =>
    (BigInt(width) << 48n) | (BigInt(height) << 32n) | (BigInt(rate) << 16n)

describe('evidence for the parity properties', () => {
    it('admits every property the capture allowlist now holds (Canon and Nikon parity controls)', () => {
        const missing: string[] = []
        for (const vendor of [0x04a9, 0x04b0])
            for (const code of capturePropertyCodes(vendor))
                if (!isSafeProtocolProperty(vendor, code)) missing.push(`${vendor.toString(16)}:0x${code.toString(16)}`)
        expect(missing).toEqual([])
    })

    it("records a Nikon frame-rate view write as SetDevicePropValue of 0xD0A0, its UINT64 value and the prior value", async () => {
        const before = frame(3840, 2160, 30)
        const after = frame(3840, 2160, 24)
        expect(nikonMovieFrame(after)).toEqual({ frameSize: '3840x2160', frameRate: '23.98p' })
        const { client, saved } = await telemetryClient()
        const { camera } = nikonOnTheWire(command => {
            if (command.code === 0x1014) return { data: descriptor(0xd0a0, 8, 8, before) }
        })
        try {
            await camera.connectTransport()
            await camera.send(camera.registry.operations.GetDevicePropDesc, { DevicePropCode: 0xd0a0 })
            await camera.send(camera.registry.operations.SetDevicePropValue, { DevicePropCode: 0xd0a0 }, uint(8, after))
            const entries = saved.map(item => item.entry)
            const evidence = entries.filter(entry => entry.protocol).map(entry => entry.protocol)
            expect(evidence).toContainEqual(expect.objectContaining({ type: 'descriptor', property: 0xd0a0, dataType: 8, current: before.toString() }))
            expect(evidence).toContainEqual(expect.objectContaining({
                type: 'property-write', property: 0xd0a0, dataType: 8, requested: after.toString(), prior: before.toString(),
                outcome: 'response', response: 0x2001,
            }))
            validateContribution({ schema: 'darkgrade.diagnostics/v1', disclosure: 'protocol-metadata-only/v1', id: crypto.randomUUID(),
                camera: saved.at(-1).camera, entries, droppedEntries: 0 })
        } finally {
            client.close()
        }
    })

    it('records an extended Nikon code (subject detection 0x1D005) read with GetDevicePropDescEx and set with SetDevicePropValueEx', async () => {
        const { client, saved } = await telemetryClient()
        const { camera } = nikonOnTheWire(command => {
            if (command.code === 0x943a) return { data: descriptor(0x0001d005, 2, 1, 1, true) }
        })
        try {
            await camera.connectTransport()
            await camera.send(camera.registry.operations.GetDevicePropDescEx, { DevicePropCode: 0x0001d005 })
            await camera.send(camera.registry.operations.SetDevicePropValueEx, { DevicePropCode: 0x0001d005 }, uint(1, 2))
            const evidence = saved.map(item => item.entry).filter(entry => entry.protocol).map(entry => entry.protocol)
            expect(evidence).toContainEqual(expect.objectContaining({ type: 'descriptor', property: 0x0001d005, dataType: 2, current: 1 }))
            expect(evidence).toContainEqual(expect.objectContaining({ type: 'property-write', property: 0x0001d005, requested: 2, prior: 1 }))
        } finally {
            client.close()
        }
    })
})
