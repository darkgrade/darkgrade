/*
 * Starting a Fujifilm body's own Wi-Fi for remote shooting, over a Bluetooth link the caller holds.
 * The sequence is FujiKit's (maam00/fujikit at becd89398116602c0a6151a02d1cdb528f758c91:
 * Sources/FujiKit/BLE/FujiBLEFlows.swift `register`, Sources/FujiKit/Import/FujiWifiWake.swift and
 * docs/FUJIFILM-PROTOCOL.md sections 3.5 and 3.8), which ran against an X100VI (firmware 1.32) on
 * 2026-12-10: status e51f0000 written back as e51f0020, launch 04 00, two busy answers, then 01 80.
 */

/**
 * GATT characteristics, by UUID. The caller connects, bonds and subscribes; Slate owns no radio.
 * Subscribe to the access-point state and, for the clock, to the date-sync state
 * (`fujifilmBluetooth.dateSyncState`) before calling Slate, and keep each characteristic's
 * indications until they are asked for: the body sends its time request once, right after the
 * subscription, and one that arrived before the call must still be handed over.
 */
export interface FujifilmBluetoothChannel {
    read(characteristic: string): Promise<Uint8Array>
    write(characteristic: string, value: Uint8Array): Promise<void>
    /** The next indication of a characteristic the caller has subscribed to; undefined when none comes in time. */
    nextIndication(characteristic: string, timeoutMilliseconds: number): Promise<Uint8Array | undefined>
}

export const fujifilmBluetooth = {
    /** Read and written back on every connection of a paired controller (firmware 1.30 and later). */
    secureStatus: 'f557d96b-8284-4667-8793-b971c1deca2a',
    clientName: '85b9163e-62d1-49ff-a6f5-054b4630d4a1',
    networkName: 'bf6dc9cf-3606-4ec9-a4c8-d77576e93ea4',
    networkPassword: 'e809256a-915c-4967-92e8-53b7d4cad213',
    functionLaunch: '600655e6-3637-42f1-8fb2-44efc5c63b13',
    accessPointState: 'a68e3f66-0fcc-4395-8d4c-aa980b5877fa',
    /** UTC, time zone and summer time in 12 bytes; bodies without it take local time in `localTime`. */
    utcAndTimeZone: 'c52edbce-1fe2-4ecc-9483-907e6592be9e',
    localTime: 'b9bfd37f-ccad-4d36-a1ee-018e792b3edf',
    /** Notifies 01 00 when the body wants the time: once, on the first connection after it is switched on or wakes. */
    dateSyncState: 'f9150137-5d40-4801-a8dc-f7fc5b01da50',
    /** Why the body is busy, as a 16-bit reason (FUJIFILM XApp 2.7.6, BTStateErrorDetails); an idle X100VI reads 0. */
    busyReason: '1587b102-0b6d-4b63-9226-66fcc6d17387',
} as const

/** What the body is asked to start its Wi-Fi for; it then takes only that kind of client. */
const REMOTE_SHOOTING = 4
/** Image viewing; FujiKit's importer sent 03 00 to this X100VI and then read its card. */
const IMAGE_VIEWING = 3
const BUSY_RETRIES = 3
/** XApp's names for the reasons, in plain words; a reason outside the table is reported as its number. */
const BUSY_REASONS: Record<number, string> = {
    1: 'it is transferring files over FTP',
    2: 'it is in the middle of a camera action',
    3: 'it is in the middle of a long camera action',
    4: 'it is finishing a camera action',
    5: 'its initial setup is not finished',
    6: 'a USB function is in use',
    7: 'it is tethered',
    8: 'it is tethered',
    9: 'it is developing RAW files over USB',
    10: 'it is a USB webcam',
    11: 'a remote session is already open',
    12: 'images are waiting to be transferred',
    13: 'it is connected to Frame.io',
}

/** The body's own reason for being busy, when it has the characteristic and answers; never a failure of its own. */
async function busyReason(channel: FujifilmBluetoothChannel): Promise<string> {
    const value = await channel.read(fujifilmBluetooth.busyReason).catch(() => undefined)
    if (!value || value.length < 2) return ''
    const reason = value[0] | (value[1] << 8)
    if (reason === 0) return ''
    return ` (the camera says ${BUSY_REASONS[reason] ?? `reason ${reason}`})`
}

const text = (bytes: Uint8Array) => {
    const end = bytes.indexOf(0)
    return new TextDecoder('utf-8', { fatal: true }).decode(end < 0 ? bytes : bytes.slice(0, end)).trim()
}

