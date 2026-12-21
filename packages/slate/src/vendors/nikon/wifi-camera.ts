import { connectDirectWifiCamera, type DirectWifiConnectionOptions } from '@camera/direct-wifi'
import { VendorIDs } from '@ptp/definitions/vendor-ids'

export type NikonWifiConnectionOptions = DirectWifiConnectionOptions

/** Connect to a paired, active Nikon. The driver verifies the body and built-in Wi-Fi on every session. */
export function connectNikonWifiCamera(options: NikonWifiConnectionOptions) {
    return connectDirectWifiCamera(VendorIDs.NIKON, options)
}
