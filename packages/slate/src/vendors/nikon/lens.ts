import type { CameraLens } from '@camera/controls'
import { PTPResponseError } from '@core/ptp-errors'
import { standardLens } from '@vendors/lens-information'
import { scalarProperty } from '@vendors/nikon/definitions/nikon-shooting-property-definitions'
import type { NikonCamera } from '@vendors/nikon/nikon-camera'

/*
 * Nikon reports no lens name over USB, only its range (Z6 III USB/MTP reference §6.5.10): LensSort says
 * whether a CPU lens is mounted, LensFocalMin/Max give the wide and tele ends in hundredths of a millimetre
 * and LensApatureMin/Max the widest aperture at each end in hundredths. From those Slate names the lens as
 * Nikon's own lens names begin: "24-120 mm f/4", "24-70 mm f/3.5-5.6", "50 mm f/1.8".
 */
const LensSort = scalarProperty('NikonLensSort', 0xd0e1, 'uint8', 'Whether a CPU lens is mounted', 'Get')
const LensFocalMin = scalarProperty('NikonLensFocalMin', 0xd0e3, 'uint32', 'Wide-end focal length', 'Get')
const LensFocalMax = scalarProperty('NikonLensFocalMax', 0xd0e4, 'uint32', 'Tele-end focal length', 'Get')
const LensApertureMin = scalarProperty('NikonLensApatureMin', 0xd0e5, 'uint16', 'Widest aperture at the wide end', 'Get')
const LensApertureMax = scalarProperty('NikonLensApatureMax', 0xd0e6, 'uint16', 'Widest aperture at the tele end', 'Get')

/** Hundredths as Nikon writes them in a lens name: 24, 3.5, 1.8. */
function hundredths(value: number): string {
    return String(Math.round(value) / 100)
}

/** The lens's range in words, or null when the values are not a lens's (zero, missing, inverted). */
export function nikonLensName(range: { focalMin: number; focalMax: number; apertureMin: number; apertureMax: number }): string | null {
    const { focalMin, focalMax, apertureMin, apertureMax } = range
    if (!(focalMin > 0) || !(focalMax >= focalMin)) return null
    const focal = focalMax === focalMin ? `${hundredths(focalMin)} mm` : `${hundredths(focalMin)}-${hundredths(focalMax)} mm`
    if (!(apertureMin > 0)) return focal
    const aperture =
        apertureMax > apertureMin ? `f/${hundredths(apertureMin)}-${hundredths(apertureMax)}` : `f/${hundredths(apertureMin)}`
    return `${focal} ${aperture}`
}

/**
 * The standard focal length, named from Nikon's lens range when a CPU lens is on. A Z6 III answers these codes
 * though DeviceInfo does not list them (bench Z6 III with a 24-70 mm f/4, Everest, 2026-12-09), so they are read
 * regardless, and a body that refuses one keeps the unnamed lens.
 */
export async function nikonLens(camera: NikonCamera, advertisedProperties: readonly number[]): Promise<CameraLens | undefined> {
    const lens = await standardLens(camera, advertisedProperties)
    try {
        if ((await camera.get(LensSort)) !== 1) return lens
        const name = nikonLensName({
            focalMin: await camera.get(LensFocalMin),
            focalMax: await camera.get(LensFocalMax),
            apertureMin: await camera.get(LensApertureMin),
            apertureMax: await camera.get(LensApertureMax),
        })
        if (!name) return lens
        return { name, focalLengthMillimetres: lens?.focalLengthMillimetres ?? null }
    } catch (error) {
        if (error instanceof PTPResponseError) return lens
        throw error
    }
}
