import { canonVendor } from '@vendors/canon/vendor'
import { fujifilmVendor } from '@vendors/fujifilm/vendor'
import { leicaVendor } from '@vendors/leica/vendor'
import { nikonVendor } from '@vendors/nikon/vendor'
import { olympusVendor, omDigitalVendor } from '@vendors/olympus/vendor'
import { panasonicVendor } from '@vendors/panasonic/vendor'
import { sigmaVendor } from '@vendors/sigma/vendor'
import { sonyVendor } from '@vendors/sony/vendor'
import type { VendorEntry } from '@vendors/vendor-entry'

/** Every vendor Slate knows, from each brand's own entry. Shared code reads this instead of testing vendor ids. */
export const vendorTable: readonly VendorEntry[] = [
    sonyVendor,
    canonVendor,
    nikonVendor,
    fujifilmVendor,
    panasonicVendor,
    olympusVendor,
    omDigitalVendor,
    leicaVendor,
    sigmaVendor,
]

/** A camera make Slate drives over USB. */
export interface CameraMake {
    /** The USB vendor id its bodies report. */
    vendorId: number
    /** The make people use, such as `Sony` or `OM System`. */
    make: string
    /** What to set on the camera so a computer can control it over USB, in the camera's own menu words. */
    usbSetup: string
    /** The maker's own tethering app, which holds the camera while it is open. */
    utility?: string
}

/**
 * Every camera make Slate drives over USB, with its USB vendor id, in Slate's order: what a host names a body by
 * before it is opened, and the makes it can say it works with.
 */
export const cameraMakes: readonly CameraMake[] = vendorTable.map(({ vendorId, make, usbSetup, utility }) => ({
    vendorId,
    make,
    usbSetup,
    ...(utility && { utility }),
}))

const byId = new Map(vendorTable.map(entry => [entry.vendorId, entry]))

export function vendorEntry(vendorId: number | null | undefined): VendorEntry | undefined {
    return vendorId === null || vendorId === undefined ? undefined : byId.get(vendorId)
}

/** The vendor whose bodies report this DeviceInfo Manufacturer, among vendors that name one. */
export function vendorOfManufacturer(manufacturer: string): VendorEntry | undefined {
    return vendorTable.find(entry => entry.manufacturer?.test(manufacturer))
}

/** Classify a USB identity without opening a session, including a body running on cable power alone. */
export function usbCameraProfile({ vendorId, productId }: { vendorId: number; productId: number }) {
    const vendor = vendorEntry(vendorId)
    if (!vendor) return undefined
    return { charging: productId === vendor.chargingProductId, externalPower: vendor.externalPower?.(productId) }
}
