import GithubSlugger from 'github-slugger'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'
import ts from 'typescript'
import { LIBGPHOTO2_DEFINE, LIBGPHOTO2_REVISION, libgphoto2Alias, PTP_NOTES, ptpH, type Libgphoto2Name, type PtpAlias } from './ptp-notes'

/**
 * Writes the PTP reference (`slate/ptp-reference/**`) from Slate itself.
 *
 *     bun run --cwd apps/docs generate
 *
 * Definitions (properties, operations, events, responses, formats, datatypes) are imported and read as the
 * objects Slate runs with, so a page shows what the code holds: each codec is built against its brand's
 * registry to list enum values, ranges, flags and datasets. Datasets and types are read from their source
 * text (interfaces and their doc comments). Cross-links come from Slate's vocabulary (which Camera setting
 * or operation uses a definition) and from the Functionality pages' own headings.
 *
 * Heading ids are shared publicly: an entry's heading stays "Name (`0xcode`)" with the code in unpadded
 * lower-case hex, and a page is never removed.
 *
 * Search titles and descriptions are written from the registry too: `seoTitle` (read by the page for its
 * <title>) names the brand, "PTP" and the kind of code, the page's heading (`title`) is the same noun phrase
 * without the range ("Sony PTP operation codes"), the sidebar keeps the short name (`sidebarTitle`), and a
 * description gives the count, the range and the first entries with their codes, so no two pages share one.
 * `ptp-notes.ts` holds the few hand-kept notes merged into entries; `code-index` lists every code by number.
 *
 * An operation, response, event or property that libgphoto2 names too says so ("Also known as … in
 * libgphoto2", linked to the line): the names are in `ptp-libgphoto2.json`, read from libgphoto2's ptp.h at
 * one pinned revision and joined by kind, maker and code (`libgphoto2Alias` in `ptp-notes.ts`). Names only.
 *
 *     bun run generate-docs.ts --libgphoto2 <path to ptp.h>   rewrites that list from a checkout
 */

/**
 * Source descriptions cite the open-source references they came from, and sometimes who reported a
 * trace or which internal note holds it; the public reference states the fact without the citation (the
 * source code keeps it). Drops a parenthesis, then a clause, naming one.
 */
const CITATION = /libgphoto2|gphoto|camlibs|test-bench@|attachment uploader|issue reporter/i
const uncited = (text: string) =>
    CITATION.test(text)
        ? text
              .replace(/\s*\([^()]*(?:libgphoto2|gphoto|camlibs|test-bench@)[^()]*\)/gi, '')
              .split(/(?<=[;.])\s+/)
              .filter(part => !CITATION.test(part))
              .join(' ')
              .replace(/;$/, '')
        : text
/** Starts a line that is written as it is. */
const KEEP = '\0KEEP\0'
function publicText(content: string): string {
    return content
        .split('\n')
        .map(line => {
            // A hand-kept note (`ptp-notes.ts`) may name and link a public source on purpose.
            if (line.startsWith(KEEP)) return line.slice(KEEP.length)
            if (!CITATION.test(line)) return line
            const closed = line.endsWith(' |')
            const cells = (closed ? line.slice(0, -2) : line).split(' | ')
            return cells.map(uncited).join(' | ') + (closed ? ' |' : '')
        })
        .join('\n')
}

const LIBGPHOTO2_FILE = join(__dirname, 'ptp-libgphoto2.json')
/** Rewrites the vendored list of libgphoto2's constants from its ptp.h (a checkout at `LIBGPHOTO2_REVISION`). */
function vendorLibgphoto2(header: string) {
    const names: Libgphoto2Name[] = []
    readFileSync(header, 'utf-8')
        .split('\n')
        .forEach((line, index) => {
            const match = LIBGPHOTO2_DEFINE.exec(line)
            if (match) names.push([match[1]!, Number.parseInt(match[2]!, 16), index + 1])
        })
    if (names.length < 2000) throw new Error(`${header}: only ${names.length} constants; is this libgphoto2's camlibs/ptp2/ptp.h?`)
    const rows = names.map(row => `        ${JSON.stringify(row)}`).join(',\n')
    const source = `https://github.com/gphoto/libgphoto2/blob/${LIBGPHOTO2_REVISION}/camlibs/ptp2/ptp.h`
    writeFileSync(LIBGPHOTO2_FILE, `{\n    "revision": ${quoted(LIBGPHOTO2_REVISION)},\n    "source": ${quoted(source)},\n    "names": [\n${rows}\n    ]\n}\n`)
    console.log(`ptp-libgphoto2.json: ${names.length} constants`)
}

const SLATE = join(__dirname, '../../packages/slate/src')
const OUT = join(__dirname, 'slate/ptp-reference')
const REF = '/slate/ptp-reference'

function write(page: string, content: string) {
    const path = join(OUT, `${page}.mdx`)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, publicText(content.replace(/\n{3,}/g, '\n\n').trimEnd() + '\n'), 'utf-8')
}

// ---------------------------------------------------------------------------------------------------------
// Text helpers
// ---------------------------------------------------------------------------------------------------------

/** Prose safe for MDX: braces and angle brackets outside code spans are escaped, line breaks become spaces. */
function prose(text: string): string {
    return text
        .replace(/\s+/g, ' ')
        .trim()
        .split(/(`[^`]*`)/)
        .map((part, index) => (index % 2 ? part : part.replace(/[{}]/g, '\\$&').replace(/</g, '&lt;')))
        .join('')
}
/**
 * Prose inside a table cell. A word of 20 characters or more (an identifier, a date pattern) is set as code,
 * which may break on a phone: as plain text it would push the table sideways.
 */
const cell = (text: string) =>
    prose(text)
        .replace(/\|/g, '\\|')
        .split(/(`[^`]*`)/)
        .map((part, index) => (index % 2 ? part : part.replace(/(?<![\w&\\])([\w"'±.:+-]{20,})/g, word => word.replace(/^(["']?)(.*?)(["']?[.,;:]?)$/, '$1`$2`$3'))))
        .join('')
/** Source text as inline code inside a table cell (or a paragraph). */
function code(text: string, inTable = true): string {
    const flat = inTable ? text.replace(/\s+/g, ' ').trim().replace(/\|/g, '\\|') : text.replace(/\s+/g, ' ').trim()
    return flat.includes('`') ? `\`\` ${flat} \`\`` : `\`${flat}\``
}
/** A declaration's type parameters, one a line: `type Name<\n    A,\n    B,\n> =`. */
function breakGenerics(line: string): string[] | undefined {
    const open = line.indexOf('<')
    if (open < 0 || !/^\s*(?:interface|type|function|class)\s+\w+$/.test(line.slice(0, open))) return undefined
    const closers = '>)}]'
    let depth = 0
    let close = -1
    const parts: string[] = []
    let start = open + 1
    for (let i = open; i < line.length; i++) {
        const char = line[i]!
        if ('<({['.includes(char)) depth++
        else if (closers.includes(char) && line[i - 1] !== '=') {
            depth--
            if (depth === 0) {
                close = i
                break
            }
        } else if (char === ',' && depth === 1) {
            parts.push(line.slice(start, i).trim())
            start = i + 1
        }
    }
    if (close < 0) return undefined
    parts.push(line.slice(start, close).trim())
    const indent = /^\s*/.exec(line)![0]
    return [line.slice(0, open + 1), ...parts.map(part => `${indent}    ${part},`), `${indent}>${line.slice(close + 1)}`]
}
/**
 * Source lines over 76 characters (the width of a code block on the site) are broken so no code block scrolls
 * sideways: a doc comment is rewrapped, type parameters go one a line, a method's return type moves down, and
 * anything else breaks after `=`, then before `|`, `?` and `:`.
 */
function wrapCode(text: string): string {
    const fit = (line: string): string[] => {
        if (line.length <= 76) return [line]
        const indent = /^\s*/.exec(line)![0]
        const comment = /^\s*\/\*\*\s*(.*?)\s*\*\/$/.exec(line)
        if (comment) {
            const lines: string[] = []
            let current = ''
            for (const word of comment[1]!.split(' ')) {
                if (current && indent.length + 3 + current.length + 1 + word.length > 76) {
                    lines.push(current)
                    current = word
                } else current = current ? `${current} ${word}` : word
            }
            lines.push(current)
            return [`${indent}/**`, ...lines.map(part => `${indent} * ${part}`), `${indent} */`]
        }
        const generics = breakGenerics(line)
        if (generics) return generics.flatMap(fit)
        const returns = line.lastIndexOf('): ')
        if (returns > 0 && !line.includes(' = ')) return [line.slice(0, returns + 2), `${indent}    ${line.slice(returns + 3)}`]
        const assigned = line.indexOf(' = ')
        const inner = assigned > 0 ? `${indent}    ` : indent
        const [head, rest] = assigned > 0 ? [[line.slice(0, assigned + 2)], line.slice(assigned + 3)] : [[], line.trim()]
        if (rest.length + inner.length <= 76) return [...head, inner + rest]
        const parts = rest.split(/ (?=[|?:] )/)
        return [...head, ...parts.map((part, index) => (index === 0 && /^[|?:] /.test(part) === false && parts.length > 1 && part.includes(' extends ') ? inner + part : inner + (index && /^[?:] /.test(part) ? '  ' : '') + part))]
    }
    return text.split('\n').flatMap(fit).join('\n')
}
/** A method signature too wide for a code block puts its return type on the next line. */
function wrapMethod(line: string): string {
    const split = line.lastIndexOf('): ')
    return line.length <= 76 || split < 0 ? line : `${line.slice(0, split + 2)}\n    ${line.slice(split + 3)}`
}
const capital = (word: string) => word.charAt(0).toUpperCase() + word.slice(1)
const hex = (value: number) => `0x${value.toString(16)}`
const quoted = (text: string) => JSON.stringify(text)
const sentence = (text: string) => (/[.!?]$/.test(text.trim()) ? text.trim() : `${text.trim()}.`)

