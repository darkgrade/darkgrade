import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

/** The process macOS says holds a USB device exclusively, by its app name when it has one. */
export interface UsbOwner {
    pid: number
    name: string
}

interface Wanted {
    vendorId: number
    productId: number
    serialNumber?: string
}

/**
 * Reads the device's `UsbExclusiveOwner` ("pid 15988, Electron") from `ioreg -r -c IOUSBHostDevice -l`
 * output. Only the device's own properties count, not its interfaces'.
 */
export function parseUsbOwner(ioreg: string, wanted: Wanted): { pid: number; process: string } | undefined {
    for (const block of ioreg.split(/^\+-o /m).slice(1)) {
        const own = block.split(/^\s+\+-o /m)[0] ?? ''
        const number = (key: string) => Number(own.match(new RegExp(`"${key}" = (\\d+)`))?.[1])
        if (number('idVendor') !== wanted.vendorId || number('idProduct') !== wanted.productId) continue
        const serial = own.match(/"USB Serial Number" = "([^"]*)"/)?.[1]?.replace(/\0/g, '').trim()
        if (wanted.serialNumber && serial && serial !== wanted.serialNumber) continue
        const owner = own.match(/"UsbExclusiveOwner" = "pid (\d+), ([^"]*)"/)
        if (owner) return { pid: Number(owner[1]), process: owner[2]! }
    }
    return undefined
}

/** 'Darkgrade Studio' for '/Applications/Darkgrade Studio.app/Contents/MacOS/Electron'; else the process name. */
export function appNameFromPath(path: string, process: string): string {
    const apps = [...path.matchAll(/([^/]+)\.app\//g)].map(match => match[1]!)
    return apps[0] ?? process
}

/** Which other process holds this camera on macOS, if any; never throws. */
export async function macUsbOwner(wanted: Wanted): Promise<UsbOwner | undefined> {
    if (process.platform !== 'darwin') return undefined
    try {
        const { stdout } = await execFileAsync('ioreg', ['-r', '-c', 'IOUSBHostDevice', '-l', '-w0'], {
            maxBuffer: 16 * 1024 * 1024,
        })
        const owner = parseUsbOwner(stdout, wanted)
        if (!owner || owner.pid === process.pid) return undefined
        const path = await execFileAsync('ps', ['-o', 'comm=', '-p', String(owner.pid)])
            .then(result => result.stdout.trim())
            .catch(() => '')
        return { pid: owner.pid, name: appNameFromPath(path, owner.process) }
    } catch {
        return undefined
    }
}
