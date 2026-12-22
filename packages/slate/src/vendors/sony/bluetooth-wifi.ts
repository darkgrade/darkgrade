import { wifiStage, type WifiSetup } from '@core/wifi-setup'

/** A paired Sony link. Use uppercase short UUIDs on the CC00 and BB00 services.
 * Buffer indications from subscription until read. A zero timeout only drains queued data.
 * The host owns the exclusive link, operation deadlines and subscription cleanup. */
export interface SonyWifiChannel {
    read(characteristic: string): Promise<Uint8Array>
    write(characteristic: string, value: Uint8Array): Promise<void>
    subscribe(characteristic: string): Promise<boolean>
    nextIndication(characteristic: string, timeoutMilliseconds: number): Promise<Uint8Array | undefined>
}

const menu = 'Enable Wi-Fi Connect on the camera and check the saved access point'

// Enabling the radio can take several seconds before the camera acknowledges the write.
const timeoutMilliseconds = 30_000

async function subscribe(channel: SonyWifiChannel, characteristic: string) {
    if (!(await channel.subscribe(characteristic))) throw new Error('Sony Bluetooth notifications unavailable')
    for (let count = 0; count < 16; count++) {
        if (!(await channel.nextIndication(characteristic, 0))) return
    }
    throw new Error('Sony Bluetooth notifications did not settle')
}

// Only the single-fragment Wi-Fi setting exchange. BB21 assigns the session and BB04 selects the read characteristic.
async function enableWifi(channel: SonyWifiChannel) {
    const header = await channel.read('BB21')
    if (header.length !== 2 || header[0] !== 1 || !header[1]) throw new Error('Invalid Sony settings session')
    const session = header[1]
    for (const id of ['BB02', 'BB04', 'BB08']) await subscribe(channel, id)

    async function exchange(type: number, data: number[], readFrom?: string) {
        const operation = readFrom ? 0 : 0x40
        const code = type === 1 ? 2 : 1
        const packet = Uint8Array.of(12 + data.length, operation, code, 1, 1, 0, 0, 0, type, session, 0, 0, 0, ...data)
        await channel.write(readFrom ? 'BB01' : 'BB03', packet)
        const reply = readFrom
            ? await channel.read(readFrom)
            : await channel.nextIndication('BB04', timeoutMilliseconds)
        if (!reply) throw new Error('Sony Wi-Fi setting request timed out')
        if (
            reply.length < 14 ||
            reply[0] !== reply.length - 1 ||
            !packet.subarray(1, 13).every((byte, index) => reply[index + 1] === byte)
        )
            throw new Error('Invalid Sony Wi-Fi setting response')
        return reply.subarray(13)
    }

    const selector = await exchange(1, [0x43, 0x41, 0x41, 0x70, 0x70])
    if (selector.length !== 3 || selector[0] !== 2 || selector[1] !== 0xbb || selector[2] < 0x22 || selector[2] > 0x27)
        throw new Error('Invalid Sony settings characteristic')
    const source = 'BB' + selector[2].toString(16).toUpperCase()
    const functions = await exchange(2, [0xff, 0xff], source)
    // Only attempt the persistent setting on the capability set with function 0003.
    if (functions.length % 2 || !functions.some((byte, i) => i % 2 === 0 && byte === 0 && functions[i + 1] === 3))
        throw new Error(menu)
    const setting = async () => {
        const value = await exchange(0x13, [], source)
        if (value.length !== 1 || (value[0] !== 1 && value[0] !== 2)) throw new Error('Unknown Sony Wi-Fi setting')
        return value[0]
    }
    if ((await setting()) === 1) return
    const result = await exchange(0x15, [1])
    if (result.length !== 5 || result[0] !== 0 || (await setting()) !== 1) throw new Error(menu)
}

async function requestRemoteControl(channel: SonyWifiChannel) {
    await subscribe(channel, 'CC0E')
    await channel.write('CCA3', Uint8Array.of(3, 0, 0, 1))
    const deadline = Date.now() + timeoutMilliseconds
    for (let count = 0; count < 64 && Date.now() < deadline; count++) {
        const message = await channel.nextIndication('CC0E', Math.max(0, deadline - Date.now()))
        if (!message) break
        if (message[1] !== 0 || message[2] !== 11) continue
        if (message.length !== 8 || message[0] !== 7 || message[3] !== 1 || message.subarray(4).some(Boolean))
            throw new Error('Sony refused remote control over the access point')
        return
    }
    throw new Error('Sony remote control request timed out')
}

/** Request remote control through a saved access point. Only enableWifi may change the persistent Wi-Fi Connect setting.
 * After joining, repeat on the paired link. Acknowledgement still requires an authenticated connectSonyWifiCamera call. */
export async function requestSonyWifi(
    channel: SonyWifiChannel,
    options: { ssid: string; enableWifi?: boolean; setup?: WifiSetup }
): Promise<'joining' | 'requested'> {
    return wifiStage(options.setup, 'wake', () => request(channel, options), 'bluetooth')
}

async function request(
    channel: SonyWifiChannel,
    options: { ssid: string; enableWifi?: boolean }
): Promise<'joining' | 'requested'> {
    if (typeof options.ssid !== 'string') throw new Error('Provide the expected Sony network name')
    const network = new TextEncoder().encode(options.ssid)
    if (!network.length || network.length > 32) throw new Error('Provide the expected Sony network name')
    const capabilities = await channel.read('CC0D')
    if (
        capabilities[0] !== capabilities.length - 1 ||
        capabilities[0] % 3 ||
        !capabilities.some(
            (byte, i) => i % 3 === 1 && byte === 0 && capabilities[i + 1] === 10 && capabilities[i + 2] === 1
        )
    )
        throw new Error('Sony access point control unavailable')
    const state = await channel.read('CCA1')
    if (state.length < 5 || state[0] !== state.length - 1 || state[1] !== 0 || state[2] !== 0)
        throw new Error('Invalid Sony network state')
    if (state[4] === 1 && state.length === 5) {
        if (options.enableWifi !== true) throw new Error(menu)
        await enableWifi(channel)
        return 'joining'
    }
    if (
        state[4] !== 2 ||
        state.length !== 6 + network.length ||
        state[5] !== network.length ||
        !network.every((byte, i) => byte === state[i + 6])
    )
        throw new Error('Sony camera is not on the expected network')
    await requestRemoteControl(channel)
    return 'requested'
}
