import type { CameraInfo, DiscoveredCamera } from '@camera/driver'
import { identifyCamera } from '@camera/identification/camera-identification'
import { cameraMakes } from '@vendors/vendors'
import { VendorIDs } from '@ptp/definitions/vendor-ids'

const MAKES: Readonly<Record<number, string>> = Object.fromEntries(cameraMakes.map(({ vendorId, make }) => [vendorId, make]))
// Only these makes give each model its own USB id: others reuse one id across models (a Fujifilm X-T5 reports the
// X-T30's), so the table would name the wrong one.
const COMMON_NAME_VENDOR_IDS = new Set<number>([VendorIDs.SONY, VendorIDs.CANON, VendorIDs.NIKON])

/** The name the USB identity table gives a body, when it gives exactly one: "Sony Alpha-A7 IV". */
function commonCameraName(vendorId: number, productId: number, reportedModel: string | undefined): string | null {
    if (!COMMON_NAME_VENDOR_IDS.has(vendorId)) return null
    let identification = identifyCamera({ vendorId, productId })
    // A USB id several models share is settled only by the model the camera reports, never guessed.
    if (identification.status === 'ambiguous' && reportedModel)
        identification = identifyCamera({ vendorId, productId, ptpModel: reportedModel })
    if (identification.status !== 'matched') return null
    return identification.candidates[0]?.models[0]?.replace(/\s*\([^)]*\)\s*$/, '') || null
}

const comparable = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]/g, '')

/** A Nikon's own spelling of its generation ("Z6_3" for the Z6 III, "Z5_2"): the common name with digits for numerals. */
const NUMERALS: Record<string, string> = { II: '2', III: '3', IV: '4', V: '5' }
const numbered = (text: string): string =>
    comparable(text.replace(/\b(?:Mark\s+)?(II|III|IV|V)\b/g, (_whole, numeral: string) => NUMERALS[numeral] ?? numeral))

/**
 * A model string with the USB descriptor's filler taken out: "NIKON DSC Z6_3" → "NIKON Z6_3"; undefined when nothing
 * specific is left, as with a Canon's "Canon Digital Camera" before it is opened.
 */
function specificModel(model: string | undefined): string | undefined {
    const specific = model?.replace(/\bDSC\s+/i, '').trim()
    if (!specific || /^(?:\S+\s+)?(?:digital\s+)?camera$/i.test(specific)) return undefined
    return specific
}

/** Sony sells its cinema bodies by the name after the code: an ILME-FX2 is the FX2, reported or from the table. */
const SONY_CINEMA = /^Sony\s+ILME-(FX\w+)$/i

/**
 * A body's name for people, from its reported make and model (USB strings until connected), led by
 * its common name where known: "Sony Alpha-A7 IV (ILCE-7M4)", "Nikon Z6 III" for "NIKON DSC Z6_3".
 */
export function cameraDisplayName(
    camera: Pick<DiscoveredCamera, 'vendorId' | 'productId' | 'manufacturer' | 'model'>,
    info?: Pick<CameraInfo, 'manufacturer' | 'model'> | null
): string {
    const name = fullDisplayName(camera, info)
    const cinema = camera.vendorId === VendorIDs.SONY ? SONY_CINEMA.exec(name) : null
    return cinema ? `Sony ${cinema[1]!.toUpperCase()}` : name
}

/** The name before the Sony cinema rule. */
function fullDisplayName(
    camera: Pick<DiscoveredCamera, 'vendorId' | 'productId' | 'manufacturer' | 'model'>,
    info?: Pick<CameraInfo, 'manufacturer' | 'model'> | null
): string {
    const make = MAKES[camera.vendorId] ?? info?.manufacturer.trim() ?? camera.manufacturer?.trim() ?? ''
    const reported = specificModel((info?.model ?? camera.model)?.trim())
    const common = commonCameraName(camera.vendorId, camera.productId, reported)
    if (!reported) return common ?? (make ? `${make} camera` : 'Camera')
    const reportedWithMake = comparable(reported).startsWith(comparable(make)) ? reported : `${make} ${reported}`.trim()
    if (!common || comparable(reportedWithMake).includes(comparable(common))) return reportedWithMake
    if (comparable(common).includes(comparable(reported)) || numbered(common).endsWith(numbered(reported))) return common
    return `${common} (${reported})`
}
