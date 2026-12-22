import { wifiStage, type WifiSetup } from '@core/wifi-setup'
import { Camera } from '@camera/index'
import { VendorIDs } from '@ptp/definitions/vendor-ids'
import { IPTransport } from '@transport/ip/ip-transport'
import { sshTunnel, type AccessAuthentication } from '@transport/sony-wifi/access-authentication'

export type SonyWifiConnectionOptions = {
    setup?: WifiSetup
    address: string
    /** Bind both channels to this interface address on hosts with multiple routes. */
    localAddress?: string
    /** Skip the normal remote-session preference writes on connect. */
    observeOnly?: boolean
    /** Persist a random 16-byte identifier per controller across reconnects. */
    clientGuid: Uint8Array
    timeoutMilliseconds?: number
    /** Camera PTP/IP port, normally 15740. */
    port?: number
} & (
    | { authentication: AccessAuthentication; expectedSerialNumber?: string }
    | { authentication: 'direct'; expectedSerialNumber: string }
)

function sonyWifiTransport(options: SonyWifiConnectionOptions) {
    const { address, localAddress, clientGuid, port, authentication, timeoutMilliseconds: timeout = 15_000 } = options
    const expectedSerialNumber = options.expectedSerialNumber?.trim()
    if (!address?.trim() || !authentication) throw new Error('Sony Wi-Fi requires an address and explicit authentication')
    if (!(clientGuid instanceof Uint8Array) || clientGuid.length !== 16 || !clientGuid.some(byte => byte !== 0))
        throw new Error('Use a persisted, nonzero 16-byte Sony controller GUID')
    if ((authentication === 'direct' || options.expectedSerialNumber !== undefined) && !expectedSerialNumber)
        throw new Error('Provide a non-empty expected Sony camera serial number')
    if (!Number.isInteger(timeout) || timeout < 250 || timeout > 60_000) throw new Error('Sony Wi-Fi timeout must be 250–60000 ms')
    if (port !== undefined && (!Number.isInteger(port) || port < 1 || port > 65535)) throw new Error('Invalid Sony PTP/IP port')

    return new IPTransport({
        address,
        localAddress,
        port,
        timeout,
        clientGuid: new Uint8Array(clientGuid),
        wifi: {
            expectedSerialNumber,
            tunnel: authentication === 'direct' ? undefined : sshTunnel(address, localAddress, authentication, timeout, options.setup),
        },
    })
}

/**
 * Connect to a Sony already reachable in PC Remote mode. Access Authentication uses
 * one pinned SSH connection for both PTP/IP channels. Only select direct on a trusted
 * network where the camera already offers plain PTP/IP. Never downgrade on failure.
 */
export async function connectSonyWifiCamera(options: SonyWifiConnectionOptions) {
    const transport = sonyWifiTransport(options)
    const camera = new Camera({ vendorId: VendorIDs.SONY, transport })
    try {
        await wifiStage(options.setup, 'open', () => camera.connect({ observeOnly: options.observeOnly }),
            undefined, options.expectedSerialNumber ? 'ok' : 'unobserved')
        const { model } = await camera.getInfo()
        return { camera, model, connectionPath: 'wifi' as const }
    } catch (error) {
        await camera.disconnect().catch(() => transport.disconnect())
        throw error
    }
}
