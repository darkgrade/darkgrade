import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT } from './config'
import { allPaths } from './content'

// A read-only filesystem of the published pages only, each at `/<path>.mdx`, for agents to read and search the way
// Mintlify's MCP server lets them. Nothing here touches the real disk beyond reading those pages.

const LIMIT = 30_000

let files: Map<string, string> | undefined
function fs() {
    if (!files) {
        files = new Map()
        for (const p of allPaths()) {
            for (const ext of ['.mdx', '.md']) {
                try {
                    files.set(`/${p}.mdx`, readFileSync(join(ROOT, p + ext), 'utf8'))
                    break
                } catch {}
            }
        }
    }
    return files
}

function normalize(path: string): string {
    const parts: string[] = []
    for (const seg of path.split('/')) {
        if (!seg || seg === '.') continue
        if (seg === '..') parts.pop()
        else parts.push(seg)
    }
    return '/' + parts.join('/')
}

const isDir = (path: string) => path === '/' || [...fs().keys()].some(f => f.startsWith(path + '/'))
function fileAt(path: string): string | undefined {
    const p = normalize(path)
    return fs().has(p) ? p : fs().has(`${p}.mdx`) ? `${p}.mdx` : undefined
}

function children(dir: string): { name: string; dir: boolean }[] {
    const base = dir === '/' ? '/' : dir + '/'
    const seen = new Map<string, boolean>()
    for (const f of fs().keys()) {
        if (!f.startsWith(base)) continue
        const rest = f.slice(base.length)
        const name = rest.split('/')[0]
        seen.set(name, (seen.get(name) ?? false) || rest.includes('/'))
    }
    return [...seen].map(([name, dir]) => ({ name, dir })).sort((a, b) => a.name.localeCompare(b.name))
}

/** Words of a command, as a shell splits them: quotes kept together, backslash escapes inside double quotes. */
function words(command: string): string[] {
    const out: string[] = []
    let cur = ''
    let quote: string | null = null
    let any = false
    for (let i = 0; i < command.length; i++) {
        const c = command[i]
        if (quote) {
            if (c === quote) quote = null
            else if (c === '\\' && quote === '"' && '$`"\\'.includes(command[i + 1] ?? '')) cur += command[++i]
            else cur += c
        } else if (c === '"' || c === "'") {
            quote = c
            any = true
        } else if (/\s/.test(c)) {
            if (cur || any) out.push(cur)
            cur = ''
            any = false
        } else if (c === '\\' && i + 1 < command.length) cur += command[++i]
        else cur += c
    }
    if (cur || any) out.push(cur)
    return out
}

function splitPipes(command: string): string[] {
    const out: string[] = []
    let cur = ''
    let quote: string | null = null
    for (const c of command) {
        if (quote) {
            if (c === quote) quote = null
        } else if (c === '"' || c === "'") quote = c
        else if (c === '|') {
            out.push(cur)
            cur = ''
            continue
        }
        cur += c
    }
    out.push(cur)
    return out.map(s => s.trim()).filter(Boolean)
}

