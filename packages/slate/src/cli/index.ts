import {
    cameraCommandOperations,
    closestMatch,
    commandLine,
    commandsFor,
    completionShells,
    globalFlags,
    heldOperations,
    programName,
    resolveCommand,
    visibleCommands,
    visibleFlags,
    type CommandDefinition,
    type CompletionShell,
} from '@cli/commands'
import { renderHelp, usageLine } from '@cli/help'
import { createTerminal, type GlobalFlags, type Terminal, type TerminalStreams } from '@cli/terminal'
import { DIAGNOSTICS_NOTICE, NOTICE_VERSION } from '@contribute/batch'
import { CONTACT_CONFIRMATION_HOURS, installationIdOf } from '@contribute/schema'
import { closeNodeDiagnostics, nodeDiagnostics, settingsDirectory, sharedSettings } from '@contribute/settings'
import { kebabCase, OperationInputError, surfaceOperation } from '@runtime/operations'
import { randomUUID } from 'node:crypto'

/** What the embedding executable knows and Slate does not. */
export interface DarkgradeCliHost {
    /** The executable's own release, printed by `--version`. */
    version?: string
    /** Replaces the process streams and environment, for hosts that are not a terminal. */
    streams?: TerminalStreams
}

/** The arguments were not understood. Reported with the command's usage line and a pointer to its help. */
class UsageError extends Error {
    constructor(
        message: string,
        readonly path: readonly CommandDefinition[]
    ) {
        super(message)
    }
}

/** Global flags are taken from anywhere before `--`; everything else, the `--` included, is left in order for the command. */
function separateGlobalFlags(argumentsList: readonly string[]): { flags: GlobalFlags; words: string[] } {
    const flags: GlobalFlags = {
        help: false,
        version: false,
        noColor: false,
        noInput: false,
        noProgress: false,
        quiet: false,
    }
    const keys: Record<string, keyof GlobalFlags> = {
        help: 'help',
        version: 'version',
        quiet: 'quiet',
        'no-color': 'noColor',
    }
    Object.assign(keys, { 'no-input': 'noInput', 'no-progress': 'noProgress' } satisfies typeof keys)
    const words: string[] = []
    const terminator = argumentsList.indexOf('--')
    const before = terminator < 0 ? argumentsList : argumentsList.slice(0, terminator)
    for (const word of before) {
        const flag = globalFlags.find(candidate => word === `--${candidate.name}` || word === `-${candidate.short}`)
        if (flag) flags[keys[flag.name]] = true
        else words.push(word)
    }
    return { flags, words: terminator < 0 ? words : [...words, ...argumentsList.slice(terminator)] }
}

/** `resolveCommand`, reading command names on either side of `--`; the `--` stays in front of the words it makes values. */
function resolveWords(words: readonly string[]): { path: CommandDefinition[]; remaining: string[] } {
    const terminator = words.indexOf('--')
    if (terminator < 0) return resolveCommand(words)
    const named = words.filter((_, index) => index !== terminator)
    const { path } = resolveCommand(named)
    const values = Math.max(path.length - 1, terminator)
    return { path, remaining: [...named.slice(path.length - 1, values), '--', ...named.slice(values)] }
}

/**
 * Checks a leaf command's words against its definition: known flags, their values, and one optional
 * argument. Every word after `--` is a value. A deprecated flag still works; with a terminal, a note
 * names the flag that replaced it.
 */
