/** Fujifilm's Bluetooth wake, against a scripted channel answering as an X100VI (firmware 1.32) did on 2026-12-10. */
import {
    fujifilmAccessPointUp,
    fujifilmBluetooth as uuid,
    fujifilmClockBytes,
    requestFujifilmWifi,
    setFujifilmClock,
    FujifilmClockNotRequestedError,
    type FujifilmBluetoothChannel,
} from '@vendors/fujifilm/bluetooth-wifi'
import { describe, expect, it } from 'vitest'

const ascii = (value: string) => Uint8Array.from([...value].map(letter => letter.charCodeAt(0)))
function body(states: number[][], overrides: Record<string, Uint8Array> = {}) {
    const writes: Array<[string, number[]]> = []
    const queue = [...states]
    const values: Record<string, Uint8Array> = {
        [uuid.secureStatus]: Uint8Array.from([0xe5, 0x1f, 0, 0]),
        [uuid.networkName]: Uint8Array.from([...ascii('FUJIFILM-X100VI-1A2B'), 0, 0, 0]),
        [uuid.networkPassword]: ascii('abcdefghij0123456789'),
        ...overrides,
    }
    const channel: FujifilmBluetoothChannel = {
        read: async characteristic => values[characteristic] ?? new Uint8Array(),
        write: async (characteristic, value) => void writes.push([characteristic, [...value]]),
        // Nothing is queued before the launch; each launch is answered by the next scripted state.
        nextIndication: async (_characteristic, timeout) => (timeout === 0 ? undefined : Uint8Array.from(queue.shift() ?? [])),
    }
    return { channel, writes }
}

describe('Fujifilm Bluetooth Wi-Fi wake', () => {
    it('acknowledges the status it read, names itself, launches remote shooting and asks again while busy', async () => {
        const { channel, writes } = body([[0x00, 0x80], [0x00, 0x80], [0x02, 0x80], [0x01, 0x80]])
        expect(await requestFujifilmWifi(channel)).toEqual({ ssid: 'FUJIFILM-X100VI-1A2B', password: 'abcdefghij0123456789' })
        expect(writes).toEqual([
            [uuid.secureStatus, [0xe5, 0x1f, 0, 0x20]],
            [uuid.clientName, [...ascii('Darkgrade'), 0]],
            [uuid.functionLaunch, [4, 0]],
            [uuid.functionLaunch, [4, 0]],
            [uuid.functionLaunch, [4, 0]],
        ])
    })

    it('says why the body is busy when it gives a reason, and no reason when it gives none', async () => {
        const busy = [[0x00, 0x80], [0x00, 0x80], [0x00, 0x80]]
        await expect(requestFujifilmWifi(body(busy, { [uuid.busyReason]: Uint8Array.from([6, 0]) }).channel)).rejects.toThrow(
            /busy \(the camera says a USB function is in use\): unplug/
        )
        await expect(requestFujifilmWifi(body(busy, { [uuid.busyReason]: Uint8Array.from([40, 0]) }).channel)).rejects.toThrow(/busy \(the camera says reason 40\)/)
        await expect(requestFujifilmWifi(body(busy, { [uuid.busyReason]: Uint8Array.from([0, 0]) }).channel)).rejects.toThrow(/busy: unplug/)
        // A body without the characteristic, or one whose read fails, still gets the plain refusal.
        const { channel } = body(busy)
        const failing: FujifilmBluetoothChannel = {
            ...channel,
            read: async characteristic => {
                if (characteristic === uuid.busyReason) throw new Error('not permitted')
                return channel.read(characteristic)
            },
        }
        await expect(requestFujifilmWifi(failing)).rejects.toThrow(/busy: unplug/)
    })

    it('gives up after three busy answers, as with a USB cable attached', async () => {
        const { channel, writes } = body([[0x00, 0x80], [0x00, 0x80], [0x00, 0x80]])
        await expect(requestFujifilmWifi(channel)).rejects.toThrow(/busy: unplug its USB cable/)
        expect(writes.filter(([characteristic]) => characteristic === uuid.functionLaunch)).toHaveLength(3)
    })

    it('gives up on a body that keeps saying its Wi-Fi is starting', async () => {
        const { channel } = body([])
        const starting: FujifilmBluetoothChannel = {
            ...channel,
            nextIndication: async (_characteristic, timeout) => {
                if (timeout === 0) return undefined
                await new Promise(resolve => setTimeout(resolve, 5))
                return Uint8Array.from([0x02, 0x80])
            },
        }
        await expect(requestFujifilmWifi(starting, { timeoutMilliseconds: 20 })).rejects.toThrow(/did not start its Wi-Fi in time/)
    })

    it('launches nothing for an unpaired controller or credentials that do not validate', async () => {
        const unpaired = body([], { [uuid.secureStatus]: new Uint8Array() })
        await expect(requestFujifilmWifi(unpaired.channel)).rejects.toThrow(/pair this controller/)
        const open = body([], { [uuid.networkPassword]: new Uint8Array() })
        await expect(requestFujifilmWifi(open.channel)).rejects.toThrow(/did not validate/)
        expect([...unpaired.writes, ...open.writes].some(([characteristic]) => characteristic === uuid.functionLaunch)).toBe(false)
    })

    it('reads the access-point state in both encodings', () => {
        expect([[0x01, 0x80], [0x03, 0x80], [0x00, 0x80], [0x02, 0x80], [1], [0]].map(state => fujifilmAccessPointUp(Uint8Array.from(state)))).toEqual([
            true, true, false, undefined, true, false,
        ])
    })
})