// A pattern comes from anyone on the internet, and JavaScript's regular expressions cannot be stopped once they run:
// refuse the shapes that backtrack without bound (a repeated group holding a repeat or an alternation, and
// back-references, more than three open-ended repeats), and long patterns. Plain words, classes, anchors and single repeats all still work.
const NESTED = /\((?:[^()\\]|\\.)*(?:[+*}]|\|)(?:[^()\\]|\\.)*\)\s*(?:[+*]|\{\d)/
function unsafe(source: string) {
    if (source.length > 200) throw new Error('rg: pattern too long (200 characters at most)')
    const repeats = source.replace(/\\./g, '').match(/[*+]|\{\d+,\}/g)?.length ?? 0
    if (NESTED.test(source) || /\\[1-9]|\\k</.test(source) || repeats > 3)
        throw new Error(
            'rg: pattern too complex (no repeated groups that repeat or alternate, no back-references); try -F or a simpler pattern'
        )
}

const lines = (text: string) => text.replace(/\n$/, '').split('\n')
const glob = (pattern: string, flags = '') =>
    new RegExp(
        '^' +
            pattern
                .replace(/[.+^${}()|[\]\\]/g, '\\$&')
                .replace(/\*/g, '.*')
                .replace(/\?/g, '.') +
            '$',
        flags
    )

function count(arg: string | undefined, fallback: number) {
    const n = Number(arg)
    return Number.isFinite(n) ? n : fallback
}

function headTail(kind: 'head' | 'tail', args: string[], stdin: string | null) {
    let n = 10
    const paths: string[] = []
    for (let i = 0; i < args.length; i++) {
        const a = args[i]
        if (a === '-n') n = count(args[++i], 10)
        else if (/^-n\d+$/.test(a)) n = count(a.slice(2), 10)
        else if (/^-\d+$/.test(a)) n = count(a.slice(1), 10)
        else if (/^\+\d+$/.test(a) && kind === 'tail') n = -count(a.slice(1), 1)
        else paths.push(a)
    }
    const take = (text: string) => {
        const l = lines(text)
        if (kind === 'head') return l.slice(0, n).join('\n')
        return (n < 0 ? l.slice(-n - 1) : l.slice(-n)).join('\n')
    }
    if (!paths.length) return take(stdin ?? '')
    return paths
        .map(p => {
            const f = fileAt(p)
            if (!f) throw new Error(`${kind}: ${p}: No such file or directory`)
            const body = take(fs().get(f)!)
            return paths.length > 1 ? `==> ${f} <==\n${body}` : body
        })
        .join('\n\n')
}

function grep(args: string[], stdin: string | null, rg: boolean) {
    let insensitive = false
    let listOnly = false
    let counting = false
    let numbers = rg
    let fixed = false
    let wordOnly = false
    let invert = false
    let before = 0
    let after = 0
    let max = Infinity
    const patterns: string[] = []
    const paths: string[] = []
    for (let i = 0; i < args.length; i++) {
        const a = args[i]
        if (a === '-e' || a === '--regexp') patterns.push(args[++i])
        else if (a === '-C' || a === '--context') before = after = count(args[++i], 0)
        else if (a === '-A') after = count(args[++i], 0)
        else if (a === '-B') before = count(args[++i], 0)
        else if (a === '-m' || a === '--max-count') max = count(args[++i], Infinity)
        else if (a === '-g' || a === '--glob' || a === '-t' || a === '--type') i++
        else if (a === '-l' || a === '--files-with-matches') listOnly = true
        else if (a === '-c' || a === '--count') counting = true
        else if (a === '-n' || a === '--line-number') numbers = true
        else if (a === '-N' || a === '--no-line-number') numbers = false
        else if (a === '-i' || a === '--ignore-case') insensitive = true
        else if (a === '-F' || a === '--fixed-strings') fixed = true
        else if (a === '-w' || a === '--word-regexp') wordOnly = true
        else if (a === '-v' || a === '--invert-match') invert = true
        else if (/^-C\d+$/.test(a)) before = after = count(a.slice(2), 0)
        else if (/^-[A-Za-z]+$/.test(a) && a.length > 2) {
            for (const f of a.slice(1)) {
                if (f === 'i') insensitive = true
                else if (f === 'l') listOnly = true
                else if (f === 'n') numbers = true
                else if (f === 'c') counting = true
                else if (f === 'F') fixed = true
                else if (f === 'w') wordOnly = true
                else if (f === 'v') invert = true
            }
        } else if (a.startsWith('-')) continue
        else if (!patterns.length) patterns.push(a)
        else paths.push(a)
    }
    if (!patterns.length) throw new Error(`${rg ? 'rg' : 'grep'}: no pattern given`)
    const source = patterns.map(p => (fixed ? p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : p)).join('|')
    if (!fixed) unsafe(source)
    let re: RegExp
    try {
        re = new RegExp(wordOnly ? `\\b(?:${source})\\b` : source, insensitive ? 'i' : '')
    } catch {
        re = new RegExp(source.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), insensitive ? 'i' : '')
    }

    const targets: [string, string][] = []
    if (!paths.length && stdin !== null) targets.push(['', stdin])
    else {
        const roots = paths.length ? paths.map(normalize) : ['/']
        for (const [f, body] of fs())
            if (roots.some(r => f === r || f === `${r}.mdx` || r === '/' || f.startsWith(r + '/')))
                targets.push([f, body])
    }
    const out: string[] = []
    const many = targets.length > 1 || (paths.length > 0 && isDir(normalize(paths[0])))
    for (const [file, body] of targets) {
        const l = lines(body)
        const hits = l
            .map((line, i) => (re.test(line) !== invert ? i : -1))
            .filter(i => i >= 0)
            .slice(0, max)
        if (!hits.length) continue
        if (listOnly) {
            out.push(file)
            continue
        }
        if (counting) {
            out.push(file && many ? `${file}:${hits.length}` : String(hits.length))
            continue
        }
        const show = new Set<number>()
        for (const h of hits)
            for (let k = Math.max(0, h - before); k <= Math.min(l.length - 1, h + after); k++) show.add(k)
        let last = -2
        for (const k of [...show].sort((a, b) => a - b)) {
            if ((before || after) && last >= 0 && k > last + 1) out.push('--')
            const sep = hits.includes(k) ? ':' : '-'
            out.push(
                `${file && many ? file + sep : file && rg ? file + sep : ''}${numbers ? `${k + 1}${sep}` : ''}${l[k]}`
            )
            last = k
        }
    }
    return out.join('\n')
}

