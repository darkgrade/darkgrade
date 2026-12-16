import { defaultLeaseDirectory, FileOwnershipStore } from '@darkgrade/slate/runtime/ownership'
import { execFileSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { hostname } from 'node:os'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ownedClaim } from './replug-guards.ts'
export const read = (file: string, ...args: string[]) =>
    execFileSync(file, args, {
        encoding: 'utf8',
        timeout: 2500,
        killSignal: 'SIGKILL',
        maxBuffer: 32 * 1024 * 1024,
    }).trimEnd()
const leaseScript = realpathSync(fileURLToPath(new URL('../../slate/scripts/camera-lease.ts', import.meta.url)))

export function verifyHost(selector: string, ui?: { pid: number; executable: string; pin?: string }, observationPin?: string) {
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
        process.pid,
        ui?.pin ?? observationPin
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
    if (ui && !rows.some(r => r.pid === ui.pid && r.program === ui.executable))
        throw new Error('Requested GUI PID/executable is not running')
    for (const row of rows) {
        if (ui && row.pid === ui.pid && row.program === ui.executable) continue
        if (
            /(?:^|\/)(Darkgrade Studio|Imaging Edge Desktop|Capture One(?: \d+)?|Remote)$/.test(row.program) ||
            (/(?:^|\/)Electron$/.test(row.program) &&
                /apps\/studio\/out\/main/.test(read('/bin/ps', '-ww', '-p', String(row.pid), '-o', 'args=')))
        )
            throw new Error('Replug needs a coordinated slot without a conflicting camera app: ' + row.program)
    }
    return rows
}

// A pasted prompt in an interactive shell/file isn't a walk. The cutter must be the
// direct child of the fixed live-pipe supervisor, with its own walk build still running.
export function supervisorTree(
    rows: import('./replug-guards.ts').ProcessRow[],
    current: number,
    probe: boolean,
    gui: number,
    studio: string,
    bench: string,
    developer: string,
    args: (pid: number) => string
) {
    const byPid = new Map(rows.map(r => [r.pid, r]))
    const parentOf = (pid: number) => byPid.get(byPid.get(pid)?.parent ?? -1)
    const bunScript = (r: (typeof rows)[number] | undefined, command: string) =>
        !!r && /(?:^|\/)bun$/.test(r.program) && args(r.pid).replace(/^(?:\S*\/)?bun /, '') === command
    let parent = parentOf(current)
    if (probe) {
        if (!parent || !bunScript(parent, `${bench} --operator ${gui}`))
            throw Error('Probe not started by the active walk operator')
        parent = parentOf(parent.pid)
    }
    const supervisor = `${studio}/Tests/Replug/operator/supervise.ts`,
        buildArgs = `-derivedDataPath ${studio}/.build/xcode -project Studio.xcodeproj -scheme Walk `
    if (
        !parent ||
        !/(?:^|\/)bun$/.test(parent.program) ||
        !args(parent.pid)
            .replace(/^(?:\S*\/)?bun /, '')
            .startsWith(supervisor + ' ' + buildArgs)
    )
        throw Error('No direct active walk supervisor')
    const builds = rows.filter(
        r => r.parent === parent.pid && ['/usr/bin/xcodebuild', `${developer}/usr/bin/xcodebuild`].includes(r.program)
    )
    if (builds.length !== 1 || !args(builds[0].pid).includes(' ' + buildArgs))
        throw Error('No unique live walk build from this supervisor')
}
