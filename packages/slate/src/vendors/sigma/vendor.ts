import { VendorIDs } from '@ptp/definitions/vendor-ids'
import type { VendorEntry } from '@vendors/vendor-entry'
import { createSigmaRegistry } from '@vendors/registry'

export const sigmaVendor: VendorEntry = {
    vendorId: VendorIDs.SIGMA,
    make: 'Sigma',
    usbSetup: 'Set USB Mode to Camera Control.',
    registry: createSigmaRegistry,
    driver: 'extension',
}
