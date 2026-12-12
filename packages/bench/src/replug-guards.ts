import type { HardwareClaim } from '@darkgrade/slate/runtime/ownership'
import { hex, type UsbDevice } from './parsing.ts'

export function exactCamera(selector: string) {
    const match = /^([0-9a-f]{4}):([0-9a-f]{4}):([A-Za-z0-9_-]+)$/.exec(selector)
    if (!match) throw new Error('Specify exactly one vvvv:pppp:SERIAL')
    return { vendorId: parseInt(match[1], 16), productId: parseInt(match[2], 16), serialNumber: match[3] }
}

// A pair-only selector is never accepted by the original headless command.
export function uiFilter(
    selector: string,
    pin?: string
): { vendorId: number; productId: number; serialNumber?: string } {
    if (!pin) return exactCamera(selector)
    if (
        !/^04a9:[0-9a-f]{4}(?::[a-f0-9]{32})?$/.test(selector) ||
        (selector.length !== 9 && selector.slice(10) !== pin) ||
        !/^(?!0{32}$)[a-f0-9]{32}$/.test(pin)
    )
        throw new Error('Serialless Canon needs an explicitly pinned canonical PTP serial')
    return selector.length === 9
        ? { vendorId: 0x04a9, productId: parseInt(selector.slice(5), 16) }
        : exactCamera(selector)
}

export interface ProcessRow {
    pid: number
    parent: number
    program: string
}

export function ownedClaim(
    claims: HardwareClaim[],
    selector: string,
    owner: string | undefined,
    host: string,
    rows: ProcessRow[],
    currentPid: number,
    canonPin?: string
) {
    uiFilter(selector, canonPin)
    const key = `usb-camera:${selector}`
    const overlapping = claims.filter(
        c =>
            c.resource === key ||
            c.resource === key.split(':').slice(0, 3).join(':') ||
            ((selector.length === 9 || canonPin) && c.resource.startsWith(`usb-camera:${selector.slice(0, 9)}:`)) ||
            c.resource === 'camera-lease:inventory' ||
            c.owner === owner
    )
    const [claim] = overlapping
    if (
        !owner ||
        overlapping.length !== 1 ||
        claim?.owner !== owner ||
        claim.resource !== key ||
        claim.host !== host ||
        !(claim.expiresAt > Date.now())
    )
        throw new Error('Not the current, local, single-camera lease owner')
    const byPid = new Map(rows.map(row => [row.pid, row]))
    const seen = new Set<number>()
    let row = byPid.get(currentPid)
    while (row && row.pid > 1 && !seen.has(row.pid)) {
        if (
            row.parent === claim.processId &&
            claim.childProcessIds.includes(row.pid) &&
            /(?:^|\/)bun$/.test(byPid.get(row.parent)?.program ?? '')
        )
            return claim
        seen.add(row.pid)
        row = byPid.get(row.parent)
    }
    throw new Error('Not descended from the registered child of the live lease holder')
}

const pathIs = (a: number[], b: number[]) => a.join('.') === b.join('.')
export function singleSocket(devices: UsbDevice[], selector: string) {
    const matches = devices.filter(d => `${hex(d.vendorId)}:${hex(d.productId)}:${d.serial}` === selector && !!d.serial)
    return verifiedSocket(devices, matches)
}

