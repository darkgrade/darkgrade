// bun run --cwd packages/slate camera:lease -- [--camera VID:PID[:SERIAL]] [--wait-minutes 30] [--purpose TEXT] <command...>
//
// Waits for exclusive use of a USB camera, stops the macOS camera daemons for as long as the
// command runs, runs it with SLATE_HARDWARE_TESTS=1, and always releases the lease. Each lease is
// a HardwareCoordinator claim keyed by the camera's USB vendor:product and serial number in a
// FileOwnershipStore under ~/.darkgrade/leases, so every checkout and worktree on this computer
// shares it: one camera is exclusive, different cameras run in parallel. Without --camera the
// command leases every attached camera. A lease whose processes are gone is free at once,
// including after `kill -9`.
import type { DiscoveredCamera } from '@camera/driver'
import { Camera } from '@camera/index'
import { FileOwnershipStore, type HardwareClaim } from '@runtime/file-ownership-store'
import { HardwareCoordinator } from '@runtime/ownership'
import { killMacCameraDaemons } from '@transport/usb/macos-camera-daemons'
import { spawn, spawnSync } from 'node:child_process'
import { constants, hostname } from 'node:os'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { hardwareTestEnvironmentVariable } from '@tests/setup/hardware'
import { formatUsbDeviceId, parseUsbDeviceId } from '@transport/usb/usb-device-id'

const usage = 'Usage: bun run camera:lease -- [--camera VID:PID[:SERIAL]] [--wait-minutes 30] [--purpose TEXT] <command...>'
const daemonIntervalMilliseconds = 1000

export type LeasedCamera = Pick<DiscoveredCamera, 'vendorId' | 'productId' | 'serialNumber'>

/** `vvvv:pppp:SERIAL`, or `vvvv:pppp` for a body that reports no serial number. */
export function cameraLabel(camera: LeasedCamera): string {
    return formatUsbDeviceId(camera, true)
}

export const cameraLeaseResource = (camera: LeasedCamera) => `usb-camera:${cameraLabel(camera)}`

/** Parses `VID:PID[:SERIAL]` in hexadecimal, as cameraLabel prints it. */
export function parseCameraSelector(selector: string): LeasedCamera {
    const camera = parseUsbDeviceId(selector, true)
    if (!camera) throw new Error(`--camera ${selector} is not VID:PID[:SERIAL]\n${usage}`)
    return camera
}

function describeClaim(claim: HardwareClaim) {
    const since = Math.round((Date.now() - claim.claimedAt) / 1000)
    return `process ${claim.processId} for ${since} s (${claim.purpose})`
}

/**
 * Studio itself, from a process's command line: the packaged app's executable, or Electron running Studio's build.
 * Only the start of the line, the program itself, counts: matching Studio's path anywhere found the shell or script
 * that merely named it (and refused a lease while Studio was closed).
 */
export function studioProcess(commandLine: string): boolean {
    return /^\S.*?Darkgrade Studio\.app\/Contents\/MacOS\/Darkgrade Studio(?: |$)/.test(commandLine) ||
        /^\S*\/Electron(?:\.app\/Contents\/MacOS\/Electron)? .*apps\/studio\/out\/main/.test(commandLine)
}

interface ProcessRow { pid: number; parent: number; program: string; args?: string }

/** Inspect the executable separately: an argument to Bun or the Finder handoff shell can be an app path. */
function processes(claims: HardwareClaim[]): ProcessRow[] {
    const holders = new Set(claims.filter(c => c.host === hostname()).map(c => c.processId))
    const ps = (...flags: string[]) => {
        const result = spawnSync('/bin/ps', flags, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })
        if (result.status !== 0 || !result.stdout.trim()) throw new Error('Cannot verify running Studio processes; no camera operation started')
        return result.stdout.trimEnd()
    }
    return ps('-axww', '-o', 'pid=,ppid=,comm=').split('\n').map(line => {
        const match = /^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(line)
        if (!match) throw new Error('Cannot identify a running process; refusing camera lease')
        const [, pid, parent, program] = match
        const row: ProcessRow = { pid: Number(pid), parent: Number(parent), program: program! }
        if (/(?:^|\/)Electron$/.test(row.program) || holders.has(row.pid)) row.args = ps('-ww', '-p', pid!, '-o', 'args=').trim()
        return row
    })
}

