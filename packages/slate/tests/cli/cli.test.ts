import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'

const runner =
    'import { runDarkgradeCli } from "@darkgrade/slate/cli"; process.exitCode = await runDarkgradeCli(process.argv.slice(1));'
const command = (...args: string[]) => ['--input-type=module', '--eval', runner, '--', ...args]

test('Slate command identity persists, preferences work offline, and delete disables sharing', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'darkgrade-cli-'))
    const run = (action: string) =>
        promisify(execFile)(process.execPath, command('telemetry', action), {
            env: { ...process.env, DARKGRADE_HOME: directory, DARKGRADE_TELEMETRY_URL: '' },
        })
    try {
        const identity = (await run('whoami')).stdout.trim()
        assert.match(identity, /^[a-f0-9-]{36}$/)
        assert.equal((await run('whoami')).stdout.trim(), identity)
        await run('opt-out')
        assert.equal(JSON.parse((await run('status')).stdout).sharing, false)
        await run('opt-in')
        assert.equal(JSON.parse((await run('status')).stdout).sharing, true)
        assert.equal(
            JSON.parse((await run('status')).stdout).effectiveSharing,
            true,
            'the built-in endpoint enables sharing without configuration'
        )
        const overridden = await promisify(execFile)(process.execPath, command('telemetry', 'status'), {
            env: {
                ...process.env,
                DARKGRADE_HOME: directory,
                DARKGRADE_TELEMETRY_URL: 'https://telemetry.example',
                DO_NOT_TRACK: '1',
            },
        })
        assert.equal(JSON.parse(overridden.stdout).effectiveSharing, false)
        for (const args of [
            ['login'],
            ['login', 'invalid'],
            ['opt-out', 'extra'],
            ['status', '--invalid'],
            ['status', '--email', 'extra'],
        ])
            await assert.rejects(
                promisify(execFile)(process.execPath, command('telemetry', ...args), {
                    env: { ...process.env, DARKGRADE_HOME: directory, DARKGRADE_TELEMETRY_URL: '' },
                })
            )
        assert.equal(JSON.parse((await run('status')).stdout).sharing, true, 'invalid commands cannot change consent')
        await run('delete')
        const state = JSON.parse(await readFile(join(directory, 'settings.json'), 'utf8'))
        assert.equal(state.enabled, false)
        assert.equal(state.withdrawalPending, false)
        assert.ok(!(await run('status')).stdout.includes(state.enrollmentKey))
        await assert.rejects(run('invalid'))
    } finally {
        await rm(directory, { recursive: true, force: true })
    }
})

test('help, version, completions and the manual page answer in every standard form', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'darkgrade-cli-surface-'))
    const env = {
        ...process.env,
        DARKGRADE_HOME: directory,
        DARKGRADE_TELEMETRY_URL: '',
        NO_COLOR: '',
        FORCE_COLOR: '',
    }
    const run = (...args: string[]) => promisify(execFile)(process.execPath, command(...args), { env })
    const fails = async (args: string[], message: RegExp) =>
        assert.rejects(run(...args), (error: unknown) => {
            const result = error as { code: number; stdout: string; stderr: string }
            return result.code === 1 && result.stdout === '' && message.test(result.stderr)
        })
    try {
        const rootHelp = (await run()).stdout
        assert.match(rootHelp, /Usage\n {2}darkgrade <command> \[options\]/)
        assert.match(rootHelp, /telemetry benchmark +Run every check/)
        // The camera group is one row; its own help lists every command, however it is asked for.
        assert.match(rootHelp, /\n {2}camera <command> +Operate the attached camera: \d+ commands, listed by\s+"darkgrade help camera"\n/)
        assert.ok(rootHelp.split('\n').length < 80 && !/\n {2}camera (take-photo|watch) /.test(rootHelp), 'root help fits a screen or two')
        assert.match(rootHelp, /--no-input +Never ask a question; commands run as they do when piped\n/)
        const cameraHelp = (await run('help', 'camera')).stdout
        for (const name of ['connect', 'get-capabilities', 'set-iso', 'take-photo', 'start-recording', 'download-media', 'recover', 'watch'])
            assert.match(cameraHelp, new RegExp(`\\n {2}${name}( |\\n)`), `darkgrade help camera lists ${name}`)
        assert.equal((await run('camera', '--help')).stdout, cameraHelp)
        assert.equal((await run('camera')).stdout, cameraHelp)
        assert.ok(!rootHelp.includes('\u001b['), 'piped help carries no escape codes')
        for (const form of [['--help'], ['-h'], ['help']]) assert.equal((await run(...form)).stdout, rootHelp)

        const benchmarkHelp = (await run('telemetry', 'benchmark', '--help')).stdout
        assert.match(benchmarkHelp, /--camera <VID:PID>/)
        assert.ok(!benchmarkHelp.includes('--capture '), 'flags kept for older scripts stay out of help')
        assert.equal((await run('help', 'telemetry', 'benchmark')).stdout, benchmarkHelp)
        assert.equal((await run('telemetry', '-h', 'benchmark')).stdout, benchmarkHelp)
        assert.match((await run('telemetry')).stdout, /darkgrade telemetry <command>/)

        for (const form of [['--version'], ['-V'], ['version'], ['telemetry', 'status', '--version']])
            assert.equal((await run(...form)).stdout, 'darkgrade development\n')
        assert.equal(JSON.parse((await run('version', '--json')).stdout).node, process.versions.node)

        await fails(['telemtry', 'status'], /Unknown command "telemtry"\. Did you mean "telemetry"\?/)
        await fails(['telemetry', 'stats'], /Did you mean "telemetry status"\?/)
        await fails(['telemetry', 'status', '--emial'], /Unknown option "--emial".*Did you mean "--email"\?/)
        await fails(['telemetry', 'login'], /An email address is needed/)
        await fails(['completions'], /Name a shell: bash, zsh, fish/)
        await fails(['completions', 'powershell'], /not one of bash, zsh, fish/)
        await fails(['telemetry', 'benchmark', '--camera'], /--camera needs a value/)

        assert.match((await run('completions', 'bash')).stdout, /complete -F _darkgrade darkgrade/)
        assert.match((await run('completions', 'zsh')).stdout, /^#compdef darkgrade/)
        assert.match((await run('completions', 'fish')).stdout, /complete -c darkgrade .*-l camera -r/)
        const manual = (await run('man')).stdout
        assert.match(manual, /^\.TH DARKGRADE 1 /)
        assert.match(manual, /\.SS darkgrade telemetry benchmark/)

        // A pipe still gets the JSON that scripts already parse; --json says so explicitly.
        assert.equal(typeof JSON.parse((await run('telemetry', 'status', '--json')).stdout).sharing, 'boolean')
        // Without a terminal nothing can be asked, so delete runs as it always has; --no-input is the same.
        assert.match((await run('telemetry', 'delete')).stdout, /Sharing is off/)
        assert.match((await run('telemetry', 'delete', '--no-input')).stdout, /Sharing is off/)
    } finally {
        await rm(directory, { recursive: true, force: true })
    }
})

