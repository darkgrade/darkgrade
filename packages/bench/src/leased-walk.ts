// Private, one invocation per live prompt. Never a daemon, MCP tool or nested camera:lease.
import { Camera } from '@darkgrade/slate'
import { execFile, spawn } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { reconnectSingleSocket, waitUntil } from './bench.ts'
import { requireIdle } from './camera-safety.ts'
import { assertCompanionRoots, uiFilter, uiSocket } from './replug-guards.ts'
import { read, supervisorTree, verifyHost } from './replug-host.ts'
import { walkCycle } from './walk-cycle.ts'
import { checkListener, disconnected, idleIdentity, publicList, walkInventory } from './walk-proof.ts'

async function run() {
    const [mode, pidText, ...extra] = process.argv.slice(2),
        pid = Number(pidText)
    const {
        DARKGRADE_CAMERA: selector,
        STUDIO_CANON_PTP_SERIAL: pin,
        STUDIO_MCP_PORT: p,
        STUDIO_REPLUG_NONCE: nonce,
    } = process.env
    if (
        !['--operator', '--idle-only'].includes(mode) ||
        extra.length ||
        !selector ||
        !nonce ||
        !/^[a-f0-9]{32}$/.test(nonce) ||
        !p ||
        !/^[1-9]\d{0,4}$/.test(p) ||
        Number(p) > 65535 ||
        !/^[1-9]\d*$/.test(pidText) ||
        pid < 2 ||
        pid > 2147483647
    )
        throw Error('Invalid walk context')
    const expires = Number(process.env.STUDIO_REPLUG_EXPIRES)
    if (!Number.isSafeInteger(expires) || expires < Date.now() || expires > Date.now() + 90000)
        throw Error('Stale operator prompt')
    const filter = uiFilter(selector, pin)
    const bundle = join(homedir(), 'repositories/studio-native/.build/xcode/Build/Products/Debug/Darkgrade Studio.app')
    if (realpathSync(bundle) !== bundle) throw Error('Unexpected symlink to walk product')
    const host = () => {
        const rows = verifyHost(selector, { pid, executable: join(bundle, 'Contents/MacOS/Darkgrade Studio'), pin })
        supervisorTree(
            rows,
            process.pid,
            mode === '--idle-only',
            pid,
            join(homedir(), 'repositories/studio-native'),
            fileURLToPath(import.meta.url),
            process.env.DEVELOPER_DIR ?? '',
            n => read('/bin/ps', '-ww', '-p', String(n), '-o', 'args=').trim()
        )
    }
    const listener = () =>
        checkListener(read('/usr/sbin/lsof', '-nP', `-iTCP:${p}`, '-sTCP:LISTEN', '-Fpfn'), pid, Number(p))
    let hash: string | undefined
    const gui = async () => {
        host()
        const next = (
            await promisify(execFile)(
                '/usr/bin/xcrun',
                ['swift', fileURLToPath(new URL('./WalkHost.swift', import.meta.url)), pidText, bundle],
                { encoding: 'utf8', timeout: 15000, killSignal: 'SIGKILL' }
            )
        ).stdout.trim()
        if (!/^[0-9a-f]{40}$/.test(next) || (hash && next !== hash)) throw Error('GUI identity changed')
        hash = next
        listener()
        const response = read(
            '/usr/bin/curl',
            '--disable',
            '--noproxy',
            '*',
            '--silent',
            '--show-error',
            '--max-time',
            '2',
            '--write-out',
            '\n%{http_code}',
            '-H',
            'Content-Type: application/json',
            '-H',
            'Accept: application/json, text/event-stream',
            '--data-binary',
            JSON.stringify({
                jsonrpc: '2.0',
                id: 1,
                method: 'tools/call',
                params: { name: 'camera_list', arguments: {} },
            }),
            `http://127.0.0.1:${p}/mcp`
        )
        if (!response.endsWith('\n200')) throw Error('Public MCP HTTP status is not 200')
        disconnected(publicList(response.slice(0, -4)), selector, pin)
        listener()
    }
    const inventory = () => walkInventory(read('/usr/sbin/ioreg', '-p', 'IOUSB', '-l', '-w0'))
    let stopped = false,
        restore = false,
        lines = 0
    const stop = () => {
        stopped = true
    }
    for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(s, stop)
    const input = createInterface({ input: process.stdin, terminal: false })
    const prefix = `WALK OPERATOR: ${nonce} ${pid} `
    const cut = prefix + 'Unplug the leased camera now; leave it unplugged until prompted.'
    let cutAt = 0
    input.on('line', line => {
        if (++lines === 1 && line === cut) cutAt = performance.now()
        else if (lines === 2 && line === prefix + 'Reconnect the same camera now.') restore = true
        else stopped = true
    })
    input.on('close', () => {
        if (mode !== '--idle-only') stopped = true
    })
    const active = () => {
        if (stopped || !cutAt || Date.now() >= expires || performance.now() - cutAt > 90000)
            throw Error('Operator cancelled or timed out')
    }
    if (!(await waitUntil(2000, () => !!cutAt || stopped))) throw Error('No active cut prompt')
    active()
    await gui()
    active()
    if (mode === '--idle-only') {
        uiSocket(inventory(), selector, pin)
        idleIdentity(
            await requireIdle(
                new Camera({ device: { usb: { filters: [filter] } }, firstContact: false, stopMacCameraDaemons: false })
            ),
            pin
        )
        console.log(
            'Walk operator: isolated observe-only idle confirmed',
            JSON.stringify({ selector, pid, cdhash: hash, port: Number(p), canonicalPinVerified: !!pin })
        )
        return
    }
    const idle = async () => {
        const probe = spawn(process.execPath, [fileURLToPath(import.meta.url), '--idle-only', pidText], {
            stdio: ['pipe', 'inherit', 'inherit'],
            timeout: 35000,
            killSignal: 'SIGKILL',
        })
        const done = new Promise((resolve, reject) => {
            probe.once('error', reject)
            probe.once('close', resolve)
        })
        probe.stdin.end(cut + '\n')
        if ((await done) !== 0) throw Error('Isolated observe-only idle/identity proof failed; no cut')
    }
    const receipt = await walkCycle(selector, pin, {
        inventory,
        idle,
        active,
        restoreRequested: () => restore,
        cycle: reconnectSingleSocket,
        wait: waitUntil,
        async finalProof(before) {
            await gui()
            host()
            assertCompanionRoots(
                read('/usr/sbin/ioreg', '-r', '-c', 'AppleUSBHostPort', '-d', '1', '-l', '-w0'),
                before
            )
            await nextTurn()
        },
    })
    console.log('Walk operator: restored; new registry entry', JSON.stringify({ ...receipt, pid }))
    // No session here: the next open and public identity proof belong to the walk.
}
run()
    .then(() => process.exit(0))
    .catch(e => {
        console.error(String(e))
        process.exit(1)
    })
