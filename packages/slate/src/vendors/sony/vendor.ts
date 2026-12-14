import { VendorIDs } from '@ptp/definitions/vendor-ids'
import type { VendorEntry } from '@vendors/vendor-entry'
import { createSonyRegistry } from '@vendors/registry'

export const sonyVendor: VendorEntry = {
    vendorId: VendorIDs.SONY,
    chargingProductId: 0x0d68,
    make: 'Sony',
    usbSetup:
        'Set USB Connection Mode to PC Remote (Remote Shooting on newer models), not Mass Storage. On older bodies, set Ctrl w/ Smartphone to Off first.',
    utility: 'Imaging Edge Desktop',
    registry: createSonyRegistry,
    driver: 'dedicated',
    manufacturer: /^\s*sony\b/i,
    lensMount: model => (/^IL(CE|ME)-/i.test(model) ? 'E' : /^ILCA-/i.test(model) ? 'A' : undefined),
}
