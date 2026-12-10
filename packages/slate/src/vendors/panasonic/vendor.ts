import { VendorIDs } from '@ptp/definitions/vendor-ids'
import type { VendorEntry } from '@vendors/vendor-entry'
import { createPanasonicRegistry } from '@vendors/registry'

export const panasonicVendor: VendorEntry = {
    vendorId: VendorIDs.PANASONIC,
    make: 'Panasonic',
    usbSetup: 'Set USB Mode to PC(Tether), or choose PC(Tether) when the camera asks as you plug in.',
    utility: 'LUMIX Tether',
    registry: createPanasonicRegistry,
    driver: 'extension',
}