// The store also serves other tools. A live record belonging to an arbitrary process is
// not proof that the actual camera:lease command started this app.
function leaseScript(row?: ProcessRow): boolean {
    return !!row && /(?:^|\/)bun$/.test(row.program) &&
        /^(?:\S*\/)?bun (?:run )?(?:\.\/|\/.*?\/packages\/slate\/)?scripts\/camera-lease\.ts(?: |$)/.test(row.args ?? '')
}

function overlaps(a: LeasedCamera, b: LeasedCamera): boolean {
    return a.vendorId === b.vendorId && a.productId === b.productId &&
        (!a.serialNumber || !b.serialNumber || a.serialNumber === b.serialNumber)
}

/** Empty request means broad discovery: it must not open descriptors on a body already in use. */
export function assertStudioDisjoint(rows: ProcessRow[], claims: HardwareClaim[], requested: readonly LeasedCamera[], localHost = hostname()) {
    const byPid = new Map(rows.map(row => [row.pid, row]))
    const leases = claims.filter(c => c.resource.startsWith('usb-camera:'))
    const resource = (c: HardwareClaim) => parseCameraSelector(c.resource.slice('usb-camera:'.length))
    if (!requested.length && leases.length) throw new Error('Camera discovery is unsafe during another camera lease; select a disjoint device with --camera')
    for (const studio of rows.filter(row => /(?:^|\/)Darkgrade Studio$/.test(row.program) ||
            (/(?:^|\/)Electron$/.test(row.program) && /(?:^|[\s/])apps\/studio\/out\/main(?:[./\s]|$)/.test(row.args ?? '')))) {
        // Require the *live local holder* AND its registered child on the actual parent chain.
        // A related runner elsewhere in the table, an inherited owner string or a stale PID alone proves nothing.
        const ancestry = new Set<number>()
        let row: ProcessRow | undefined = studio
        while (row && row.pid > 1 && !ancestry.has(row.pid)) { ancestry.add(row.pid); row = byPid.get(row.parent) }
        const owner = leases.find(c => c.host === localHost && c.expiresAt > Date.now() && ancestry.has(c.processId) && leaseScript(byPid.get(c.processId)) &&
            c.childProcessIds.some(pid => ancestry.has(pid) && byPid.get(pid)?.parent === c.processId))
        if (!owner) throw new Error('Darkgrade Studio is running without provable Slate lease ancestry; quit it before leasing')
        if (!requested.length || leases.some(c => c.owner === owner.owner && requested.some(r => overlaps(r, resource(c)))))
            throw new Error('Darkgrade Studio holds this camera; quit it or select a disjoint --camera')
    }
}

function guardStudios(requested: readonly LeasedCamera[]) {
    if (process.platform !== 'darwin') return
    const claims = store().hardwareOwners()
    assertStudioDisjoint(processes(claims), claims, requested)
}

const store = () => new FileOwnershipStore()
const inventory = 'camera-lease:inventory'

/**
 * Runs `operation` while this process holds the leases of `cameras` (claimed in a fixed order, so
 * two processes leasing overlapping sets cannot deadlock) and the macOS camera daemons stay
 * stopped. `operation` receives the lease owner id, which child processes inherit. `host.studioRunning`
 * replaces the check for a running Studio, so tests do not depend on what the machine has open.
 */