/** True once the access point is up, false for a busy body, undefined while it is still starting. */
export function fujifilmAccessPointUp(state: Uint8Array): boolean | undefined {
    if (state.length >= 2) {
        const value = state[0] | (state[1] << 8)
        if (value === 0x8001 || value === 0x8003) return true
        if (value === 0x8000) return false
        if (value === 0x8002) return undefined
        // A two-byte state nobody has seen is not taken for an access point that is up.
        return undefined
    }
    return state.length ? state[0] !== 0 : undefined
}

export interface FujifilmWifiNetwork {
    ssid: string
    /** WPA passphrase. The network is hidden: join it by name. */
    password: string
}

/**
 * Identify to a body this controller is already paired with and ask it to start its Wi-Fi for remote
 * shooting. Returns the network to join; `connectFujifilmWifiCamera` takes it from there. The body
 * answers busy while a USB cable is attached or a menu is open. Keep the Bluetooth link until the
 * Wi-Fi session answers: a body that loses its client on both radios gives up. Never logs the
 * passphrase and does not pair: the first pairing, with its six-digit comparison, is the caller's.
 */
export async function requestFujifilmWifi(
    channel: FujifilmBluetoothChannel,
    options: {
        clientName?: string
        timeoutMilliseconds?: number
        purpose?: 'shooting' | 'viewing'
        /** Also answer the body's request for the time, when it makes one on this connection (see `setFujifilmClock`). */
        setClock?: boolean | FujifilmClockZone
    } = {}
): Promise<FujifilmWifiNetwork> {
    const clientName = options.clientName ?? 'Darkgrade'
    const name = new TextEncoder().encode(clientName)
    if (!name.length || name.length > 29) throw new Error('Fujifilm Bluetooth client name must be 1–29 bytes')
    const timeout = options.timeoutMilliseconds ?? 12_000
    const status = await channel.read(fujifilmBluetooth.secureStatus)
    if (status.length < 4) throw new Error('Fujifilm camera sent no pairing status; pair this controller with it first')
    // What the body sent, acknowledged in its last byte; never a value kept from an earlier connection.
    await channel.write(fujifilmBluetooth.secureStatus, Uint8Array.from([status[0], status[1], status[2], 0x20]))
    await channel.write(fujifilmBluetooth.clientName, Uint8Array.from([...name, 0]))
    // Before the launch, as FUJIFILM's app orders it: a body that did not ask is left alone, which is not a failure of the wake.
    // The clock is a courtesy of the wake: a body that asks and then refuses the time still gets its Wi-Fi started.
    if (options.setClock && (await fujifilmClockRequested(channel, Math.min(CLOCK_REQUEST_MS, timeout))))
        await channel
            .write(fujifilmBluetooth.utcAndTimeZone, fujifilmClockBytes(new Date(), options.setClock === true ? undefined : options.setClock))
            .catch(() => undefined)
    const ssid = text(await channel.read(fujifilmBluetooth.networkName))
    const password = text(await channel.read(fujifilmBluetooth.networkPassword))
    if (!ssid || new TextEncoder().encode(ssid).length > 32 || password.length < 8 || password.length > 63)
        throw new Error('Fujifilm Wi-Fi credentials did not validate')
    // A read can deliver the subscription's cached state: drop it so it is not taken for this launch's answer.
    while (await channel.nextIndication(fujifilmBluetooth.accessPointState, 0));
    const launch = Uint8Array.from([options.purpose === 'viewing' ? IMAGE_VIEWING : REMOTE_SHOOTING, 0])
    await channel.write(fujifilmBluetooth.functionLaunch, launch)
    // "Starting" can repeat without end; the launch as a whole gets three waits' worth of time.
    const deadline = Date.now() + 3 * timeout
    for (let busy = 0; ; ) {
        if (Date.now() >= deadline) throw new Error('Fujifilm camera did not start its Wi-Fi in time')
        const state = await channel.nextIndication(fujifilmBluetooth.accessPointState, timeout)
        // No answer in time is not a refusal: the X100VI has started its network without one.
        if (!state) break
        const up = fujifilmAccessPointUp(state)
        if (up) break
        if (up === undefined) continue
        busy += 1
        if (busy >= BUSY_RETRIES)
            throw new Error(`Fujifilm camera is busy${await busyReason(channel)}: unplug its USB cable, leave its menus and playback, then try again`)
        await new Promise(resolve => setTimeout(resolve, 200))
        await channel.write(fujifilmBluetooth.functionLaunch, launch)
    }
    return { ssid, password }
}

