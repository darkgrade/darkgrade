import { Camera } from '@darkgrade/slate'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { reconnectSingleSocket, waitUntil } from './bench.ts'
import { requireIdle } from './camera-safety.ts'
import { parseUsbDevices } from './parsing.ts'
import { assertCompanionRoots, exactCamera, singleSocket, unchanged } from './replug-guards.ts'
import { read, verifyHost } from './replug-host.ts'

const inventory = () => parseUsbDevices(read('/usr/sbin/ioreg', '-p', 'IOUSB', '-l', '-w0'))
const script = fileURLToPath(import.meta.url)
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
