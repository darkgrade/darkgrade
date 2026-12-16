import { VendorIDs } from '@ptp/definitions/vendor-ids'
import type { VendorEntry } from '@vendors/vendor-entry'
import { createNikonRegistry } from '@vendors/registry'

export const nikonVendor: VendorEntry = {
    vendorId: VendorIDs.NIKON,
    // Early USB power can leave the Z5 II answering basic reads but unable to operate.
    externalPower: productId =>
        productId === 0x0456 ? { dischargeMs: 8000, usbDelayMs: 15000, keepHdmi: true } : undefined,
    make: 'Nikon',
    usbSetup: 'Usually nothing to set. On a body with a USB setting in the network menu, choose MTP/PTP, not iPhone.',
    utility: 'NX Tether',
    registry: createNikonRegistry,
    driver: 'dedicated',
    manufacturer: /^\s*nikon\b/i,
    lensMount: model => (/^Z\s?[0-9fc]/i.test(model) ? 'Z' : /^D\d/i.test(model) ? 'F' : undefined),
}