function parseCommandArguments(path: readonly CommandDefinition[], words: readonly string[], terminal?: Terminal) {
    const command = path[path.length - 1]
    const flags = new Map<string, string | true>()
    const positionals: string[] = []
    for (let index = 0; index < words.length; index++) {
        const word = words[index]
        if (word === '--') {
            positionals.push(...words.slice(index + 1))
            break
        }
        // A negative number (`-1.0`) is a value, never a flag: no flag starts with a digit.
        if (!word.startsWith('-') || word === '-' || /^-\.?\d/.test(word)) {
            positionals.push(word)
            continue
        }
        const flag = (command.flags ?? []).find(
            candidate => word === `--${candidate.name}` || word === `-${candidate.short}`
        )
        if (!flag) {
            const suggestion = closestMatch(
                word,
                visibleFlags(command).map(candidate => `--${candidate.name}`)
            )
            throw new UsageError(
                `Unknown option "${word}" for ${commandLine(path)}.${suggestion ? ` Did you mean "${suggestion}"?` : ''}`,
                path
            )
        }
        if (flag.replacedBy && terminal && !terminal.quiet)
            terminal.report(terminal.err.dim(`--${flag.name} is now --${flag.replacedBy}; the old name still works.`))
        if (!flag.value) flags.set(flag.name, true)
        else if (index + 1 < words.length) flags.set(flag.name, words[++index])
        else throw new UsageError(`--${flag.name} needs a value: --${flag.name} <${flag.value}>.`, path)
    }
    const expected = command.arguments ?? []
    if (positionals.length > expected.length)
        throw new UsageError(`Unexpected "${positionals[expected.length]}".`, path)
    expected.forEach((argument, index) => {
        const value = positionals[index]
        const choices = argument.choices
        if (choices && value !== undefined && !choices.includes(value)) {
            const suggestion = closestMatch(value, choices)
            throw new UsageError(
                `"${value}" is not one of ${choices.join(', ')}.${suggestion ? ` Did you mean "${suggestion}"?` : ''}`,
                path
            )
        }
    })
    return { flags, argument: positionals[0], positionals }
}

function unknownCommand(path: readonly CommandDefinition[], word: string): UsageError {
    const parent = path[path.length - 1]
    const suggestion = closestMatch(
        word,
        visibleCommands(parent).map(command => command.name)
    )
    if (suggestion)
        return new UsageError(
            `Unknown command "${word}". Did you mean "${[...path.slice(1).map(command => command.name), suggestion].join(' ')}"?`,
            path
        )
    // Another word for an existing command (`shoot`, `capture`, `evf`) names the one command for it.
    const commands = commandsFor(word)
    return new UsageError(
        `Unknown command "${word}".${commands.length ? ` Use ${commands.map(line => `"${line}"`).join(' or ')}.` : ''}`,
        path
    )
}

const validEmail = (value: string) => value.length <= 254 && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(value)

async function runTelemetryCommand(
    path: readonly CommandDefinition[],
    words: readonly string[],
    terminal: Terminal
): Promise<number> {
    const action = path[path.length - 1].name
    if (action === 'benchmark') {
        parseCommandArguments(path, words, terminal)
        const { runBenchmarkCommand } = await import('@cli/benchmark')
        return runBenchmarkCommand(words.filter(word => word !== '--'), undefined, terminal)
    }
    const { flags, argument } = parseCommandArguments(path, words)
    let email = argument
    if (action === 'login') {
        if (!email && terminal.interactive) email = await terminal.ask('Email address:')
        if (!email) throw new UsageError('An email address is needed: darkgrade telemetry login <email>.', path)
        if (!validEmail(email)) throw new UsageError(`"${email}" is not an email address.`, path)
    }
    const store = sharedSettings()
    const saved = await store.read()
    if (!saved) throw new Error('Telemetry settings unavailable')
    const installationId = saved.installationId ?? (saved.installKey && installationIdOf(saved.installKey))
    const progress = terminal.progress()
    const during = async <Result>(text: string, work: () => Promise<Result>) => {
        if (terminal.animated) progress.update(text)
        return work().finally(() => progress.stop())
    }
    if (action === 'whoami') terminal.print(String(installationId))
    else if (action === 'status') {
        const status = {
            installationId,
            sharing: saved.enabled,
            effectiveSharing:
                saved.enabled &&
                !saved.withdrawalPending &&
                process.env.DARKGRADE_CONTRIBUTIONS !== '0' &&
                process.env.DO_NOT_TRACK !== '1',
            configured: true,
            deletionPending: saved.withdrawalPending,
            settings: settingsDirectory(),
            ...(flags.has('email') && {
                contact: await during('Reading the linked email…', async () =>
                    (await nodeDiagnostics()).contactStatus()
                ),
            }),
        }
        if (flags.has('json') || !terminal.readable) terminal.print(JSON.stringify(status))
        else terminal.print(describeStatus(status, terminal))
    } else if (action === 'opt-out' || action === 'opt-in') {
        if (action === 'opt-in' && saved.withdrawalPending)
            throw new Error('Finish pending deletion before enabling sharing')
        const freshIdentity = action === 'opt-in' && !saved.installKey && !saved.enrollmentKey
        await store.write({
            ...saved,
            enabled: action === 'opt-in',
            ...(freshIdentity && { installationId: randomUUID() }),
        })
        terminal.print(action === 'opt-out' ? 'Sharing disabled.' : 'Sharing enabled.')
    } else if (action === 'login') {
        await during('Requesting a confirmation email…', async () => (await nodeDiagnostics()).requestContact(email!))
        terminal.print(
            `Confirmation email requested. The submitted address is unverified until you open its link (expires in ${CONTACT_CONFIRMATION_HOURS} hours). A verified replacement reassigns this installation’s retained history.`
        )
    } else if (action === 'logout') {
        if (saved.installKey)
            await during('Removing the linked email…', async () => (await nodeDiagnostics()).removeContact())
        terminal.print('Email association removed. Your sharing preference is unchanged.')
    } else if (action === 'delete') {
        const question = 'Turn sharing off and delete the diagnostics this installation has shared?'
        if (terminal.interactive && !flags.has('yes') && !(await terminal.confirm(question))) {
            terminal.report('Cancelled. Nothing was changed.')
            return 1
        }
        // Disable locally before touching network, including when the service is not configured.
        await store.write({
            ...saved,
            enabled: false,
            withdrawalPending: !!saved.installKey || !!saved.registrationPending,
        })
        if (saved.installKey || saved.registrationPending) {
            const pending = await during('Deleting cloud data…', async () => {
                const client = await nodeDiagnostics()
                await client.retryWithdrawal()
                return client.status().withdrawalPending
            })
            terminal.print(pending ? 'Sharing is off. Deletion is pending.' : 'Sharing is off. Cloud data deleted.')
        } else terminal.print('Sharing is off. No cloud enrollment exists.')
    }
    return 0
}

