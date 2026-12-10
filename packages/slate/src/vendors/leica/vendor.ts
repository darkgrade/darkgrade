import { VendorIDs } from '@ptp/definitions/vendor-ids'
import type { VendorEntry } from '@vendors/vendor-entry'
import { createLeicaRegistry } from '@vendors/registry'

export const leicaVendor: VendorEntry = {
    vendorId: VendorIDs.LEICA,
    make: 'Leica',
    usbSetup: 'Set USB Mode to PTP.',
    registry: createLeicaRegistry,
    driver: 'extension',
}
