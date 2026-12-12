import { VendorIDs } from '@ptp/definitions/vendor-ids'
import type { VendorEntry } from '@vendors/vendor-entry'
import { createFujifilmRegistry } from '@vendors/registry'

export const fujifilmVendor: VendorEntry = {
    vendorId: VendorIDs.FUJIFILM,
    make: 'Fujifilm',
    usbSetup: 'Set the connection setting to USB Tether Shooting Auto (PC Shoot on older models), not Card Reader.',
    utility: 'FUJIFILM X Acquire',
    registry: createFujifilmRegistry,
    driver: 'dedicated',
}
