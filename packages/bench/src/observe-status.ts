// Private diagnostic: no power, recovery, preview, recording commands, or setting writes.
import { Camera } from '@darkgrade/slate'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { uiFilter, uiSocket } from './replug-guards.ts'
import { walkInventory } from './walk-proof.ts'
import { read, verifyHost } from './replug-host.ts'

type Reader = Pick<Camera, 'connect' | 'disconnect' | 'getInfo' | 'getRecordingState'>
export async function observation(camera: Reader, serial: string, progress: (phase: string) => void) {
    const attempt = await observe(camera, serial, progress).then(
        observed => ({ observed }),
        (error: unknown) => ({ error })
    )
    progress('closing observation')
    try {
        await camera.disconnect()
    } catch (closeError) {
        if ('error' in attempt)
            throw Error(`${String(attempt.error)}; also failed closing observation: ${String(closeError)}`)
        throw closeError
    }
    if ('error' in attempt) throw attempt.error
    return attempt.observed
}
async function observe(camera: Reader, serial: string, progress: (phase: string) => void) {
    progress('opening observe-only session')
    await camera.connect({ observeOnly: true })
    progress('reading PTP identity')
    const info = await camera.getInfo()
    if (info.connection !== 'usb' || !serial || info.serialNumber !== serial) throw Error('PTP identity mismatch')
    progress('reading camera recording state')
    const state = await camera.getRecordingState()
    if (!['recording', 'idle', 'unknown', 'stopping', 'starting'].includes(state)) throw Error('Invalid recording state')
    return { model: info.model, serialNumber: info.serialNumber, state, observedAt: new Date().toISOString() }
}
export function checkReceipt(status: number | null, raw: string, nonce: string, selector: string, serial: string) {
    if (status !== 0) throw Error(`Observer exited ${status ?? 'without status'}`)
    const lines = raw
        .trim()
        .split('\n')
        .filter(line => line.startsWith('CAMERA_OBSERVATION '))
    if (lines.length !== 1) throw Error('Missing or ambiguous observation; exit code alone proves nothing')
    const row = JSON.parse(lines[0].slice('CAMERA_OBSERVATION '.length))
    if (
        row.nonce !== nonce ||
        row.selector !== selector ||
        row.serialNumber !== serial ||
        !row.closed ||
        !row.observedAt ||
        !row.state
    )
        throw Error('Observation did not match this invocation')
    return row
}
async function run() {
    const [mode, selector, serial, ...extra] = process.argv.slice(2)
    if (!['--observe', '--worker'].includes(mode) || extra.length || !/^[a-zA-Z0-9_-]{1,80}$/.test(serial ?? ''))
        throw Error('Usage: --observe vid:pid:USB_SERIAL known_PTP_serial')
    const pin = selector.length === 9 ? serial : undefined
    const filter = uiFilter(selector, pin)
    verifyHost(selector, undefined, pin)
    if (pin) uiSocket(walkInventory(read('/usr/sbin/ioreg', '-p', 'IOUSB', '-l', '-w0')), selector, pin)
    if (mode === '--worker') {
        const nonce = process.env.SLATE_OBSERVATION_NONCE
        if (!nonce) throw Error('Missing observer nonce')
        const camera = new Camera({
            device: { usb: { filters: [filter] } },
            stopMacCameraDaemons: false,
            firstContact: false,
        })
        const row = await observation(camera, serial, phase => console.error(`${new Date().toISOString()} ${phase}`))
        console.log('CAMERA_OBSERVATION ' + JSON.stringify({ ...row, selector, nonce, closed: true }))
    } else {
        const nonce = randomUUID(),
            child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--worker', selector, serial], {
                encoding: 'utf8',
                stdio: ['ignore', 'pipe', 'inherit'],
                timeout: 35000,
                killSignal: 'SIGKILL',
                env: { ...process.env, SLATE_OBSERVATION_NONCE: nonce },
            })
        if (child.error) throw child.error
        console.log(JSON.stringify(checkReceipt(child.status, child.stdout, nonce, selector, serial)))
    }
}
if (import.meta.main)
    run()
        .then(() => process.exit(0))
        .catch(e => {
            console.error(String(e))
            process.exit(1)
        })