function describeStatus(
    status: {
        installationId?: string
        sharing: boolean
        effectiveSharing: boolean
        deletionPending: boolean
        settings: string
        contact?: { email: string; verified: boolean; pendingEmail?: string } | null
    },
    terminal: Terminal
): string {
    const { out } = terminal
    const paused = status.deletionPending
        ? 'on, paused until deletion finishes'
        : 'on, but stopped by DO_NOT_TRACK or DARKGRADE_CONTRIBUTIONS'
    const sharing = !status.sharing ? out.yellow('off') : status.effectiveSharing ? out.green('on') : out.yellow(paused)
    const contact = status.contact
    const rows = [
        ['Sharing', sharing],
        ['Diagnostic ID', String(status.installationId)],
        ...(status.deletionPending
            ? [['Deletion', out.yellow('pending; run darkgrade telemetry delete to retry')]]
            : []),
        ...(contact === undefined
            ? []
            : [
                  [
                      'Email',
                      contact
                          ? `${contact.email} ${contact.verified ? out.green('verified') : out.yellow('not verified yet')}` +
                            (contact.pendingEmail ? `, ${contact.pendingEmail} awaiting confirmation` : '')
                          : 'none linked',
                  ],
              ]),
        ['Settings', status.settings],
    ]
    const next = status.sharing ? 'darkgrade telemetry opt-out' : 'darkgrade telemetry opt-in'
    return [
        ...rows.map(([label, value]) => `${out.dim(label.padEnd(15))}${value}`),
        '',
        out.dim(`${status.sharing ? 'Stop sharing' : 'Share diagnostics'} with: ${next}`),
    ].join('\n')
}

