import { requestSonyWifi, type SonyWifiChannel } from '@vendors/sony/bluetooth-wifi'
import { expect, it } from 'vitest'

const options = { ssid: 'café', enableWifi: true }
const bytes = Uint8Array.of.bind(Uint8Array)
const associated = bytes(10, 0, 0, 2, 2, 5, 99, 97, 102, 195, 169)
const unassociated = bytes(4, 0, 0, 2, 1)
const accepted = bytes(7, 0, 11, 1, 0, 0, 0, 0)

function body(state = associated, replies = [accepted]) {
    const writes: [string, number[]][] = []
    const subscriptions: string[] = []
    const reads: Record<string, Uint8Array> = { CC0D: bytes(6, 0, 8, 1, 0, 10, 1), CCA1: state, BB21: bytes(1, 42) }
    const settings = [bytes(0, 1, 0, 3), bytes(2), bytes(1)]
    let pending: Uint8Array | undefined
    const channel: SonyWifiChannel = {
        async read(id) {
            if (id === 'BB23') return response(settings.shift()!)
            return reads[id]
        },
        async subscribe(id) {
            subscriptions.push(id)
            return true
        },
        async write(id, value) {
            writes.push([id, [...value]])
            pending = value
        },
        async nextIndication(id, timeout) {
            expect(subscriptions).toContain(id)
            if (!timeout) return undefined
            if (id === 'CC0E') return replies.shift()
            expect(timeout).toBeGreaterThan(5000)
            return response(pending![8] === 1 ? bytes(2, 187, 35) : bytes(0, 0, 0, 0, 0))
        },
    }
    function response(data: Uint8Array) {
        return bytes(12 + data.length, ...pending!.subarray(1, 13), ...data)
    }
    return { channel, reads, settings, writes, subscriptions }
}

it('requests control on the exact UTF-8 network and ignores unrelated indications', async () => {
    const { channel, writes, subscriptions } = body(associated, [bytes(3, 0, 3, 1), accepted])
    await expect(requestSonyWifi(channel, options)).resolves.toBe('requested')
    expect(subscriptions).toEqual(['CC0E'])
    expect(writes).toEqual([['CCA3', [3, 0, 0, 1]]])
})
it('requires consent before touching Wi-Fi Connect and declines a mismatched network', async () => {
    for (const [state, reason] of [
        [unassociated, /Wi-Fi Connect/],
        [associated, /expected network/],
        [bytes(9, 0, 0, 2, 2, 4, 1), /network state/],
    ] as const) {
        const { channel, writes } = body(state)
        await expect(requestSonyWifi(channel, { ssid: 'private' })).rejects.toThrow(reason)
        expect(writes).toEqual([])
    }
})
it.each(
    [[], [bytes(7, 0, 11, 0, 0, 0, 0, 1)], [bytes(7, 0, 11, 1)], [bytes(7, 0, 11, 1, 0, 0, 0, 1)]].map(replies => ({
        replies,
    }))
)('requires a successful control response ($replies)', async ({ replies }) => {
    await expect(requestSonyWifi(body(associated, replies).channel, options)).rejects.toThrow(/refused|timed out/)
})
it('enables a saved profile only after reading Off, confirms On and waits for association', async () => {
    const { channel, subscriptions, writes } = body(unassociated)
    await expect(requestSonyWifi(channel, options)).resolves.toBe('joining')
    expect(subscriptions).toEqual(['BB02', 'BB04', 'BB08'])
    expect(writes.map(([id, packet]) => [id, packet[8]])).toEqual([
        ['BB03', 1],
        ['BB01', 2],
        ['BB01', 19],
        ['BB03', 21],
        ['BB01', 19],
    ])
    expect(writes[3][1]).toEqual([13, 64, 1, 1, 1, 0, 0, 0, 21, 42, 0, 0, 0, 1])
})
it('leaves an already enabled setting alone while joining', async () => {
    const { channel, writes, settings } = body(unassociated)
    settings[1] = bytes(1)
    await expect(requestSonyWifi(channel, options)).resolves.toBe('joining')
    expect(writes).toHaveLength(3)
})
it('guides the FX2 through the menu without attempting an unsupported write', async () => {
    const { channel, settings, writes } = body(unassociated)
    settings[0] = bytes(0, 2, 0, 1)
    await expect(requestSonyWifi(channel, options)).rejects.toThrow(/Wi-Fi Connect/)
    expect(writes).toHaveLength(2)
})
it('rejects a stale session, a missing capability and a failed setting readback', async () => {
    const stale = body(unassociated)
    stale.channel.nextIndication = async (_, timeout) =>
        timeout ? bytes(15, 64, 2, 1, 1, 0, 0, 0, 1, 43, 0, 0, 0, 2, 187, 35) : undefined
    await expect(requestSonyWifi(stale.channel, options)).rejects.toThrow(/response/)
    const unsupported = body()
    unsupported.reads.CC0D = bytes(3, 0, 10, 0)
    await expect(requestSonyWifi(unsupported.channel, options)).rejects.toThrow(/unavailable/)
    expect(unsupported.writes).toEqual([])
    const unchanged = body(unassociated)
    unchanged.settings[2] = bytes(2)
    await expect(requestSonyWifi(unchanged.channel, options)).rejects.toThrow(/Wi-Fi Connect/)
})

it('discards a cached success before requesting control and treats silence as a timeout', async () => {
    const { channel, writes } = body()
    const stale = [accepted]
    channel.nextIndication = async () => stale.shift()
    await expect(requestSonyWifi(channel, options)).rejects.toThrow(/timed out/)
    expect(writes).toEqual([['CCA3', [3, 0, 0, 1]]])
})

it('does not send another setting write when the acknowledgement is lost', async () => {
    const { channel, writes } = body(unassociated)
    const next = channel.nextIndication
    channel.nextIndication = (id, timeout) => (writes.length === 4 ? Promise.resolve(undefined) : next(id, timeout))
    await expect(requestSonyWifi(channel, options)).rejects.toThrow(/setting request timed out/)
    expect(writes.filter(([, packet]) => packet[8] === 0x15)).toHaveLength(1)
})
