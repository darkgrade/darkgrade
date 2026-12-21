import { connectDirectWifiCamera, type DirectWifiConnectionOptions } from '@camera/direct-wifi'
import { VendorIDs } from '@ptp/definitions/vendor-ids'

export interface CanonWifiConnectionOptions extends DirectWifiConnectionOptions {
    /** Name shown when approving this computer on the camera. */
    clientName?: string
}

/**
 * Connect to an EOS Utility profile on a trusted network. Verify the selected body before enabling controls.
 * By default the two channels share 65 seconds for setup and each command gets 20 seconds.
 * An explicit timeoutMilliseconds replaces both defaults.
 */
export function connectCanonWifiCamera(options: CanonWifiConnectionOptions) {
    return connectDirectWifiCamera(VendorIDs.CANON, options, options.clientName, options.timeoutMilliseconds ?? 65_000)
}
