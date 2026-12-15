import { Camera } from '@camera/index'
import { VendorIDs } from '@ptp/definitions/vendor-ids'
import { IPTransport } from '@transport/ip/ip-transport'
import { sshTunnel, type AccessAuthentication } from '@transport/ip/ssh-tunnel'

export type SonyWifiConnectionOptions = {
    address: string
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

/**
 * Connect to a Sony already reachable in PC Remote mode. Access Authentication uses
 * one pinned SSH connection for both PTP/IP channels. Only select direct on a trusted
 * network where the camera already offers plain PTP/IP. Never downgrade on failure.
 */
export async function connectSonyWifiCamera(options: SonyWifiConnectionOptions) {
    const { address, localAddress, clientGuid, port, authentication, timeoutMilliseconds: timeout = 15000 } = options
    const expectedSerialNumber = options.expectedSerialNumber?.trim()
    if (!address?.trim() || !authentication) throw new Error('Sony Wi-Fi requires an address and explicit authentication')
    if (!(clientGuid instanceof Uint8Array) || clientGuid.length !== 16 || !clientGuid.some(byte => byte !== 0))
        throw new Error('Use a persisted, nonzero 16-byte Sony controller GUID')
    if (authentication === 'direct' && !expectedSerialNumber)
        throw new Error('Direct Sony Wi-Fi requires the expected camera serial number')
    if (!Number.isInteger(timeout) || timeout < 250 || timeout > 60000) throw new Error('Sony Wi-Fi timeout must be 250–60000 ms')
    if (port !== undefined && (!Number.isInteger(port) || port < 1 || port > 65535)) throw new Error('Invalid Sony PTP/IP port')

    const transport = new IPTransport({
        address, localAddress, port, timeout, clientGuid: new Uint8Array(clientGuid),
        wifi: {
            expectedSerialNumber,
            tunnel: authentication === 'direct' ? undefined : sshTunnel(address, localAddress, authentication, timeout),
        },
    })
    const camera = new Camera({ vendorId: VendorIDs.SONY, transport })
    try {
        await camera.connect({ observeOnly: options.observeOnly })
        const { model } = await camera.getInfo()
        return { camera, model, connectionPath: 'wifi' as const }
    } catch (error) {
        await camera.disconnect().catch(() => transport.disconnect())
        throw error
    }
}
