import type { Registry, VendorOperationRegistry } from '@vendors/registry'

interface VendorFacts {
    vendorId: number
    /** USB identity presented by a powered-down body drawing charge, without a camera session. */
    chargingProductId?: number
    /** Constraints on reconnecting USB after starting on external power. */
    externalPower?(productId: number): { dischargeMs: number; usbDelayMs: number; keepHdmi: boolean } | undefined
    /** The make people use ("Sony", "OM System"), reported in place of DeviceInfo's manufacturer. */
    make: string
    /** DeviceInfo's Manufacturer for this vendor's bodies, where a vendor-less driver judges an inventory by it. */
    manufacturer?: RegExp
    /** What to set on the camera so a computer can control it over USB, in the camera's own menu words: one or two sentences. */
    usbSetup: string
    /** The maker's own tethering app, which holds the camera while it is open. */
    utility?: string
    /** The lens mount a model name implies; undefined when it implies none (never a guess). */
    lensMount?(model: string): string | undefined
}

/**
 * What Slate knows about one USB camera vendor. Each brand folder supplies its own (`<brand>/vendor.ts`);
 * `vendors.ts` lists them. A `dedicated` vendor has a driver of its own; an `extension` vendor is served by
 * the generic driver with its registry's cited operations.
 */
export type VendorEntry = VendorFacts &
    (
        | { driver: 'dedicated'; registry(littleEndian: boolean): Registry }
        | { driver: 'extension'; registry(littleEndian: boolean): VendorOperationRegistry }
    )