/** The zone a clock is set for: minutes east of UTC in standard time, and whether summer time is on. */
export interface FujifilmClockZone {
    standardOffsetMinutes: number
    daylightSaving: boolean
}

/** The host's zone at `moment`: standard time is the smaller of the year's two offsets. */
function hostZone(moment: Date): FujifilmClockZone {
    const year = moment.getFullYear()
    const standard = -Math.max(new Date(year, 0, 1).getTimezoneOffset(), new Date(year, 6, 1).getTimezoneOffset())
    return { standardOffsetMinutes: standard, daylightSaving: -moment.getTimezoneOffset() !== standard }
}

/**
 * What FUJIFILM XApp 2.7.6 writes to set a body's clock (BTCamera setChUTCAndTimeZone): UTC as year
 * (u16), month, day, hour, minute and second, the standard-time offset in hundredths of an hour
 * (UTC+5:30 is 550), then 1 while summer time is on.
 */
export function fujifilmClockBytes(moment: Date, zone: FujifilmClockZone = hostZone(moment)): Uint8Array {
    const { standardOffsetMinutes: minutes } = zone
    if (!Number.isInteger(minutes) || minutes % 15 !== 0 || Math.abs(minutes) > 14 * 60)
        throw new Error('Fujifilm clock zone must be a whole number of quarter hours within 14 hours of UTC')
    const bytes = new Uint8Array(12)
    const view = new DataView(bytes.buffer)
    view.setUint16(0, moment.getUTCFullYear(), true)
    bytes.set([moment.getUTCMonth() + 1, moment.getUTCDate(), moment.getUTCHours(), moment.getUTCMinutes(), moment.getUTCSeconds()], 2)
    view.setInt32(7, Math.trunc(minutes / 60) * 100 + ((minutes % 60) / 15) * 25, true)
    bytes[11] = zone.daylightSaving ? 1 : 0
    return bytes
}

/** How long a body is given to ask for the time after the caller subscribed to its date-sync state. */
const CLOCK_REQUEST_MS = 2_000

/** Thrown by `setFujifilmClock` when the body did not ask for the time, so a write would be dropped. */
export class FujifilmClockNotRequestedError extends Error {
    constructor() {
        super(
            'The Fujifilm camera did not ask for the time. It asks once, on the first Bluetooth connection after it is switched on or wakes: ' +
                'subscribe to its date-sync state as soon as the link is up and set the clock before anything else'
        )
        this.name = 'FujifilmClockNotRequestedError'
    }
}

/**
 * Set the clock of a body this controller is paired with, over the Bluetooth link the caller holds;
 * no Fujifilm PTP operation sets it. Bodies without the UTC characteristic refuse this write: they
 * take local time, which Slate does not send.
 *
 * A body uses a time only when it has just asked for one: it notifies 01 00 on `dateSyncState`
 * right after the caller subscribes, on the first connection after it is switched on or wakes, and
 * drops every other write while still answering it (GeoShutter docs/fujifilm-protocol.md 8.6 and
 * 8.7, measured on an X100VI at firmware 1.32). Slate measured the dropping on the same model and
 * firmware (2026-12-10: both clock characteristics, two minutes and an hour ahead, on a link held
 * while the body stayed on, never moved a photo's timestamp); it has not yet seen an applied write
 * itself. So this waits for the request and writes only then. `moment` defaults to the time of the
 * write. Throws `FujifilmClockNotRequestedError` when no request comes.
 */
export async function setFujifilmClock(
    channel: FujifilmBluetoothChannel,
    moment?: Date,
    zone?: FujifilmClockZone,
    options: { requestTimeoutMilliseconds?: number } = {}
): Promise<void> {
    if (moment !== undefined && (!(moment instanceof Date) || Number.isNaN(moment.getTime()))) throw new Error('setFujifilmClock needs a valid Date')
    if (!(await fujifilmClockRequested(channel, options.requestTimeoutMilliseconds ?? CLOCK_REQUEST_MS))) throw new FujifilmClockNotRequestedError()
    await channel.write(fujifilmBluetooth.utcAndTimeZone, fujifilmClockBytes(moment ?? new Date(), zone))
}

/** True once the body's request for the time (01 00) is among its date-sync notifications; other values are passed over. */
async function fujifilmClockRequested(channel: FujifilmBluetoothChannel, timeoutMilliseconds: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMilliseconds
    for (;;) {
        const state = await channel.nextIndication(fujifilmBluetooth.dateSyncState, Math.max(0, deadline - Date.now()))
        if (!state) return false
        if (state.length >= 2 && state[0] === 1 && state[1] === 0) return true
        if (Date.now() >= deadline) return false
    }
}