function verifiedSocket(devices: UsbDevice[], matches: UsbDevice[], returned = false) {
    const [camera] = matches
    if (
        matches.length !== 1 ||
        camera.isHub ||
        (!returned && camera.exclusiveOwner) ||
        camera.path.length < 2 ||
        !camera.entry ||
        !camera.address ||
        !camera.path.every(n => Number.isInteger(n) && n > 0 && n <= 15)
    )
        throw new Error('No unique, unowned, live camera on a hub socket')
    const port = camera.path[camera.path.length - 1]
    const parent = camera.path.slice(0, -1)
    const hubs = devices
        .filter(
            d =>
                d.bus === camera.bus &&
                d.isHub &&
                d.path.length === parent.length &&
                pathIs(d.path.slice(1), parent.slice(1))
        )
        .sort((a, b) => a.productId - b.productId)
    if (
        port > 4 ||
        hubs.length !== 2 ||
        !hubs.every(d => d.vendorId === 0x2109 && d.address && d.entry) ||
        hubs[0].productId !== 0x0822 ||
        hubs[1].productId !== 0x2822 ||
        hubs[0].path[0] === hubs[1].path[0] ||
        !hubs.some(d => pathIs(d.path, parent)) ||
        !hubs[0].containerId ||
        hubs[0].containerId !== hubs[1].containerId
    )
        throw new Error('Cannot prove paired VIA hub halves and one external socket')
    const belowSocket = (bus: number, path: number[]) =>
        bus === camera.bus &&
        path[parent.length] === port &&
        hubs.some(h => pathIs(h.path, path.slice(0, parent.length)))
    if (devices.some(d => d !== camera && belowSocket(d.bus, d.path)))
        throw new Error('Shared socket or downstream hub')
    return { camera, hubs, port, belowSocket }
}

// After restoration Studio is *supposed* to own the camera. No write uses this snapshot.
export function uiSocket(devices: UsbDevice[], selector: string, pin?: string, returned = false) {
    const f = uiFilter(selector, pin)
    const pair = devices.filter(d => d.vendorId === f.vendorId && d.productId === f.productId)
    if (pair.length !== 1 || (pair[0].serial !== f.serialNumber && !(pin && pair[0].serial === undefined)))
        throw new Error('Absent, ambiguous or different USB identity')
    return verifiedSocket(devices, pair, returned)
}

export function socketAbsent(devices: UsbDevice[], before: Socket) {
    if (!before.hubs.every(h => devices.some(d => JSON.stringify(d) === JSON.stringify(h))))
        throw new Error('Cannot observe pinned hubs while off')
    const candidates = devices.filter(
        d =>
            d.entry === before.camera.entry ||
            before.belowSocket(d.bus, d.path) ||
            (d.vendorId === before.camera.vendorId && d.productId === before.camera.productId)
    )
    if (
        candidates.some(
            d => d.entry !== before.camera.entry || d.bus !== before.camera.bus || !pathIs(d.path, before.camera.path)
        )
    )
        throw new Error('Unexpected attachment during physical absence check')
    return candidates.length === 0
}

export type Socket = ReturnType<typeof singleSocket>
export function unchanged(before: Socket, after: Socket, reattached = false) {
    if (
        JSON.stringify(before.hubs) !== JSON.stringify(after.hubs) ||
        before.camera.bus !== after.camera.bus ||
        !pathIs(before.camera.path, after.camera.path) ||
        (before.camera.entry === after.camera.entry) === reattached ||
        before.camera.serial !== after.camera.serial ||
        (!reattached && before.camera.address !== after.camera.address)
    )
        throw new Error('USB topology changed unexpectedly')
}

export function assertIndividualPort(descriptor: Buffer, type: number, port: number) {
    if (
        descriptor.length < 7 ||
        descriptor[1] !== type ||
        descriptor[2] < port ||
        (descriptor.readUInt16LE(3) & 3) !== 1
    )
        throw new Error('Hub does not confirm individual port switching')
}

/** A VIA container id is shared by several identical hubs; ask macOS which root ports are companions. */
export function assertCompanionRoots(registry: string, socket: Socket) {
    const location = (hub: UsbDevice) => hex(hub.bus * 0x1000000 + hub.path[0] * 0x100000, 8)
    const roots = socket.hubs.map(location)
    for (const [index, root] of roots.entries()) {
        const blocks = registry.split(/^\+-o /m).filter(text => text.split('\n', 1)[0].includes('@' + root + ' '))
        const peer = index === 0 ? '2.0' : '3.x'
        const peerRoot = roots[1 - index]
        if (
            blocks.length !== 1 ||
            !blocks[0]
                .split('\n')
                .some(
                    line =>
                        line.includes(`"UsbProtocolCompanion (${peer})" = "IOService:/`) &&
                        line.trimEnd().endsWith(`@${peerRoot}"`)
                )
        )
            throw new Error('The OS does not confirm reciprocal companion root ports')
    }
}