test('bench and mcp --bench hand the session to the bench command when it is on the PATH, and say so when it is not', async () => {
    const { chmod, writeFile } = await import('node:fs/promises')
    const directory = await mkdtemp(join(tmpdir(), 'darkgrade-bench-'))
    type Outcome = { code?: number; stdout: string; stderr: string }
    const run = (path: string, ...words: string[]) =>
        promisify(execFile)(process.execPath, command(...words), { env: { ...process.env, PATH: path } }).catch(
            (failure: Outcome) => failure
        )
    try {
        const missing: Outcome = await run(directory, 'mcp', '--bench')
        assert.equal(missing.code, 1)
        assert.match(missing.stderr, /the bench is the separate bench command, and it is not on your PATH/)

        const bench = join(directory, 'bench')
        await writeFile(bench, '#!/bin/sh\necho "bench ran with: [$*]"\nexit 7\n')
        await chmod(bench, 0o755)
        const path = `${directory}:/bin:/usr/bin`
        const fromFlag: Outcome = await run(path, 'mcp', '--bench')
        assert.equal(fromFlag.code, 7, "the bench command's exit code is the CLI's")
        assert.match(fromFlag.stdout, /bench ran with: \[mcp\]/)
        assert.match((await run(path, 'bench')).stdout, /bench ran with: \[\]/)
        assert.match((await run(path, 'mcp', '--bench', '--camera', '054c:0e78')).stderr, /leave out --camera/)

        const help: Outcome = await run(path, '--help')
        assert.doesNotMatch(help.stdout, /bench\b(?!mark)/, 'the bench is ours alone, so help does not list it')
    } finally {
        await rm(directory, { recursive: true, force: true })
    }
})

test('mcp serves the camera tools on stdio, holding the camera itself, and exits when the app disconnects', async () => {
    const { spawn } = await import('node:child_process')
    const child = spawn(process.execPath, command('mcp'), { stdio: ['pipe', 'pipe', 'ignore'] })
    type Message = { id?: number; result?: { tools?: { name: string; inputSchema: { properties?: object } }[] } }
    let output = ''
    const waiting = new Set<() => void>()
    child.stdout.on('data', chunk => {
        output += String(chunk)
        for (const wake of waiting) wake()
    })
    // Only whole lines are messages: a long reply arrives in several chunks.
    const replies = () =>
        output
            .slice(0, output.lastIndexOf('\n') + 1)
            .split('\n')
            .filter(Boolean)
            .map(line => JSON.parse(line) as Message)
    const reply = async (id: number) => {
        for (;;) {
            const found = replies().find(message => message.id === id)
            if (found) return found
            await new Promise<void>(resolve => waiting.add(resolve))
        }
    }
    const send = (message: object) => child.stdin.write(`${JSON.stringify(message)}\n`)
    try {
        send({
            jsonrpc: '2.0',
            id: 1,
            method: 'initialize',
            params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } },
        })
        await reply(1)
        send({ jsonrpc: '2.0', method: 'notifications/initialized' })
        send({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
        const tools = (await reply(2)).result?.tools ?? []
        const names = tools.map(tool => tool.name)
        assert.ok(names.includes('camera_take_photo') && names.includes('camera_discover'))
        assert.ok(
            !names.includes('camera_connect') && !names.includes('camera_disconnect'),
            'the host owns the connection'
        )
        assert.ok(names.includes('camera_choose'), 'the app can pick one of several attached cameras')
        assert.ok(
            tools.every(tool => tool.name === 'camera_choose' || !Object.hasOwn(tool.inputSchema.properties ?? {}, 'camera')),
            'only camera_choose takes a camera; every other tool works on the one in use'
        )
        child.stdin.end()
        assert.equal(await new Promise(resolve => child.once('exit', resolve)), 0)
    } finally {
        child.kill()
    }
})
