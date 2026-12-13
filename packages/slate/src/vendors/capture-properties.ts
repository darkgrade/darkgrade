import { isSafeProtocolProperty } from '@contribute/protocol'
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

// Older local Sony profiles include these numeric controls even though diagnostics never disclose them.
// Keep those profiles readable; adding a driver property must not silently expand stored data.
const sonyProfileOnly = new Set([0xd1af, 0xd0d2, 0xd288, 0xe043, 0xd0db])

/**
 * Only defined numeric control properties are retained; no device-owned free text, network state or clock (Canon's
 * UtcTime, 0xD17C, was captured until 2026-12-02 and refused by Matrix's fixed snapshot list).
 */
export function capturePropertyCodes(vendorId: number): Set<number> {
    return new Set(
        Object.values(captureRegistry(vendorId).properties)
            .filter((property: PropertyDefinition) => property.datatype >= 1 && property.datatype <= 10 && !privateProperty.test(property.name))
            .map(property => property.code)
            .filter(code => isSafeProtocolProperty(vendorId, code) || (vendorId === 0x054c && sonyProfileOnly.has(code)))
    )
}

/**
 * The text controls a profile capture keeps, with the only values it accepts: a Nikon's standard
 * ImageSize (0x5003) is pixel sizes (`6048x4032`). Without it, Matrix could not read a Nikon's photo
 * size, so getCapabilities could not run on a captured Nikon profile (2026-12-02). Never telemetry.
 */
export const captureTextProperties: Readonly<Record<number, Readonly<Record<number, RegExp>>>> = {
    0x04b0: { 0x5003: /^\d{2,5}x\d{2,5}$/ },
}