function tree(args: string[]) {
    let depth = Infinity
    let root = '/'
    for (let i = 0; i < args.length; i++) {
        if (args[i] === '-L') depth = count(args[++i], Infinity)
        else if (!args[i].startsWith('-')) root = normalize(args[i])
    }
    if (!isDir(root)) throw new Error(`tree: ${root}: No such directory`)
    const out = [root]
    let dirs = 0
    let fileCount = 0
    const walk = (dir: string, prefix: string, level: number) => {
        if (level > depth) return
        const kids = children(dir)
        kids.forEach((k, i) => {
            const lastOne = i === kids.length - 1
            out.push(`${prefix}${lastOne ? '└── ' : '├── '}${k.name}`)
            if (k.dir) {
                dirs++
                walk(`${dir === '/' ? '' : dir}/${k.name}`, prefix + (lastOne ? '    ' : '│   '), level + 1)
            } else fileCount++
        })
    }
    walk(root, '', 1)
    out.push('', `${dirs} directories, ${fileCount} files`)
    return out.join('\n')
}

function find(args: string[]) {
    let root = '/'
    let name: RegExp | undefined
    let type: string | undefined
    for (let i = 0; i < args.length; i++) {
        const a = args[i]
        if (a === '-name') name = glob(args[++i])
        else if (a === '-iname') name = glob(args[++i], 'i')
        else if (a === '-type') type = args[++i]
        else if (a === '-maxdepth' || a === '-mindepth') i++
        else if (!a.startsWith('-')) root = normalize(a)
    }
    const out = new Set<string>()
    for (const f of fs().keys()) {
        if (root !== '/' && !f.startsWith(root + '/') && f !== root) continue
        const segs = f.split('/').filter(Boolean)
        for (let i = 1; i <= segs.length; i++) {
            const p = '/' + segs.slice(0, i).join('/')
            if (root !== '/' && !p.startsWith(root)) continue
            const dir = i < segs.length
            if (type === 'f' && dir) continue
            if (type === 'd' && !dir) continue
            if (name && !name.test(segs[i - 1])) continue
            out.add(p)
        }
    }
    return [...out].sort().join('\n')
}

function wc(args: string[], stdin: string | null) {
    const flag = args.find(a => a.startsWith('-'))
    const paths = args.filter(a => !a.startsWith('-'))
    const measure = (text: string) => {
        const l = text ? lines(text).length : 0
        const w = text.split(/\s+/).filter(Boolean).length
        if (flag === '-l') return String(l)
        if (flag === '-w') return String(w)
        if (flag === '-c' || flag === '-m') return String(Buffer.byteLength(text))
        return `${l} ${w} ${Buffer.byteLength(text)}`
    }
    if (!paths.length) return measure(stdin ?? '')
    return paths
        .map(p => {
            const f = fileAt(p)
            if (!f) throw new Error(`wc: ${p}: No such file or directory`)
            return `${measure(fs().get(f)!)} ${f}`
        })
        .join('\n')
}