async function openManual(version: string | undefined, terminal: Terminal): Promise<number> {
    const { manualPage } = await import('@cli/manual')
    const page = manualPage(version)
    if (!terminal.readable) {
        terminal.print(page.trimEnd())
        return 0
    }
    const { spawnSync } = await import('node:child_process')
    const { mkdtempSync, rmSync, writeFileSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const path = await import('node:path')
    const directory = mkdtempSync(path.join(tmpdir(), 'darkgrade-manual-'))
    try {
        const file = path.join(directory, `${programName}.1`)
        writeFileSync(file, page)
        const viewer = spawnSync('man', [file], { stdio: 'inherit' })
        // Windows and minimal containers have no `man`; the same content is in the help screens.
        if (viewer.error || viewer.status !== 0)
            terminal.print(renderHelp(resolveCommand([]).path, terminal.out, { version }))
        return 0
    } finally {
        rmSync(directory, { recursive: true, force: true })
    }
}

/** `darkgrade camera <operation>`: the camera operations, loaded only when one runs. */
async function runCameraCommand(
    path: readonly CommandDefinition[],
    words: readonly string[],
    terminal: Terminal
): Promise<number> {
    const command = path[path.length - 1]
    const operation = cameraCommandOperations.get(command.name)
    if (!operation && command.name !== 'watch') throw unknownCommand(path.slice(0, -1), command.name)
    const { flags, positionals } = parseCommandArguments(path, words)
    const recording = await import('@cli/recording')
    const text = (name: string) => {
        const value = flags.get(name)
        return typeof value === 'string' ? value : undefined
    }
    const parse = <Value>(name: string, parser: (value: string) => Value): Value | undefined => {
        const value = text(name) ?? (name === 'camera' ? process.env.DARKGRADE_CAMERA || undefined : undefined)
        if (value === undefined) return undefined
        try {
            return parser(value)
        } catch (error) {
            throw new UsageError(`--${name}: ${error instanceof Error ? error.message : String(error)}`, path)
        }
    }
    const camera = parse('camera', recording.parseCameraId)
    const durationMilliseconds = parse('duration', recording.parseRecordingDuration)
    if (!operation) {
        const { runWatchCommand } = await import('@cli/camera-operation')
        return runWatchCommand({ camera, durationMilliseconds, json: flags.has('json') }, terminal)
    }
    if (operation.name === 'startRecording')
        return recording.runStartRecordingCommand({ camera, durationMilliseconds, json: flags.has('json') }, undefined, terminal)
    // Required inputs are positional, in the library's order; the rest are flags.
    const input: Record<string, string | boolean> = {}
    const required = operation.parameters.filter(parameter => parameter.required)
    required.forEach((parameter, index) => {
        const value = positionals[index]
        if (value === undefined)
            throw new UsageError(
                `${command.name} needs <${kebabCase(parameter.name)}>: ${parameter.description}.`,
                path
            )
        input[parameter.name] = value
    })
    for (const parameter of operation.parameters.filter(candidate => !candidate.required)) {
        const flag = kebabCase(parameter.name)
        if (parameter.type === 'switch') {
            if (flags.has(`no-${flag}`)) input[parameter.name] = false
            else if (flags.has(flag)) input[parameter.name] = true
        } else if (text(flag) !== undefined) input[parameter.name] = text(flag)!
    }
    const { runCameraOperationCommand } = await import('@cli/camera-operation')
    try {
        const stop = heldOperations[operation.name]
        const hold = stop ? { stop: surfaceOperation(stop)!, durationMilliseconds } : undefined
        return await runCameraOperationCommand(
            { operation, input, camera, outputPath: text('output'), json: flags.has('json'), hold },
            terminal
        )
    } catch (error) {
        if (error instanceof OperationInputError) throw new UsageError(error.message, path)
        throw error
    }
}

async function runCommand(
    words: readonly string[],
    flags: GlobalFlags,
    host: DarkgradeCliHost,
    terminal: Terminal
): Promise<number> {
    const help = (path: readonly CommandDefinition[]) => {
        terminal.print(renderHelp(path, terminal.out, { version: host.version, columns: terminal.columns }))
        return 0
    }
    const versionLine = `${programName} ${host.version ?? 'development'}`
    if (flags.version) {
        terminal.print(versionLine)
        return 0
    }
    const { path, remaining } = resolveWords(words)
    const command = path[path.length - 1]
    if (command.commands) {
        const first = remaining[0] === '--' ? remaining[1] : remaining[0]
        if (first && !first.startsWith('-')) throw unknownCommand(path, first)
        if (remaining.length) parseCommandArguments(path, remaining)
        return help(path)
    }
    if (command.name === 'help') {
        const topic = resolveCommand(remaining.filter(word => word !== '--'))
        if (topic.remaining.length) throw unknownCommand(topic.path, topic.remaining[0])
        return help(topic.path)
    }
    if (flags.help) return help(path)
    if (path[1].name === 'telemetry') return runTelemetryCommand(path, remaining, terminal)
    if (path[1].name === 'camera') return runCameraCommand(path, remaining, terminal)
    const { flags: commandFlags, argument } = parseCommandArguments(path, remaining)
    if (command.name === 'mcp') {
        if (commandFlags.has('bench')) {
            if (commandFlags.has('camera') || commandFlags.has('output'))
                throw new Error(
                    '--bench serves every attached camera and keeps its own files: leave out --camera and --output'
                )
            const { runBench } = await import('@cli/bench')
            return runBench(['mcp'])
        }
        const { parseCameraId } = await import('@cli/camera-selection')
        const { runMcpCommand } = await import('@cli/mcp')
        const chosen = commandFlags.get('camera')
        const folder = commandFlags.get('output')
        return runMcpCommand({
            ...(typeof chosen === 'string' && { camera: parseCameraId(chosen) }),
            ...(typeof folder === 'string' && { folder }),
        })
    }
    const run = Object.hasOwn(leafCommands, command.name) ? leafCommands[command.name] : undefined
    if (!run) throw unknownCommand(path.slice(0, -1), command.name)
    return run({ path, argument, json: commandFlags.has('json'), host, terminal, versionLine })
}

interface LeafCommandContext {
    path: readonly CommandDefinition[]
    argument: string | undefined
    json: boolean
    host: DarkgradeCliHost
    terminal: Terminal
    versionLine: string
}

/** The top-level commands without subcommands, by name; telemetry and camera have their own tables. */
const leafCommands: Record<string, (context: LeafCommandContext) => Promise<number> | number> = {
    async bench() {
        const { runBench } = await import('@cli/bench')
        return runBench([])
    },
    version({ json, host, terminal, versionLine }) {
        const { node } = process.versions
        terminal.print(
            json
                ? JSON.stringify({
                      version: host.version ?? null,
                      node,
                      platform: process.platform,
                      architecture: process.arch,
                  })
                : versionLine
        )
        return 0
    },
    async completions({ argument, path, terminal }) {
        if (!argument) throw new UsageError(`Name a shell: ${completionShells.join(', ')}.`, path)
        const { completionScript } = await import('@cli/completions')
        terminal.print(completionScript(argument as CompletionShell).trimEnd())
        return 0
    },
    man: ({ host, terminal }) => openManual(host.version, terminal),
    cameras: async ({ json, terminal }) => (await import('@cli/cameras')).runCamerasCommand({ json }, terminal),
    doctor: async ({ json, host, terminal }) =>
        (await import('@cli/doctor')).runDoctorCommand({ json, version: host.version }, terminal),
}

const informationalCommands = new Set(['help', 'version', 'man', 'completions'])

/**
 * Prints the diagnostics notice on standard error the first time this installation runs a command
 * (`darkgrade mcp` included: its standard output stays the protocol), unless sharing is off. Help,
 * version, the manual and completions write no settings, so they skip it. A settings folder that
 * cannot be written never stops the command.
 */
async function showDiagnosticsNoticeOnce(words: readonly string[], flags: GlobalFlags, terminal: Terminal): Promise<void> {
    if (!words.length || flags.help || flags.version || informationalCommands.has(words[0]!)) return
    if (process.env.DARKGRADE_CONTRIBUTIONS === '0' || process.env.DO_NOT_TRACK === '1') return
    try {
        const store = sharedSettings()
        const state = await store.read()
        if (!state?.enabled || state.noticeVersion === NOTICE_VERSION) return
        terminal.report(terminal.err.dim(`${DIAGNOSTICS_NOTICE} Turn it off with: darkgrade telemetry opt-out`))
        await store.write({ ...state, noticeVersion: NOTICE_VERSION })
    } catch {}
}

/** Terminal command behavior shared by the thin darkgrade executable and other Node hosts. */
export async function runDarkgradeCli(argumentsList: readonly string[], host: DarkgradeCliHost = {}): Promise<number> {
    const { flags, words } = separateGlobalFlags(argumentsList)
    const terminal = createTerminal(flags, host.streams)
    try {
        await showDiagnosticsNoticeOnce(words, flags, terminal)
        return await runCommand(words, flags, host, terminal)
    } catch (error) {
        const { err } = terminal
        const message = error instanceof Error ? error.message : 'The command failed'
        terminal.report(`${err.red('error:')} ${message}`)
        if (error instanceof UsageError) {
            const path = error.path
            terminal.report(`${err.dim('Usage:')} ${usageLine(path)}`)
            terminal.report(err.dim(`Run "${[commandLine(path), '--help'].join(' ')}" for details.`))
        } else if (process.env.DARKGRADE_DEBUG && error instanceof Error && error.stack)
            terminal.report(err.dim(error.stack))
        return 1
    } finally {
        await closeNodeDiagnostics().catch(() => {})
    }
}
