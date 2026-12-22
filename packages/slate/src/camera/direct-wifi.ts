import { wifiStage, type WifiSetup } from '@core/wifi-setup'
import { Camera } from '@camera/index'
import { IPTransport } from '@transport/ip/ip-transport'

export interface DirectWifiConnectionOptions {
    setup?: WifiSetup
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

function directWifiTransport(
    options: DirectWifiConnectionOptions,
    clientName: string,
    initializationTimeoutMilliseconds?: number
) {
    const { address, port, localAddress, clientGuid, timeoutMilliseconds: timeout = 20_000 } = options
    const expectedSerialNumber = options.expectedSerialNumber?.trim()
    if (!(clientGuid instanceof Uint8Array) || clientGuid.length !== 16 || !clientGuid.some(byte => byte !== 0))
        throw new Error('Use a persisted, nonzero 16-byte controller GUID')
    if (!address?.trim() || !expectedSerialNumber || !/[\p{L}1-9]/u.test(expectedSerialNumber))
        throw new Error('Wi-Fi requires an address and expected camera serial number')
    if (!Number.isInteger(timeout) || timeout < 250 || timeout > 30_000) throw new Error('Wi-Fi timeout must be 250–30000 ms')
    if (port !== undefined && (!Number.isInteger(port) || port < 1 || port > 65535)) throw new Error('Invalid PTP/IP port')

    return new IPTransport({
        address,
        port,
        localAddress,
        clientGuid: new Uint8Array(clientGuid),
        clientName,
        timeout,
        telemetryEvidence: options.telemetryEvidence,
        wifi: { expectedSerialNumber, initializationTimeoutMilliseconds },
    })
}

export async function connectDirectWifiCamera(
    vendorId: number,
    options: DirectWifiConnectionOptions,
    clientName = 'Darkgrade',
    initializationTimeoutMilliseconds?: number
) {
    const transport = directWifiTransport(options, clientName, initializationTimeoutMilliseconds)
    const { address: host, port, localAddress } = options
    const camera = new Camera({ vendorId, transport, device: { ip: { host, port, localAddress } } })
    try {
        await wifiStage(options.setup, 'open', () => camera.connect())
        const { model } = await camera.getInfo()
        return { camera, model, connectionPath: 'wifi' as const, verified: true as const }
    } catch (error) {
        await camera.disconnect().catch(() => transport.disconnect())
        throw error
    }
}