/** Heading ids exactly as the site assigns them (`lib/content.ts`): github-slugger, repeats numbered from 2. */
function slugger() {
    const gh = new GithubSlugger()
    const seen = new Map<string, number>()
    return (text: string) => {
        gh.reset()
        const base = gh.slug(text.replace(/`/g, '')) || 'section'
        const n = seen.get(base) ?? 0
        seen.set(base, n + 1)
        return n === 0 ? base : `${base}-${n + 1}`
    }
}

function table(head: string[], rows: string[][]): string {
    if (rows.length === 0) return ''
    return [`| ${head.join(' | ')} |`, `| ${head.map(() => '---').join(' | ')} |`, ...rows.map(row => `| ${row.join(' | ')} |`)].join('\n') + '\n\n'
}

/** A table shown in place when short, folded when long, so an entry stays a screen tall. */
function foldable(title: string, body: string, count: number, limit = 8): string {
    if (!body) return ''
    return count > limit ? `<Accordion title=${quoted(`${title} (${count})`)}>\n\n${body}</Accordion>\n\n` : `**${title}**\n\n${body}`
}

function frontmatter(fields: Record<string, string | undefined>): string {
    const lines = Object.entries(fields).filter(([, value]) => value).map(([key, value]) => `${key}: ${quoted(value!)}`)
    return `---\n${lines.join('\n')}\n---\n\n`
}

/** A search description is 90 to 159 characters: the first candidate that fits, else the shortest long enough. */
const DESCRIPTION = { min: 90, max: 159 }
function fitted(candidates: string[], page: string): string {
    const fits = candidates.find(text => text.length >= DESCRIPTION.min && text.length <= DESCRIPTION.max)
    if (fits) return fits
    const long = candidates.filter(text => text.length >= DESCRIPTION.min).sort((a, b) => a.length - b.length)[0]
    if (!long) throw new Error(`${page}: no description of ${DESCRIPTION.min} characters or more`)
    return long
}
const descriptions = new Map<string, string>()
/** Every page's description is its own: a repeat fails the run. */
function described(page: string, description: string): string {
    const other = descriptions.get(description)
    if (other) throw new Error(`${page} and ${other} share one description`)
    descriptions.set(description, page)
    return description
}

// ---------------------------------------------------------------------------------------------------------
// Definitions: discovery
// ---------------------------------------------------------------------------------------------------------

type Kind = 'property' | 'operation' | 'event' | 'response' | 'format' | 'datatype'
const KINDS: Record<Kind, { plural: string; one: string }> = {
    property: { plural: 'properties', one: 'property' },
    operation: { plural: 'operations', one: 'operation' },
    event: { plural: 'events', one: 'event' },
    response: { plural: 'responses', one: 'response code' },
    format: { plural: 'formats', one: 'format' },
    datatype: { plural: 'datatypes', one: 'datatype' },
}
const BRAND_ORDER = ['ptp', 'canon', 'sony', 'nikon', 'fujifilm', 'panasonic', 'olympus', 'leica', 'sigma']
const brandName = (brand: string) => (brand === 'ptp' ? 'Standard PTP' : capital(brand))
/** Names as a sentence writes them: `Canon, Sony and Nikon`. */
const list = (names: string[]) => (names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : (names[0] ?? ''))

interface DefinitionPage {
    kind: Kind
    brand: string
    /** A brand's second file of one kind names its part: `shooting`, `format`. */
    part?: string
    source: string
    page: string
    href: string
    title: string
    entries: Entry[]
    /** The registry export in this file, when `@darkgrade/slate/protocol` exports it. */
    registryExport?: string
}
interface Entry {
    def: any
    kind: Kind
    brand: string
    page: DefinitionPage
    heading: string
    id: string
    href: string
}

function definitionSources(): Omit<DefinitionPage, 'entries' | 'href' | 'title'>[] {
    const sources: Omit<DefinitionPage, 'entries' | 'href' | 'title'>[] = []
    for (const kind of Object.keys(KINDS) as Kind[]) {
        const source = join(SLATE, `ptp/definitions/${kind}-definitions.ts`)
        if (existsSync(source)) sources.push({ kind, brand: 'ptp', source, page: `${kind}-definitions` })
    }
    const brands = readdirSync(join(SLATE, 'vendors'), { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name)
    for (const brand of brands.sort((a, b) => BRAND_ORDER.indexOf(a) - BRAND_ORDER.indexOf(b))) {
        const directory = join(SLATE, 'vendors', brand, 'definitions')
        const files = existsSync(directory) ? readdirSync(directory).sort() : []
        for (const file of files) {
            const match = /^[a-z]+-(?:([a-z-]+)-)?(property|operation|event|format|response)-definitions\.ts$/.exec(file)
            if (!match) continue
            sources.push({ kind: match[2] as Kind, brand, part: match[1], source: join(directory, file), page: `vendors/${brand}/${file.replace(/\.ts$/, '')}` })
        }
        // Fujifilm's properties sit beside its driver, not in a definitions folder.
        const properties = join(SLATE, 'vendors', brand, 'properties.ts')
        if (existsSync(properties) && !files.some(file => file.includes('property-definitions')))
            sources.push({ kind: 'property', brand, source: properties, page: `vendors/${brand}/${brand}-property-definitions` })
    }
    return sources
}

/** A definition is rendered as what it is: Nikon keeps one property (ISOAutoControl) in its operations file. */
function shapeKind(def: any): Kind | undefined {
    if (typeof def.dataDirection === 'string') return 'operation'
    if (typeof def.datatype === 'number' && typeof def.access === 'string') return 'property'
    if (Array.isArray(def.parameters)) return 'event'
    if (typeof def.category === 'string') return 'format'
    return undefined
}

const isDefinition = (value: any) =>
    value && typeof value === 'object' && typeof value.code === 'number' && typeof value.name === 'string' && typeof value.description === 'string'

/** Every definition a file holds: its registry's members, then any definition it exports on its own. */
/** The names a definition goes by in code: its own `name`, its registry key and its export, which can differ. */
const codeNames = new Map<any, Set<string>>()
const named = (definition: any, name: string) => codeNames.set(definition, (codeNames.get(definition) ?? new Set([definition.name])).add(name))

async function definitionsOf(source: string, kind: Kind): Promise<{ definitions: any[]; registryName?: string }> {
    const module = await import(source)
    const definitions: any[] = []
    const seen = new Set<string>()
    const add = (value: any) => {
        if (!isDefinition(value)) return
        const key = `${value.code}:${value.name}`
        if (seen.has(key)) return
        seen.add(key)
        definitions.push(value)
    }
    if (kind === 'datatype') for (let code = 0; code <= 0xffff; code++) add(module.getDatatypeByCode(code))
    let registryName: string | undefined
    for (const [name, value] of Object.entries(module)) {
        if (!/Registry$/.test(name) || !value || typeof value !== 'object') continue
        registryName ??= name
        for (const [key, definition] of Object.entries(value)) {
            add(definition)
            if (isDefinition(definition)) named(definition, key)
        }
    }
    for (const [name, value] of Object.entries(module)) {
        add(value)
        if (isDefinition(value)) named(value, name)
    }
    return { definitions: definitions.sort((a, b) => a.code - b.code), registryName }
}

// ---------------------------------------------------------------------------------------------------------
// Source text: interfaces, classes and their doc comments
// ---------------------------------------------------------------------------------------------------------

function docComment(node: ts.Node, file: ts.SourceFile, detached = false): string | undefined {
    const ranges = ts.getLeadingCommentRanges(file.text, node.getFullStart()) ?? []
    const last = ranges[ranges.length - 1]
    if (!last) return undefined
    const raw = file.text.slice(last.pos, last.end)
    if (!raw.startsWith('/**')) return undefined
    // A comment a blank line away describes what follows in general, not this declaration: see `detachedDoc`.
    if (!detached && /\n\s*\n/.test(file.text.slice(last.end, node.getStart(file)))) return undefined
    return raw
        .replace(/^\/\*\*|\*\/$/g, '')
        .split('\n')
        .map(line => line.replace(/^\s*\*? ?/, ''))
        .filter(line => !line.startsWith('@'))
        .join(' ')
        .replace(/\s*\(`@[\w/.-]+`\)/g, '')
        .replace(/\s+/g, ' ')
        .trim()
}

interface Field { name: string; type: string; optional: boolean; doc?: string }
interface Declared {
    interfaces: { name: string; doc?: string; fields: Field[]; text: string }[]
    aliases: { name: string; doc?: string; text: string }[]
    classes: { name: string; doc?: string; heritage?: string; value?: string; methods: string[] }[]
    functions: { name: string; doc?: string; signature: string }[]
    text: string
}

const exported = (node: ts.Node) => ts.canHaveModifiers(node) && ts.getModifiers(node)?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)

function declarations(path: string): Declared {
    const text = readFileSync(path, 'utf-8')
    const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true)
    const out: Declared = { interfaces: [], aliases: [], classes: [], functions: [], text }
    // A doc comment set apart by a blank line, with only type aliases before the next class, describes
    // that class (event.ts: "An event emitter…" above EventData, EventListener and EventEmitter).
    let carried: string | undefined
    for (const node of file.statements) {
        const apart = docComment(node, file) ? undefined : docComment(node, file, true)
        if (apart) carried = apart
        else if (!ts.isTypeAliasDeclaration(node) && !ts.isClassDeclaration(node)) carried = undefined
        if (!exported(node)) continue
        if (ts.isInterfaceDeclaration(node)) {
            const fields: Field[] = []
            for (const member of node.members) {
                if (ts.isPropertySignature(member))
                    fields.push({ name: member.name.getText(file), type: member.type?.getText(file) ?? 'any', optional: !!member.questionToken, doc: docComment(member, file) })
                else if (ts.isIndexSignatureDeclaration(member))
                    fields.push({ name: `[${member.parameters[0]?.type?.getText(file) ?? 'string'}]`, type: member.type.getText(file), optional: false, doc: docComment(member, file) })
                else if (ts.isMethodSignature(member))
                    fields.push({ name: `${member.name.getText(file)}()`, type: member.getText(file).replace(/^[^(]+/, ''), optional: !!member.questionToken, doc: docComment(member, file) })
            }
            out.interfaces.push({ name: node.name.text, doc: docComment(node, file), fields, text: node.getText(file).replace(/^export\s+/, '') })
        } else if (ts.isTypeAliasDeclaration(node)) {
            out.aliases.push({ name: node.name.text, doc: docComment(node, file), text: node.getText(file).replace(/^export\s+/, '') })
        } else if (ts.isClassDeclaration(node) && node.name) {
            const heritage = node.heritageClauses?.find(clause => clause.token === ts.SyntaxKind.ExtendsKeyword)?.types[0]
            const methods = node.members
                .filter((member): member is ts.MethodDeclaration => ts.isMethodDeclaration(member))
                .filter(member => !ts.getModifiers(member)?.some(m => m.kind === ts.SyntaxKind.PrivateKeyword || m.kind === ts.SyntaxKind.ProtectedKeyword))
                .map(member => member.getText(file).slice(0, member.body ? member.body.getStart(file) - member.getStart(file) : undefined).trim())
            out.classes.push({
                name: node.name.text,
                doc: docComment(node, file) ?? carried,
                heritage: heritage?.getText(file),
                value: heritage?.typeArguments?.[0]?.getText(file),
                methods,
            })
            carried = undefined
        } else if (ts.isFunctionDeclaration(node) && node.name) {
            const signature = node.getText(file).slice(0, node.body ? node.body.getStart(file) - node.getStart(file) : undefined)
            out.functions.push({ name: node.name.text, doc: docComment(node, file), signature: signature.replace(/^export\s+/, '').trim() })
        }
    }
    return out
}

// ---------------------------------------------------------------------------------------------------------
// Datasets: discovery (rendered after the definitions, which say what uses each)
// ---------------------------------------------------------------------------------------------------------

interface DatasetPage {
    page: string
    href: string
    title: string
    brand: string
    file: string
    declared: Declared
    usedBy: Set<string>
}

function walk(directory: string, accept: (name: string) => boolean): string[] {
    if (!existsSync(directory)) return []
    return readdirSync(directory, { withFileTypes: true })
        .sort((a, b) => a.name.localeCompare(b.name))
        .flatMap(entry =>
            entry.isDirectory() ? walk(join(directory, entry.name), accept) : accept(entry.name) ? [join(directory, entry.name)] : []
        )
}

const datasetName = (file: string) => file.split('/').pop()!.replace(/\.ts$/, '')
/** `device-prop-desc-dataset` reads "DevicePropDesc"; a vendor file keeps the name of its main interface. */
function datasetTitle(declared: Declared, file: string): string {
    const names = new Set(declared.interfaces.map(item => item.name))
    const decoded = declared.classes.map(item => item.value?.replace(/\[\]$/, '')).find(value => value && names.has(value))
    return decoded ?? declared.interfaces[declared.interfaces.length - 1]?.name ?? datasetName(file)
}

function datasetPages(): DatasetPage[] {
    const accept = (name: string) => name.endsWith('-dataset.ts') || name.endsWith('-codec.ts')
    const pages: DatasetPage[] = []
    const base = join(SLATE, 'ptp/datasets')
    const add = (file: string, page: string, brand: string) => {
        const declared = declarations(file)
        if (declared.interfaces.length === 0) return
        pages.push({ page, href: `${REF}/${page}`, title: datasetTitle(declared, file), brand, file, declared, usedBy: new Set() })
    }
    for (const file of walk(base, accept)) add(file, `datasets/${file.slice(base.length + 1).replace(/\.ts$/, '')}`, 'ptp')
    for (const brand of BRAND_ORDER.slice(1)) {
        const directory = join(SLATE, 'vendors', brand, 'datasets')
        for (const file of walk(directory, accept)) add(file, `datasets/vendors/${brand}/${datasetName(file)}`, brand)
    }
    return pages
}

// ---------------------------------------------------------------------------------------------------------
// Codecs: what a definition's codec is, read from the instance Slate builds
// ---------------------------------------------------------------------------------------------------------

interface CodecInfo {
    /** One phrase in Markdown: "`uint16`", "enumeration of `uint16`", "[DeviceInfo](…) dataset". */
    label: string
    values?: { value: unknown; name: string; description: string }[]
    signed?: boolean
    width?: number
    flags?: { bit: number; name: string; description: string }[]
    dataset?: DatasetPage
}

const WIDTHS: Record<string, number> = { int8: 2, uint8: 2, int16: 4, uint16: 4, int32: 8, uint32: 8, int64: 16, uint64: 16 }

// ---------------------------------------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------------------------------------

async function main() {
    const codecTypes = await import(join(SLATE, 'ptp/types/codec.ts'))
    const registries = await import(join(SLATE, 'vendors/registry.ts'))
    const { cameraVocabulary } = await import(join(SLATE, 'camera/vocabulary.ts'))
    const protocolExports = new Set(
        [...readFileSync(join(SLATE, 'protocol.ts'), 'utf-8').matchAll(/export \{([^}]+)\}/g)].flatMap(match => match[1]!.split(',').map(name => name.trim()))
    )
    const starExports = new Set([...readFileSync(join(SLATE, 'protocol.ts'), 'utf-8').matchAll(/export \* from '([^']+)'/g)].map(match => match[1]!))
    /** A brand with a driver of its own; the others run on the standard driver, which sends none of their codes. */
    const dedicated = new Set<string>()
    for (const brand of BRAND_ORDER.slice(1)) {
        const path = join(SLATE, 'vendors', brand, 'vendor.ts')
        if (!existsSync(path)) continue
        if (Object.values(await import(path)).some((entry: any) => entry?.driver === 'dedicated')) dedicated.add(brand)
    }
    const registryFor = (brand: string) => (registries[`create${capital(brand)}Registry`] ?? registries.createPTPRegistry)(true)

    // ----- definitions: load every file, give each definition one home page ------------------------------
    const pages: DefinitionPage[] = []
    const loaded = new Map<DefinitionPage, any[]>()
    for (const source of definitionSources()) {
        const { definitions, registryName } = await definitionsOf(source.source, source.kind)
        if (definitions.length === 0) continue
        const kind = KINDS[source.kind]
        const title =
            source.kind === 'datatype'
                ? 'Datatypes'
                : `${brandName(source.brand)} ${source.part ? `${source.part.replace(/-/g, ' ')} ` : ''}${kind.plural}`
        const page: DefinitionPage = {
            ...source,
            href: `${REF}/${source.page}`,
            title,
            entries: [],
            registryExport: registryName && protocolExports.has(registryName) ? registryName : undefined,
        }
        pages.push(page)
        loaded.set(page, definitions)
    }
    // A brand's main registry spreads its part files in (Nikon's shooting and format properties): a
    // definition is listed on the smallest page that holds it.
    const owner = new Map<any, DefinitionPage>()
    for (const [page, definitions] of loaded)
        for (const definition of definitions) {
            const current = owner.get(definition)
            if (!current || loaded.get(current)!.length > definitions.length) owner.set(definition, page)
        }
    for (const [page, definitions] of loaded) {
        const slug = slugger()
        for (const def of definitions) {
            if (owner.get(def) !== page) continue
            const heading = `${def.name} (\`${hex(def.code)}\`)`
            const id = slug(heading)
            page.entries.push({ def, kind: shapeKind(def) ?? page.kind, brand: page.brand, page, heading, id, href: `${page.href}#${id}` })
        }
        // A property with the placeholder code 0x0 is one no camera reports: it goes last, under the same heading and id.
        const placeholder = (entry: Entry) => entry.kind === 'property' && entry.def.code === 0
        page.entries.sort((a, b) => Number(placeholder(a)) - Number(placeholder(b)))
    }
    const allEntries = pages.flatMap(page => page.entries)
    /** Every definition of one number. A vendor code means something else on each maker's cameras. */
    const byCode = new Map<number, Entry[]>()
    for (const entry of allEntries) byCode.set(entry.def.code, [...(byCode.get(entry.def.code) ?? []), entry])
    const notesUsed = new Set<string>()
    // ----- the names libgphoto2 gives the same codes ------------------------------------------------------
    const libgphoto2 = JSON.parse(readFileSync(LIBGPHOTO2_FILE, 'utf-8')) as { revision: string; names: Libgphoto2Name[] }
    if (libgphoto2.revision !== LIBGPHOTO2_REVISION) throw new Error(`ptp-libgphoto2.json is of ${libgphoto2.revision}, not ${LIBGPHOTO2_REVISION}`)
    /** An entry's names elsewhere: the hand-kept ones first, then libgphoto2's for the same kind, maker and code. */
    const aliasesOf = (entry: Entry): PtpAlias[] => {
        const kept = PTP_NOTES[`${entry.brand}:${entry.kind}:${entry.def.name}`]?.aliases ?? []
        const joined = entry.def.code === 0 ? undefined : libgphoto2Alias(libgphoto2.names, entry.brand, entry.kind, entry.def.code)
        return joined && !kept.some(alias => alias.name === joined.name) ? [...kept, joined] : kept
    }
    const standard = (kind: Kind, match: (def: any) => boolean) => allEntries.find(entry => entry.kind === kind && entry.brand === 'ptp' && match(entry.def))
    const pageOf = (kind: Kind, brand: string) => pages.find(page => page.kind === kind && page.brand === brand && !page.part) ?? pages.find(page => page.kind === kind && page.brand === 'ptp')!
    const link = (entry: Entry, label = entry.def.name) => `[${label}](${entry.href})`

    // ----- datasets ----------------------------------------------------------------------------------------
    const datasets = datasetPages()
    const datasetOfClass = new Map<string, DatasetPage>()
    const datasetOfInterface = new Map<string, DatasetPage>()
    for (const dataset of datasets) {
        for (const declared of dataset.declared.classes) datasetOfClass.set(declared.name, dataset)
        for (const declared of dataset.declared.interfaces) if (!datasetOfInterface.has(declared.name)) datasetOfInterface.set(declared.name, dataset)
    }

    // ----- codecs ------------------------------------------------------------------------------------------
    const datatypeByBase = (base: string) => standard('datatype', def => def.name === (base === 'string' ? 'STR' : base.toUpperCase()))
    const baseLabel = (base: string) => {
        const datatype = datatypeByBase(base)
        return datatype ? `[\`${base}\`](${datatype.href})` : `\`${base}\``
    }
    function codecInfo(definition: unknown, brand: string, usedBy?: string): CodecInfo | undefined {
        if (!definition) return undefined
        let codec: any
        try {
            codec = typeof definition === 'function' ? (definition as any)(registryFor(brand)) : definition
        } catch {
            return undefined
        }
        if (!codec || typeof codec !== 'object') return undefined
        const baseOf = (inner: any): string | undefined => (typeof inner?.type === 'string' ? inner.type : undefined)
        if (typeof codec.type === 'string') return { label: baseLabel(codec.type), signed: codec.type.startsWith('int'), width: WIDTHS[codec.type] }
        if (codec instanceof codecTypes.EnumCodec || codec instanceof codecTypes.OpenEnumCodec) {
            const base = baseOf(codec.baseCodec)
            const open = codec instanceof codecTypes.OpenEnumCodec
            return {
                label: `${open ? 'open enumeration' : 'enumeration'}${base ? ` of ${baseLabel(base)}` : ''}`,
                values: codec.getAllValues(),
                signed: base?.startsWith('int'),
                width: base ? WIDTHS[base] : undefined,
            }
        }
        if (codec instanceof codecTypes.RangeCodec) {
            const { minimum, maximum, step } = codec.getRange()
            const base = baseOf(codec.baseCodec)
            return { label: `range ${minimum} to ${maximum}, step ${step}${base ? `, ${baseLabel(base)}` : ''}` }
        }
        if (codec instanceof codecTypes.BitfieldCodec) {
            const base = baseOf(codec.baseCodec)
            return { label: `bit flags${base ? ` in ${baseLabel(base)}` : ''}`, flags: [...codec.getFlags()] }
        }
        if (codec instanceof codecTypes.ArrayCodec) {
            const base = baseOf(codec.elementCodec)
            return { label: base ? `array of ${baseLabel(base)}` : 'array' }
        }
        const className: string = codec.constructor?.name ?? ''
        const dataset = datasetOfClass.get(className)
        if (dataset) {
            if (usedBy) dataset.usedBy.add(usedBy)
            const value = dataset.declared.classes.find(c => c.name === className)?.value ?? dataset.title
            return { label: `[${value.replace(/\[\]$/, '')}](${dataset.href})${value.endsWith('[]') ? ' list' : ''} dataset`, dataset }
        }
        // A codec written for one property: say what a read comes back as.
        let reads = ''
        try {
            const sample = codec.decode(new Uint8Array(64), 0).value
            const kind = Array.isArray(sample) ? 'a list' : sample instanceof Uint8Array ? 'bytes' : typeof sample === 'object' ? 'an object' : `a ${typeof sample}`
            reads = `, read as ${kind}`
        } catch {}
        return { label: `custom codec${reads}` }
    }

    const raw = (value: unknown, info: CodecInfo) => {
        if (typeof value === 'bigint') return `\`0x${value.toString(16)}\``
        if (typeof value !== 'number') return code(String(value))
        if (info.signed || value < 0 || !Number.isInteger(value)) return `\`${value}\``
        return `\`0x${value.toString(16).padStart(Math.min(info.width ?? 4, 4), '0')}\``
    }
    /** A value's name, and what it means where the source says more than the name. */
    const same = (a: string, b: string) => a.replace(/\W/g, '').toLowerCase() === b.replace(/\W/g, '').toLowerCase()
    const meaning = (name: string, description?: string) => {
        const said = uncited(description ?? '').trim()
        return !said || same(said, name) ? code(name) : `${code(name)} ${sentence(cell(said))}`
    }
    function valueTables(info: CodecInfo | undefined, title = 'Values'): string {
        if (!info) return ''
        let out = ''
        if (info.values?.length) {
            const rows = info.values.map(value => [raw(value.value, info), meaning(String(value.name), value.description)])
            out += foldable(title, table(['Value', 'Name'], rows), rows.length)
        }
        if (info.flags?.length)
            out += foldable('Flags', table(['Bit', 'Name'], info.flags.map(flag => [`${flag.bit}`, meaning(flag.name, flag.description)])), info.flags.length)
        return out
    }

    /**
     * A codec written for one property names its values in code, not in a list. Decoding every 8- or
     * 16-bit raw value finds the ones it names; a codec that formats numbers (an f-number, a duration)
     * answers for nearly all of them and is left alone.
     */
    function namedValues(definition: unknown, brand: string, base: string): string {
        const range: Record<string, [number, number]> = { uint8: [0, 0xff], int8: [-128, 127], uint16: [0, 0xffff], int16: [-32768, 32767], uint32: [0, 0xffff] }
        const span = range[base]
        if (!span) return ''
        const registry = registryFor(brand)
        const found: [number, string][] = []
        try {
            const codec = typeof definition === 'function' ? (definition as any)(registry) : (definition as any)
            for (let value = span[0]; value <= span[1]; value++) {
                let name: unknown
                try {
                    name = codec.decode(registry.codecs[base].encode(value), 0).value
                } catch {
                    continue
                }
                if (typeof name !== 'string' || name === '' || /0x[0-9a-f]+|unknown|unrecogni|reserved|^-?[\d.]+$/i.test(name)) continue
                found.push([value, name])
                if (found.length > 120) return ''
            }
        } catch {
            return ''
        }
        if (found.length < 2) return ''
        const info: CodecInfo = { label: '', signed: base.startsWith('int'), width: WIDTHS[base] }
        return foldable('Values Slate names', table(['Value', 'Name'], found.map(([value, name]) => [raw(value, info), code(name)])), found.length)
    }

    // ----- which Camera setting or operation uses a definition --------------------------------------------
    // A Functionality section documents one setting or a few methods, and links to each in Slate's reference.
    interface Home { title: string; href: string; reference?: string }
    const functionality = new Map<string, Home>()
    const functionalityDir = join(__dirname, 'functionality')
    const vocabularyNames = (kind: string) => (cameraVocabulary() as { name: string; kind: string }[]).filter(term => term.kind === kind).map(term => term.name)
    const settingNames = new Set(vocabularyNames('setting'))
    const operationNames = vocabularyNames('operation')
    // Each section ends its "Also called" line with "Slate reference:" and the links to what it documents, so
    // those links name the section's setting or methods (packages/slate/scripts/generate-camera-operations.ts
    // reads the same text for the Vocabulary page).
    const { cameraControlDefinitions } = await import(join(SLATE, 'camera/controls.ts'))
    const settingOfAnchor = new Map(
        Object.entries(cameraControlDefinitions as Record<string, { label: string }>).map(([id, { label }]) => [slugger()(label), id])
    )
    for (const file of existsSync(functionalityDir) ? readdirSync(functionalityDir).filter(name => name.endsWith('.mdx')).sort() : []) {
        const slug = slugger()
        const sections = readFileSync(join(functionalityDir, file), 'utf-8').split(/^(?=## )/m).slice(1)
        for (const section of sections) {
            const title = /^## (.+)$/m.exec(section)![1]!.trim()
            const href = `/functionality/${file.replace(/\.mdx$/, '')}#${slug(title)}`
            const references = section.split('Slate reference:')[1]?.split('\n')[0] ?? ''
            for (const [, page, anchor] of references.matchAll(/\]\((\/slate\/[^)#]+)#([\w-]+)\)/g)) {
                // A setting is on its area's page of the settings reference: `/slate/reference/settings-exposure#iso`.
                const setting = /^\/slate\/reference\/settings(-[a-z-]+)?$/.test(page!) ? settingOfAnchor.get(anchor!) : undefined
                if (setting && settingNames.has(setting) && !functionality.has(setting))
                    functionality.set(setting, { title, href, reference: `${page}#${anchor}` })
                if (page !== '/slate/getting_started/camera') continue
                for (const name of operationNames)
                    if ((name.toLowerCase() === anchor || `camera${name.toLowerCase()}` === anchor) && !functionality.has(name))
                        functionality.set(name, { title, href })
            }
        }
    }
    interface Term { name: string; kind: string; protocol: Record<string, readonly string[]>; serves?: string }
    /** The vocabulary names two Canon definitions as Canon's SDK does; the definitions carry Slate's names. */
    const VOCABULARY_NAMES: Record<string, string> = { 'canon:UTCTime': 'canon:CanonUtcTime', 'canon:DriveLensEvf': 'canon:CanonDriveLens' }
    const users = new Map<string, Term[]>()
    for (const term of cameraVocabulary() as Term[])
        for (const [namespace, names] of Object.entries(term.protocol))
            for (const name of names) {
                const key = VOCABULARY_NAMES[`${namespace}:${name}`] ?? `${namespace}:${name}`
                users.set(key, [...(users.get(key) ?? []), term])
            }
    const matched = new Set<string>()
    const CAMERA = '/slate/getting_started/camera'
    const unplaced = new Set<string>()
    /** "`takePhoto()` (Take a photo)": the name links to Slate's reference, the words to the Functionality section. */
    function termLink(term: Term): string | undefined {
        const name = term.kind === 'driver' ? term.serves : term.name
        if (!name || (term.kind !== 'setting' && term.kind !== 'operation' && term.kind !== 'driver')) return undefined
        const home = functionality.get(name)
        if (!home) unplaced.add(name)
        const setting = term.kind === 'setting'
        const reference = home?.reference ?? (setting ? `${CAMERA}#typed-getters-and-setters` : `${CAMERA}#${name.toLowerCase()}`)
        return `[\`${name}${setting ? '' : '()'}\`](${reference})${setting ? ' setting' : ''}${home ? ` ([${home.title}](${home.href}))` : ''}`
    }
    function cameraApi(entry: Entry): string | undefined {
        const terms: Term[] = []
        const standardTwin = entry.brand === 'ptp' || standard(entry.kind, def => def.name === entry.def.name && def.code === entry.def.code)
        for (const name of codeNames.get(entry.def) ?? [entry.def.name])
            for (const key of [`${entry.brand}:${name}`, ...(standardTwin ? [`ptp:${name}`] : [])])
                for (const term of users.get(key) ?? []) {
                    matched.add(key)
                    if (!terms.includes(term)) terms.push(term)
                }
        const links = [...new Set(terms.map(termLink).filter(Boolean))]
        return links.length ? links.join(', ') : undefined
    }

    // ----- parameters that name a concept link to it ------------------------------------------------------
    function concept(name: string, brand: string): string | undefined {
        const key = name.replace(/[\s_-]/g, '').toLowerCase()
        if (/storageid$/.test(key)) return `${REF}#storageid`
        if (/objecthandle$/.test(key) || key === 'parentobject') return `${REF}#objecthandle`
        if (key === 'objectformatcode' || key === 'objectformat') return `${REF}#objectformatcode`
        if (/^(deviceprop|deviceproperty|property|prop)code$/.test(key)) return `${REF}#devicepropcode`
        if (key === 'sessionid' || key === 'transactionid') return `${REF}#sessionid-and-transactionid`
        void brand
        return undefined
    }
    function parameterTable(parameters: any[], brand: string, withRequired: boolean): string {
        const rows: string[][] = []
        let after = ''
        for (const parameter of parameters.filter(Boolean)) {
            const info = codecInfo(parameter.codec, brand)
            const target = concept(parameter.name, brand)
            const description = parameter.description === parameter.name ? '' : cell(parameter.description)
            const fallback = parameter.defaultValue !== undefined ? `${description ? ' ' : ''}Default \`${parameter.defaultValue}\`.` : ''
            rows.push([
                (target ? `[\`${parameter.name}\`](${target})` : `\`${parameter.name}\``) + (info?.label ? `<br />${info.label}` : ''),
                (withRequired && !parameter.required ? 'Optional. ' : '') + (description ? sentence(description) : '') + fallback,
            ])
            after += valueTables(info, `${parameter.name} values`)
        }
        // A parameter the source describes only by its own name has nothing to add: the column goes when all are so.
        const described = rows.some(row => row[1])
        return table(described ? ['Parameter', 'Description'] : ['Parameter'], described ? rows : rows.map(row => [row[0]!])) + after
    }

    // ----- one entry ----------------------------------------------------------------------------------------
    const DIRECTION: Record<string, string> = { none: 'no data phase', in: 'computer → camera', out: 'camera → computer' }
    function renderEntry(entry: Entry): string {
        const { def, brand, kind } = entry
        let out = `## ${entry.heading}\n\n${sentence(prose(def.description))}\n\n`
        const facts: string[] = []
        const twin = brand === 'ptp' ? undefined : standard(kind, candidate => candidate.code === def.code)
        let details = ''

        if (kind === 'property') {
            const datatype = standard('datatype', candidate => candidate.code === def.datatype)
            const info = codecInfo(def.codec, brand, link(entry))
            facts.push(`**Datatype** ${datatype ? link(datatype) : `\`${hex(def.datatype)}\``}`)
            facts.push(`**Access** ${def.access === 'GetSet' ? 'read and write' : 'read only'}`)
            if (info && info.label !== baseLabel((datatype?.def.name ?? '').toLowerCase().replace('str', 'string'))) facts.push(`**Decoded as** ${info.label}`)
            if (def.defaultValue !== undefined) facts.push(`**Default** \`${def.defaultValue}\``)
            if (def.currentValue !== undefined) facts.push(`**Current** \`${def.currentValue}\``)
            details += valueTables(info)
            if (info?.label.startsWith('custom codec') && datatype) details += namedValues(def.codec, brand, datatype.def.name.toLowerCase())
        }
        if (kind === 'operation') {
            const info = codecInfo(def.dataCodec, brand, link(entry))
            facts.push(`**Data direction** ${DIRECTION[def.dataDirection] ?? def.dataDirection}${info && def.dataDirection !== 'none' ? `, ${info.label}` : ''}`)
            if (def.dataOperationCode !== undefined) facts.push(`**Data container code** \`${hex(def.dataOperationCode)}\``)
            const parameters = parameterTable(def.operationParameters ?? [], brand, true)
            const responses = parameterTable(def.responseParameters ?? [], brand, false)
            if (parameters) details += `**Parameters**\n\n${parameters}`
            if (responses) details += `**Response parameters**\n\n${responses}`
            details += valueTables(info, 'Data values')
        }
        if (kind === 'event') {
            const parameters = parameterTable(def.parameters ?? [], brand, false)
            if (parameters) details += `**Parameters**\n\n${parameters}`
        }
        if (kind === 'format') facts.push(`**Category** ${def.category}`)
        if (kind === 'datatype') {
            const info = codecInfo(def.codec, 'ptp')
            const reserved = def.name !== 'UNDEF' && !/^A?U?INT(8|16|32|64)$|^STR$/.test(def.name)
            if (info) facts.push(`**Slate codec** ${info.label.replace(/\[(`\w+`)\]\([^)]*\)/g, '$1')}${reserved ? ' (placeholder: Slate does not decode this width)' : ''}`)
        }
        if (twin) facts.push(`**Overrides** standard ${link(twin)}`)
        const sameCode = entry.page.entries.filter(other => other !== entry && other.def.code === def.code)
        if (sameCode.length) facts.push(`**Also defined as** ${sameCode.map(other => `[${other.def.name}](#${other.id})`).join(', ')} on this page`)
        if (facts.length) out += `${facts.join(' · ')}\n\n`
        const api = cameraApi(entry)
        if (api) out += `**Camera API** ${api}\n\n`
        const noteKey = `${brand}:${kind}:${def.name}`
        const note = PTP_NOTES[noteKey]
        if (note) {
            if (note.code !== def.code) throw new Error(`ptp-notes.ts: ${noteKey} is ${hex(def.code)}, not ${hex(note.code)}`)
            notesUsed.add(noteKey)
            if (note.note) out += `${KEEP}${note.note}\n\n`
            if (note.sequence) out += `${KEEP}**Sequence** ${note.sequence}\n\n`
        }
        // The same number on another maker's cameras: a trace shows only the number, so say what else it can be.
        const elsewhere =
            brand === 'ptp' || def.code === 0
                ? []
                : (byCode.get(def.code) ?? []).filter(other => other.brand !== brand && other.brand !== 'ptp')
        if (elsewhere.length)
            out += `**Same code, other vendors** ${elsewhere.map(other => `${capital(other.brand)}${other.kind === kind ? '' : ` ${KINDS[other.kind].one.replace(' code', '')}`} ${link(other)}`).join(' · ')}\n\n`
        const aliases = aliasesOf(entry)
        if (aliases.length)
            out += `${KEEP}**Also known as** ${aliases.map(alias => `[\`${alias.name}\`](${alias.href}) in ${alias.where}`).join(', ')}\n\n`
        if (kind === 'property' && def.code === 0)
            out += `Slate defines this name with the placeholder code \`0x0\`. No camera reports a property with that code, and nothing in Slate reads or writes it.\n\n`
        return out + details
    }

    // ----- a definitions page ----------------------------------------------------------------------------
    const siblings = (page: DefinitionPage) =>
        pages
            .filter(other => other.kind === page.kind && other !== page)
            .sort((a, b) => BRAND_ORDER.indexOf(a.brand) - BRAND_ORDER.indexOf(b.brand) || Number(!!a.part) - Number(!!b.part))
    /** What a brand's second file of properties holds, where its name does not say. */
    const PART_NOTES: Record<string, string> = {
        'nikon:shooting': ' They cover exposure, white balance, focus mode, release mode and bracketing, Picture Control and the card slots, for photo and video.',
        'nikon:format': ' They cover the video file type and frame size, tone mode, subject detection, image area, vibration reduction, microphone level, Hi-Res Zoom and live-view size.',
    }
    /** The codes on a page, lowest and highest, leaving out the placeholder `0x0`. */
    function span(page: DefinitionPage): { low: number; high: number; oneBlock: boolean } {
        const codes = page.entries.map(entry => entry.def.code).filter(code => code !== 0)
        const low = Math.min(...codes)
        const high = Math.max(...codes)
        return { low, high, oneBlock: low >> 12 === high >> 12 }
    }
    /**
     * A brand with no driver has a short page; what it says first is its own: how many codes, their range,
     * what they are for (the words its definitions start with) and how many carry data each way.
     */
    function otherBrandOperations(page: DefinitionPage): string {
        const brand = brandName(page.brand)
        const count = page.entries.length
        const { low, high } = span(page)
        const names = page.entries.map(entry => `\`${entry.def.name}\``)
        const directions = (['out', 'in', 'none'] as const)
            .map(direction => [direction, page.entries.filter(entry => entry.def.dataDirection === direction).length] as const)
            .filter(([, total]) => total > 0)
            .map(([direction, total]) => `${total} ${{ out: total === 1 ? 'returns data' : 'return data', in: total === 1 ? 'sends data' : 'send data', none: total === 1 ? 'has no data phase' : 'have no data phase' }[direction]}`)
        const codes = count === 1 ? `one ${brand} operation code, \`${hex(low)}\`` : `${count} ${brand} operation codes, \`${hex(low)}\` to \`${hex(high)}\``
        const shown = names.length > 6 ? `${names.slice(0, 5).join(', ')} and ${names.length - 5} more` : list(names)
        const one = page.entries[0]!.def.dataDirection as 'out' | 'in' | 'none'
        return count > 1
            ? `Slate names ${codes}: ${shown}. ${directions.length === 1 ? `Each ${{ out: 'returns data', in: 'sends data', none: 'has no data phase' }[one]}` : `Of these, ${list(directions)}`}. Each is an [operation](${REF}#operations) with its own parameters, listed below beside the [standard ones](${pageOf('operation', 'ptp').href}).`
            : `Slate names ${codes}: ${shown}. It ${{ out: 'returns data', in: 'sends data', none: 'has no data phase' }[one]}, and is an [operation](${REF}#operations) like the [standard ones](${pageOf('operation', 'ptp').href}).`
    }
    function otherBrandUse(page: DefinitionPage): string {
        const brand = brandName(page.brand)
        const a = /^[AEIOU]/.test(brand) ? 'an' : 'a'
        const them = page.entries.length === 1 ? 'it' : 'them'
        const one = page.entries.length === 1
        return `${brand} has no driver in Slate: ${a} ${brand} camera opens with the standard driver, which never sends ${them}. To send ${one ? 'it' : 'one'} to ${a} ${brand} camera yourself, use [\`protocolSession(camera)\`](${CAMERA}#protocol-access). ${one ? 'It has not' : page.entries.length === 2 ? 'Neither has' : `None of the ${page.entries.length} has`} been checked on ${a} ${brand} camera; [Other brands](/slate/getting_started/camera-compatibility#other-brands) says what one can do.`
    }

    function intro(page: DefinitionPage): string {
        const count = page.entries.length
        const brand = brandName(page.brand)
        const vendor = page.brand !== 'ptp'
        const standardPage = pageOf(page.kind, 'ptp')
        const overrides = page.entries.filter(entry => standard(page.kind, def => def.code === entry.def.code)).length
        const protocol = `[\`protocolSession(camera)\`](${CAMERA}#protocol-access)`
        const kindLink = `[${KINDS[page.kind].one}](${REF}#${page.kind === 'response' ? 'responses' : KINDS[page.kind].plural})`
        const lines: string[] = []
        const unused = vendor && !dedicated.has(page.brand)
            ? `Slate has no ${brand} driver: ${/^[AEIOU]/.test(brand) ? 'an' : 'a'} ${brand} camera runs on the standard driver, which never sends these. They are defined so that you can use them through ${protocol} and so that logs show their names. None has been checked on a camera. What ${/^[AEIOU]/.test(brand) ? 'an' : 'a'} ${brand} camera can do is under [Other brands](/slate/getting_started/camera-compatibility#other-brands).`
            : undefined
        switch (page.kind) {
            case 'property':
                lines.push(
                    vendor
                        ? `${page.part ? `${count} more` : `The ${count}`} device properties Slate defines for ${brand} cameras${page.part ? `, beside the [main ${brand} list](${pageOf('property', page.brand).href})` : ''}${overrides ? `: ${brand}'s own codes, and ${overrides} standard ${overrides === 1 ? 'code' : 'codes'} ${brand} gives its own values` : ''}.${PART_NOTES[`${page.brand}:${page.part}`] ?? ''} A device ${kindLink} is one numbered value on the camera, such as ISO or battery level.`
                        : `The ${count} device properties of the PTP standard, as Slate decodes them. A device ${kindLink} is one numbered value on the camera, such as ISO or battery level; a camera lists the ones it has in [DeviceInfo](${REF}/datasets/device-info-dataset).`
                )
                lines.push(
                    unused ??
                        `Slate's [settings](/slate/getting_started/controls) read and write these for you: an entry's **Camera API** line names the setting that uses it. To read or write one directly, use ${protocol}.`
                )
                break
            case 'operation':
                lines.push(
                    unused
                        ? otherBrandOperations(page)
                        : vendor
                        ? `The ${count} operations Slate defines for ${brand} cameras, beside the [standard ones](${standardPage.href}). An ${kindLink} is one command the computer sends the camera: a code, up to five parameters, an optional data phase, then a [response code](${REF}/response-definitions).`
                        : `The ${count} operations of the PTP standard that Slate defines, with the MTP object-property queries. An ${kindLink} is one command the computer sends the camera: a code, up to five parameters, an optional data phase, then a [response code](${REF}/response-definitions).`
                )
                lines.push(unused ? otherBrandUse(page) : `[\`Camera\`](${CAMERA}) methods send the ones they need for you: an entry's **Camera API** line names the method it serves. To send one yourself, use ${protocol}.`)
                break
            case 'event':
                lines.push(
                    vendor
                        ? `The ${count} events Slate defines for ${brand} cameras, beside the [standard ones](${standardPage.href}). An ${kindLink} is a message the camera sends on its own, with up to three parameters, when something changes.`
                        : `The ${count} events of the PTP standard. An ${kindLink} is a message the camera sends on its own, with up to three parameters, when something changes: a new file, a changed setting, a card removed.`
                )
                lines.push(`Slate turns them into two [\`Camera\` events](${CAMERA}#events), \`settingsChanged\` and \`mediaAdded\`, so you rarely handle these codes yourself.`)
                break
            case 'response':
                lines.push(
                    vendor
                        ? `The ${count} ${count === 1 ? 'response code' : 'response codes'} ${brand} cameras add to the [standard ones](${standardPage.href}). A ${kindLink} ends every operation and says how it went.`
                        : `The ${count} response codes of the PTP standard. A ${kindLink} ends every operation and says how it went: \`OK\` (\`0x2001\`), or the reason it did not happen.`
                )
                lines.push(`[\`Camera\`](${CAMERA}#errors) methods read these for you and throw one of Slate's errors when the camera refuses. ${protocol} returns the code as \`reply.code\`.`)
                break
            case 'format':
                lines.push(
                    vendor
                        ? `The ${count} object formats ${brand} cameras add to the [standard ones](${standardPage.href}). A ${kindLink} code says what kind of file an object on the card is.`
                        : `The ${count} object formats of the PTP standard. A ${kindLink} code says what kind of file an object on the card is: a JPEG, a movie, a folder. It is the \`objectFormat\` of an [ObjectInfo](${REF}/datasets/object-info-dataset) and the [ObjectFormatCode](${REF}#objectformatcode) filter of GetObjectHandles.`
                )
                break
            case 'datatype':
                lines.push(
                    `The ${count} datatype codes of the PTP standard. A [datatype](${REF}#datatypes) code says how a value is laid out in bytes; every [device property](${REF}/property-definitions) names one, and a [DevicePropDesc](${REF}/datasets/device-prop-desc-dataset) carries it as \`dataType\`.`
                )
                lines.push(`Integers are in the transport's byte order (little-endian over USB). An array is a \`uint32\` count followed by that many elements. A string is one length byte (characters, counting the terminator) followed by UTF-16 code units, at most 254 characters.`)
                break
        }
        let out = lines.join('\n\n') + '\n\n'
        if (page.registryExport) {
            const example = (page.entries.find(entry => cameraApi(entry)) ?? page.entries.find(entry => entry.def.name !== 'Undefined') ?? page.entries[0]!).def
            const member = /^[A-Za-z_$][\w$]*$/.test(example.name) ? `.${example.name}` : `['${example.name}']`
            out += `\`\`\`typescript\nimport { ${page.registryExport} } from '@darkgrade/slate/protocol'\n\n${page.registryExport}${member}.code // ${hex(example.code)}\n\`\`\`\n\n`
        }
        const others = siblings(page)
        if (others.length && page.kind !== 'datatype')
            out += `**Other ${KINDS[page.kind].plural}** ${others.map(other => `[${other.title.replace(new RegExp(` ${KINDS[page.kind].plural}$`), '')}](${other.href})`).join(' · ')}\n\n`
        return out
    }
    // ----- what a search result shows: the brand, "PTP", the kind of code, and real codes -----------------
    const SEARCH_KIND: Record<Kind, string> = { property: 'device property', operation: 'operation', event: 'event', response: 'response', format: 'object format', datatype: 'datatype' }
    const SEARCH_DETAIL: Record<Kind, string> = {
        property: ', with datatype, access and values',
        operation: ', with parameters and data phase',
        event: ', with what each means and carries',
        response: ' and what each means',
        format: ', by kind of file',
        datatype: ' and how each lays a value out in bytes',
    }
    const searchKind = (page: DefinitionPage) => (page.part ? `${page.part.replace(/-/g, ' ')} property` : SEARCH_KIND[page.kind])
    /** The page's heading, the noun phrase its search title starts with: "Sony PTP operation codes". */
    function pageHeading(page: DefinitionPage): string {
        if (page.kind === 'datatype') return 'PTP datatype codes'
        // Canon's codes are those of its EOS protocol, the name they are searched by.
        return `${page.brand === 'canon' ? 'Canon EOS' : brandName(page.brand)} PTP ${searchKind(page)} codes`.replace('Standard PTP PTP', 'Standard PTP')
    }
    function searchTitle(page: DefinitionPage): string {
        if (page.kind === 'datatype') return 'PTP datatype codes'
        if (page.kind === 'response' && page.brand === 'ptp') return 'PTP response codes and what they mean'
        const base = pageHeading(page)
        const { low, high, oneBlock } = span(page)
        const tag =
            page.brand === 'ptp' && page.kind === 'operation'
                ? 'ISO 15740'
                : page.entries.length > 1 && page.entries.every(entry => entry.def.name.startsWith('SDIO_'))
                  ? 'SDIO'
                  : undefined
        const range = oneBlock && page.entries.length > 1 ? `${hex(low)}–${hex(high)}` : undefined
        const full = `${base} (${[tag, range].filter(Boolean).join(', ')})`
        // With " | Darkgrade Docs" after it, a title of 46 characters or fewer is shown whole.
        return tag || range ? (full.length <= 46 ? full : tag ? `${base} (${tag})` : base) : base
    }
    function searchDescription(page: DefinitionPage): string {
        const count = page.entries.length
        const label = page.brand === 'ptp' ? (page.kind === 'datatype' ? 'PTP' : 'standard PTP') : `${brandName(page.brand)} PTP`
        const unused = page.brand !== 'ptp' && !dedicated.has(page.brand)
        const { low, high } = span(page)
        const codes = count === 1 ? `one ${label} ${searchKind(page)} code` : `${count} ${label} ${searchKind(page)} codes`
        const range = count > 1 && page.kind !== 'datatype' ? ` (${hex(low)}–${hex(high)})` : ''
        const lead = `The ${codes}${unused ? ' Slate names' : ''}${range}${count === 1 ? SEARCH_DETAIL[page.kind].replace('each', 'it') : SEARCH_DETAIL[page.kind]}`
        const examples = page.entries.filter(entry => entry.def.code !== 0 && !/^undef(ined)?$/i.test(entry.def.name)).map(entry => `${entry.def.name} ${hex(entry.def.code)}`)
        const tail = unused ? ` Slate's standard driver never sends ${count === 1 ? 'it' : 'them'}.` : ''
        // As many of the first three entries as fit, then the same with the closing sentence a short page needs.
        const candidates: string[] = []
        for (const shown of [3, 2, 1]) {
            const more = count - Math.min(shown, examples.length)
            const names = examples.slice(0, shown)
            if (more > 0) candidates.push(`${lead}: ${names.join(', ')} and ${more} more.`)
            candidates.push(`${lead}: ${more > 0 ? names.join(', ') : list(names)}.`)
        }
        const only = count === 1 ? ` ${sentence(uncited(page.entries[0]!.def.description))}` : ''
        const closing = only || tail || ' Generated from the definitions Slate runs with.'
        return described(page.page, fitted([...candidates, ...candidates.map(text => text + closing)], page.page))
    }

    function renderDefinitionPage(page: DefinitionPage): string {
        let out = frontmatter({
            title: pageHeading(page),
            seoTitle: searchTitle(page),
            sidebarTitle: page.kind === 'datatype' ? page.title : `${brandName(page.brand).replace('Standard PTP', 'Standard')}${page.part ? ` ${page.part.replace(/-/g, ' ')}` : ''}`,
            description: searchDescription(page),
            eyebrow: 'For developers',
        })
        out += intro(page)
        // Two columns, so the table fits a phone: the name (as code, which may break there), then the code and what it is.
        const rows = page.entries.map(entry => [`[\`${entry.def.name}\`](#${entry.id})`, `\`${hex(entry.def.code)}\` ${sentence(cell(entry.def.description))}`])
        const index = table([capital(KINDS[page.kind].one.replace(' code', '')), 'Description'], rows)
        out += rows.length > 30 ? `<Accordion title=${quoted(`All ${rows.length} ${KINDS[page.kind].plural}`)}>\n\n${index}</Accordion>\n\n` : index
        for (const entry of page.entries) out += renderEntry(entry)
        return out + nameOnlyCodes(page)
    }

    // ----- codes Slate can name but not decode ------------------------------------------------------------
    function nameOnlyCodes(page: DefinitionPage): string {
        if (page.kind !== 'property' || page.part) return ''
        return `\0NAMES:${page.brand}\0`
    }
    const nameTables = new Map<string, string>()
    for (const [brand, [file, name]] of Object.entries({
        canon: ['vendors/canon/definitions/canon-property-names.ts', 'CANON_PROPERTY_NAMES'],
        sony: ['vendors/sony/definitions/sony-sdk-property-names.ts', 'SONY_SDK_PROPERTY_NAMES'],
    } as Record<string, [string, string]>)) {
        const path = join(SLATE, file)
        if (!existsSync(path)) continue
        const names = (await import(path))[name] as Record<number, string>
        const defined = new Set(allEntries.filter(entry => entry.kind === 'property' && (entry.brand === brand || entry.brand === 'ptp')).map(entry => entry.def.code))
        const rows = Object.entries(names)
            .map(([code, label]) => [Number(code), label] as const)
            .filter(([code]) => !defined.has(code))
            .sort((a, b) => a[0] - b[0])
            .map(([code, label]) => [`\`${hex(code)}\``, `\`${label}\``])
        if (rows.length === 0) continue
        nameTables.set(
            brand,
            `## Codes Slate names but does not decode\n\n` +
                `${capital(brand)} cameras report more properties than the ones above. Slate knows these ${rows.length} by name only: it labels them in diagnostics and leaves their values as raw numbers. A name here does not mean Slate can read, write or interpret the property.\n\n` +
                `<Accordion title=${quoted(`Named ${capital(brand)} property codes (${rows.length})`)}>\n\n${table(['Code', 'Name'], rows)}</Accordion>\n\n`
        )
    }

    // ----- setting views: a Camera setting that is one part of a wire property ---------------------------
    const viewTables = new Map<string, string>()
    for (const brand of BRAND_ORDER.slice(1)) {
        const path = join(SLATE, 'vendors', brand, 'control-views.ts')
        if (!existsSync(path)) continue
        const views = Object.values(await import(path)).filter((value: any) => isDefinition(value) && shapeKind(value) === 'property') as any[]
        const rows = views
            .sort((a, b) => a.code - b.code || a.name.localeCompare(b.name))
            .map(view => {
                const source =
                    allEntries.find(entry => entry.kind === 'property' && entry.brand === brand && entry.def.code === view.code) ??
                    standard('property', def => def.code === view.code)
                const key = `${brand}:${view.name}`
                const links = [...new Set((users.get(key) ?? []).map(termLink).filter(Boolean))]
                if (links.length) matched.add(key)
                const what = cell(view.description.replace(/\s*\(from[^)]*\)/, '').replace(/[.,]$/, ''))
                return [`\`${view.name}\``, `${what}: part of ${source ? link(source) : 'property'}, \`${hex(view.code)}\`.${links.length ? ` Used by the ${links.join(', ')}.` : ''}`]
            })
        if (rows.length === 0) continue
        viewTables.set(
            brand,
            `## Setting views\n\n` +
                `Some ${capital(brand)} settings are one part of a property, or two properties read together: the JPEG quality inside the still format, the frame rate inside the movie format. Slate names each such part as a view. A view is not on the wire: it carries the code of the property it is a part of, and Slate reads and writes that property. You see a view's name as \`source.name\` in [\`getCapabilities()\`](${CAMERA}#getcapabilities) and in diagnostics.\n\n` +
                table(['View', 'What it is'], rows)
        )
    }

    for (const page of pages) {
        const content = renderDefinitionPage(page).replace(/\0NAMES:(\w+)\0/, (_, brand) => (viewTables.get(brand) ?? '') + (nameTables.get(brand) ?? ''))
        write(page.page, content)
        console.log(`${page.page}: ${page.entries.length} ${KINDS[page.kind].plural}`)
    }
    const strayNotes = Object.keys(PTP_NOTES).filter(key => !notesUsed.has(key))
    if (strayNotes.length) throw new Error(`ptp-notes.ts: no definition for ${strayNotes.join(', ')}`)

    // ----- datasets ----------------------------------------------------------------------------------------
    const FIELD_LINKS: Record<string, string> = {
        storageID: `${REF}#storageid`,
        parentObject: `${REF}#objecthandle`,
        objectFormat: `${REF}/format-definitions`,
        thumbFormat: `${REF}/format-definitions`,
        dataType: `${REF}/datatype-definitions`,
        devicePropertyCode: `${REF}#devicepropcode`,
        operationsSupportedRaw: `${REF}/operation-definitions`,
        eventsSupportedRaw: `${REF}/event-definitions`,
        devicePropertiesSupported: `${REF}/property-definitions`,
        captureFormats: `${REF}/format-definitions`,
        imageFormatsRaw: `${REF}/format-definitions`,
    }
    /** The wire type of each field, where the codec's own source states it in one of two plain forms. */
    function wireTypes(text: string): Map<string, string> {
        const wire = new Map<string, string>()
        const arrays = new Map([...text.matchAll(/const (\w+) = new ArrayCodec\(this\.registry, (\w+)\)/g)].map(match => [match[1]!, `array of ${match[2]}`]))
        for (const match of text.matchAll(/(\w+)\.encode\(value\.(\w+)\)/g)) wire.set(match[2]!, arrays.get(match[1]!) ?? match[1]!)
        for (const match of text.matchAll(/\['(\w+)', '(u?int(?:8|16|32|64)|string)'\]/g)) wire.set(match[1]!, match[2]!)
        return wire
    }
    /**
     * `summary` is the page's first sentence. `search` is its search description where the summary alone would not
     * say which operation or property carries the dataset: `{by}` is replaced with those, name and code, from the
     * definitions that use its codec.
     */
    const DATASET_NOTES: Record<string, { summary: string; body?: string; search?: string }> = {
        'canon-event-data-dataset': {
            summary: 'The records a Canon EOS camera queues for the computer: changed properties, the values each now accepts, and new files.',
            search: 'What Canon EOS {by} returns: a list of records, each a size, an event code and its payload, such as a changed property or a new file.',
            body: 'Each record starts with a `uint32` size and a `uint32` event code, unlike a USB event container. `rawData` keeps the complete body of a record, including fields whose meaning is not known.',
        },
        'canon-extended-device-info-dataset': {
            summary: 'What a Canon EOS camera supports beyond its standard DeviceInfo: its event codes, property codes and remote modes.',
            search: 'What Canon EOS {by} returns: a header word, then the event codes, property codes and remote modes the camera supports.',
        },
        'canon-image-format-dataset': {
            summary: 'A Canon photo format: one file type, or a RAW and a JPEG recorded together, each with its size and compression.',
            search: 'The value of the Canon EOS properties {by}: one or two entries, each JPEG or RAW with a size and compression, read as a label such as RAW+L.',
        },
        'canon-live-view-dataset': {
            summary: 'One Canon EOS live view frame: its JPEG picture and the segments sent around it, such as the focus frames.',
            search: 'What Canon EOS {by} returns for one live view frame: the JPEG picture and the length-prefixed segments around it, such as focus frames.',
        },
        'canon-movie-format-dataset': {
            summary: 'One Canon recording format: its resolution, frame rate, container (MOV or MP4) and compression.',
            search: 'The value of the Canon EOS property {by}: one recording format with its resolution, frame rate, container (MOV or MP4) and compression.',
            body: 'A combination Slate cannot name keeps its complete wire record in `wireValues`.',
        },
        'canon-movie-record-dataset': {
            summary: 'The recording format of current EOS R cameras: a 32-byte record naming frame size, frame rate, container and compression.',
            search: 'The value of the Canon EOS R property {by}: a 32-byte record of eight uint32 fields naming frame size, frame rate, container and compression.',
            body: 'The record is eight `uint32` fields, the first its own length (32). A field Slate cannot name keeps its number.',
        },
        'nikon-event-list-dataset': {
            summary: 'The events a Nikon camera has queued for the computer, each an event code and one parameter.',
            search: 'What Nikon {by} returns: a uint16 count, then that many queued events, each a uint16 event code and a uint32 parameter.',
        },
        'nikon-live-view-dataset': {
            summary: 'The header of one Nikon live view frame: picture and display sizes, focus state, the AF frame, and video time and audio levels while recording.',
            search: 'What Nikon {by} returns with each live view JPEG: picture and display sizes, focus state, the AF frame, and video time and audio levels.',
            body: 'The JPEG follows this header in the same data phase.',
        },
        'sdi-ext-device-info-dataset': {
            summary: 'What a Sony camera supports: its protocol version, then its property codes and control codes.',
            search: 'What Sony {by} returns in the connect handshake: the protocol version (300 is 3.00), then the camera\'s property codes and control codes.',
        },
        'sdi-ext-device-prop-info-dataset': {
            summary: 'A standard DevicePropDesc with Sony\'s flags and its two value lists: the values the camera accepts now, and every value it can report.',
            search: 'How Sony describes one property in {by}: a DevicePropDesc with an enabled flag and two value lists, accepted now and all it can report.',
            body: 'Slate offers the choices of the first list when the camera sends it: a value that is only in the second is one the camera reports but ignores when written.',
        },
        'device-info-dataset': {
            summary: 'What a camera says about itself: its model, firmware version, and the operations, events, properties and formats it supports.',
            body: 'Slate reads it when it connects, to choose a driver and to know what the camera can do. Each list of codes comes back twice: the raw numbers, and the names Slate has for them (`Unknown_0x…` for a code it has no definition for).',
        },
        'device-prop-desc-dataset': {
            summary: 'One device property described in full: its datatype, access, current and default value, and the values the camera accepts now.',
            body:
                'On the wire it is the property code (`uint16`; `uint32` in Nikon\'s GetDevicePropDescEx), the datatype (`uint16`), the access flag (`uint8`: 0 read only, 1 read and write), the factory default and current value (each in the property\'s datatype), then a form flag (`uint8`): 0 for no form, 1 for a range (minimum, maximum, step), 2 for an enumeration (a `uint16` count, then that many values).\n\n' +
                'Slate decodes the current value and each allowed value with the property\'s own codec. A value the codec does not know keeps its raw number and is marked unrecognized, so one new firmware value never breaks the whole descriptor.',
        },
        'object-info-dataset': {
            summary: 'One object on the card described: its format, size, pixel dimensions, file name, capture date and parent folder.',
            body: 'An object is a file or a folder, addressed by its [ObjectHandle](' + REF + '#objecthandle). `objectCompressedSize` is `0xffffffff` for a file of 4 GiB or more, whose real size needs a 64-bit query.',
        },
        'storage-info-dataset': {
            summary: 'One store described (a memory card): its capacity, free space in bytes and in images, and its label.',
            body: 'A store is addressed by its [StorageID](' + REF + '#storageid).',
        },
        'variable-value-codec': {
            summary: 'A value whose layout depends on a datatype code, as the default, current and allowed values of a DevicePropDesc are.',
            body: 'Slate keeps the decoded value and the exact bytes it came from.',
        },
        'sony-live-view-dataset': {
            summary: 'One Sony live view frame: its JPEG picture and, when the camera sends it, the focus-frame data that goes with it.',
            search: 'One Sony live view frame, read with {by} on handle 0xffffc002: its JPEG picture and, when the camera sends it, its focus-frame data.',
            body: 'Sony serves live view as an object: [GetObject](' + REF + '/operation-definitions#getobject-0x1009) on the fixed [ObjectHandle](' + REF + '#objecthandle) `0xffffc002` returns this dataset. It starts with two pairs of `uint32` (an offset from the start of the dataset, then a size): the first pair finds the JPEG, the second the focus-frame data.',
        },
        'sony-osd-image-dataset': {
            summary: 'The Sony on-screen display as a picture, and where it sits over the live view frame.',
            body: 'The camera returns it once [OsdImageMode](' + REF + '/vendors/sony/sony-property-definitions#osdimagemode-0xd207) is on. It starts with two pairs of `uint32` (an offset from the start of the dataset, then a size): the first pair finds the PNG, the second its placement.',
        },
    }
    // These two are read by a function, not by an operation's data codec, so no definition names them: said here.
    const READ_BY: Record<string, [brand: string, kind: Kind, name: string][]> = {
        'sony-live-view-dataset': [['ptp', 'operation', 'GetObject']],
        'sony-osd-image-dataset': [['sony', 'operation', 'SDIO_GetOsdImage']],
    }
    for (const dataset of datasets)
        for (const [brand, kind, name] of READ_BY[datasetName(dataset.file)] ?? []) {
            const entry = allEntries.find(candidate => candidate.brand === brand && candidate.kind === kind && candidate.def.name === name)
            if (!entry) throw new Error(`${datasetName(dataset.file)}: no ${brand} ${kind} ${name}`)
            dataset.usedBy.add(link(entry))
        }
    for (const dataset of datasets) {
        const note = DATASET_NOTES[datasetName(dataset.file)]
        const brand = dataset.brand === 'ptp' ? '' : `${capital(dataset.brand)} `
        const main = dataset.title
        const users = [...dataset.usedBy]
        const words = `${brand}${datasetName(dataset.file).replace(/^(canon|nikon|sony)-/, '').replace(/-(dataset|codec)$/, '').replace(/^sdi-ext/, 'extended').replace(/-/g, ' ').replace(/\bosd\b/, 'on-screen display').replace(/ data$/, '').replace(/device prop info$/, 'device property')}`
        const doc = dataset.declared.interfaces.find(declared => declared.name === main)?.doc
        const summary = note?.summary ?? doc ?? `${words} data.`
        const named = `${dataset.brand !== 'ptp' && !main.toLowerCase().startsWith(dataset.brand) ? `${capital(dataset.brand)} ` : ''}${main}`
        // What carries the dataset, as a search result names it: "GetDeviceInfo (0x1001)".
        const carriers = users.map(user => /^\[([^\]]+)\]\([^)]*-(0x[0-9a-f]+)\)$/.exec(user)).filter(Boolean).map(match => `${match![1]} (${match![2]})`)
        const first = sentence(summary.split(/(?<=[.!?])\s+/)[0]!.replace(/`/g, '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1'))
        const carried = carriers.length ? ` ${users[0]!.includes('property-definitions') ? 'The value of' : 'Returned by'} ${list(carriers)}.` : ''
        if (note?.search && !carriers.length) throw new Error(`${dataset.page}: nothing carries this dataset`)
        // "PTP DeviceInfo dataset (GetDeviceInfo 0x1001)", "Canon PTP event dataset (CanonGetEventData 0x9116)":
        // what carries it is named where the title stays short enough to be shown whole.
        const searchBase = dataset.brand === 'ptp' ? `PTP ${named} dataset` : `${capital(dataset.brand)} PTP ${words.slice(dataset.brand.length + 1)} dataset`
        const searchCarrier = carriers.length === 1 ? ` (${carriers[0]!.replace(/[()]/g, '')})` : ''
        const searchDatasetTitle = searchCarrier && searchBase.length + searchCarrier.length <= 50 ? searchBase + searchCarrier : searchBase.length <= 32 ? `${searchBase}: fields and types` : searchBase
        let out = frontmatter({
            // A vendor dataset is titled in words: its interface name is one long word, wider than a phone's heading.
            title: dataset.brand === 'ptp' ? `${named} dataset` : `${words} dataset`,
            seoTitle: searchDatasetTitle,
            sidebarTitle: named,
            // What the dataset is and which operation or property carries it, with its code.
            description: described(
                dataset.page,
                fitted(
                    [
                        ...(note?.search ? [note.search.replace('{by}', list(carriers)), note.search.replace('{by}', carriers[0]!)] : []),
                        `${first}${carried}`,
                        first,
                        `${first} Fields and types as Slate decodes them.`,
                    ],
                    dataset.page
                )
            ),
            eyebrow: 'For developers',
        })
        // The page shows its description under the title: the body carries only what follows that first sentence.
        const rest = summary.split(/(?<=[.!?])\s+/).slice(1).join(' ')
        if (rest) out += `${sentence(prose(rest))}\n\n`
        if (note?.body) out += `${note.body}\n\n`
        out += `Slate decodes this [dataset](${REF}#datasets) into the \`${main}\` object below.\n\n`
        if (users.length) out += `**Used by** ${users.join(', ')}\n\n`
        const wire = wireTypes(dataset.declared.text)
        const ordered = [...dataset.declared.interfaces].sort((a, b) => Number(b.name === main) - Number(a.name === main))
        for (const declared of ordered) {
            out += `## ${declared.name}\n\n`
            if (declared.doc && declared.doc !== summary) out += `${sentence(prose(declared.doc))}\n\n`
            const rows = declared.fields.map(field => {
                const target = declared.name === main ? FIELD_LINKS[field.name] : undefined
                const linked = [...field.type.matchAll(/\b[A-Z]\w+\b/g)].map(match => match[0]).find(name => datasetOfInterface.has(name) && name !== declared.name)
                const linkedPage = linked ? datasetOfInterface.get(linked)! : undefined
                const see = linkedPage ? ` See [${linked}](${linkedPage === dataset ? `#${linked!.toLowerCase()}` : `${linkedPage.href}#${linked!.toLowerCase()}`}).` : ''
                const onWire = declared.name !== main ? '' : wire.has(field.name) ? ` On the wire: ${wire.get(field.name)!.replace(/\w+$/, baseLabel)}.` : /Decoded$/.test(field.name) ? ' Added by Slate.' : ''
                const notes = `${field.doc ? ` ${sentence(cell(field.doc))}` : ''}${onWire}${see}`.trim()
                return [
                    (target ? `[\`${field.name}\`](${target})` : `\`${field.name}\``) + (field.optional ? '<br />optional' : ''),
                    `${code(field.type)}${notes ? `<br />${notes}` : ''}`,
                ]
            })
            out += table(['Field', 'Type'], rows)
        }
        const codecs = dataset.declared.classes.filter(declared => declared.heritage)
        if (codecs.length)
            out += `## Codec\n\n${codecs.map(declared => `\`${declared.name}\` decodes ${declared.value ? code(declared.value, false) : 'this dataset'}${declared.doc && (!note || note.search) ? `. ${sentence(prose(declared.doc.split(/(?<=[.!?])\s+/).filter(part => !/\b[\w-]+\.ts\b/.test(part)).join(' ')))}` : '.'}`).join('\n\n')}\n\n`
        write(dataset.page, out)
        console.log(`${dataset.page}: ${dataset.declared.interfaces.length} structures`)
    }

    // ----- types -------------------------------------------------------------------------------------------
    // A registry entry named in a description or an example: looked up, so its code is the registry's.
    const example = (kind: Kind, name: string): Entry => {
        const entry = standard(kind, def => def.name === name)
        if (!entry) throw new Error(`types: no standard ${kind} ${name}`)
        return entry
    }
    const coded = (entry: Entry) => `${entry.def.name} (${hex(entry.def.code)})`
    const linked = (entry: Entry) => `${link(entry)} (\`${hex(entry.def.code)}\`)`
    const plain = (label: string) => label.replace(/\[(`?[^\]`]+`?)\]\([^)]*\)/g, '$1')
    const PROTOCOL = '/slate/guides/protocol'
    const getDeviceInfo = example('operation', 'GetDeviceInfo')
    const getObjectHandles = example('operation', 'GetObjectHandles')
    const whiteBalance = example('property', 'WhiteBalance')
    const objectAdded = example('event', 'ObjectAdded')
    const ok = example('response', 'OK')
    const deviceBusy = example('response', 'DeviceBusy')
    const uint16 = example('datatype', 'UINT16')
    const jpeg = example('format', 'EXIF_JPEG')
    const handleParameters: any[] = getObjectHandles.def.operationParameters.filter(Boolean)
    const whiteBalanceCodec = codecInfo(whiteBalance.def.codec, 'ptp')!.label
    const parameterWords = (parameter: any) => `\`${parameter.name}\` (${plain(codecInfo(parameter.codec, 'ptp')?.label ?? '')}, ${parameter.required ? 'required' : `optional${parameter.defaultValue !== undefined ? `, default \`${parameter.defaultValue}\`` : ''}`})`
    /**
     * `summary` is the search description (90 characters or more, with a code from the registry). `use` is the
     * paragraph on where the type is used, ending with one definition from the registry as its example.
     */
    const TYPE_NOTES: Record<string, { title: string; seoTitle: string; summary: string; use: string }> = {
        operation: {
            title: 'Operation types',
            seoTitle: 'PTP operation definition types in Slate (TypeScript)',
            summary: `The TypeScript shape of a PTP operation definition in Slate: code, data direction, data codec and up to five parameters each way, as in ${coded(getDeviceInfo)}.`,
            use:
                `Every entry on an operation page of this reference is one \`OperationDefinition\`, and [\`session.send()\`](${PROTOCOL}#send-an-operation) takes one as its first argument. \`dataDirection\` says whether the operation has a data phase: \`'none'\` for no data, \`'in'\` when the computer sends data to the camera, \`'out'\` when the camera sends data back. \`dataCodec\` decodes that data; without one, \`send\` returns the bytes. Parameters travel by position, so the order of \`operationParameters\` and \`responseParameters\` is their order on the wire; each is a [ParameterDefinition](${REF}/types/parameter). \`OperationCode\` is a plain \`number\`.\n\n` +
                `For example, ${linked(getDeviceInfo)} is defined with \`dataDirection: '${getDeviceInfo.def.dataDirection}'\`, no parameters, and a \`dataCodec\` that decodes the ${codecInfo(getDeviceInfo.def.dataCodec, 'ptp')!.label}.`,
        },
        property: {
            title: 'Property types',
            seoTitle: 'PTP device property definition types in Slate',
            summary: `The TypeScript shape of a PTP device property definition in Slate: code, datatype, access and the codec that decodes its value, as in ${coded(whiteBalance)}.`,
            use:
                `Every entry on a property page of this reference is one \`PropertyDefinition\`, and [\`session.get()\` and \`session.set()\`](${PROTOCOL}#read-and-write-properties) each take one. \`datatype\` is the [datatype code](${REF}/datatype-definitions) the value has on the wire. \`access\` is \`'Get'\` for a property that can only be read and \`'GetSet'\` for one that can also be written: \`session.set()\` does not compile for a read-only definition. \`codec\` turns the wire value into what you read, a number or a name from an enumeration. \`PropertyAccess\` is the union of those two access values, and \`DevicePropCode\` is a plain \`number\`.\n\n` +
                `For example, ${linked(whiteBalance)} has \`datatype\` \`${hex(whiteBalance.def.datatype)}\` (${uint16.def.code === whiteBalance.def.datatype ? link(uint16) : 'its datatype'}), \`access: '${whiteBalance.def.access}'\`, and a codec that reads it as an ${whiteBalanceCodec}.`,
        },
        event: {
            title: 'Event types',
            seoTitle: 'PTP event definition types in Slate (TypeScript)',
            summary: `The TypeScript shape of a PTP event definition and its parameters, as in ${coded(objectAdded)}, and the small event emitter Slate uses in Node and browsers.`,
            use:
                `Every entry on an event page of this reference is one \`EventDefinition\`, and [\`session.on()\` and \`session.off()\`](${PROTOCOL}#listen-to-raw-events) take one with a handler. \`parameters\` holds up to three \`EventParameter\`s in the order the camera sends them, each with the codec that decodes it; the handler receives the decoded parameters. \`EventEmitter\` has nothing to do with PTP codes: it is the emitter Slate uses so that the same code runs in Node.js and in a browser. Most code never handles an \`EventDefinition\`: Slate turns the events it needs into the two [\`Camera\` events](/slate/guides/events), \`settingsChanged\` and \`mediaAdded\`.\n\n` +
                `For example, ${linked(objectAdded)} is defined with ${objectAdded.def.parameters.filter(Boolean).length === 1 ? 'one parameter' : `${objectAdded.def.parameters.filter(Boolean).length} parameters`}: ${list(objectAdded.def.parameters.filter(Boolean).map((parameter: any) => `\`${parameter.name}\``))}.`,
        },
        format: {
            title: 'Format types',
            seoTitle: 'PTP object format definition types in Slate',
            summary: `The TypeScript shape of a PTP object format definition in Slate: a code, a name, a description and a category, as in ${coded(jpeg)}.`,
            use:
                `Every entry on a format page of this reference is one \`FormatDefinition\`. A camera reports format codes in two places: as the \`objectFormat\` of an [ObjectInfo](${REF}/datasets/object-info-dataset), and in the capture and image formats of its [DeviceInfo](${REF}/datasets/device-info-dataset). \`category\` sorts every code into \`'image'\`, \`'video'\`, \`'audio'\`, \`'non-image'\` or \`'other'\`, so code that lists a card can tell a photo from a clip without knowing each code. A \`FormatDefinition\` has no codec: on the wire a format code is a \`uint16\`, as \`objectFormat\` and \`thumbFormat\` are in an ObjectInfo, and Slate adds its name beside it as \`objectFormatDecoded\`.\n\n` +
                `For example, ${linked(jpeg)} has \`category: '${jpeg.def.category}'\` and the description "${prose(jpeg.def.description)}".`,
        },
        response: {
            title: 'Response types',
            seoTitle: 'PTP response code definition types in Slate',
            summary: `The TypeScript shape of a PTP response code definition in Slate: a code, a name and a description, as in ${coded(ok)} and ${coded(deviceBusy)}.`,
            use:
                `Every entry on a response page of this reference is one \`ResponseDefinition\`: the code, its name and a sentence on what it means, nothing more. A camera ends every operation with one of these codes. [\`session.send()\`](${PROTOCOL}#send-an-operation) returns it as \`code\` without throwing, so you compare it yourself. When a \`Camera\` method is refused, the error's [\`cause\`](/slate/guides/errors#read-the-cause) is a \`PTPResponseError\` with the same number in \`code\`. Slate's logs look a code up among the maker's responses and the standard ones, and print the name with the code. \`ResponseCode\` is a plain \`number\`.\n\n` +
                `For example, ${linked(ok)} means the operation was done, and ${linked(deviceBusy)} is logged as \`${coded(deviceBusy)}\`.`,
        },
        datatype: {
            title: 'Datatype types',
            seoTitle: 'PTP datatype definition types in Slate (TypeScript)',
            summary: `The TypeScript shape of a PTP datatype definition in Slate: a code and the codec that reads and writes values of that type, as in ${coded(uint16)}.`,
            use:
                `Every entry on the [Datatypes](${REF}/datatype-definitions) page is one \`DatatypeDefinition\`. A [device property](${REF}/types/property) names its datatype by \`code\`, and a [DevicePropDesc](${REF}/datasets/device-prop-desc-dataset) carries the same code as \`dataType\`: that is how Slate knows how many bytes the current value, the default and each allowed value take. \`codec\` reads and writes one value of the type: an integer of a fixed width, an array of them, or a string. The type parameter \`T\` is what a value decodes to in TypeScript: a number, a bigint, a string, or an array of one of them. \`DatatypeCode\` is a plain \`number\`.\n\n` +
                `For example, ${linked(uint16)} has a codec that reads ${plain(codecInfo(uint16.def.codec, 'ptp')!.label)}, and ${link(whiteBalance)} names it as its \`datatype\`.`,
        },
        parameter: {
            title: 'Parameter types',
            seoTitle: 'PTP operation parameter types in Slate (TypeScript)',
            summary: `The TypeScript shape of one PTP operation or response parameter in Slate: name, codec, whether it is required and its default, as in ${coded(getObjectHandles)}.`,
            use:
                `An [OperationDefinition](${REF}/types/operation) holds up to five \`ParameterDefinition\`s for the operation and up to five for its response. \`name\` is the key you pass in the object given to [\`session.send()\`](${PROTOCOL}#send-an-operation), and the name a response parameter is listed under in this reference. \`codec\` encodes the value. \`required\` says whether \`send\` refuses to run without it; an optional parameter you leave out is sent as its \`defaultValue\`. \`description\` is the text this reference shows beside the parameter, and the type parameter \`T\` is what its codec takes: a number, a bigint or a string.\n\n` +
                `For example, ${linked(getObjectHandles)} has ${handleParameters.length} parameters: ${list(handleParameters.map(parameterWords))}.`,
        },
        codec: {
            title: 'Codec types',
            seoTitle: 'PTP codec types in Slate: enum, range, array, bitfield',
            summary: 'The codecs that turn PTP bytes into values and back in Slate: integers, strings, arrays, enumerations, ranges and bit flags.',
            use:
                `A property's \`codec\`, an operation's \`dataCodec\` and a parameter's \`codec\` are each a \`CodecDefinition\`. In this reference an entry's **Decoded as** line and its table of values are read from the codec the definition holds.\n\n` +
                `For example, ${linked(whiteBalance)} is decoded by an \`EnumCodec\`: an ${whiteBalanceCodec}, with a name for each value the standard defines.`,
        },
        'type-helpers': {
            title: 'Type helpers',
            seoTitle: 'PTP type helpers in Slate: OperationParams, EventParams',
            summary: 'TypeScript helpers that infer a PTP operation\'s parameter object, its reply and an event\'s parameters from their definitions in Slate.',
            use:
                `\`OperationParams\` types the object [\`session.send()\`](${PROTOCOL}#send-an-operation) takes: a required parameter becomes a required key and an optional one an optional key, each typed by its codec. \`OperationResponse\` types the reply: \`data\` is what the operation's \`dataCodec\` decodes, a \`Uint8Array\` when the camera sends data and the definition has no codec, and absent otherwise. \`EventParams\` types what a handler given to [\`session.on()\`](${PROTOCOL}#listen-to-raw-events) receives. These types work on a definition written \`as const\`, as every registry in Slate is.\n\n` +
                `For example, for ${linked(getObjectHandles)} \`OperationParams\` is an object with ${list(handleParameters.map((parameter: any) => `${parameter.required ? 'a required' : 'an optional'} \`${parameter.name}\``))}.`,
        },
    }
    if (!whiteBalanceCodec.startsWith('enumeration')) throw new Error('types: WhiteBalance is no longer an enumeration; choose another example')
    const typesDir = join(SLATE, 'ptp/types')
    for (const file of walk(typesDir, name => name.endsWith('.ts'))) {
        const name = datasetName(file)
        const declared = declarations(file)
        if (!declared.interfaces.length && !declared.aliases.length && !declared.classes.length) continue
        const note = TYPE_NOTES[name]
        if (!note) throw new Error(`types/${name}: add its note (title, search title, description, where it is used) to TYPE_NOTES`)
        let out = frontmatter({ title: note.title, seoTitle: note.seoTitle, sidebarTitle: capital(name.replace(/-/g, ' ')), description: described(`types/${name}`, fitted([note.summary], `types/${name}`)), eyebrow: 'For developers' })
        // What `@darkgrade/slate/protocol` re-exports whole can be imported; the rest is only in the source.
        const firstName = (declared.interfaces[0] ?? declared.aliases[0] ?? declared.classes[0])!.name
        const importable = starExports.has(`@ptp/types/${name}`)
        out +=
            `These are the TypeScript types in \`ptp/types/${name}.ts\` of Slate's source. ` +
            (name === 'type-helpers'
                ? `[\`protocolSession(camera)\`](${CAMERA}#protocol-access) uses them to type what \`send\` takes and returns and what an event handler receives.`
                : `Every definition in the [PTP reference](${REF}) is written with them.`) +
            (importable ? '' : ` \`@darkgrade/slate/protocol\` does not export them.`) +
            `\n\n`
        if (importable) out += `\`\`\`typescript\nimport type { ${firstName} } from '@darkgrade/slate/protocol'\n\`\`\`\n\n`
        out += `${note.use}\n\n`
        for (const item of declared.interfaces) {
            out += `## ${item.name}\n\n`
            if (item.doc) out += `${sentence(prose(item.doc))}\n\n`
            out += `\`\`\`typescript\n${wrapCode(item.text)}\n\`\`\`\n\n`
        }
        for (const item of declared.aliases) {
            out += `## ${item.name}\n\n`
            if (item.doc) out += `${sentence(prose(item.doc))}\n\n`
            out += `\`\`\`typescript\n${wrapCode(item.text)}\n\`\`\`\n\n`
        }
        for (const item of declared.classes) {
            out += `## ${item.name}\n\n`
            if (item.doc) out += `${sentence(prose(item.doc))}\n\n`
            if (item.heritage && !/^integerCodec/.test(item.heritage)) out += `Extends ${code(item.heritage, false)}.\n\n`
            if (item.methods.length) out += `\`\`\`typescript\n${item.methods.map(method => wrapMethod(method.replace(/\s+/g, ' '))).join('\n')}\n\`\`\`\n\n`
        }
        for (const item of declared.functions) {
            out += `## ${item.name}\n\n`
            if (item.doc) out += `${sentence(prose(item.doc))}\n\n`
            out += `\`\`\`typescript\n${wrapCode(item.signature)}\n\`\`\`\n\n`
        }
        write(`types/${name}`, out)
        console.log(`types/${name}`)
    }

    // ----- vendor ids --------------------------------------------------------------------------------------
    const vendorIds = await import(join(SLATE, 'ptp/definitions/vendor-ids.ts'))
    const vendorEntries = Object.entries(vendorIds.VendorIDs as Record<string, number>)
    const brandPages = (brand: string) => pages.filter(page => page.brand === brand)
    const vendorRows = vendorEntries.map(([key, id]) => {
        const brand = key === 'OM_DIGITAL' ? 'olympus' : key.toLowerCase()
        const order = Object.keys(KINDS)
        const links = brandPages(brand).sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || Number(!!a.part) - Number(!!b.part)).map(page => `[${capital(KINDS[page.kind].plural)}${page.part ? ` (${page.part})` : ''}](${page.href})`)
        return [`\`0x${id.toString(16).padStart(4, '0')}\`<br />\`VendorIDs.${key}\``, `${cell(vendorIds.getVendorName(id))}${links.length ? `<br />${links.join(' · ')}` : ''}`]
    })
    write(
        'vendor-ids',
        frontmatter({
            title: 'PTP USB vendor IDs',
            seoTitle: 'PTP USB vendor IDs: Sony, Canon, Nikon and more',
            sidebarTitle: 'Vendor IDs',
            description: described(
                'vendor-ids',
                fitted(
                    [3, 2].map(shown => `The ${vendorEntries.length} USB vendor IDs Slate recognises for PTP cameras, with each maker's reference pages: ${vendorEntries.slice(0, shown).map(([key, id]) => `${capital(key.toLowerCase())} 0x${id.toString(16).padStart(4, '0')}`).join(', ')} and ${vendorEntries.length - shown} more.`),
                    'vendor-ids'
                )
            ),
            eyebrow: 'For developers',
        }) +
            `The ${vendorEntries.length} USB vendor IDs Slate recognises. When a camera connects over USB, Slate reads its vendor ID to pick the maker's definitions; over [PTP/IP](/slate/getting_started/ptp-ip) there is no USB vendor ID, so you pass one as \`vendorId\` to [\`new Camera()\`](${CAMERA}#constructor).\n\n` +
            `Canon, Nikon and Sony cameras each have a driver of their own. A camera from another maker runs on the standard driver: \`Camera\` sends it standard PTP only, and the maker's operations are defined for [\`protocolSession(camera)\`](${CAMERA}#protocol-access) and for logs.\n\n` +
            `## Vendor ID mappings\n\n` +
            table(['Vendor ID', 'Maker and its pages'], vendorRows) +
            `\`\`\`typescript\nimport { VendorIDs } from '@darkgrade/slate/protocol'\n\nVendorIDs.SONY // 0x054c\n\`\`\`\n\n` +
            `An ID that is not in this table is treated as a standard PTP camera.\n`
    )
    console.log('vendor-ids')

    // ----- code lookup: every code by number ----------------------------------------------------------------
    // One page, not a page a code: a trace gives only a number, and a vendor number has a meaning per maker.
    const kindOrder = Object.keys(KINDS)
    const indexed = allEntries
        .filter(entry => entry.def.code !== 0 || entry.kind === 'datatype')
        .sort(
            (a, b) =>
                a.def.code - b.def.code ||
                BRAND_ORDER.indexOf(a.brand) - BRAND_ORDER.indexOf(b.brand) ||
                kindOrder.indexOf(a.kind) - kindOrder.indexOf(b.kind) ||
                a.def.name.localeCompare(b.def.name)
        )
    const codeIndexTotal = new Set(indexed.map(entry => entry.def.code)).size
    const codeIndexAliases = indexed.filter(entry => aliasesOf(entry).length).length
    /** The example of a libgphoto2 name: Canon's event read (`0x9116`), which a Canon session sends over and over. */
    const codeIndexAlias = (() => {
        const entry = indexed.find(candidate => candidate.brand === 'canon' && candidate.kind === 'operation' && candidate.def.code === 0x9116 && aliasesOf(candidate).length)
        if (!entry) throw new Error('code-index: Canon operation 0x9116 has no libgphoto2 name; choose another example')
        return { entry, alias: aliasesOf(entry)[0]! }
    })()
    /** Codes are read in blocks of 0x1000: a kind and whether it is the standard's or a maker's. */
    const blockOf = (code: number) => (code > 0xffff ? 0x10 : code >> 12)
    const blocks = [...new Set(indexed.map(entry => blockOf(entry.def.code)))]
    const kindWords = (kind: Kind, total: number) => (total === 1 ? KINDS[kind].one.replace(' code', '') : KINDS[kind].plural)
    const blockSections = blocks.map(block => {
        const entries = indexed.filter(entry => blockOf(entry.def.code) === block)
        const kinds = kindOrder.filter(kind => entries.some(entry => entry.kind === kind)) as Kind[]
        const makers = entries.some(entry => entry.brand === 'ptp') ? (entries.every(entry => entry.brand === 'ptp') ? 'standard' : 'standard and vendor') : 'vendor'
        const range = block === 0x10 ? 'Above 0xffff' : `${hex(block << 12)} to ${hex((block << 12) | 0xfff)}`
        const heading = `${range}: ${makers} ${list(kinds.map(kind => KINDS[kind].plural))}`
        const rows = entries.map(entry => [
            `\`${hex(entry.def.code)}\``,
            `${brandName(entry.brand).replace('Standard PTP', 'Standard')} ${KINDS[entry.kind].one.replace(' code', '')} ${link(entry)}${aliasesOf(entry).map(alias => `<br />\`${alias.name}\``).join('')}`,
        ])
        return { heading, entries, text: `## ${heading}\n\n${table(['Code', 'What it is'], rows)}` }
    })
    const indexSlug = slugger()
    const collision = (() => {
        // The example of one number with two meanings: the lowest operation code two makers both define.
        for (const [, entries] of [...byCode].sort((a, b) => a[0] - b[0])) {
            const vendors = entries.filter(entry => entry.brand !== 'ptp' && entry.kind === 'operation')
            if (new Set(vendors.map(entry => entry.brand)).size > 1) return vendors
        }
        return undefined
    })()
    const shared = [...byCode.values()].filter(entries => new Set(entries.map(entry => entry.brand)).size > 1).length
    write(
        'code-index',
        frontmatter({
            title: 'PTP code lookup',
            seoTitle: 'PTP code lookup: find any PTP code by its hex number',
            sidebarTitle: 'Code lookup',
            description: described(
                'code-index',
                `Look up a PTP code by its number: all ${codeIndexTotal} operation, response, event, property, format and datatype codes Slate defines, with every maker's meaning.`
            ),
            eyebrow: 'For developers',
        }) +
            `Every code Slate defines, in numeric order: ${indexed.length} definitions of ${codeIndexTotal} numbers. Search this page for the number you have (your browser's find works on the whole list), then follow the name to its entry for parameters, values and the [\`Camera\`](${CAMERA}) method that uses it.\n\n` +
            `Codes are written as Slate writes them: lower-case hexadecimal without leading zeros, so \`0x201E\` is listed as \`0x201e\`.\n\n` +
            `${KEEP}Have a constant from a libgphoto2 log instead, such as \`${codeIndexAlias.alias.name}\`? Where [libgphoto2's ptp.h](${ptpH(1).replace(/#L1$/, '')}) names the same code of the same maker, its constant is on the row under Slate's name (${codeIndexAliases} of the ${indexed.length} rows), and the entry links to the line that defines it.\n\n` +
            `${shared} numbers have more than one meaning. A standard code means the same on every camera, though a maker may give it its own values. A vendor code belongs to the maker${collision ? `: \`${hex(collision[0]!.def.code)}\` is ${list(collision.map(entry => `${capital(entry.brand)}'s ${link(entry)}`))}` : ''}. Which one applies depends on the camera you are talking to: over USB its [vendor ID](${REF}/vendor-ids) says so. Rows for one number sit together.\n\n` +
            `**Jump to** ${blockSections.map(section => `[${section.heading.split(':')[0]}](#${indexSlug(section.heading)})`).join(' · ')}\n\n` +
            blockSections.map(section => section.text).join('') +
            `## Codes that are not here\n\n` +
            `Canon and Sony cameras report more properties than Slate decodes. Slate knows those by name only: see [Canon](${pageOf('property', 'canon').href}#codes-slate-names-but-does-not-decode) and [Sony](${pageOf('property', 'sony').href}#codes-slate-names-but-does-not-decode). USB vendor IDs are not PTP codes: they are under [Vendor IDs](${REF}/vendor-ids). For how the ranges are laid out, see the [PTP reference](${REF}#find-a-code).\n`
    )
    console.log(`code-index: ${indexed.length} definitions of ${codeIndexTotal} codes`)

    // ----- overview ----------------------------------------------------------------------------------------
    const count = (kind: Kind, brand: string) => pages.filter(page => page.kind === kind && page.brand === brand)
    const kindsShown: Kind[] = ['property', 'operation', 'event', 'response', 'format']
    const brandsShown = BRAND_ORDER.filter(brand => pages.some(page => page.brand === brand))
    const map = brandsShown.map(brand => [
        `**${brandName(brand).replace('Standard PTP', 'Standard')}**`,
        kindsShown
            .flatMap(kind => count(kind, brand).sort((a, b) => Number(!!a.part) - Number(!!b.part)))
            .map(page => `[${page.entries.length} ${page.part ? `${page.part.replace(/-/g, ' ')} ` : ''}${page.entries.length === 1 ? KINDS[page.kind].one.replace(' code', '') : KINDS[page.kind].plural}](${page.href})`)
            .join(' · '),
    ])
    const op = (name: string) => {
        const entry = standard('operation', def => def.name === name)
        return entry ? link(entry) : name
    }
    const ev = (name: string) => {
        const entry = standard('event', def => def.name === name)
        return entry ? link(entry) : name
    }
    const nikonExEntry = allEntries.find(entry => entry.brand === 'nikon' && entry.def.name === 'GetDevicePropDescEx')
    const nikonEx = nikonExEntry ? link(nikonExEntry) : 'GetDevicePropDescEx'
    const datasetLink = (name: string) => (datasetOfInterface.has(name) ? `[${name}](${datasetOfInterface.get(name)!.href})` : name)
    const datasetLabel = (dataset: DatasetPage) => `${dataset.brand !== 'ptp' && !dataset.title.toLowerCase().startsWith(dataset.brand) ? `${capital(dataset.brand)} ` : ''}${dataset.title}`
    const standardDatasets = datasets.filter(dataset => dataset.brand === 'ptp')
    const vendorDatasets = datasets.filter(dataset => dataset.brand !== 'ptp')
    write(
        'index',
        frontmatter({
            title: 'PTP reference',
            seoTitle: 'PTP reference: operation, property and event codes',
            sidebarTitle: 'Overview',
            description: described('index', 'Every PTP operation, property, event, response, format, datatype and dataset Slate defines, for the standard and for each camera maker.'),
            eyebrow: 'For developers',
        }) +
            `Look up any PTP code Slate knows: what it means, how its value is laid out, and which [\`Camera\`](${CAMERA}) method or setting uses it. The pages are generated from Slate's own definitions, so they match what the code sends.\n\n` +
            `You do not need this reference to use Slate: \`Camera\` covers every supported operation by name. Use it when you read a protocol trace, see a raw code in an error, or send commands yourself. New to the protocol? Start with [What is PTP?](/slate/getting_started/what-is-ptp).\n\n` +
            `## Find a code\n\n` +
            table(['Maker', 'Definitions'], map) +
            `Slate has drivers for ${list(['sony', 'canon', 'nikon'].filter(brand => dedicated.has(brand)).map(brandName))}. For ${list(brandsShown.filter(brand => brand !== 'ptp' && !dedicated.has(brand)).map(brandName))}, these are the codes Slate knows by name: a camera from any other brand opens with the standard PTP driver, which sends none of them. See [Other brands](/slate/getting_started/camera-compatibility#other-brands).\n\n` +
            `Have only a number from a trace or an error? The [PTP code lookup](${REF}/code-index) lists all ${codeIndexTotal} codes in numeric order, with every maker's meaning of each.\n\n` +
            `Also: [Datatypes](${REF}/datatype-definitions) · [Vendor IDs](${REF}/vendor-ids) · [Datasets](#datasets) · [Types](#types)\n\n` +
            `Each kind of code has its own range, so a code's first digit usually says what it is:\n\n` +
            table(
                ['Kind', 'Codes'],
                [
                    ['Operation', '`0x1000`–`0x1fff` standard, `0x9000`–`0x9fff` vendor'],
                    ['Response', '`0x2000`–`0x2fff` standard, `0xa000`–`0xafff` vendor'],
                    ['Format', '`0x3000`–`0x3fff` standard, `0xb000`–`0xbfff` vendor'],
                    ['Event', '`0x4000`–`0x4fff` standard, `0xc000`–`0xcfff` vendor'],
                    ['Property', '`0x5000`–`0x5fff` standard, `0xd000`–`0xdfff` vendor'],
                ]
            ) +
            `Vendor codes overlap between makers, which is why each maker has its own pages. A few codes sit outside these ranges: the MTP object-property operations (\`0x9801\`–\`0x9805\`) are listed with the standard operations, Sony has properties at \`0xe0xx\`, and some Nikon properties have 32-bit codes from \`0x1d000\`, read with ${nikonEx}.\n\n` +
            `## Send a command yourself\n\n` +
            `Raw commands go through \`protocolSession(camera)\`, which shares the camera's open session. See [Protocol access](${CAMERA}#protocol-access).\n\n` +
            `\`\`\`typescript\nimport { Camera } from '@darkgrade/slate'\nimport {\n    genericOperationRegistry,\n    protocolSession,\n} from '@darkgrade/slate/protocol'\n\nconst camera = new Camera()\nawait camera.connect()\n\nconst session = protocolSession(camera)\nconst reply = await session.send(genericOperationRegistry.GetDeviceInfo, {})\nconsole.log(reply.code, reply.data)\n\`\`\`\n\n` +
            `## The pieces\n\n` +
            `### Operations\n\nAn operation is one command from the computer to the camera: an operation code and up to five parameters, an optional data phase in one direction, then a response code with up to five parameters. ${op('GetDeviceInfo')} asks the camera what it is; ${op('GetObject')} downloads a file.\n\n` +
            `### Responses\n\nA response code ends every operation. \`OK\` is \`0x2001\`; anything else says why the operation did not happen. See [Standard responses](${REF}/response-definitions).\n\n` +
            `### Properties\n\nA device property is one numbered value on the camera, such as ISO or battery level. ${op('GetDevicePropDesc')} describes one (its datatype, current value and allowed values) as a ${datasetLink('DevicePropDesc')}; ${op('GetDevicePropValue')} and ${op('SetDevicePropValue')} read and write it. Makers add their own operations for their own properties.\n\n` +
            `### Events\n\nAn event is a message the camera sends on its own: ${ev('ObjectAdded')} when a file is written, ${ev('DevicePropChanged')} when a setting changes. Each carries up to three parameters.\n\n` +
            `### Formats\n\nAn object format code says what kind of file an object is: a JPEG, a movie, a folder. See [Standard formats](${REF}/format-definitions).\n\n` +
            `### Datatypes\n\nA datatype code says how a value is laid out in bytes: signed and unsigned integers of 8 to 128 bits, arrays of them, and strings. See [Datatypes](${REF}/datatype-definitions).\n\n` +
            `### Datasets\n\nA dataset is a structured block of bytes in an operation's data phase. Slate decodes each one into an object.\n\n` +
            table(['Dataset', 'What it holds'], standardDatasets.map(dataset => [`[${dataset.title}](${dataset.href})`, cell(DATASET_NOTES[datasetName(dataset.file)]?.summary ?? '')])) +
            (vendorDatasets.length
                ? `<Accordion title=${quoted(`Vendor datasets (${vendorDatasets.length})`)}>\n\n${table(['Dataset', 'Used by'], vendorDatasets.map(dataset => [`[\`${datasetLabel(dataset)}\`](${dataset.href})`, [...dataset.usedBy].join(', ').replace(/\[([^\]`]+)\]\(/g, '[\`$1\`](')]))}</Accordion>\n\n`
                : '') +
            `### Types\n\nThe TypeScript shapes the definitions are written in: ` +
            walk(typesDir, name => name.endsWith('.ts')).map(file => `[${datasetName(file)}](${REF}/types/${datasetName(file)})`).join(', ') +
            `.\n\n` +
            `## Identifiers\n\nParameters with these names mean the same thing in every operation and event.\n\n` +
            `### StorageID\n\nA \`uint32\` that names one store on the camera, such as a memory card. ${op('GetStorageIDs')} lists the valid ones and ${op('GetStorageInfo')} describes one as a ${datasetLink('StorageInfo')}. ${ev('StoreAdded')} and ${ev('StoreRemoved')} carry the StorageID of a store that was added or removed. Where an operation filters by store, \`0xFFFFFFFF\` means all stores. In Slate, [\`getCardStatus()\`](${functionality.get('getCardStatus')?.href ?? CAMERA}) reads the stores for you.\n\n` +
            `### ObjectHandle\n\nA \`uint32\` that names one object on the camera: a photo, a clip or a folder. ${op('GetObjectHandles')} lists them, ${op('GetObjectInfo')} describes one as an ${datasetLink('ObjectInfo')}, and ${op('GetThumb')}, ${op('GetObject')} and ${op('GetPartialObject')} read its bytes. ${ev('ObjectAdded')} carries the handle of a new file. An ObjectInfo's \`parentObject\` is the handle of the folder it is in. In Slate, [\`listMedia()\`](${functionality.get('listMedia')?.href ?? CAMERA}) and [\`downloadMedia()\`](${functionality.get('downloadMedia')?.href ?? CAMERA}) do this for you.\n\n` +
            `### ObjectFormatCode\n\nA [format code](${REF}/format-definitions) used as a filter or a description: ${op('GetObjectHandles')} takes it as an optional filter (default \`0\`), and an ${datasetLink('ObjectInfo')} carries its object's format as \`objectFormat\`.\n\n` +
            `### DevicePropCode\n\nThe code of a device property: one from the [standard properties](${REF}/property-definitions) or from the camera maker's own pages. ${ev('DevicePropChanged')} carries the code of the property that changed.\n\n` +
            `### SessionID and TransactionID\n\n${op('OpenSession')} starts a session with a SessionID the computer chooses; every operation after it is one transaction, numbered by a TransactionID that the data phase and the response repeat. Slate opens the session in \`connect()\` and numbers transactions for you.\n`
    )
    console.log('index')
    // ----- every link written must resolve: a page of these docs, and a heading on it --------------------
    const headingIds = new Map<string, Set<string> | undefined>()
    const idsOf = (page: string) => {
        if (!headingIds.has(page)) {
            const file = [join(__dirname, `${page}.mdx`), join(__dirname, page, 'index.mdx')].find(existsSync)
            const slug = slugger()
            const headings = file ? [...readFileSync(file, 'utf-8').replace(/```[\s\S]*?```/g, '').matchAll(/^#{1,6} (.+)$/gm)] : []
            headingIds.set(page, file ? new Set(headings.map(match => slug(match[1]!.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/<[^>]+>/g, '').trim()))) : undefined)
        }
        return headingIds.get(page)
    }
    const broken: string[] = []
    for (const file of walk(OUT, name => name.endsWith('.mdx'))) {
        const own = file.slice(__dirname.length + 1).replace(/\.mdx$/, '').replace(/\/index$/, '')
        for (const [, href] of readFileSync(file, 'utf-8').matchAll(/\]\(([^)\s]+)\)/g)) {
            if (/^https?:/.test(href!)) continue
            const [path, anchor] = href!.startsWith('#') ? [own, href!.slice(1)] : [href!.split('#')[0]!.slice(1), href!.split('#')[1]]
            const ids = idsOf(path!)
            if (!ids || (anchor && !ids.has(anchor))) broken.push(`${own} → ${href}`)
        }
    }
    if (broken.length) console.log(`\nLinks that do not resolve (${broken.length}):\n${[...new Set(broken)].join('\n')}`)
    const unmatched = [...users.keys()].filter(key => !matched.has(key))
    if (unplaced.size) console.log(`\nCamera names with no Functionality section (${unplaced.size}): ${[...unplaced].join(', ')}`)
    if (unmatched.length) console.log(`\nVocabulary protocol words with no definition here (${unmatched.length}): ${unmatched.join(', ')}`)
}

const header = process.argv.indexOf('--libgphoto2')
if (header > 0) {
    if (!process.argv[header + 1]) throw new Error('--libgphoto2 takes the path to ptp.h')
    vendorLibgphoto2(process.argv[header + 1]!)
}
main().catch(error => {
    console.error(error)
    process.exit(1)
})