function run(segment: string, stdin: string | null): string {
    const [cmd, ...args] = words(segment)
    const input = () => stdin ?? ''
    switch (cmd) {
        case 'ls': {
            const targets = args.filter(a => !a.startsWith('-'))
            const show = (p: string) => {
                const n = normalize(p)
                if (fileAt(n)) return fileAt(n)!.split('/').pop()!
                if (!isDir(n)) throw new Error(`ls: ${p}: No such file or directory`)
                return children(n)
                    .map(k => k.name + (k.dir ? '/' : ''))
                    .join('\n')
            }
            return (targets.length ? targets : ['/'])
                .map(t => (targets.length > 1 ? `${t}:\n${show(t)}` : show(t)))
                .join('\n\n')
        }
        case 'tree':
            return tree(args)
        case 'cat':
            if (!args.length) return input()
            return args
                .filter(a => !a.startsWith('-'))
                .map(p => {
                    const f = fileAt(p)
                    if (!f)
                        throw new Error(
                            isDir(normalize(p)) ? `cat: ${p}: Is a directory` : `cat: ${p}: No such file or directory`
                        )
                    return fs().get(f)!
                })
                .join('\n')
        case 'head':
        case 'tail':
            return headTail(cmd, args, stdin)
        case 'rg':
        case 'grep':
        case 'egrep':
            return grep(cmd === 'egrep' ? ['-E', ...args] : args, stdin, cmd === 'rg')
        case 'find':
            return find(args)
        case 'wc':
            return wc(args, stdin)
        case 'stat': {
            return args
                .map(p => {
                    const f = fileAt(p)
                    if (f)
                        return `  File: ${f}\n  Size: ${Buffer.byteLength(fs().get(f)!)}\tType: regular file\tLines: ${lines(fs().get(f)!).length}`
                    if (isDir(normalize(p)))
                        return `  File: ${normalize(p)}\n  Type: directory\tEntries: ${children(normalize(p)).length}`
                    throw new Error(`stat: ${p}: No such file or directory`)
                })
                .join('\n')
        }
        case 'sort': {
            let l = lines(input())
            if (args.includes('-n')) l = l.sort((a, b) => parseFloat(a) - parseFloat(b))
            else l = l.sort()
            if (args.includes('-r')) l.reverse()
            if (args.includes('-u')) l = [...new Set(l)]
            return l.join('\n')
        }
        case 'uniq': {
            const l = lines(input())
            const out: [string, number][] = []
            for (const x of l) {
                const last = out.at(-1)
                if (last && last[0] === x) last[1]++
                else out.push([x, 1])
            }
            return out.map(([x, n]) => (args.includes('-c') ? `${String(n).padStart(7)} ${x}` : x)).join('\n')
        }
        case 'cut': {
            let delim = '\t'
            let fields: number[] = []
            for (let i = 0; i < args.length; i++) {
                const a = args[i]
                if (a === '-d') delim = args[++i]
                else if (a.startsWith('-d')) delim = a.slice(2)
                else if (a === '-f') fields = args[++i].split(',').map(Number)
                else if (a.startsWith('-f')) fields = a.slice(2).split(',').map(Number)
            }
            return lines(input())
                .map(l => fields.map(f => l.split(delim)[f - 1] ?? '').join(delim))
                .join('\n')
        }
        case 'sed': {
            const script = args.find(a => /^\d+(,\d+)?p$/.test(a))
            const path = args.filter(a => !a.startsWith('-') && a !== script)[0]
            if (!script || !args.includes('-n'))
                throw new Error("sed: only line ranges are supported, as in sed -n '10,40p' file")
            const [from, to = from] = script.slice(0, -1).split(',').map(Number)
            const body = path ? fs().get(fileAt(path) ?? '') : input()
            if (body === undefined) throw new Error(`sed: ${path}: No such file or directory`)
            return lines(body)
                .slice(from - 1, to)
                .join('\n')
        }
        case 'echo':
            return args.join(' ')
        case 'pwd':
            return '/'
        default:
            throw new Error(
                `${cmd}: command not supported. Supported: rg, grep, find, tree, ls, cat, head, tail, stat, wc, sort, uniq, cut, sed -n, echo`
            )
    }
}

/** Runs one shell-like command line against the pages, with pipes; never more than 30 kB of output. */
export function query(command: string): { output: string; read: string[] } {
    const read: string[] = []
    let stdin: string | null = null
    try {
        for (const segment of splitPipes(command)) {
            const [cmd, ...args] = words(segment)
            if (['cat', 'head', 'tail', 'sed'].includes(cmd)) for (const a of args) if (fileAt(a)) read.push(fileAt(a)!)
            stdin = run(segment, stdin)
        }
    } catch (e) {
        return { output: (e as Error).message, read }
    }
    const output = stdin ?? ''
    return {
        output:
            output.length > LIMIT
                ? `${output.slice(0, LIMIT)}\n… (output cut at ${LIMIT} characters; narrow the command)`
                : output,
        read,
    }
}
