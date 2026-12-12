import { Camera } from '@darkgrade/slate'
import { defaultLeaseDirectory, FileOwnershipStore } from '@darkgrade/slate/runtime/ownership'
import { execFileSync, spawnSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { hostname } from 'node:os'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { reconnectSingleSocket, waitUntil } from './bench.ts'
import { requireIdle } from './camera-safety.ts'
import { parseUsbDevices } from './parsing.ts'
import { assertCompanionRoots, exactCamera, ownedClaim, singleSocket, unchanged } from './replug-guards.ts'

const read = (file: string, ...args: string[]) =>
    execFileSync(file, args, {
        encoding: 'utf8',
        timeout: 2500,
        killSignal: 'SIGKILL',
        maxBuffer: 32 * 1024 * 1024,
    }).trimEnd()
const inventory = () => parseUsbDevices(read('/usr/sbin/ioreg', '-p', 'IOUSB', '-l', '-w0'))
const script = fileURLToPath(import.meta.url)
const leaseScript = realpathSync(fileURLToPath(new URL('../../slate/scripts/camera-lease.ts', import.meta.url)))

function verifyHost(selector: string) {
    if (
        process.platform !== 'darwin' ||
        process.env.SLATE_HARDWARE_TESTS !== '1' ||
        process.env.DARKGRADE_LEASED_CAMERAS !== selector ||
        (process.env.DARKGRADE_LEASE_DIRECTORY &&
            resolve(process.env.DARKGRADE_LEASE_DIRECTORY) !== defaultLeaseDirectory)
    )
        throw new Error('Exact standard camera:lease required')
    const rows = read('/bin/ps', '-axww', '-o', 'pid=,ppid=,comm=')
        .split('\n')
        .map(line => {
            const row = /^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(line)
            if (!row) throw new Error('Unverifiable process table')
            return { pid: Number(row[1]), parent: Number(row[2]), program: row[3] }
        })
    const claim = ownedClaim(
        new FileOwnershipStore(defaultLeaseDirectory).hardwareOwners(),
        selector,
        process.env.DARKGRADE_CAMERA_LEASE,
        hostname(),
        rows,
        process.pid
    )
    const pid = String(claim.processId)
    const args = read('/bin/ps', '-ww', '-p', pid, '-o', 'args=').trim()
    const main = /^(?:\S*\/)?bun (?:run )?(\S*scripts\/camera-lease\.ts)(?: |$)/.exec(args)?.[1]
    const cwd = read('/usr/sbin/lsof', '-a', '-p', pid, '-d', 'cwd', '-Fn')
        .split('\n')
        .find(s => s.startsWith('n/'))
        ?.slice(1)
    if (!cwd || !main || realpathSync(resolve(cwd, main)) !== leaseScript)
        throw new Error('Not this checkout’s camera:lease command')
    for (const row of rows) {
        if (
            /(?:^|\/)(Darkgrade Studio|Imaging Edge Desktop|Capture One(?: \d+)?|Remote)$/.test(row.program) ||
            (/(?:^|\/)Electron$/.test(row.program) &&
                /apps\/studio\/out\/main/.test(read('/bin/ps', '-ww', '-p', String(row.pid), '-o', 'args=')))
        )
            throw new Error('Replug needs a coordinated slot without a conflicting camera app: ' + row.program)
    }
}

async function main() {
    const [flag, selector, ...extra] = process.argv.slice(2)
    if (!['--camera', '--probe'].includes(flag) || !selector || extra.length)
        throw new Error('Usage: leased-replug --camera vvvv:pppp:SERIAL')
    exactCamera(selector)
    verifyHost(selector)
    const snapshot = () => singleSocket(inventory(), selector)
    const before = snapshot()
    if (flag === '--probe')
        return requireIdle(
            new Camera({
                device: { usb: { filters: [exactCamera(selector)] } },
                stopMacCameraDaemons: false,
                firstContact: false,
            })
        )
    console.log('Leased socket:', JSON.stringify({ selector, camera: before.camera, hubs: before.hubs }))
    const probe = () => {
        const result = spawnSync(process.execPath, [script, '--probe', selector], {
            stdio: 'inherit',
            timeout: 30000,
            killSignal: 'SIGKILL',
        })
        if (result.error || result.status !== 0)
            throw new Error(`Idle probe failed (${String(result.error ?? result.signal ?? result.status)})`)
    }
    probe()
    console.log('Camera reported idle; probe exited, camera handles closed')
    // Once the socket is off, finish restoration on the pinned handles before honoring a stop.
    let interrupted = false
    const stop = () => {
        interrupted = true
    }
    const signals = ['SIGHUP', 'SIGINT', 'SIGTERM'] as const
    for (const signal of signals) process.on(signal, stop)
    try {
        await reconnectSingleSocket(before, () => {
            verifyHost(selector)
            assertCompanionRoots(
                read('/usr/sbin/ioreg', '-r', '-c', 'AppleUSBHostPort', '-d', '1', '-l', '-w0'),
                before
            )
            unchanged(before, snapshot())
            if (interrupted) throw new Error('Interrupted before cut')
        })
    } finally {
        for (const signal of signals) process.off(signal, stop)
    }
    if (interrupted) throw new Error('Interrupted; socket restored')
    if (
        !(await waitUntil(12000, () => {
            const devices = inventory()
            if (!devices.some(d => d.serial === before.camera.serial && d.entry !== before.camera.entry)) return false
            const after = singleSocket(devices, selector)
            unchanged(before, after, true)
            console.log('Re-enumerated:', JSON.stringify(after.camera))
            return true
        }))
    )
        throw new Error('Socket restored but exact camera did not re-enumerate')
    probe()
    console.log('Fresh session reported idle; ready for leased command')
}

if (import.meta.main)
    main()
        .then(() => process.exit(0))
        .catch(error => {
            console.error(String(error))
            process.exit(1)
        })
