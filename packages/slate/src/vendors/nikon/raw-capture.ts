import { CameraRefusedError, CameraUnsupportedError } from '@camera/errors'
import type { RawCompression } from '@camera/settings/values'
import { holdModes } from '@vendors/generic/body-mode'
import type { NikonCamera } from '@vendors/nikon/nikon-camera'

const operation = 'takePhoto'
/** Nikon's own RAW compressions; another maker's (Sony's `Compressed`) is refused before anything is sent. */
type NikonCompression = 'Lossless' | 'High efficiency★' | 'High efficiency'
const NAMED_COMPRESSIONS: readonly string[] = ['Lossless', 'High efficiency★', 'High efficiency'] satisfies NikonCompression[]
const isNamedCompression = (value: unknown): value is NikonCompression => typeof value === 'string' && NAMED_COMPRESSIONS.includes(value)

/**
 * What the driver's captureImage takes: a RAW compression's name, or `'lossless'`, the word the
 * driver took before takePhoto had the option, which the bench's fixed Matrix suite and older
 * profiles still send to `protocolSession(camera).driver.captureImage`.
 */
export type NikonCaptureCompression = RawCompression | 'lossless'

/**
 * A RAW compression for one capture (takePhoto's `rawCompression`, the profile's lossless NEF), set
 * and read back before the release and put back after it; the caller holds Photo mode until
 * restoration finishes. Nothing is sent when the body does not offer that compression now.
 */
export async function withNikonRawCompression<T>(
    camera: NikonCamera, requestedCompression: NikonCaptureCompression | undefined, capture: () => Promise<T>
): Promise<T> {
    if (requestedCompression === undefined) return capture()
    const compression = requestedCompression === 'lossless' ? 'Lossless' : requestedCompression
    if (!isNamedCompression(compression))
        throw new CameraRefusedError(operation, `Nikon has no ${String(compression)} RAW compression; no shutter command sent`)
    const property = camera.registry.properties.NikonRawCompression
    if (!(await camera.getVendorPropertyCodes()).includes(property.code))
        throw new CameraUnsupportedError(operation, 'Nikon does not advertise RAW compression selection; no shutter command sent')
    const response = await camera.send(camera.registry.operations.GetDevicePropDescEx, { DevicePropCode: property.code })
    const descriptor = response.data
    if (response.code !== 0x2001 || !descriptor || descriptor.formFlag !== 2 || !descriptor.supportedValuesRaw)
        throw new CameraUnsupportedError(operation, 'Nikon does not list its RAW compressions; no shutter command sent')
    const raws = descriptor.supportedValuesRaw.map(Number)
    const name = (raw: number) => {
        const decoded = descriptor.supportedValuesDecoded?.[raws.indexOf(raw)]
        return isNamedCompression(decoded) ? decoded : undefined
    }
    const requested = raws.find(raw => name(raw) === compression)
    if (requested === undefined)
        throw new CameraRefusedError(operation, `Nikon does not offer ${compression} RAW now; no shutter command sent`)
    const original = Number(descriptor.currentValueRaw)
    const originalName = Number.isInteger(original) && raws.includes(original) ? name(original) : undefined
    if (originalName === undefined)
        throw new CameraRefusedError(operation, 'Nikon RAW compression cannot be restored safely; no shutter command sent')
    if (original === requested) return capture()
    if (descriptor.getSet !== 'GET_SET')
        throw new CameraUnsupportedError(operation, 'Nikon RAW compression is currently read-only; no shutter command sent')
    const setAndVerify = async (value: NikonCompression) => {
        await camera.set(property, value)
        if ((await camera.get(property)) !== value) throw new Error('Nikon RAW compression readback mismatch')
    }
    // Restored even after a lost write acknowledgement or a rejected shutter.
    return holdModes(
        [{ apply: () => setAndVerify(compression), restore: () => setAndVerify(originalName) }],
        capture,
        'Nikon RAW compression'
    )
}
