import type { PropertyDefinition } from '@ptp/types/property'
import { createPTPRegistry, type Registry } from '@vendors/registry'
import { vendorEntry } from '@vendors/vendors'

/** A dedicated vendor's definitions; the standard set for any other (an extension vendor's properties are not captured). */
export const captureRegistry = (vendorId: number): Registry => {
    const vendor = vendorEntry(vendorId)
    return vendor?.driver === 'dedicated' ? vendor.registry(true) : createPTPRegistry(true)
}

const privateProperty =
    /serial|owner|artist|copyright|network|wireless|wifi|ssid|password|authentication|fingerprint|address|host|gps|location|DateTime|TimeZone|Clock|UtcTime|name/i

/**
 * Only defined numeric control properties are retained; no device-owned free text, network state or clock (Canon's
 * UtcTime, 0xD17C, was captured until 2026-12-02 and refused by Matrix's fixed snapshot list).
 */
export function capturePropertyCodes(vendorId: number): Set<number> {
    return new Set(
        Object.values(captureRegistry(vendorId).properties)
            .filter((property: PropertyDefinition) => property.datatype >= 1 && property.datatype <= 10 && !privateProperty.test(property.name))
            .map(property => property.code)
    )
}
