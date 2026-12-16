import { parseUsbDevices } from './parsing.ts'
import { uiFilter } from './replug-guards.ts'

// A missing/truncated tree must never count as absence. Only ignore the registry root and host controllers.
export function walkInventory(text: string) {
    const devices = parseUsbDevices(text)
    const blocks = text.split('+-o ').slice(1)
    let count = 0
    for (const block of blocks) {
        if (/^.*<class (IORegistryEntry|\w*(?:XHCI|EHCI)\w*),/.test(block) && !block.includes('"idVendor"')) continue
        if (
            !['locationID', 'idVendor', 'idProduct', 'bDeviceClass', 'USB Address'].every(key =>
                new RegExp(`"${key}" = \\d+(?:\\s|$)`).test(block)
            )
        )
            throw Error('Incomplete USB tree')
        if (block.includes('"USB Serial Number"') && !/"USB Serial Number" = "[^"\n]*"\s/.test(block))
            throw Error('Unreadable USB serial field')
        if (block.includes('"UsbExclusiveOwner"') && !/"UsbExclusiveOwner" = "[^"\n]+"(?:\s|$)/.test(block))
            throw Error('Unreadable USB owner field')
        count++
    }
    if (
        !count ||
        count !== devices.length ||
        devices.some(d => !d.entry || !d.address || !d.path.length || d.path.includes(0)) ||
        new Set(devices.map(d => d.entry)).size !== count ||
        new Set(devices.map(d => `${d.bus}:${d.path.join('.')}`)).size !== count
    )
        throw Error('Ambiguous USB tree')
    return devices
}

export function checkListener(list: string, pid: number, port: number) {
    const fields = list.trimEnd().split('\n')
    if (
        fields.length !== 3 ||
        fields[0] !== `p${pid}` ||
        !/^f\d+$/.test(fields[1]) ||
        fields[2] !== `n127.0.0.1:${port}`
    )
        throw Error('Public listener is not exclusively the native GUI PID on loopback')
}

export function disconnected(text: string, selector: string, pin?: string) {
    const f = uiFilter(selector, pin),
        rows = JSON.parse(text)
    if (!Array.isArray(rows)) throw Error('Expected camera_list array')
    let count = 0
    for (const row of rows) {
        if (row?.connected !== false || typeof row.id !== 'string') throw Error('Camera not explicitly disconnected')
        const id = /^([0-9a-f]{4}):([0-9a-f]{4})(?::([A-Za-z0-9_-]+))?(?:@[A-Za-z0-9.:-]+)?$/i.exec(row.id)
        if (
            !id ||
            (row.vendorId !== undefined && row.vendorId !== parseInt(id[1], 16)) ||
            (row.productId !== undefined && row.productId !== parseInt(id[2], 16))
        )
            throw Error('Inconsistent public USB id')
        if (f.vendorId !== parseInt(id[1], 16) || f.productId !== parseInt(id[2], 16)) continue
        const serials = [row.serialNumber, id[3]].filter(s => s != null && s !== '')
        if ((f.serialNumber && !serials.length) || serials.some(s => s !== (pin ?? f.serialNumber)))
            throw Error('Public serial differs from selected camera')
        count++
    }
    if (count !== 1) throw Error('No unique public selector')
}

export function idleIdentity(info: { manufacturer: string; model: string; serialNumber?: string }, pin?: string) {
    if (
        pin &&
        (info.manufacturer !== 'Canon' || !info.model || info.serialNumber?.replace(/\0+$/, '').toLowerCase() !== pin)
    )
        throw Error('PTP identity differs from explicit Canon pin')
}

export function publicList(body: string) {
    const frames = body
        .split(/\r?\n/)
        .filter(s => s.startsWith('data:'))
        .map(s => s.slice(5))
    const replies = (frames.length ? frames : [body]).map(s => JSON.parse(s)).filter(r => r.id === 1)
    const r = replies[0],
        parts = r?.result?.content
    if (
        replies.length !== 1 ||
        r.jsonrpc !== '2.0' ||
        r.error ||
        r.result?.isError ||
        !Array.isArray(parts) ||
        parts.length !== 1 ||
        parts[0]?.type !== 'text' ||
        typeof parts[0].text !== 'string'
    )
        throw Error('No unambiguous public camera_list result')
    return parts[0].text as string
}
