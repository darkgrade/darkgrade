/** One USB device as the Mac's device registry lists it. */
export interface UsbDevice {
    /** The registry's id for this attachment: a device that enumerates again gets a new one. */
    entry: string
    address?: number
    containerId?: string
    exclusiveOwner?: string
    vendorId: number
    productId: number
    serial?: string
    name: string
    bus: number
    /** Port numbers from the Mac's port down to the device; the last one is the device's own socket. */
    path: number[]
    isHub: boolean
    linkSpeedBitsPerSecond?: number
}

/** A capture adapter as ffmpeg lists it; `selector` is how ffmpeg is told to open it. */
export interface CaptureAdapter {
    serial: string
    name: string
    selector: string
}

export const hex = (value: number, width = 4) => value.toString(16).padStart(width, '0')

/** A MAC address in one form, whatever separators or case it was written with. */
export const normalizeMac = (text: string) => text.replace(/[^0-9a-f]/gi, '').toUpperCase()

/** The port path inside a location id: 0x00243400 is ports 2, 4, 3, 4 on bus 0. */
export const portPath = (locationId: number) =>
    hex(locationId & 0xffffff, 6)
        .replace(/0+$/, '')
        .split('')
        .map(digit => parseInt(digit, 16))

/** Reads the output of `ioreg -p IOUSB -l -w0`. */
export function parseUsbDevices(registryText: string): UsbDevice[] {
    return registryText
        .split('+-o ')
        .slice(1)
        .flatMap(block => {
            const number = (key: string) => Number(block.match(new RegExp(`"${key}" = (\\d+)`))?.[1])
            const text = (key: string) => block.match(new RegExp(`"${key}" = "([^"]*)"`))?.[1] || undefined
            const locationId = number('locationID')
            if (!Number.isFinite(locationId) || !Number.isFinite(number('idVendor'))) return []
            return [
                {
                    entry: block.match(/id (0x[0-9a-f]+)/)?.[1] ?? '',
                    vendorId: number('idVendor'),
                    address: Number.isInteger(number('USB Address')) ? number('USB Address') : undefined,
                    containerId: text('kUSBContainerID'),
                    exclusiveOwner: text('UsbExclusiveOwner'),
                    productId: number('idProduct'),
                    serial: text('USB Serial Number'),
                    name: text('USB Product Name') ?? 'USB device',
                    bus: locationId >>> 24,
                    path: portPath(locationId),
                    isHub: number('bDeviceClass') === 9,
                    linkSpeedBitsPerSecond: number('UsbLinkSpeed') || undefined,
                },
            ]
        })
}

/**
 * Reads the video part of `ffmpeg -f avfoundation -list_devices true`. List positions change between runs, so an
 * adapter is only ever opened by its serial, or by its unique id when it reports no serial.
 */
export function parseCaptureAdapters(listingText: string): CaptureAdapter[] {
    const videoPart = listingText.split('audio devices')[0] ?? ''
    return [...videoPart.matchAll(/\[\d+\] (.+?)\s+\[uid:(\S+?)\](?: \[serial:(\S+?)\])?/g)].map(
        ([, name, uniqueId, serial]) => ({
            serial: serial ?? uniqueId,
            name: name,
            selector: serial ? `serial:${serial}` : `uid:${uniqueId}`,
        })
    )
}

/** A dark scene with camera overlays can average under 12. A black Cam Link frame is flat. */
export function hasPicture(pixels: Uint8Array) {
    if (pixels.length !== 144 || Math.max(...pixels) - Math.min(...pixels) < 6) return false
    // The Cam Link switches from black to a stationary gradient with a white mark in the middle.
    const reference = [2, 20, 8, 25, 45, 47, 54, 44]
    return [0, 15, 128, 143, 70, 71, 72, 73].some((index, i) => Math.abs(pixels[index] - reference[i]) > 4)
}

/** USB 2 and SuperSpeed hubs expose PORT_POWER in different bits of wPortStatus. */
export function portStatus(status: number, usbVersion: number) {
    const powered = !!(status & (usbVersion >= 0x300 ? 0x200 : 0x100))
    return { powered, connected: powered && !!(status & 1) }
}
