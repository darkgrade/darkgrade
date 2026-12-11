import {
    argumentUsage,
    commandLine,
    documentationUrl,
    globalFlags,
    issuesUrl,
    programName,
    visibleCommands,
    visibleFlags,
} from '@cli/commands'
import type { CommandDefinition, FlagDefinition } from '@cli/commands'
import type { Paint } from '@cli/terminal'

export const flagLabel = (flag: FlagDefinition) =>
    `${flag.short ? `-${flag.short}, ` : '    '}--${flag.name}${flag.value ? ` <${flag.value}>` : ''}`

export function usageLine(path: readonly CommandDefinition[]): string {
    const command = path[path.length - 1]
    return [
        commandLine(path),
        ...(command.commands ? ['<command>'] : []),
        ...(command.arguments ?? []).map(argumentUsage),
        ...(command.commands || visibleFlags(command).length ? ['[options]'] : []),
    ].join(' ')
}

function wrap(text: string, width: number): string[] {
    const lines: string[] = []
    let line = ''
    for (const word of text.split(' ')) {
        if (line && line.length + word.length + 1 > width) {
            lines.push(line)
            line = word
        } else line = line ? `${line} ${word}` : word
    }
    return line ? [...lines, line] : lines
}

/** Two columns: the label padded to the widest one (34 at most), the summary wrapped beside it; a longer label has a line of its own. */
function rows(entries: readonly (readonly [string, string])[], paint: Paint, columns: number): string[] {
    const labelWidth = Math.min(34, Math.max(...entries.map(([label]) => label.length)))
    const summaryWidth = Math.max(24, columns - labelWidth - 4)
    return entries.flatMap(([label, summary]) => {
        const long = label.length > labelWidth
        const lines = wrap(summary, summaryWidth).map(
            (line, index) => `  ${index || long ? ' '.repeat(labelWidth) : paint.accent(label.padEnd(labelWidth))}  ${line}`
        )
        return long ? [`  ${paint.accent(label)}`, ...lines] : lines
    })
}

/** A group with more commands than this is one row in its parent's help; its own help lists them. */
const longestListedGroup = 12

/** Leaf commands under a group are listed by their full path; a long group is one row that points to its own help. */
function listedCommands(command: CommandDefinition, prefix = ''): { label: string; command: CommandDefinition }[] {
    return visibleCommands(command).flatMap(child => {
        if (!child.commands || prefix)
            return [{ label: [prefix + child.name, ...(child.arguments ?? []).map(argumentUsage)].join(' '), command: child }]
        if (child.commands.length <= longestListedGroup) return listedCommands(child, `${child.name} `)
        const summary = `${child.summary}: ${child.commands.length} commands, listed by "${programName} help ${child.name}"`
        return [{ label: `${child.name} <command>`, command: { ...child, summary } }]
    })
}

export function renderHelp(path: readonly CommandDefinition[], paint: Paint, options: { version?: string; columns?: number } = {}): string {
    const command = path[path.length - 1]
    const columns = Math.min(options.columns ?? 80, 100)
    const heading = (text: string) => paint.bold(text)
    const isRoot = path.length === 1
    const title = `${paint.bold(command.name)}${options.version ? ` ${paint.dim(options.version)}` : ''}  ${command.summary}`
    const sections: string[][] = [
        [isRoot ? title : command.summary],
        ...(command.description ? [wrap(command.description, columns)] : []),
        [heading('Usage'), `  ${usageLine(path)}`],
    ]
    if (command.examples?.length)
        sections.push([heading('Examples'), ...command.examples.map(example => `  ${paint.dim('$')} ${example}`)])
    const listed = listedCommands(command)
    for (const section of new Set(listed.map(entry => entry.command.section ?? 'Commands'))) {
        const entries = listed.filter(entry => (entry.command.section ?? 'Commands') === section)
        const commandRows = rows(entries.map(entry => [entry.label, entry.command.summary] as const), paint, columns)
        sections.push([heading(listed.every(entry => !entry.command.section) ? 'Commands' : section), ...commandRows])
    }
    const flagRows = (flags: readonly FlagDefinition[]) => rows(flags.map(flag => [flagLabel(flag), flag.summary] as const), paint, columns)
    if (visibleFlags(command).length) sections.push([heading('Options'), ...flagRows(visibleFlags(command))])
    sections.push([heading('Global options'), ...flagRows(globalFlags)])
    const learnMore = [
        heading('Learn more'),
        `  ${paint.dim('Help for a command')}  darkgrade help <command>`,
        `  ${paint.dim('Documentation')}       ${documentationUrl}`,
        `  ${paint.dim('Report a problem')}    ${issuesUrl}`,
    ]
    sections.push(isRoot ? learnMore : [paint.dim(`Documentation: ${documentationUrl}`)])
    return sections.map(section => section.join('\n')).join('\n\n')
}