export async function withCameraLeases<T>(
    cameras: readonly LeasedCamera[],
    purpose: string,
    waitMinutes: number,
    operation: (owner: string | undefined) => Promise<T>,
    host: { studioRunning?: () => boolean; stopDaemons?: () => Promise<unknown> } = {}
): Promise<T> {
    if (!cameras.length) throw new Error('No USB camera is attached to lease')
    const guard = () => {
        if (!host.studioRunning) guardStudios(cameras)
        else if (host.studioRunning()) throw new Error('Quit Darkgrade Studio before leasing')
    }
    guard()
    const ownership = store()
    const coordinator = new HardwareCoordinator(ownership)
    const resources = [...new Set(cameras.map(cameraLeaseResource))].sort()
    const heldByOthers = () => ownership.hardwareOwners().filter(claim => resources.includes(claim.resource) && claim.owner !== coordinator.owner)
    for (const holder of heldByOthers()) process.stderr.write(`camera:lease waiting: ${holder.resource} is held by ${describeClaim(holder)}\n`)
    const waitingReport = setInterval(() => {
        for (const holder of heldByOthers()) process.stderr.write(`camera:lease still waiting on ${holder.resource}: ${describeClaim(holder)}\n`)
    }, 30000)
    const claimFrom = async (index: number): Promise<T> => {
        if (index < resources.length)
            return coordinator.run(resources[index]!, purpose, () => claimFrom(index + 1), waitMinutes * 60000)
        clearInterval(waitingReport)
        guard()
        // A serial-specific claim and a VID:PID-only claim have different store keys but may
        // refer to the same camera. Recheck after acquisition, before touching any device.
        for (const claim of ownership.hardwareOwners()) {
            if (claim.resource === inventory) throw new Error('Camera discovery in progress; retry the lease when it finishes')
            if (claim.owner === coordinator.owner || !claim.resource.startsWith('usb-camera:')) continue
            if (cameras.some(c => overlaps(c, parseCameraSelector(claim.resource.slice('usb-camera:'.length)))))
                throw new Error('Camera selector overlaps another active lease; use its exact USB identity')
        }
        const stopDaemons = host.stopDaemons ?? killMacCameraDaemons
        await stopDaemons()
        const daemons = setInterval(() => void stopDaemons(), daemonIntervalMilliseconds)
        try {
            return await operation(coordinator.owner)
        } finally {
            clearInterval(daemons)
        }
    }
    try {
        return await claimFrom(0)
    } finally {
        clearInterval(waitingReport)
    }
}

export function parseLeaseArguments(argumentList: string[]) {
    const remaining = argumentList[0] === '--' ? argumentList.slice(1) : [...argumentList]
    let waitMinutes = 30
    let purpose: string | undefined
    const cameras: LeasedCamera[] = []
    while (remaining[0]?.startsWith('--')) {
        const flag = remaining.shift()
        if (flag === '--') break
        const value = remaining.shift()
        if (flag === '--wait-minutes') waitMinutes = Number(value)
        else if (flag === '--purpose') purpose = value
        else if (flag === '--camera') cameras.push(parseCameraSelector(value ?? ''))
        else throw new Error(`Unknown option ${flag}\n${usage}`)
    }
    if (!remaining.length || !Number.isFinite(waitMinutes) || waitMinutes <= 0) throw new Error(usage)
    return { command: remaining, cameras, waitMinutes, purpose: purpose ?? remaining.join(' ') }
}

async function main() {
    const { command, cameras, waitMinutes, purpose } = parseLeaseArguments(process.argv.slice(2))
    // Broad enumeration reads USB descriptors. Fence that short operation using the existing
    // claim store so explicit acquisition cannot enter hardware while inventory is in flight.
    const leased = cameras.length ? cameras : await new HardwareCoordinator(store()).run(inventory, 'Slate camera inventory', async () => {
        guardStudios([])
        return Camera.discover()
    }, waitMinutes * 60000)
    let child: ReturnType<typeof spawn> | undefined
    let interrupted: NodeJS.Signals | undefined
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const)
        process.on(signal, () => {
            interrupted = signal
            // Before the command starts nothing is held long: the claim belongs to this process.
            if (!child) process.exit(130)
            child.kill(signal)
        })

    const exitCode = await withCameraLeases(leased, purpose, waitMinutes, async owner => {
        process.stderr.write(`camera:lease acquired ${leased.map(cameraLabel).join(', ')}; running ${command.join(' ')}\n`)
        const [executable, ...argumentsList] = command
        child = spawn(executable!, argumentsList, {
            stdio: 'inherit',
            env: {
                ...process.env,
                [hardwareTestEnvironmentVariable]: '1',
                DARKGRADE_CAMERA_LEASE: owner,
                DARKGRADE_LEASED_CAMERAS: leased.map(cameraLabel).join(','),
            },
        })
        if (owner && child.pid) store().attachChildProcess(owner, child.pid)
        return new Promise<number>(resolve => {
            child!.once('error', error => {
                process.stderr.write(`camera:lease could not start the command: ${error.message}\n`)
                resolve(127)
            })
            child!.once('exit', (code, signal) => resolve(code ?? 128 + (signal ? constants.signals[signal] : 0)))
        })
    })
    process.stderr.write(`camera:lease released${interrupted ? ` after ${interrupted}` : ''}\n`)
    process.exit(exitCode)
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
    main().catch(error => {
        process.stderr.write(`camera:lease: ${error instanceof Error ? error.message : String(error)}\n`)
        process.exit(1)
    })
