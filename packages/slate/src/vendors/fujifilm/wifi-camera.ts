import { wifiStage, type WifiSetup } from '@core/wifi-setup'
import { Camera } from '@camera/index'
import { VendorIDs } from '@ptp/definitions/vendor-ids'
import { FujifilmWifiTransport } from '@transport/fujifilm-wifi/fujifilm-wifi-transport'

export interface FujifilmWifiConnectionOptions {
    setup?: WifiSetup
    /** The camera's address on its own access point; 192.168.0.1 unless the body says otherwise. */
    address?: string
    /** The camera's command port; 55740 on every body, another only for a simulated one. */
    port?: number
    /** The controller's address on the camera's network, when it also has another route. */
    localAddress?: string
    /** The name the camera shows for this controller; at most 26 characters. */
    clientName?: string
    /**
     * What the body's Wi-Fi was started for over Bluetooth: `shooting` (the default) opens remote
     * shooting with live view; `viewing` opens the card for listing, previews and downloads. A body
     * does one or the other per Wi-Fi start.
     */
    purpose?: 'shooting' | 'viewing'
    timeoutMilliseconds?: number
}

/**
 * Connect a Fujifilm body that has started its Wi-Fi for remote shooting or image viewing, from a controller that
 * has already joined that network. Does not pair, start the radio or join the network: Bluetooth
 * and the Wi-Fi join are the caller's. Returns the normal Camera API with that purpose open.
 */
export async function connectFujifilmWifiCamera(options: FujifilmWifiConnectionOptions = {}) {
    const timeout = options.timeoutMilliseconds ?? 10_000
    if (!Number.isFinite(timeout) || timeout < 250 || timeout > 60_000) throw new Error('Fujifilm Wi-Fi timeout must be 250–60000 ms')
    const transport = new FujifilmWifiTransport({
        address: options.address,
        port: options.port,
        localAddress: options.localAddress,
        clientName: options.clientName,
        purpose: options.purpose,
        timeout,
    })
    const camera = new Camera({ vendorId: VendorIDs.FUJIFILM, transport })
    try {
        // The controller cannot select a serial on this transport.
        await wifiStage(options.setup, 'open', () => camera.connect(), undefined, 'unobserved')
        return { camera, model: transport.model, connectionPath: 'wifi' as const }
    } catch (error) {
        await camera.disconnect().catch(() => transport.disconnect())
        throw error
    }
}