describe('Fujifilm Bluetooth clock', () => {
    const moment = new Date(Date.UTC(2026, 11, 10, 15, 9, 12))

    it('writes UTC, the standard offset in hundredths of an hour and the summer-time flag, as XApp does', () => {
        expect([...fujifilmClockBytes(moment, { standardOffsetMinutes: -420, daylightSaving: false })]).toEqual([
            0xea, 0x07, 12, 10, 15, 9, 12, 0x44, 0xfd, 0xff, 0xff, 0,
        ])
        const india = new DataView(fujifilmClockBytes(moment, { standardOffsetMinutes: 330, daylightSaving: false }).buffer)
        expect(india.getInt32(7, true)).toBe(550)
        const nepal = new DataView(fujifilmClockBytes(moment, { standardOffsetMinutes: 345, daylightSaving: false }).buffer)
        expect(nepal.getInt32(7, true)).toBe(575)
        const newfoundland = fujifilmClockBytes(moment, { standardOffsetMinutes: -210, daylightSaving: true })
        expect(new DataView(newfoundland.buffer).getInt32(7, true)).toBe(-350)
        expect(newfoundland[11]).toBe(1)
        expect(() => fujifilmClockBytes(moment, { standardOffsetMinutes: 7, daylightSaving: false })).toThrow(/quarter hours/)
    })

    /** A body whose notifications are queued per characteristic, as a subscribed link delivers them. */
    function asking(notifications: Record<string, number[][]>) {
        const writes: Array<[string, number[]]> = []
        const values: Record<string, Uint8Array> = {
            [uuid.secureStatus]: Uint8Array.from([0xe5, 0x1f, 0, 0]),
            [uuid.networkName]: Uint8Array.from([...ascii('FUJIFILM-X100VI-1A2B'), 0]),
            [uuid.networkPassword]: ascii('abcdefghij0123456789'),
        }
        const channel: FujifilmBluetoothChannel = {
            read: async characteristic => values[characteristic] ?? new Uint8Array(),
            write: async (characteristic, value) => void writes.push([characteristic, [...value]]),
            nextIndication: async characteristic => {
                const next = notifications[characteristic]?.shift()
                return next ? Uint8Array.from(next) : undefined
            },
        }
        return { channel, writes }
    }
    const utc = { standardOffsetMinutes: 0, daylightSaving: false }

    it('writes the twelve bytes once the body has asked for the time, and nothing else', async () => {
        const { channel, writes } = asking({ [uuid.dateSyncState]: [[1, 0]] })
        await setFujifilmClock(channel, moment, utc)
        expect(writes).toEqual([[uuid.utcAndTimeZone, [0xea, 0x07, 12, 10, 15, 9, 12, 0, 0, 0, 0, 0]]])
        await expect(setFujifilmClock(channel, new Date(Number.NaN))).rejects.toThrow(/valid Date/)
    })

    it('writes nothing to a body that did not ask, and says when a body asks', async () => {
        const silent = asking({})
        await expect(setFujifilmClock(silent.channel, moment, utc, { requestTimeoutMilliseconds: 20 })).rejects.toThrow(FujifilmClockNotRequestedError)
        await expect(setFujifilmClock(silent.channel, moment, utc, { requestTimeoutMilliseconds: 20 })).rejects.toThrow(/first Bluetooth connection after it is switched on/)
        expect(silent.writes).toEqual([])
        // A date-sync state that is not the request is passed over; the request after it is answered.
        const later = asking({ [uuid.dateSyncState]: [[0, 0], [1, 0]] })
        await setFujifilmClock(later.channel, moment, utc)
        expect(later.writes).toHaveLength(1)
        const never = asking({ [uuid.dateSyncState]: [[0, 0]] })
        await expect(setFujifilmClock(never.channel, moment, utc, { requestTimeoutMilliseconds: 20 })).rejects.toThrow(FujifilmClockNotRequestedError)
        expect(never.writes).toEqual([])
    })

    it('stamps the time of the write when no moment is given', async () => {
        const { channel, writes } = asking({ [uuid.dateSyncState]: [[1, 0]] })
        const before = new Date()
        await setFujifilmClock(channel, undefined, utc)
        const [, bytes] = writes[0]
        expect(bytes[0] | (bytes[1] << 8)).toBe(before.getUTCFullYear())
        expect(bytes.slice(2, 5)).toEqual([before.getUTCMonth() + 1, before.getUTCDate(), before.getUTCHours()])
    })

    it('starts the Wi-Fi even when the body asks for the time and then refuses it', async () => {
        const asked = asking({ [uuid.dateSyncState]: [[1, 0]], [uuid.accessPointState]: [[0x01, 0x80]] })
        const write = asked.channel.write.bind(asked.channel)
        asked.channel.write = async (characteristic, value) => {
            if (characteristic === uuid.utcAndTimeZone) throw new Error('no such characteristic')
            return write(characteristic, value)
        }
        await expect(requestFujifilmWifi(asked.channel, { setClock: true, timeoutMilliseconds: 50 })).resolves.toMatchObject({ ssid: 'FUJIFILM-X100VI-1A2B' })
    })

    it('answers the request for the time during the Wi-Fi wake, before the launch, only when asked to', async () => {
        const asked = asking({ [uuid.dateSyncState]: [[1, 0]], [uuid.accessPointState]: [[0x01, 0x80]] })
        await requestFujifilmWifi(asked.channel, { setClock: utc, timeoutMilliseconds: 50 })
        const order = asked.writes.map(([characteristic]) => characteristic)
        expect(order).toEqual([uuid.secureStatus, uuid.clientName, uuid.utcAndTimeZone, uuid.functionLaunch])
        // The body made no request: the wake goes on without a clock write.
        const quiet = asking({ [uuid.accessPointState]: [[0x01, 0x80]] })
        await requestFujifilmWifi(quiet.channel, { setClock: true, timeoutMilliseconds: 50 })
        expect(quiet.writes.map(([characteristic]) => characteristic)).toEqual([uuid.secureStatus, uuid.clientName, uuid.functionLaunch])
        // Not asked to: the request stays unanswered.
        const off = asking({ [uuid.dateSyncState]: [[1, 0]], [uuid.accessPointState]: [[0x01, 0x80]] })
        await requestFujifilmWifi(off.channel, { timeoutMilliseconds: 50 })
        expect(off.writes.map(([characteristic]) => characteristic)).not.toContain(uuid.utcAndTimeZone)
    })
})
