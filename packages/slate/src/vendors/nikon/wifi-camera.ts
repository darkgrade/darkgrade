import { Camera } from '@camera/index'
import { VendorIDs } from '@ptp/definitions/vendor-ids'
import { IPTransport } from '@transport/ip/ip-transport'

export interface NikonWifiConnectionOptions {
    address: string
    port?: number
    localAddress?: string
    /** Generate once per controller and persist across reconnects. */
    clientGuid: Uint8Array
    expectedSerialNumber: string
    timeoutMilliseconds?: number
    /** Use hardware only when a known local tunnel forwards to a physical camera. Loopback defaults to synthetic. */
    telemetryEvidence?: 'hardware' | 'synthetic'
}

function nikonWifiTransport(options: NikonWifiConnectionOptions) {
    const { address, port, localAddress, clientGuid, timeoutMilliseconds: timeout = 20_000 } = options
    const expectedSerialNumber = options.expectedSerialNumber?.trim()
    if (!(clientGuid instanceof Uint8Array) || clientGuid.length !== 16 || !clientGuid.some(byte => byte !== 0))
        throw new Error('Use a persisted, nonzero 16-byte Nikon controller GUID')
    if (!address?.trim() || !expectedSerialNumber || /^0+$/.test(expectedSerialNumber))
        throw new Error('Nikon Wi-Fi requires an address and expected camera serial number')
    if (!Number.isInteger(timeout) || timeout < 250 || timeout > 30_000) throw new Error('Nikon Wi-Fi timeout must be 250–30000 ms')
    if (port !== undefined && (!Number.isInteger(port) || port < 1 || port > 65535)) throw new Error('Invalid Nikon PTP/IP port')

    return new IPTransport({
        address,
        port,
        localAddress,
        clientGuid: new Uint8Array(clientGuid),
        clientName: 'Darkgrade',
        timeout,
        telemetryEvidence: options.telemetryEvidence,
        wifi: { expectedSerialNumber },
    })
}

/** Connect to a paired, active Nikon. The driver verifies the body and built-in Wi-Fi on every session. */
export async function connectNikonWifiCamera(options: NikonWifiConnectionOptions) {
    const transport = nikonWifiTransport(options)
    const camera = new Camera({ vendorId: VendorIDs.NIKON, transport })
    try {
        await camera.connect()
        const { model } = await camera.getInfo()
        return { camera, model, connectionPath: 'wifi' as const, verified: true as const }
    } catch (error) {
        await camera.disconnect().catch(() => transport.disconnect())
        throw error
    }
}
