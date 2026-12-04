import GithubSlugger from 'github-slugger'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

/**
 * Writes Slate's API reference from Slate itself: the Camera class (`slate/getting_started/camera.mdx`),
 * every setting (`slate/reference/settings.mdx`), every exported type (`types.mdx`), every error class
 * (`errors.mdx`) and every entry point of the package (`entry-points.mdx`). Signatures, doc comments,
 * fields, defaults and value lists are read with the TypeScript compiler from `packages/slate/src`; the MCP
 * tool and CLI command of an operation come from Slate's own operation list; the Functionality section an
 * operation links to is read from `generate-functionality.ts`. The sentences no source holds (how to handle
 * an error, what a constructor option is for) are this file's templates.
 *
 *     bun apps/docs/scripts/generate-slate-reference.ts          # write the pages
 *     bun apps/docs/scripts/generate-slate-reference.ts --check  # fail when a page is out of date
 */

const here = dirname(fileURLToPath(import.meta.url))
const docs = join(here, '..')
const slate = join(here, '../../../packages/slate')
const source = join(slate, 'src')
const PAGE = {
    camera: '/slate/getting_started/camera',
    settings: '/slate/reference/settings',
    types: '/slate/reference/types',
    errors: '/slate/reference/errors',
    entries: '/slate/reference/entry-points',
}

// Slate's own modules are loaded by path at run time, so the docs app's type check never follows them.
const load = (path: string): Promise<any> => import(join(source, path))
const { cameraControlDefinitions } = await load('camera/controls.ts')
const { cameraVocabulary, retiredValueSpellings } = await load('camera/vocabulary.ts')
const { surfaceOperations } = await load('runtime/operations.ts')
const values = await load('camera/settings/values.ts')

interface Surface {
    name: string
    mcpTool: string
    cliCommand: string
    immediate: boolean
    readOnly: boolean
}
interface Term {
    name: string
    aliases: readonly string[]
    protocol: Record<string, readonly string[]>
}
const surfaces = new Map<string, Surface>((surfaceOperations() as Surface[]).map(o => [o.name, o]))
const terms = new Map<string, Term>((cameraVocabulary() as Term[]).map(t => [t.name, t]))
const definitions = cameraControlDefinitions as Record<string, { label: string; aliases: readonly string[] }>
const settingIds = Object.keys(definitions)

// ---------------------------------------------------------------------------------- the program

const parsed = ts.getParsedCommandLineOfConfigFile(
    join(slate, 'tsconfig.json'),
    {},
    { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => {} }
)
if (!parsed) throw new Error('Cannot read Slate tsconfig')
const manifest = JSON.parse(readFileSync(join(slate, 'package.json'), 'utf8'))

interface Entry {
    paths: string[]
    file: string
    browser?: string
}
const entries: Entry[] = []
for (const [path, target] of Object.entries(manifest.exports as Record<string, any>)) {
    if (typeof target !== 'object' || !target.types) continue
    const file = join(source, target.types.replace(/^\.\/dist\//, '').replace(/\.d\.ts$/, '.ts'))
    if (!existsSync(file)) continue
    const existing = entries.find(e => e.file === file)
    if (existing) existing.paths.push(path)
    else
        entries.push({
            paths: [path],
            file,
            ...(target.browser && { browser: String(target.browser.import).replace(/^\.\/dist\//, '') }),
        })
}
const cameraFile = join(source, 'camera/index.ts')
const program = ts.createProgram([cameraFile, ...entries.map(e => e.file)], { ...parsed.options, noEmit: true })
const checker = program.getTypeChecker()
const fileOf = (path: string) => {
    const file = program.getSourceFile(path)
    if (!file) throw new Error(`Not in the program: ${path}`)
    return file
}

/** The longest line a code block shows without scrolling sideways, in the docs' content column. */
const WIDTH = 66
const flat = (text: string) => text.replace(/\s+/g, ' ').trim()
const printer = ts.createPrinter({ removeComments: true })
/** A type as text on one line, its members separated by `;` however the source laid them out. */
const typeText = (node: ts.TypeNode) =>
    flat(printer.printNode(ts.EmitHint.Unspecified, node, node.getSourceFile()))
        .replace(/; \}/g, ' }')
        .replace(/\[ \]/g, '[]')
        .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
const unescaped = (text: string) => text.replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
/** Doc comments point at Slate's internals in a few places; the public reference leaves those pointers out. */
const publicDoc = (text: string) =>
    text
        .replace(/\s*See GenericCamera\.\w+\./g, '')
        .replace(/\s*\([^()]*(?:libgphoto2|gphoto|camlibs)[^()]*\)/gi, '')
        .replace(/\blicensed SDK\b/g, 'vendor SDK')
        .replace(/\s*\(see (?:USBTransportOptions\.usb|ConnectOptions)\)/g, '')
        .replace(/ Values are the canonical names of `@camera\/settings\/values`\./g, '')
const tidy = (text: string) =>
    text.replace(/import\("[^"]+"\)\./g, '').replace(/Uint8Array<ArrayBufferLike>/g, 'Uint8Array')
const docOf = (symbol: ts.Symbol | undefined) =>
    symbol ? publicDoc(ts.displayPartsToString(symbol.getDocumentationComment(checker)).trim()) : ''
const resolved = (symbol: ts.Symbol) => (symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol)
const exportsOf = (path: string) => {
    const module = checker.getSymbolAtLocation(fileOf(path))
    return module ? checker.getExportsOfModule(module) : []
}
const pathOf = (symbol: ts.Symbol) => {
    const file = symbol.declarations?.[0]?.getSourceFile().fileName
    return file ? relative(source, file) : ''
}

type Kind = 'class' | 'function' | 'const' | 'interface' | 'type' | 'enum' | 'namespace' | 'unknown'
function kindOf(symbol: ts.Symbol): Kind {
    const f = symbol.flags
    if (f & ts.SymbolFlags.Class) return 'class'
    if (f & ts.SymbolFlags.Function) return 'function'
    if (f & ts.SymbolFlags.Enum) return 'enum'
    if (f & ts.SymbolFlags.Variable) return 'const'
    if (f & ts.SymbolFlags.Interface) return 'interface'
    if (f & ts.SymbolFlags.TypeAlias) return 'type'
    if (f & ts.SymbolFlags.Module) return 'namespace'
    return 'unknown'
}

/** The class a class extends, when it is declared in the program. */
function baseOf(symbol: ts.Symbol): { name: string; symbol?: ts.Symbol } | undefined {
    const declaration = symbol.declarations?.find(ts.isClassDeclaration)
    const clause = declaration?.heritageClauses?.find(h => h.token === ts.SyntaxKind.ExtendsKeyword)?.types[0]
    if (!clause) return undefined
    const base = checker.getSymbolAtLocation(clause.expression)
    return { name: clause.expression.getText(), symbol: base && resolved(base) }
}
function isError(symbol: ts.Symbol): boolean {
    for (let base = baseOf(symbol), depth = 0; base && depth < 8; depth++) {
        if (base.name === 'Error' || base.name === 'AggregateError') return true
        if (!base.symbol) return false
        base = baseOf(base.symbol)
    }
    return false
}

// ------------------------------------------------------------------------------------ the index

const main = exportsOf(join(source, 'index.ts')).map(symbol => ({ name: symbol.name, symbol: resolved(symbol) }))
const mainTypes = main.filter(e => ['interface', 'type'].includes(kindOf(e.symbol)))
const mainErrors = main.filter(e => kindOf(e.symbol) === 'class' && isError(e.symbol))
const mainValues = main.filter(e => !mainTypes.includes(e) && !mainErrors.includes(e))

const cameraClass = fileOf(cameraFile).statements.find(
    (s): s is ts.ClassDeclaration => ts.isClassDeclaration(s) && s.name?.text === 'Camera'
)
if (!cameraClass) throw new Error('No Camera class')
const instance = checker.getTypeAtLocation(cameraClass)
const statics = checker.getTypeOfSymbolAtLocation(checker.getSymbolAtLocation(cameraClass.name!)!, cameraClass)

const pascal = (id: string) => id[0]!.toUpperCase() + id.slice(1)
const slugOf = (text: string) => new GithubSlugger().slug(text)
const settingAnchor = (id: string) => slugOf(definitions[id]!.label)

/** Where a name is documented: a Camera method, a typed getter or setter, a type or an error. */
const links = new Map<string, string>()
for (const { name } of mainTypes) links.set(name, `${PAGE.types}#${name.toLowerCase()}`)
for (const { name } of mainErrors) links.set(name, `${PAGE.errors}#${name.toLowerCase()}`)
for (const id of settingIds)
    for (const verb of ['get', 'set']) links.set(`${verb}${pascal(id)}`, `${PAGE.settings}#${settingAnchor(id)}`)

// ---------------------------------------------------------------- Functionality's own page map

/** The Functionality page and section of each operation and setting, read from that generator's tables. */
function functionalityMap() {
    const path = join(here, 'generate-functionality.ts')
    const file = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true)
    const literal = (node: ts.Expression): unknown => {
        if (ts.isStringLiteralLike(node)) return node.text
        if (ts.isArrayLiteralExpression(node)) return node.elements.map(literal)
        if (ts.isObjectLiteralExpression(node))
            return Object.fromEntries(
                node.properties
                    .filter(ts.isPropertyAssignment)
                    .map(p => [p.name.getText().replace(/^['"]|['"]$/g, ''), literal(p.initializer)])
            )
        return undefined
    }
    const constant = (name: string) => {
        for (const statement of file.statements)
            if (ts.isVariableStatement(statement))
                for (const declaration of statement.declarationList.declarations)
                    if (declaration.name.getText() === name && declaration.initializer) return literal(declaration.initializer)
        throw new Error(`generate-functionality.ts has no ${name}`)
    }
    const titles = constant('operations') as Record<string, { title: string }>
    const categories = constant('categories') as { slug: string; title: string; sidebar?: string; operations?: string[]; settings?: string[] }[]
    const what = constant('settings') as Record<string, { what: string }>
    const found = new Map<string, { href: string; title: string; category: string; what?: string }>()
    for (const category of categories) {
        const name = category.sidebar ?? category.title
        for (const operation of category.operations ?? [])
            found.set(operation, {
                href: `/functionality/${category.slug}#${slugOf(titles[operation]!.title)}`,
                title: titles[operation]!.title,
                category: name,
            })
        for (const id of category.settings ?? [])
            found.set(id, {
                href: `/functionality/${category.slug}#${settingAnchor(id)}`,
                title: definitions[id]!.label,
                category: name,
                ...(what[id]?.what && { what: what[id].what }),
            })
    }
    return found
}
const functionality = functionalityMap()

// ------------------------------------------------------------------- the PTP reference's anchors

/** Each definition heading of the PTP reference pages (`## ExposureTime (0x500d)`), by brand and name. */
function protocolAnchors() {
    const pages: Record<string, string[]> = {
        ptp: ['property-definitions', 'operation-definitions', 'event-definitions'],
        canon: ['canon-property-definitions', 'canon-operation-definitions', 'canon-event-definitions'].map(p => `vendors/canon/${p}`),
        nikon: [
            'nikon-property-definitions',
            'nikon-shooting-property-definitions',
            'nikon-format-property-definitions',
            'nikon-operation-definitions',
            'nikon-event-definitions',
        ].map(p => `vendors/nikon/${p}`),
        sony: ['sony-property-definitions', 'sony-operation-definitions', 'sony-event-definitions'].map(p => `vendors/sony/${p}`),
    }
    const anchors = new Map<string, { href: string; code: string }>()
    for (const [brand, list] of Object.entries(pages))
        for (const page of list) {
            const path = join(docs, 'slate/ptp-reference', `${page}.mdx`)
            if (!existsSync(path)) continue
            const seen = new Map<string, number>()
            for (const line of readFileSync(path, 'utf8').split('\n')) {
                const heading = /^#{1,6} (.+)$/.exec(line)
                if (!heading) continue
                const base = slugOf(heading[1]!.replace(/`/g, ''))
                const count = seen.get(base) ?? 0
                seen.set(base, count + 1)
                const named = /^(\w+) \(`(0x[0-9a-fA-F]+)`\)$/.exec(heading[1]!)
                if (!named || anchors.has(`${brand}:${named[1]}`)) continue
                anchors.set(`${brand}:${named[1]}`, {
                    href: `/slate/ptp-reference/${page}#${count ? `${base}-${count + 1}` : base}`,
                    code: named[2]!,
                })
            }
        }
    return anchors
}
const anchors = protocolAnchors()
const brandNames: Record<string, string> = { ptp: 'PTP', canon: 'Canon', nikon: 'Nikon', sony: 'Sony' }
const protocolWord = (brand: string, word: string) => {
    const found = anchors.get(`${brand}:${word}`)
    return found ? `[\`${word}\`](${found.href}) (\`${found.code}\`)` : `\`${word}\``
}
const protocolLine = (protocol: Record<string, readonly string[]> | undefined) =>
    Object.entries(protocol ?? {})
        .filter(([, words]) => words.length)
        .map(([brand, words]) => `**${brandNames[brand] ?? brand}** ${words.map(w => protocolWord(brand, w)).join(', ')}`)

// --------------------------------------------------------------------------------------- prose

const cell = (text: string) => text.replace(/\|/g, '\\|').replace(/\n+/g, ' ')
const attribute = (text: string) => flat(text).replace(/"/g, "'")
const code = (text: string) => `\`${text}\``

/** The link of a name written in code: `getCapabilities()`, `camera.takePhoto`, `Photo`. */
function linkOf(text: string, self?: string): string | undefined {
    const name = /^(?:camera\.|Camera\.)?([A-Za-z]\w*)/.exec(text.trim())?.[1]
    const href = name && links.get(name)
    return href && href !== self ? href : undefined
}

/** One line of a doc comment as MDX: `{ } <` escaped outside code, and the names Slate documents linked once. */
function inline(text: string, self?: string, seen = new Set<string>()): string {
    return text
        .split(/(`[^`]*`)/)
        .map(part => {
            if (part.startsWith('`') && part.endsWith('`') && part.length > 1) {
                const href = linkOf(part.slice(1, -1), self)
                if (!href || seen.has(href)) return part
                seen.add(href)
                return `[${part}](${href})`
            }
            return part
                .replace(/([{}<])/g, '\\$1')
                .replace(/\b[A-Za-z][a-z]+(?:[A-Z][a-z0-9]+)+\b(?!\.[A-Za-z])/g, word => {
                    const href = links.get(word)
                    if (!href || href === self || seen.has(href)) return word
                    seen.add(href)
                    return `[${word}](${href})`
                })
        })
        .join('')
}

/** A doc comment as MDX paragraphs and lists, in full. */
function prose(text: string, self?: string): string {
    const blocks: string[] = []
    let current = ''
    const push = () => {
        if (current) blocks.push(current)
        current = ''
    }
    for (const line of text.split('\n')) {
        const trimmed = line.trim()
        if (!trimmed) push()
        else if (/^- /.test(trimmed)) {
            push()
            current = trimmed
        } else current = current ? `${current} ${trimmed}` : trimmed
    }
    push()
    const seen = new Set<string>()
    return blocks
        .map(block => inline(block, self, seen))
        .reduce((all, block, i) => all + (i === 0 ? '' : block.startsWith('- ') && blocks[i - 1]!.startsWith('- ') ? '\n' : '\n\n') + block, '')
}
const sentences = (text: string, count: number) => (flat(text).match(/.*?[.!?](?:\s|$)/g) ?? [flat(text)]).slice(0, count).join('').trim()
const sentence = (text: string) => /^(.*?[.!?])(?:\s|$)/.exec(flat(text))?.[1] ?? flat(text)

/** The documented names a type mentions, as links. */
function typeLinks(type: string, self?: string): string[] {
    const found: string[] = []
    for (const word of new Set(type.match(/[A-Za-z_]\w*/g) ?? [])) {
        const href = links.get(word)
        if (href && href !== self && /^[A-Z]/.test(word)) found.push(`[\`${word}\`](${href})`)
    }
    return found
}

// -------------------------------------------------------------------------------------- fields

interface Field {
    name: string
    type: string
    optional: boolean
    doc: string
    default?: string
}

function typeOfDeclaration(symbol: ts.Symbol, at: ts.Node): string {
    const declaration = symbol.valueDeclaration ?? symbol.declarations?.[0]
    if (declaration) {
        if ((ts.isPropertySignature(declaration) || ts.isPropertyDeclaration(declaration) || ts.isParameter(declaration)) && declaration.type)
            return typeText(declaration.type)
        if (ts.isMethodSignature(declaration) || ts.isMethodDeclaration(declaration)) {
            const generics = declaration.typeParameters ? `<${declaration.typeParameters.map(t => flat(t.getText())).join(', ')}>` : ''
            const parameters = declaration.parameters.map(p => flat(p.getText())).join(', ')
            return `${generics}(${parameters}) => ${flat(declaration.type?.getText() ?? 'void')}`
        }
    }
    return tidy(checker.typeToString(checker.getTypeOfSymbolAtLocation(symbol, at), at, ts.TypeFormatFlags.NoTruncation))
}

const defaultIn = (doc: string) =>
    /^Default:? ('[^']+'|\w+)[:.,]/.exec(doc)?.[1] ?? /[(]default ('[^']+'|\w+)[)]/.exec(doc)?.[1] ?? /Default ('[^']+'|\w+(?: m?s)?)\.$/.exec(doc)?.[1]

function fieldsOf(type: ts.Type, at: ts.Node): Field[] {
    // A member a mapped type makes (the typed getters and setters) has no declaration of its own: its type says it.
    const declared = (property: ts.Symbol) =>
        (property.declarations ?? []).some(
            d => ts.isPropertySignature(d) || ts.isMethodSignature(d) || ts.isPropertyDeclaration(d) || ts.isMethodDeclaration(d) || ts.isParameter(d)
        )
    return checker.getPropertiesOfType(type).filter(declared).map(property => {
        const doc = docOf(property)
        const fallback = defaultIn(flat(doc))
        return {
            name: property.name,
            type: typeOfDeclaration(property, at),
            optional: !!(property.flags & ts.SymbolFlags.Optional),
            doc,
            ...(fallback && { default: fallback }),
        }
    })
}

/** Whether a type is a plain object whose fields are worth listing (not bytes, a date, a function or an array). */
function isRecord(type: ts.Type): boolean {
    if (!(type.flags & ts.TypeFlags.Object) && !type.isIntersection()) return false
    if (type.getCallSignatures().length || checker.isArrayType(type) || checker.isTupleType(type)) return false
    const name = (type.aliasSymbol ?? type.getSymbol())?.name ?? ''
    if (['Uint8Array', 'Date', 'AbortSignal', 'Promise', 'USB', 'Error'].includes(name)) return false
    return checker.getPropertiesOfType(type).length > 0
}

const shortType = (type: string) =>
    type.length <= 64 ? type : type.startsWith('{') ? 'object' : type.startsWith('(') ? 'function' : type.includes(' | ') ? 'union' : `${type.slice(0, 56)}…`

/** A long inline type as a block: the members of an object, or of a union, one per line. */
function pretty(type: string, indent = ''): string[] {
    if ((indent + type).length <= WIDTH - 8) return [indent + type]
    const call = /^(<[^(]*>)?\((.+)\) => (.+)$/.exec(type)
    if (call && !type.startsWith('{')) {
        const parameters = splitTop(call[2]!, ',')
        return [`${indent}${call[1] ?? ''}(`, ...parameters.map(p => `${indent}    ${p},`), `${indent}) => ${call[3]}`]
    }
    const conditional = splitTop(type, '?')
    if (conditional.length > 1 && / extends /.test(conditional[0]!))
        return [indent + conditional[0]!, ...type.slice(type.indexOf(' ? ')).split(/ (?=[?:] )/).filter(Boolean).map(part => `${indent}    ${part.trim()}`)]
    const open = type.indexOf('{')
    if (open >= 0) {
        let depth = 0
        let close = open
        for (; close < type.length; close++) {
            if (type[close] === '{') depth++
            if (type[close] === '}' && --depth === 0) break
        }
        const members = splitTop(type.slice(open + 1, close), ';')
        return [indent + type.slice(0, open + 1), ...members.flatMap(m => pretty(m, `${indent}    `)), indent + type.slice(close)]
    }
    const parts = splitTop(type, '|')
    return parts.length > 1 ? parts.map((m, i) => `${indent}${i ? '| ' : '  '}${m}`) : [indent + type]
}
const typeBlock = (type: string) => ['```typescript', ...pretty(type), '```'].join('\n')

/** Splits at a separator that is not inside brackets, braces, parentheses or a string. */
function splitTop(text: string, separator: string): string[] {
    const parts: string[] = []
    let depth = 0
    let quote = ''
    let current = ''
    for (let i = 0; i < text.length; i++) {
        const character = text[i]!
        if (quote) {
            if (character === quote) quote = ''
        } else if (character === "'" || character === '"' || character === '`') quote = character
        else if ('([{<'.includes(character)) depth++
        else if (')]}'.includes(character) || (character === '>' && text[i - 1] !== '=')) depth--
        else if (character === separator && depth === 0) {
            if (current.trim()) parts.push(current.trim())
            current = ''
            continue
        }
        current += character
    }
    if (current.trim()) parts.push(current.trim())
    return parts
}

function fieldBlock(tag: 'ParamField' | 'ResponseField', field: Field, options: { self?: string; nested?: string; required?: boolean } = {}): string {
    const name = tag === 'ResponseField' && field.optional ? `${field.name}?` : field.name
    const shown = shortType(field.type)
    const attributes = [
        `${tag === 'ParamField' ? 'path' : 'name'}="${name}"`,
        `type="${attribute(shown)}"`,
        ...(field.default ? [`default="${attribute(field.default)}"`] : []),
        ...(options.required ? ['required'] : []),
    ]
    const references = typeLinks(field.type, options.self)
    const body = [
        field.doc ? prose(field.doc, options.self) : '',
        shown === field.type ? '' : typeBlock(field.type),
        references.length ? `Type: ${references.join(', ')}` : '',
        options.nested ?? '',
    ].filter(Boolean)
    return [`<${tag} ${attributes.join(' ')}>`, ...body, `</${tag}>`].join('\n\n')
}

// --------------------------------------------------------------------- what only this file knows

/** Documentation for fields and parameters that have no doc comment of their own, by `Owner.name`. */
const notes: Record<string, string> = {
    'CameraOptions.device':
        'Which camera to open, such as a USB filter when several are attached. Without it, Slate opens the one attached camera.',
    'CameraOptions.transport':
        'A transport other than the built-in USB one, such as `IPTransport` from `@darkgrade/slate/protocol` for [PTP/IP](/slate/getting_started/ptp-ip).',
    'CameraOptions.vendorId':
        "Which vendor's driver to use when the transport cannot tell, as over PTP/IP. On USB the attached camera's own vendor ID decides, and a different `vendorId` here makes `connect()` fail with CameraRefusedError.",
    'CameraOptions.logger': 'Logging. Off unless you turn it on: nothing is drawn in the terminal and the console is left alone.',
    'setFocusPoint.options.autofocus': 'Focus once at the point after moving it. `false` only moves the point.',
    'setControl.context': 'The actual frame rate, needed only to convert between a shutter angle and a duration.',
    'setControl.value': "One of the setting's `allowedValues`, as `getCapabilities()` lists them now.",
    'startZoom.direction': '`in` zooms towards the long end of the lens, `out` towards the wide end.',
    'ZoomOptions.speed': 'How fast the lens zooms.',
    'getMediaPreview.size': '`thumbnail` is the small one every file has; `item.previews` lists the sizes this file offers.',
    'downloadMedia.options': 'Progress and cancel.',
    'takePhoto.options': 'What happens to this one photo. Every field is optional.',
    'connect.options': 'How to open the camera.',
    'recover.options': 'Limits for the recovery.',
    'getLiveViewFrame.options': 'What to read besides the picture.',
    'on.handler': 'Called with no arguments each time the event fires.',
    'off.handler': 'The handler to stop. Without it, every handler of the event stops.',
    'DiscoveredCamera.vendorId': "The USB vendor ID, such as `0x054c` for Sony.",
    'DiscoveredCamera.productId': 'The USB product ID of the model.',
    'DiscoveredCamera.serialNumber': 'The USB serial number, when the device reports one.',
    'CameraInfo.firmware': 'The firmware version, as the camera reports it.',
    'DiscoveredCamera.model': 'The USB product string, as the device reports it.',
    'CardPhoto.destination': 'Where the photo went.',
    'ComputerPhoto.destination': 'Where the photo went.',
    'ComputerPhoto.data': "The photo's bytes.",
    'CameraControlState.id': "The setting's id.",
    'CameraControlState.label': 'Its name for a person, such as `Shutter speed`.',
    'CameraControlState.aliases': 'Other words for it, for search.',
    'CameraControlState.allowedValues': "The values the camera offers now, in Slate's spelling. Only these can be written.",
    'CameraControlState.writable': 'Whether the camera accepts a write to it now.',
    'CameraControlState.enabled': "Whether it applies in the camera's current mode.",
    'CameraControlState.range': 'For a numeric setting: the lowest and highest value and the step between them.',
    'CameraControlState.exposureTime': 'Shutter speed only: the value as a duration or an angle.',
    'CameraControlState.unrecognized': 'Raw values the camera reported that Slate has no name for.',
    'CameraCapabilities.observedAt': 'When the camera was read, in milliseconds since the Unix epoch (`Date.now()`).',
    'CameraLens.name': "The lens's name.",
    'OperationAvailability.supported': 'Whether the operation can run now.',
    'OperationAvailability.reason': 'Why not, when it cannot.',
    'OperationAvailability.options': "The same for the operation's optional parts, by name.",
    'LiveViewFrame.focusFrames': "The camera's focus frames in this picture.",
    'FocusFrame.kind': 'Whether it marks the focus area, a detected face or a tracked subject.',
    'MediaItem.kind': 'Whether the file is a photo, a clip or something else.',
    'MediaItem.slot': 'The card slot it is on; 1 for the first.',
    'MediaItem.sizeBytes': 'Bytes on the card, when the camera reports the size.',
    'MediaItem.widthPixels': 'The width of the picture, when the camera reports it.',
    'MediaItem.heightPixels': 'The height of the picture, when the camera reports it.',
    'CardStatus.capacityBytes': "The card's size.",
    'CardStatus.freeBytes': 'The space left on it.',
    'CardStatus.photosRemaining': 'The photos that still fit, as the camera counts them at its current settings.',
    'CardStatus.recordingSecondsRemaining': 'The recording time left, as the camera counts it at its current settings.',
    'CameraRecoveryReport.steps': 'Each step tried, in order.',
    'CameraRecoveryReport.durationMilliseconds': 'How long the whole recovery took.',
    'CameraRecoveryReport.identity': 'What the camera answered to GetDeviceInfo, when it recovered.',
    'CameraRecoveryStep.step': 'Which step: finding the device, a fresh session, a PTP Device Reset or a USB port reset.',
    'CameraRecoveryStep.ok': 'Whether the step succeeded.',
    'CameraRecoveryStep.durationMilliseconds': 'How long the step took.',
    'CameraRecoveryStep.detail': 'What went wrong, when it did.',
    'DeviceDescriptor.usb': 'Which USB device to open: one matching any of `filters` and none of `exclusionFilters`.',
    'DeviceDescriptor.ip': 'A camera on the network, for a PTP/IP transport.',
}
/** A parameter whose declared type is a type parameter is shown as what it stands for. */
const shownTypes: Record<string, string> = { 'setControl.id': 'CameraControlId' }
const capitalised = (text: string) => (text ? text[0]!.toUpperCase() + text.slice(1).replace(/([^.!?])$/, '$1.') : text)
const defaults: Record<string, string> = {
    'CameraOptions.logger': 'off',
    'CameraOptions.device': 'the one attached camera',
    'CameraOptions.transport': 'USB',
    'CameraOptions.transactionPolicy': 'DEFAULT_TRANSACTION_POLICY',
    'getMediaPreview.size': "'thumbnail'",
    'setClock.moment': 'now',
    'setFocusPoint.options.autofocus': 'true',
    'LiveViewFrameOptions.overlay': 'false',
}
const defaultOf = (key: string, field: Field) => defaults[key] ?? field.default
const noted = (owner: string, field: Field): Field => {
    const key = `${owner}.${field.name}`
    return { ...field, doc: field.doc || notes[key] || '', ...(defaultOf(key, field) && { default: defaultOf(key, field) }) }
}

interface Group {
    title: string
    intro: string
    methods: string[]
    after?: string
}
const groups: Group[] = [
    {
        title: 'Connection',
        intro: 'Find the attached cameras, open one, read what it is, and close it. `recover()` is for a camera that stopped answering.',
        methods: ['discover', 'connect', 'getInfo', 'recover', 'disconnect'],
    },
    {
        title: 'Settings',
        intro: '`getCapabilities()` is the one read behind every setting: each value, its choices now, and which operations work. `setControl` writes any setting by id; each setting also has a typed getter and setter.',
        methods: ['getCapabilities', 'setControl'],
    },
    {
        title: 'Focus',
        intro: "Focus once, focus on a point of the picture, or move manual focus a step. Only `'acquired'` means the camera confirmed focus.",
        methods: ['autofocus', 'setFocusPoint', 'resetFocusPoint', 'nudgeFocus'],
    },
    {
        title: 'Zoom',
        intro: 'These need a power-zoom lens. `getCapabilities().operations.zoomTo` says whether the lens on the camera has one.',
        methods: ['zoomTo', 'startZoom', 'stopZoom'],
    },
    {
        title: 'Photos and live view',
        intro: 'One photo, confirmed by its new file, and the live picture as JPEG frames.',
        methods: ['takePhoto', 'getLiveViewFrame'],
    },
    {
        title: 'Video',
        intro: '`startRecording` resolves once the camera reports recording. `stopRecording` is always allowed and resolves to the finished clip.',
        methods: ['startRecording', 'stopRecording', 'getRecordingState'],
    },
    {
        title: 'Files on the card',
        intro: 'Media ids survive a reconnect. Nothing on the card is ever deleted or changed.',
        methods: ['getCardStatus', 'listMedia', 'getMediaPreview', 'downloadMedia'],
    },
    {
        title: 'Battery and clock',
        intro: "What powers the camera, and the camera's date and time.",
        methods: ['getBattery', 'setClock'],
    },
    {
        title: 'Events',
        intro: 'Two named events say when to read again: read `getCapabilities()` after `settingsChanged` and `listMedia()` after `mediaAdded`. Events are Slate only; the CLI streams them with `darkgrade camera watch`.',
        methods: ['on', 'off'],
    },
]

/** What follows a method's own documentation: measurements and tables no doc comment carries. */
const after: Record<string, string> = {
    takePhoto: [
        'Which options a camera can do depends on its brand:',
        '',
        '| Option | Where |',
        '| --- | --- |',
        "| `destination: 'computerOnly'` | Nikon bodies with InitiateCaptureRecInMedia, and Sony |",
        '| `download: false` | Every brand; Sony needs a card index (SDIE_ContentInfoListChanged) |',
        '| `rawCompression` | Nikon |',
        '| `includeInfo: true` | Every brand, except Sony with `download: false` |',
        '',
        '`getCapabilities().operations.takePhoto.options` says which of `withoutAutofocus`, `computerOnly`, `withoutDownload`, `rawCompression` and `includeInfo` the connected camera can do. An option it cannot do is CameraUnsupportedError, with nothing sent.',
    ].join('\n'),
    listMedia:
        "The first `listMedia()` on a full card is slow: the camera describes each file separately. Nikon bodies don't offer a bulk file list in PTP mode, and a Z6 III answers in about 45 ms per file, so 945 files take about 42 seconds. An R6 Mark III took 31 seconds for 775 files, and a second `listMedia()` in the same connection took no time.",
}

/** Errors a method throws that its doc comment does not name, from Camera's own argument checks. */
const throwsToo: Record<string, Record<string, string>> = {
    connect: {
        TypeError: 'The argument is not `{ observeOnly?, device? }`, for example a device descriptor passed directly. Nothing is sent.',
        CameraRefusedError: 'The camera refused the session, or the selected USB camera is not of the `vendorId` given to the constructor.',
        CameraOutcomeUnknownError: 'A timeout, a lost connection or an unreadable reply while opening: the session was not confirmed.',
    },
    takePhoto: {
        CameraRefusedError:
            "The camera refused the release, the camera is recording (or its recording state could not be read), or an option is malformed: `download: false` with a destination other than `'card'`, a destination that is not one of the three.",
    },
    setControl: {
        CameraUnsupportedError: 'The connected camera has no such setting in its current mode. Nothing was sent.',
        CameraRefusedError: 'The value is not one the camera offers now, or the camera refused the write. Nothing changed.',
        CameraConfirmationError: 'The camera acknowledged the write, but the value did not read back in time.',
    },
    getMediaPreview: { CameraRefusedError: '`size` is not `thumbnail` or `preview`.' },
    setClock: { CameraRefusedError: '`moment` is not a valid `Date`.' },
    on: {
        TypeError: 'The event is not a name. Raw PTP events are subscribed through `protocolSession(camera).on`.',
        CameraUnsupportedError: "The connected camera's driver delivers no named events.",
    },
}

const errorNotes: Record<string, { when: string; handle: string }> = {
    CameraUnsupportedError: {
        when: 'The connected camera has no such operation, cannot do it in its current mode, or cannot do an option you asked for. A typed getter also throws it when the setting is absent on this camera, does not apply now, or holds a value Slate has no name for.',
        handle: '`getCapabilities().operations[error.operation]` has the `reason`, in words you can show a person. Nothing was sent, so calling again once the mode, lens or card changes is safe.',
    },
    CameraRefusedError: {
        when: "The camera answered no, the value is not one of the setting's `allowedValues` now, or an argument was malformed (a `takePhoto` option, a preview size, an invalid `Date`). `takePhoto` is also refused while the camera records.",
        handle: 'Nothing changed. Read `getCapabilities()` for the values offered now and choose one of them, or fix the argument, then call again.',
    },
    CameraOutcomeUnknownError: {
        when: 'The command went out and its result could not be confirmed: a timeout, a lost connection, an unreadable reply, a photo whose file never appeared, a lens that did not reach the focal length asked for.',
        handle: 'Slate never resends, and neither should you without looking. Read the camera first (`getCapabilities()`, `listMedia()`, `getRecordingState()`), then decide. `error.cause` holds the transport or protocol error when one is behind it.',
    },
    CameraConfirmationError: {
        when: "The camera acknowledged a setting write, or a recording start or stop, but a fresh read did not show the requested state in time. `operation` is the setting's id, or `record_start` or `record_stop`.",
        handle: 'Compare `expected` with `observed`, read `getCapabilities()` again, and only then write again.',
    },
    CameraClipNotFoundError: {
        when: '`stopRecording()` saw the camera stop, but no new finished clip appeared on the card in time.',
        handle: 'Stop is not resent and the footage stays on the card: `listMedia()` finds it later.',
    },
    PTPError: {
        when: 'The base class of every protocol failure. Catch it to handle all of them at once.',
        handle: 'Branch on the subclass. `operation` and `transactionId` say which transaction failed.',
    },
    PTPTimeoutError: {
        when: 'A send, data or response phase did not complete within the transaction policy. `phase` says which.',
        handle: 'The camera may still be working on the transaction. On USB, Slate resets the pipe before the next command unless `automaticUSBReset` is off; raise `timeoutMilliseconds` in `transactionPolicy` for slow operations.',
    },
    PTPProtocolError: {
        when: 'The camera answered with bytes that break PTP container framing. `violation` names how.',
        handle: 'Treat the session as out of step: disconnect and connect again, or call `recover()`.',
    },
    PTPDecodeError: {
        when: 'A dataset arrived whole but could not be decoded.',
        handle: 'The session is still usable. The camera sent a shape Slate does not know; report the model and firmware.',
    },
    PTPResponseError: {
        when: 'The camera answered with a response code the caller cannot continue from. `code` is the PTP response code.',
        handle: 'Look the code up in the [response definitions](/slate/ptp-reference/response-definitions). On the connection operations it becomes CameraRefusedError.',
    },
    PTPDisconnectedError: {
        when: 'The transport is gone: the cable was pulled, the camera powered off, or the socket closed.',
        handle: 'Call `connect()` again once the camera is back.',
    },
    PTPRecoveryRequiredError: {
        when: 'An abandoned transaction may still be in the pipe and the automatic USB reset failed, or the transport has none (PTP/IP). Every command fails with it until the session is replaced.',
        handle: 'Call `disconnect()` then `connect()`, or `recover()`.',
    },
}

const entryNotes: Record<string, string> = {
    '.': 'The camera API: `Camera`, its option and result types, its errors, and the workflows built on it (a multi-camera video take, shot analysis, power assessment).',
    './controls':
        'The setting vocabulary and value conversions without any driver or USB code, for a browser page that draws controls.',
    './protocol':
        'Raw PTP access, the vendor drivers, the registries of operations, properties and events, PTP/IP and wireless pairing. Unsupported: names follow each vendor\'s own protocol, and nothing here is confirmed the way `Camera` operations are.',
    './runtime':
        'What a host embeds to share one camera between several callers: `CameraRuntime` with its per-camera queue, the operation list the MCP tools and the CLI are generated from, and cross-process ownership (`HardwareCoordinator`). In a browser bundle this path resolves to the browser entry.',
    './runtime/browser': 'The runtime without any Node import: everything in `./runtime` except cross-process ownership.',
    './runtime/mcp':
        'The MCP server: one `camera_` tool per public Camera operation, generated from the same list. Needs the optional peer dependencies `@modelcontextprotocol/server` and `zod`.',
    './runtime/ownership': 'Cross-process camera ownership with leases and heartbeats, for a host with more than one process.',
    './cli': 'The `darkgrade` command as a function, for an executable that embeds it.',
    './telemetry': 'Diagnostics sharing for an application that embeds Slate: one shared queue per process.',
    './telemetry/batch': 'The batch a client uploads, and its validation.',
    './telemetry/installation-store': 'A file store for the installation state. The application supplies how it is protected.',
    './telemetry/protocol': 'The protocol evidence a diagnostic entry can carry, and its validation.',
    './telemetry/schema': 'The diagnostic entry schema, its limits and its validation.',
    './telemetry/settings': 'Where Node keeps the sharing preference and saved diagnostics, and the shared Node queue.',
    './telemetry/server': 'The collector. Importing it connects no database and starts no service.',
    './telemetry/postgres': 'The collector\'s Postgres database. Needs the optional peer dependency `pg`.',
}

// ---------------------------------------------------------------------------- Camera's methods

interface Parameter extends Field {
    fields?: Field[]
    fieldsOwner?: string
}
interface Method {
    name: string
    isStatic: boolean
    signatures: string[]
    doc: string
    parameters: Parameter[]
    returns: string
    result?: ts.Type
}

function wrapSignature(head: string, parameters: string[], returns: string): string {
    const one = `${head}(${parameters.join(', ')}): ${returns}`
    if (one.length <= WIDTH) return one
    const lines = parameters.flatMap(p => {
        const broken = pretty(p, '    ')
        return [...broken.slice(0, -1), `${broken.at(-1)},`]
    })
    return [`${head}(`, ...lines, `): ${returns}`].join('\n')
}

function method(name: string): Method {
    const isStatic = !instance.getProperty(name)
    const symbol = (isStatic ? statics : instance).getProperty(name)
    if (!symbol) throw new Error(`Camera has no ${name}`)
    const declarations = (symbol.declarations ?? []).filter(ts.isMethodDeclaration)
    const shown = declarations.length > 1 ? declarations.filter(d => !d.body) : declarations
    const implementation = declarations.find(d => d.body) ?? declarations[0]!
    const initializer = (parameter: string) => implementation.parameters.find(p => p.name.getText() === parameter)?.initializer
    const signatures = shown.map(declaration => {
        const generics = declaration.typeParameters ? `<${declaration.typeParameters.map(t => flat(t.getText())).join(', ')}>` : ''
        const parameters = declaration.parameters.map(
            p => `${p.name.getText()}${p.questionToken || p.initializer ? '?' : ''}: ${p.type ? typeText(p.type) : 'unknown'}`
        )
        return wrapSignature(`${isStatic ? 'static ' : ''}${name}${generics}`, parameters, flat(declaration.type?.getText() ?? 'void'))
    })
    const described = new Map<string, string>()
    for (const tag of symbol.getJsDocTags(checker)) {
        if (tag.name !== 'param') continue
        const text = flat(ts.displayPartsToString(tag.text))
        const [parameter, ...rest] = text.split(' ')
        described.set(parameter!, rest.join(' ').replace(/^- /, ''))
    }
    const last = shown[shown.length - 1]!
    const parameters = last.parameters.map((declaration): Parameter => {
        const parameter = declaration.name.getText()
        const type = declaration.type ? typeText(declaration.type) : 'unknown'
        const resolvedType = declaration.type ? checker.getTypeFromTypeNode(declaration.type) : undefined
        const alias = declaration.type && ts.isTypeReferenceNode(declaration.type) ? checker.getSymbolAtLocation(declaration.type.typeName) : undefined
        const start = initializer(parameter)
        const literal = start && (ts.isStringLiteral(start) || start.kind === ts.SyntaxKind.TrueKeyword || start.kind === ts.SyntaxKind.FalseKeyword)
        const key = `${name}.${parameter}`
        const owner = alias ? resolved(alias).name : key
        const record = resolvedType && isRecord(resolvedType)
        return {
            name: parameter,
            type: shownTypes[key] ?? type,
            optional: !!(declaration.questionToken || declaration.initializer || start),
            doc: capitalised(described.get(parameter) ?? '') || notes[key] || (alias ? flat(docOf(resolved(alias))) : ''),
            ...((defaults[key] ?? (literal ? start.getText() : undefined)) && { default: defaults[key] ?? start!.getText() }),
            ...(record && { fields: fieldsOf(resolvedType, cameraClass!).map(f => noted(alias ? owner : key, f)), fieldsOwner: owner }),
        }
    })
    const returns = flat(last.type?.getText() ?? 'void')
    const type = checker.getSignaturesOfType(checker.getTypeOfSymbolAtLocation(symbol, cameraClass!), ts.SignatureKind.Call).at(-1)?.getReturnType()
    const promised = type && (checker.getAwaitedType(type) ?? type)
    return { name, isStatic, signatures, doc: docOf(symbol), parameters, returns, ...(promised && { result: promised }) }
}

const methodHeading = (name: string, isStatic: boolean) => (isStatic ? `Camera.${name}` : name)
for (const group of groups)
    for (const name of group.methods)
        links.set(name, `${PAGE.camera}#${slugOf(methodHeading(name, !instance.getProperty(name)))}`)
links.set('Camera', PAGE.camera)

/** The fields of what a method resolves to: each member of a union on its own, an array by its element. */
function resultBlocks(type: ts.Type, self: string): string[] {
    const element = checker.isArrayType(type) ? checker.getTypeArguments(type as ts.TypeReference)[0]! : type
    const members = element.isUnion() && element.types.every(isRecord) ? element.types : isRecord(element) ? [element] : []
    return members.map(member => {
        const name = (member.aliasSymbol ?? member.getSymbol())?.name ?? 'result'
        const owner = name.startsWith('__') ? 'result' : name
        const fields = fieldsOf(member, cameraClass!).map(f => fieldBlock('ResponseField', noted(owner, f), { self }))
        return [`<Expandable title="${owner} fields">`, ...fields, '</Expandable>'].join('\n\n')
    })
}

function throwsBlock(found: Method): string {
    const named = [...new Set(found.doc.match(/\b(?:Camera\w+Error|TypeError|RangeError)\b/g) ?? [])]
    const extra = throwsToo[found.name] ?? {}
    const names = [...new Set([...Object.keys(extra), ...named])]
    if (found.name === 'off') return '**Throws** nothing: stopping a handler that is not there does nothing.'
    if (!names.length) return `**Throws** the [public errors](#errors), when the camera cannot do it, refuses, or does not confirm.`
    const rows = names.map(name => {
        const symbol = mainErrors.find(e => e.name === name)?.symbol
        const why = extra[name] ?? (symbol ? sentence(docOf(symbol)) : '')
        const href = links.get(name)
        return `| ${href ? `[\`${name}\`](${href})` : code(name)} | ${cell(inline(why, undefined, new Set([href ?? ''])))} |`
    })
    return ['**Throws**', '', '| Error | When |', '| --- | --- |', ...rows].join('\n')
}

function surfaceLine(name: string): string {
    const surface = surfaces.get(name)
    const section = functionality.get(name)
    return [
        surface ? `MCP ${code(surface.mcpTool)}` : '',
        surface ? `CLI ${code(surface.cliCommand)}` : '',
        name === 'on' ? 'CLI `darkgrade camera watch`' : '',
        name === 'on' || name === 'off' ? 'No MCP tool' : '',
        section ? `[${section.category}: ${section.title}](${section.href})` : '',
    ]
        .filter(Boolean)
        .join(' · ')
}

function methodSection(name: string): string {
    const found = method(name)
    const self = links.get(name)!
    const parameters = found.parameters.map(parameter => {
        const nested = parameter.fields?.length
            ? [
                  `<Expandable title="${parameter.fieldsOwner === `${name}.${parameter.name}` ? parameter.name : parameter.fieldsOwner} fields" defaultOpen>`,
                  ...parameter.fields.map(f => fieldBlock('ParamField', f, { self, required: !f.optional })),
                  '</Expandable>',
              ].join('\n\n')
            : undefined
        return fieldBlock('ParamField', parameter, { self, required: !parameter.optional, ...(nested && { nested }) })
    })
    const returnLinks = typeLinks(found.returns, self)
    const protocol = protocolLine(terms.get(name)?.protocol)
    const aliases = terms.get(name)?.aliases ?? []
    return [
        `### ${methodHeading(name, found.isStatic)}`,
        surfaceLine(name),
        ['```typescript', ...found.signatures, '```'].join('\n'),
        prose(found.doc, self),
        ...(parameters.length ? ['**Parameters**', ...parameters] : []),
        returnLinks.length === 1
            ? `**Returns** [${code(found.returns)}](${links.get(/`(\w+)`/.exec(returnLinks[0]!)![1]!)})`
            : `**Returns** ${code(found.returns)}${returnLinks.length ? `: ${returnLinks.join(', ')}` : ''}`,
        ...(found.result ? resultBlocks(found.result, self) : []),
        throwsBlock(found),
        after[name] ?? '',
        ...(protocol.length || aliases.length
            ? [
                  [
                      '<Accordion title="Protocol and other names">',
                      ...(protocol.length ? [`What Slate sends, by brand: ${protocol.join(' · ')}.`] : []),
                      ...(aliases.length ? [`Also called ${aliases.map(a => `*${a}*`).join(', ')}.`] : []),
                      '</Accordion>',
                  ].join('\n\n'),
              ]
            : []),
    ]
        .filter(Boolean)
        .join('\n\n')
}

// ------------------------------------------------------------------------------------ settings

interface Setting {
    id: string
    label: string
    value: string
    input: string
    options: string
    doc: string
    valueDoc: string
    named: string[]
    patterns: string[]
}

const typedSettings = (() => {
    const file = fileOf(join(source, 'camera/settings/typed-settings.ts'))
    const declaration = file.statements.find((s): s is ts.InterfaceDeclaration => ts.isInterfaceDeclaration(s) && s.name.text === 'TypedSettingTypes')
    if (!declaration) throw new Error('No TypedSettingTypes')
    const found = new Map<string, { value: string; input: string; options: string }>()
    for (const member of declaration.members) {
        if (!ts.isPropertySignature(member) || !member.type || !ts.isTypeReferenceNode(member.type)) continue
        const [value, input, options] = (member.type.typeArguments ?? []).map(a => flat(a.getText()))
        found.set(member.name.getText(), { value: value!, input: input ?? value!, options: options ? options.replace(/^\[|\]$/g, '') : '' })
    }
    return found
})()

function setting(id: string): Setting {
    const typed = typedSettings.get(id)
    if (!typed) throw new Error(`${id} has no typed getter and setter`)
    const setter = instance.getProperty(`set${pascal(id)}`)!
    const signature = checker.getSignaturesOfType(checker.getTypeOfSymbolAtLocation(setter, cameraClass!), ts.SignatureKind.Call).at(-1)!
    const type = checker.getTypeOfSymbolAtLocation(signature.parameters[0]!, cameraClass!)
    const members = type.isUnion() ? type.types : [type]
    const named = members.filter(m => m.isStringLiteral()).map(m => (m as ts.StringLiteralType).value)
    const patterns = members
        .filter(m => !m.isStringLiteral() && !(m.flags & ts.TypeFlags.Object))
        .map(m => unescaped(checker.typeToString(m)).replace(/^`|`$/g, '').replace(/\$\{number\}/g, '<number>'))
    const definition = checker.getTypeAtLocation(
        fileOf(join(source, 'camera/controls.ts')).statements.flatMap(s =>
            ts.isVariableStatement(s) ? s.declarationList.declarations.filter(d => d.name.getText() === 'cameraControlDefinitions') : []
        )[0]!
    )
    const valueSymbol = main.find(e => e.name === typed.value)?.symbol
    return {
        id,
        label: definitions[id]!.label,
        ...typed,
        doc: docOf(definition.getProperty(id)),
        valueDoc: docOf(valueSymbol),
        named,
        patterns,
    }
}
const settings = settingIds.map(setting)
const valueTypeSetting = new Map(settings.map(s => [s.value, s]))

const getterSignature = (s: Setting) => `get${pascal(s.id)}(): Promise<${s.value}>`
const setterSignature = (s: Setting) =>
    wrapSignature(`set${pascal(s.id)}`, [`value: ${s.input}`, ...(s.options ? [s.options] : [])], `Promise<${s.value}>`)

/** Other spellings `setControl`, the CLI and MCP take for a value, from `canonicalExposureInput` and `parseExposureTime`. */
const spellings: Record<string, string> = {
    shutterSpeed:
        'An `ExposureTime` object, or text `parseExposureTime` reads: `1/250`, `0.5"`, `0.5 s`, `180°`, `180 deg`, `bulb`, `time`, `flash sync`, `auto`. It must equal a value the camera offers, never a nearby one. Converting between an angle and a duration needs `context.framesPerSecond`.',
    iso: '`800` or `iso 800` for `ISO 800`; `auto` in any case.',
    aperture: '`f4`, `F4.0` or `4` for `f/4`; `auto` in any case. Only trailing zeros are dropped: `f/2.83` is refused, never written as `f/2.8`.',
    exposureMode: `The mode-dial letters ${Object.entries(values.exposureModeAliases as Record<string, string>)
        .map(([short, mode]) => `\`${short}\` (${mode})`)
        .join(', ')}, and the mode names in any case.`,
    exposureCompensation: '`+1` or `1 EV` for `+1.0`. Only exact one-decimal values: `+0.33` is refused, never rounded to `+0.3`.',
    meteringMode: 'The names in any case.',
    colorTemperature: 'A number of kelvin, or its whole-number text (`5600`), so every listed choice can be written back.',
    audioLevel: 'A number, or its whole-number text.',
}

/** Tables Slate keeps for a setting's names: an exact frequency per frame rate, a vendor's word per value. */
function nameTables(id: string): string {
    const table = (title: string, head: [string, string], rows: [string, string][]) =>
        [title, '', `| ${head[0]} | ${head[1]} |`, '| --- | --- |', ...rows.map(([a, b]) => `| ${a} | ${b} |`)].join('\n')
    if (id === 'frameRate')
        return table(
            'One name per exact frequency, so a rate never has two names:',
            ['Frames per second', 'Name'],
            Object.entries(values.frameRateNames as Record<string, string>).map(([hundredths, name]) => [(Number(hundredths) / 100).toFixed(2), code(name)])
        )
    const vendorTables: Record<string, Record<string, Record<string, string>>> = { digitalZoom: values.videoValueNames, liveViewQuality: values.liveViewValueNames }
    const names = vendorTables[id]
    if (!names) return ''
    return table(
        "Each brand's own value and the name Slate gives it:",
        ['Vendor property and value', 'Slate value'],
        Object.entries(names).flatMap(([property, map]) => Object.entries(map).map(([vendor, name]): [string, string] => [`\`${property}\` ${code(vendor)}`, code(name)]))
    )
}

const chips = (list: string[]) => list.map(v => `\`${v.replace(/\|/g, '\\|')}\``).join(' ')

function settingSection(s: Setting): string {
    const self = `${PAGE.settings}#${settingAnchor(s.id)}`
    const section = functionality.get(s.id)
    const getter = surfaces.get(`get${pascal(s.id)}`)
    const setter = surfaces.get(`set${pascal(s.id)}`)
    const protocol = protocolLine(terms.get(s.id)?.protocol)
    const retired = Object.entries((retiredValueSpellings as Record<string, Record<string, string>>)[s.id] ?? {})
    const valueLink = links.get(s.value)
    const numeric = !s.named.length && s.patterns.every(p => p === 'number')
    const count = s.named.length
    const rows: [string, string][] = [
        ['Id', `${code(s.id)}, for [\`setControl\`](${links.get('setControl')}) and \`getCapabilities().controls.${s.id}\``],
        ['Value type', valueLink ? `[\`${s.value}\`](${valueLink})` : code(s.value)],
        ...(getter && setter ? ([['MCP tools', `${code(getter.mcpTool)}, ${code(setter.mcpTool)}`], ['CLI commands', `${code(getter.cliCommand)}, ${code(setter.cliCommand)}`]] as [string, string][]) : []),
        ...(section ? ([['How to use it', `[${section.category}: ${section.title}](${section.href})`]] as [string, string][]) : []),
        ...(spellings[s.id] ? ([['Also accepted', spellings[s.id]!]] as [string, string][]) : []),
        ['Search words', definitions[s.id]!.aliases.map(a => `*${a}*`).join(', ')],
        ...(retired.length ? ([['Retired spellings', retired.map(([old, now]) => `${code(old)} is now ${code(now)}`).join('; ')]] as [string, string][]) : []),
    ]
    const tables = nameTables(s.id)
    return [
        `## ${s.label}`,
        [section?.what ?? '', s.doc, s.valueDoc].filter(Boolean).map(d => prose(d, self)).join('\n\n'),
        ['```typescript', getterSignature(s), setterSignature(s), '```'].join('\n'),
        ['| | |', '| --- | --- |', ...rows.map(([name, value]) => `| ${name} | ${cell(value)} |`)].join('\n'),
        numeric
            ? `**Values** A number on the camera's own scale. \`getCapabilities().controls.${s.id}\` gives its \`range\` or \`allowedValues\` now.`
            : [
                  `**Values** ${s.patterns.length ? `Patterns ${chips(s.patterns)}` : ''}${s.patterns.length && count ? ', and ' : ''}${count ? `${count} named value${count === 1 ? '' : 's'}` : ''}. A camera offers only some of them: \`getCapabilities().controls.${s.id}.allowedValues\` lists which, right now.`,
                  ...(count ? [count > 12 ? [`<Accordion title="Every named value (${count})">`, chips(s.named), '</Accordion>'].join('\n\n') : chips(s.named)] : []),
              ].join('\n\n'),
        tables ? ['<Accordion title="How the names are chosen">', tables, '</Accordion>'].join('\n\n') : '',
        protocol.length
            ? ['**Protocol properties** The vendor properties Slate reads and writes for it.', '', '| Brand | Properties |', '| --- | --- |', ...protocol.map(line => `| ${line.replace(/^\*\*(\w+)\*\* /, '$1 | ')} |`)].join('\n')
            : '',
    ]
        .filter(Boolean)
        .join('\n\n')
}

// --------------------------------------------------------------------------------------- pages

const generated = "{/* Generated from Slate's source by `bun apps/docs/scripts/generate-slate-reference.ts`. Do not edit. */}"
const front = (title: string, description: string, sidebar?: string) =>
    ['---', `title: "${title}"`, ...(sidebar ? [`sidebarTitle: "${sidebar}"`] : []), `description: "${description.replace(/"/g, '\\"')}"`, 'eyebrow: "For developers"', '---', '', generated].join('\n')

const referenceCards = (skip: string) =>
    [
        '<CardGroup cols={2}>',
        ...[
            ['Camera', 'camera', PAGE.camera, 'The class: constructor, every method, what each returns and throws.'],
            ['Settings', 'sliders-horizontal', PAGE.settings, 'Every setting id with its values, getter, setter and vendor properties.'],
            ['Types', 'braces', PAGE.types, 'Every exported type, field by field.'],
            ['Errors', 'triangle-alert', PAGE.errors, 'Every error class: when it is thrown and what to do.'],
            ['Entry points', 'package', PAGE.entries, 'Every import path of the package and what it exports.'],
        ]
            .filter(([, , href]) => href !== skip)
            .map(([title, icon, href, text]) => `<Card title="${title}" icon="${icon}" href="${href}">\n${text}\n</Card>`),
        '</CardGroup>',
    ].join('\n')

function cameraPage(): string {
    const options = checker.getDeclaredTypeOfSymbol(main.find(e => e.name === 'CameraOptions')!.symbol)
    const optionFields = fieldsOf(options, cameraClass!).map(f => fieldBlock('ParamField', noted('CameraOptions', f), { self: PAGE.camera }))
    const index = groups.map(group => {
        const names = group.methods.map(name => `[\`${name === 'discover' ? 'Camera.discover' : name}\`](#${slugOf(methodHeading(name, name === 'discover'))})`)
        if (group.title === 'Settings') names.push(`and a [typed getter and setter](#typed-getters-and-setters) per setting`)
        return `| [${group.title}](#${slugOf(group.title)}) | ${names.join(' ')} |`
    })
    const categories = [...new Set(settings.map(s => functionality.get(s.id)?.category ?? 'Other'))]
    const settingRows = categories.flatMap(category =>
        settings
            .filter(s => (functionality.get(s.id)?.category ?? 'Other') === category)
            .map(s => {
                const href = `${PAGE.settings}#${settingAnchor(s.id)}`
                const type = links.get(s.value)
                return `| [${s.label}](${href}) | \`get${pascal(s.id)}\` \`set${pascal(s.id)}\` | ${type ? `[\`${s.value}\`](${type})` : code(s.value)} | ${functionality.get(s.id) ? `[${category}](${functionality.get(s.id)!.href})` : category} |`
            })
    )
    const errorRows = ['CameraUnsupportedError', 'CameraRefusedError', 'CameraOutcomeUnknownError'].map(name => {
        const symbol = mainErrors.find(e => e.name === name)!.symbol
        return `| [\`${name}\`](${links.get(name)}) | ${cell(inline(flat(docOf(symbol))))} |`
    })
    const sections = groups.map(group =>
        [
            `## ${group.title}`,
            group.intro,
            ...group.methods.map(methodSection),
            ...(group.title === 'Settings'
                ? [
                      '### Typed getters and setters',
                      "Each setting has a getter and a setter named after its id. The getter reads the current value; the setter accepts only that setting's values, refuses one the camera does not offer before sending anything, and resolves to the value read back. Both are `setControl` and `getCapabilities()` underneath, and each is an MCP tool and a CLI command of the same name.",
                      ['```typescript', "const speed = await camera.setShutterSpeed('1/250') // read back", "const iso = await camera.getIso() // 'ISO 800'", '```'].join('\n'),
                      ['| Setting | Getter and setter | Value type | Functionality |', '| --- | --- | --- | --- |', ...settingRows].join('\n'),
                      `The [settings reference](${PAGE.settings}) has every value each one takes.`,
                  ]
                : []),
        ].join('\n\n')
    )
    return [
        front('Camera API', 'Every Camera method with its signature, parameters, result, errors, MCP tool and CLI command: connection, settings, focus, zoom, photos, live view, video, files and events.', 'Camera'),
        'Everything a camera can do from your code is a method of one class, `Camera`. This page lists each one with its exact signature, what it takes, what it resolves to and how it fails.',
        '```typescript\nimport { Camera } from \'@darkgrade/slate\'\n\nconst camera = new Camera()\nawait camera.connect()\n```',
        '`Camera` picks the right driver when it connects, so no method is named after a vendor. Every method except `on` and `off` is also an MCP tool (`camera_` plus the method in snake_case) and a CLI command (`darkgrade camera` plus the method in kebab-case), with the same inputs and result. [`getCapabilities()`](#getcapabilities) says whether the connected camera can do an operation now, and why not.',
        ['| Group | Methods |', '| --- | --- |', '| [Constructor](#constructor) | `new Camera(options?)` |', ...index].join('\n'),
        referenceCards(PAGE.camera),
        '## Constructor',
        '```typescript\nnew Camera(options?: CameraOptions)\n```',
        'Makes a camera without opening it: nothing is sent until [`connect()`](#connect). Every option is optional.',
        `<Expandable title="CameraOptions fields" defaultOpen>\n\n${optionFields.join('\n\n')}\n\n</Expandable>`,
        '## Errors',
        'Every operation fails in one of three ways, and the class says what happened to the camera:',
        ['| Error | Meaning |', '| --- | --- |', ...errorRows].join('\n'),
        `\`CameraConfirmationError\` (a setting did not read back) and \`CameraClipNotFoundError\` (no new clip after Stop) are kinds of \`CameraOutcomeUnknownError\`. Each error carries \`operation\`, the method name or setting id that failed. A malformed argument is refused before anything is sent: \`connect()\` and \`on()\` throw \`TypeError\`, and \`takePhoto\`, \`getMediaPreview\` and \`setClock\` throw \`CameraRefusedError\`. The [errors reference](${PAGE.errors}) has every class, its fields and how to handle it.`,
        ...sections,
        '## Telemetry',
        'With telemetry on, each `Camera` call is recorded as one `call` entry with a `callId`, and the protocol commands it sent carry the same `callId`, so a failed call can be read with the exact exchange behind it. `darkgrade telemetry status` and `darkgrade telemetry opt-out` control it; the [privacy policy](https://darkgrade.com/privacy) says what is collected.',
        '## Protocol access',
        `Raw PTP commands, property reads and writes, registries and vendor drivers live outside \`Camera\`, on \`protocolSession(camera)\` from the unsupported [\`@darkgrade/slate/protocol\`](${PAGE.entries}#darkgradeslateprotocol) entry. They share the camera's session but are not confirmed the way \`Camera\` operations are. The [PTP reference](/slate/ptp-reference/operation-definitions) lists every operation, property and event by brand.`,
        "```typescript\nimport {\n    genericOperationRegistry,\n    protocolSession,\n} from '@darkgrade/slate/protocol'\n\nconst session = protocolSession(camera)\nconst { GetDeviceInfo } = genericOperationRegistry\nconst reply = await session.send(GetDeviceInfo, {})\nconsole.log(session.vendorId, reply.data)\n```",
        '',
    ].join('\n\n')
}

function settingsPage(): string {
    const rows = settings.map(s => {
        const section = functionality.get(s.id)
        return `| [${s.label}](#${settingAnchor(s.id)}) | ${code(s.id)} | ${links.get(s.value) ? `[\`${s.value}\`](${links.get(s.value)})` : code(s.value)} | ${section ? `[${section.category}](${section.href})` : ''} |`
    })
    return [
        front('Settings reference', 'Every Slate setting id with its getter and setter, value type, every value it can take, other names, and the vendor properties behind it on Canon, Nikon and Sony.', 'Settings'),
        `Every setting a camera can have, under one id and one spelling of its values on every brand. Read and write one with its typed getter and setter (\`get\` or \`set\` and the id: \`getIso\`, \`setIso\`), or with [\`setControl\`](${links.get('setControl')}) by id.`,
        "```typescript\n// Typed: only an Iso compiles.\nawait camera.setIso('ISO 800')\n// By id: for a UI that lists every setting.\nawait camera.setControl('iso', 'ISO 800')\n\nconst { controls } = await camera.getCapabilities()\nconsole.log(controls.iso?.value, controls.iso?.allowedValues)\n```",
        `A camera has only some of these settings, and offers only some values of each: \`getCapabilities().controls\` is what the connected camera has now, as a [\`CameraControlState\`](${links.get('CameraControlState')}) per id. A setter refuses a value the camera does not offer with [\`CameraRefusedError\`](${links.get('CameraRefusedError')}) before sending anything; a getter throws [\`CameraUnsupportedError\`](${links.get('CameraUnsupportedError')}) when the setting is absent or does not apply in the current mode.`,
        ['| Setting | Id | Value type | Functionality |', '| --- | --- | --- | --- |', ...rows].join('\n'),
        ...settings.map(settingSection),
        '## Related',
        referenceCards(PAGE.settings),
        '',
    ].join('\n\n')
}

// --------------------------------------------------------------------------------------- types

const typeGroups: [string, RegExp, string][] = [
    ['Camera', /^camera\/index\.ts$/, 'The constructor.'],
    ['Options and results', /^camera\/driver\.ts$/, 'What the operations take and resolve to.'],
    ['Capabilities and controls', /^camera\/controls\.ts$/, 'What `getCapabilities()` returns and `setControl` takes.'],
    ['Setting values', /^camera\/settings\/values\.ts$/, 'One type per setting: the values its getter returns and its setter takes.'],
    ['Typed settings', /^camera\/settings\/typed-settings\.ts$/, 'The types the typed getters and setters are declared with.'],
    ['Exposure time', /^camera\/exposure-time\.ts$/, 'A shutter speed as a duration or an angle, whatever its spelling.'],
    ['Recovery', /^vendors\/generic\//, 'What `recover()` takes and reports.'],
    ['Identification', /^camera\/(identification|validated-models)/, 'Which model a camera is, and whether Slate has validated it.'],
    ['Workflows', /^(workflows|vendors\/camera-power)/, 'The types of the workflows built on `Camera`.'],
    ['Protocol and transport', /^(ptp|transport|core)\//, 'The connection under a `Camera`.'],
    ['Other', /./, ''],
]

/** A type alias as it is declared: a union one member per line once it is long. */
function aliasBlock(name: string, node: ts.TypeNode, generics: string): string {
    const head = `type ${name}${generics} =`
    const text = typeText(node)
    if (`${head} ${text}`.length <= WIDTH) return `${head} ${text}`
    if (ts.isUnionTypeNode(node)) return [head, ...node.types.flatMap(t => pretty(`| ${typeText(t)}`, '    '))].join('\n')
    if (ts.isConditionalTypeNode(node))
        return [
            head,
            `    ${typeText(node.checkType)} extends ${typeText(node.extendsType)}`,
            `        ? ${typeText(node.trueType)}`,
            `        : ${typeText(node.falseType)}`,
        ].join('\n')
    if (!node.getText().includes('\n') && text.length <= WIDTH - 4) return `${head}\n    ${text}`
    const lines = node.getText().split('\n')
    const indent = Math.min(...lines.slice(1).filter(l => l.trim()).map(l => /^\s*/.exec(l)![0].length))
    const dedented = [lines[0]!, ...lines.slice(1).map(l => l.slice(Number.isFinite(indent) ? indent : 0))]
    const wrapped = dedented.flatMap(line => {
        if (line.length <= WIDTH || !line.includes(' ? ')) return [line]
        const pad = /^\s*/.exec(line)![0]
        const [first, ...rest] = line.trim().split(/ (?=[?:] )/)
        return [pad + first, ...rest.map(part => `${pad}    ${part}`)]
    })
    return `${head} ${wrapped.join('\n')}`
}

/** The literal members a type resolves to, when its declaration does not spell them out. */
function resolvedValues(symbol: ts.Symbol, declared: string): string {
    const type = checker.getDeclaredTypeOfSymbol(symbol)
    const members = type.isUnion() ? type.types : [type]
    const literals = members.filter(m => m.isStringLiteral()).map(m => (m as ts.StringLiteralType).value)
    const patterns = members
        .filter(m => m.flags & ts.TypeFlags.TemplateLiteral)
        .map(m => unescaped(checker.typeToString(m)).replace(/^`|`$/g, '').replace(/\$\{number\}/g, '<number>').replace(/\$\{string\}/g, '<text>'))
    if (!literals.length || literals.every(l => declared.includes(`'${l}'`))) return ''
    return [`<Accordion title="Every value (${literals.length}${patterns.length ? ', plus patterns' : ''})">`, ...(patterns.length ? [`Patterns: ${chips(patterns)}`] : []), chips(literals), '</Accordion>'].join('\n\n')
}

function typeSection(name: string, symbol: ts.Symbol): string {
    const self = links.get(name)!
    const declaration = symbol.declarations?.find(d => ts.isInterfaceDeclaration(d) || ts.isTypeAliasDeclaration(d))
    if (!declaration) return [`## ${name}`, prose(docOf(symbol), self)].join('\n\n')
    const generics = declaration.typeParameters ? `<${declaration.typeParameters.map(t => flat(t.getText())).join(', ')}>` : ''
    const type = checker.getDeclaredTypeOfSymbol(symbol)
    const isInterface = ts.isInterfaceDeclaration(declaration)
    const literal = !isInterface && ts.isTypeLiteralNode(declaration.type)
    const listed = isInterface || literal
    const heritage = isInterface ? (declaration.heritageClauses ?? []).map(h => flat(h.getText())).join(' ') : ''
    const head = listed
        ? `${isInterface ? 'interface' : 'type'} ${name}${generics}${heritage ? ` ${heritage}` : ''}`
        : aliasBlock(name, (declaration as ts.TypeAliasDeclaration).type, generics)
    const fields = listed ? fieldsOf(type, declaration).map(f => fieldBlock('ResponseField', noted(name, f), { self })) : []
    const ofSetting = valueTypeSetting.get(name)
    const references = listed ? typeLinks(heritage, self) : typeLinks(flat((declaration as ts.TypeAliasDeclaration).type.getText()), self)
    return [
        `## ${name}`,
        prose(docOf(symbol), self),
        ['```typescript', head, '```'].join('\n'),
        ...fields,
        listed ? '' : resolvedValues(symbol, head),
        ...(references.length ? [`${listed ? 'Extends' : 'Uses'} ${references.join(', ')}.`] : []),
        ofSetting ? `The value of the [${ofSetting.label}](${PAGE.settings}#${settingAnchor(ofSetting.id)}) setting.` : '',
    ]
        .filter(Boolean)
        .join('\n\n')
}

function typesPage(): string {
    const grouped = typeGroups.map(([title, pattern, intro]) => ({ title, pattern, intro, types: [] as typeof mainTypes }))
    for (const entry of mainTypes) grouped.find(g => g.pattern.test(pathOf(entry.symbol)))!.types.push(entry)
    const used = grouped.filter(g => g.types.length)
    const index = used.map(g => `| ${g.title} | ${g.types.map(t => `[\`${t.name}\`](#${t.name.toLowerCase()})`).join(' ')} |`)
    return [
        front('Types reference', 'Every type exported by @darkgrade/slate with its fields, their types and documentation: options, results, capabilities, setting values and workflow types.', 'Types'),
        `Every type you can import from \`@darkgrade/slate\`, as its source declares it. A field ending in \`?\` may be absent: Slate leaves out what a camera does not report, and never guesses it.`,
        "```typescript\nimport type { CameraCapabilities, Photo } from '@darkgrade/slate'\n```",
        ['| Group | Types |', '| --- | --- |', ...index].join('\n'),
        ...used.flatMap(g => g.types.map(t => typeSection(t.name, t.symbol))),
        '## Related',
        referenceCards(PAGE.types),
        '',
    ].join('\n\n')
}

// -------------------------------------------------------------------------------------- errors

const importPath = (path: string) => `@darkgrade/slate${path === '.' ? '' : path.slice(1)}`

function ownFields(symbol: ts.Symbol): Field[] {
    const declaration = symbol.declarations?.find(ts.isClassDeclaration)
    if (!declaration) return []
    const hidden = (node: ts.Node) =>
        ts.canHaveModifiers(node) &&
        (ts.getModifiers(node) ?? []).some(m => [ts.SyntaxKind.PrivateKeyword, ts.SyntaxKind.ProtectedKeyword, ts.SyntaxKind.StaticKeyword].includes(m.kind))
    const fields: Field[] = []
    for (const member of declaration.members) {
        if (ts.isPropertyDeclaration(member) && !hidden(member) && member.name.getText() !== 'name') {
            const value = member.initializer ? flat(member.initializer.getText()) : undefined
            fields.push({
                name: member.name.getText(),
                type: member.type ? flat(member.type.getText()) : tidy(checker.typeToString(checker.getTypeAtLocation(member))),
                optional: !!member.questionToken,
                doc: docOf(checker.getSymbolAtLocation(member.name)) || (value ? `Always \`${value}\`.` : ''),
            })
        }
        if (ts.isConstructorDeclaration(member))
            for (const parameter of member.parameters)
                if (ts.getModifiers(parameter)?.length && !hidden(parameter))
                    fields.push({
                        name: parameter.name.getText(),
                        type: flat(parameter.type?.getText() ?? 'unknown'),
                        optional: !!parameter.questionToken,
                        doc: docOf(checker.getSymbolAtLocation(parameter.name)),
                    })
    }
    return fields
}

const fieldNotes: Record<string, string> = {
    operation: 'The method name or setting id that failed.',
    'PTPError.operation': 'The PTP operation of the transaction that failed, when known.',
    'PTPError.transactionId': 'The transaction it happened in, when known.',
    expected: 'The value or state that was asked for.',
    observed: 'What the camera showed instead; `null` when it showed nothing.',
    phase: 'The phase of the transaction that timed out.',
    timeoutMilliseconds: 'How long Slate waited.',
    violation: 'How the reply broke the framing.',
    code: 'The PTP response code the camera answered with.',
}

function errorSection(name: string, symbol: ts.Symbol): string {
    const self = links.get(name)!
    const chain: { name: string; symbol?: ts.Symbol }[] = []
    for (let base = baseOf(symbol); base; base = base.symbol ? baseOf(base.symbol) : undefined) chain.push(base)
    const note = errorNotes[name]
    const describe = (owner: string, f: Field) => ({ ...f, doc: f.doc || fieldNotes[`${owner}.${f.name}`] || fieldNotes[f.name] || '' })
    const seen = new Set<string>()
    const all = [{ name, symbol }, ...chain].flatMap(owner =>
        owner.symbol
            ? ownFields(owner.symbol)
                  .filter(f => !seen.has(f.name) && seen.add(f.name))
                  .map(f => ({ owner: owner.name, field: describe(owner.name, f) }))
            : []
    )
    const fields = all.map(({ owner, field }) =>
        fieldBlock('ResponseField', { ...field, doc: [field.doc, owner === name ? '' : `Inherited from \`${owner}\`.`].filter(Boolean).join(' ') }, { self })
    )
    const hasCause = name.startsWith('Camera')
    return [
        `## ${name}`,
        `<span className="label-meta">extends ${chain.map(c => c.name).join(' › ')}</span>`,
        prose(docOf(symbol), self),
        ...(note ? [`**When** ${inline(note.when, self)}`, `**What to do** ${inline(note.handle, self)}`] : []),
        ...fields,
        fieldBlock('ResponseField', { name: 'message', type: 'string', optional: false, doc: 'What happened, in words you can show a person.' }),
        ...(hasCause || name.startsWith('PTP')
            ? [fieldBlock('ResponseField', { name: 'cause', type: 'unknown', optional: true, doc: hasCause ? 'The transport or protocol error behind it, when one caused it.' : 'The lower-level error behind it, when there is one.' })]
            : []),
    ]
        .filter(Boolean)
        .join('\n\n')
}

function errorsPage(): string {
    const cameraErrors = mainErrors.filter(e => e.name.startsWith('Camera'))
    const order = ['CameraUnsupportedError', 'CameraRefusedError', 'CameraOutcomeUnknownError', 'CameraConfirmationError', 'CameraClipNotFoundError']
    cameraErrors.sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name))
    const protocolErrors = mainErrors.filter(e => !e.name.startsWith('Camera')).sort((a, b) => Number(b.name === 'PTPError') - Number(a.name === 'PTPError'))
    const row = (e: (typeof mainErrors)[number]) =>
        `| [\`${e.name}\`](#${e.name.toLowerCase()}) | ${code(baseOf(e.symbol)?.name ?? 'Error')} | ${cell(inline(sentences(docOf(e.symbol) || errorNotes[e.name]?.when || '', 2)))} |`
    const elsewhere = entries.flatMap(entry =>
        entry.paths[0] === '.'
            ? []
            : exportsOf(entry.file)
                  .map(s => ({ name: s.name, symbol: resolved(s) }))
                  .filter(e => kindOf(e.symbol) === 'class' && isError(e.symbol) && !mainErrors.some(m => m.name === e.name))
                  .map(e => ({ ...e, path: entry.paths[0]! }))
    )
    const others = elsewhere.filter((e, i) => elsewhere.findIndex(o => o.name === e.name) === i)
    const mapping = fileOf(cameraFile).statements.find((s): s is ts.FunctionDeclaration => ts.isFunctionDeclaration(s) && s.name?.text === 'withPublicErrors')
    const mappingDoc = mapping ? docOf(checker.getSymbolAtLocation(mapping.name!)) : ''
    return [
        front('Errors reference', 'Every error class Slate throws: the three public Camera errors and their kinds, the PTP protocol errors, their fields, when each is thrown and what to do.', 'Errors'),
        'A `Camera` operation fails in one of three ways, and the class tells you what happened to the camera: nothing was sent, the camera said no, or the command went out and was not confirmed. Branch on the class, never on the message.',
        [
            '```typescript',
            'import {',
            '    CameraOutcomeUnknownError,',
            '    CameraRefusedError,',
            '    CameraUnsupportedError,',
            "} from '@darkgrade/slate'",
            '',
            'try {',
            "    await camera.setIso('ISO 800')",
            '} catch (error) {',
            '    if (error instanceof CameraUnsupportedError) {',
            '        // Nothing was sent: no ISO setting in this mode.',
            '    } else if (error instanceof CameraRefusedError) {',
            '        // Nothing changed: offer the values listed now.',
            '        const { controls } = await camera.getCapabilities()',
            '        console.log(controls.iso?.allowedValues)',
            '    } else if (error instanceof CameraOutcomeUnknownError) {',
            '        // Sent, not confirmed, never resent: read first.',
            '        console.log(await camera.getIso(), error.cause)',
            '    } else throw error',
            '}',
            '```',
        ].join('\n'),
        '## Camera errors',
        ['| Error | Extends | Meaning |', '| --- | --- | --- |', ...cameraErrors.map(row)].join('\n'),
        "Each carries `operation`, so a host can say which request failed without reading the message. An argument of the wrong shape is not a camera outcome: `connect()` and `on()` throw a plain `TypeError` for one, before anything is sent. A failed device selection before any command (no matching USB device, or several) is rethrown as it is.",
        ...(mappingDoc ? ['<Accordion title="How connection failures become these errors">', prose(mappingDoc.replace(/^Runs a connection operation and reports/, '`connect`, `getInfo`, `recover` and `disconnect` report')), '</Accordion>'] : []),
        '## Protocol errors',
        `The failures of the connection under a \`Camera\`: a cable, a transport or a camera that misbehaves. They reach you directly from raw calls on \`protocolSession(camera)\`, and as the \`cause\` of a Camera error. Every one carries the operation and transaction it happened in.`,
        ['| Error | Extends | Meaning |', '| --- | --- | --- |', ...protocolErrors.map(row)].join('\n'),
        ...cameraErrors.map(e => errorSection(e.name, e.symbol)),
        ...protocolErrors.map(e => errorSection(e.name, e.symbol)),
        ...(others.length
            ? [
                  '## Errors of other entry points',
                  `Thrown by code outside \`Camera\`, and exported from the [entry point](${PAGE.entries}) named.`,
                  ['| Error | Import from | Meaning |', '| --- | --- | --- |', ...others.map(e => `| ${code(e.name)} | ${code(importPath(e.path))} | ${cell(inline(summaryOf(e.symbol)))} |`)].join('\n'),
              ]
            : []),
        '## Related',
        referenceCards(PAGE.errors),
        '',
    ].join('\n\n')
}

// -------------------------------------------------------------------------------- entry points

/** One line about an export: its doc comment's first sentence, else what its declaration says. */
function summaryOf(symbol: ts.Symbol): string {
    const doc = sentence(docOf(symbol))
    // What an export does to data is the privacy policy's to say, not a table cell's: such a line gives way to the signature.
    if (doc && !/sanitiz|never retain|\blocal\b|credential|encrypt/i.test(doc)) return doc
    if (errorNotes[symbol.name]) return sentence(errorNotes[symbol.name]!.when)
    const declaration = symbol.valueDeclaration ?? symbol.declarations?.[0]
    if (!declaration) return ''
    const short = (text: string) => (text.length <= 96 ? `\`${text.replace(/`/g, "'")}\`` : '')
    if (ts.isFunctionDeclaration(declaration)) {
        const parameters = declaration.parameters.map(p => `${p.name.getText()}${p.questionToken || p.initializer ? '?' : ''}`).join(', ')
        const signature = checker.getSignatureFromDeclaration(declaration)
        const returns = signature ? tidy(checker.typeToString(signature.getReturnType())) : 'void'
        return short(`(${parameters}) => ${returns}`) || `\`(${parameters})\``
    }
    if (ts.isTypeAliasDeclaration(declaration)) return short(typeText(declaration.type))
    if (ts.isInterfaceDeclaration(declaration) || ts.isClassDeclaration(declaration)) {
        const hidden = (member: ts.Symbol) =>
            (member.declarations ?? []).some(
                d => ts.canHaveModifiers(d) && (ts.getModifiers(d) ?? []).some(m => m.kind === ts.SyntaxKind.PrivateKeyword || m.kind === ts.SyntaxKind.ProtectedKeyword)
            )
        const members = checker
            .getPropertiesOfType(checker.getDeclaredTypeOfSymbol(symbol))
            .filter(m => !hidden(m) && !m.name.startsWith('_'))
            .map(m => m.name)
        return members.length ? `Has ${members.slice(0, 6).map(m => `\`${m}\``).join(', ')}${members.length > 6 ? ', …' : ''}.` : ''
    }
    if (ts.isVariableDeclaration(declaration)) return short(tidy(checker.typeToString(checker.getTypeAtLocation(declaration))))
    return ''
}

/** The exports an entry point is shown with, in its import example. */
const entryExamples: Record<string, string> = {
    '.': "import { Camera } from '@darkgrade/slate'",
    './controls': "import { parseExposureTime } from '@darkgrade/slate/controls'",
    './protocol': "import { protocolSession } from '@darkgrade/slate/protocol'",
    './runtime': "import { CameraRuntime } from '@darkgrade/slate/runtime'",
    './runtime/browser': "import { HttpCameraClient } from '@darkgrade/slate/runtime/browser'",
    './runtime/mcp': [
        "import { serveStdio } from '@modelcontextprotocol/server/stdio'",
        "import { HttpCameraClient } from '@darkgrade/slate/runtime'",
        "import { createCameraMcpServer } from '@darkgrade/slate/runtime/mcp'",
        '',
        '// Tools run on the cameras a host already holds.',
        'const client = new HttpCameraClient(hostUrl)',
        'await serveStdio(() => createCameraMcpServer(client))',
    ].join('\n'),
    './runtime/ownership': "import { HardwareCoordinator } from '@darkgrade/slate/runtime/ownership'",
    './cli': ["import { runDarkgradeCli } from '@darkgrade/slate/cli'", '', 'const exitCode = await runDarkgradeCli(process.argv.slice(2))'].join('\n'),
    './telemetry': "import { createApplicationDiagnostics } from '@darkgrade/slate/telemetry'",
}

/** An import that would scroll sideways is written one name per line. */
function importLine(line: string): string {
    const found = /^import \{ (.+) \} from ('.+')$/.exec(line)
    if (!found || line.length <= WIDTH) return line
    return ['import {', ...found[1]!.split(', ').map(name => `    ${name},`), `} from ${found[2]}`].join('\n')
}

/** A file's own doc comment: the first block comment, when it comes before the first statement's own. */
function moduleDoc(path: string): string {
    const file = fileOf(path)
    const first = file.statements[0]
    if (!first || !(ts.isImportDeclaration(first) || ts.isExportDeclaration(first))) return ''
    const range = (ts.getLeadingCommentRanges(file.text, first.getFullStart()) ?? []).find(r => file.text.slice(r.pos, r.pos + 3) === '/**')
    if (!range) return ''
    return file.text
        .slice(range.pos + 3, range.end - 2)
        .split('\n')
        .map(line => line.replace(/^\s*\* ?/, ''))
        .join('\n')
        .trim()
}

function entrySection(entry: Entry): string {
    const [path, ...also] = entry.paths
    const name = importPath(path!)
    const exported = exportsOf(entry.file)
        .map(s => ({ name: s.name, symbol: resolved(s) }))
        .sort((a, b) => a.name.localeCompare(b.name))
    const kinds: [string, Kind[]][] = [
        ['Classes', ['class']],
        ['Functions', ['function']],
        ['Constants', ['const', 'enum', 'namespace']],
        ['Types', ['interface', 'type', 'unknown']],
    ]
    const row = (e: { name: string; symbol: ts.Symbol }) => {
        const href = main.some(m => m.name === e.name && m.symbol === e.symbol) || path === '.' ? links.get(e.name) : undefined
        const variable = e.symbol.valueDeclaration
        const arrow = kindOf(e.symbol) === 'const' && variable && ts.isVariableDeclaration(variable) && variable.initializer && ts.isArrowFunction(variable.initializer)
        const label = `${e.name}${kindOf(e.symbol) === 'function' || arrow ? '()' : ''}`
        return `| ${href ? `[\`${label}\`](${href})` : code(label)} | ${cell(inline(summaryOf(e.symbol)))} |`
    }
    const tables = kinds.flatMap(([title, list]) => {
        const rows = exported.filter(e => list.includes(kindOf(e.symbol)))
        if (!rows.length) return []
        const table = ['| Export | What it is |', '| --- | --- |', ...rows.map(row)].join('\n')
        return [rows.length > 12 || exported.length > 30 ? [`<Accordion title="${title} (${rows.length})">`, table, '</Accordion>'].join('\n\n') : [`**${title}**`, table].join('\n\n')]
    })
    const first = exported.find(e => ['class', 'function'].includes(kindOf(e.symbol)))?.name ?? exported[0]?.name
    const example = entryExamples[path!] ?? (first ? `import { ${first} } from '${name}'` : '')
    for (const imported of /\{ ([^}]+) \} from '([^']+)'/.exec(example.split('\n').find(l => l.includes(`'${name}'`)) ?? '')?.[1]?.split(', ') ?? [])
        if (!exported.some(e => e.name === imported)) throw new Error(`${name} does not export ${imported}`)
    const doc = moduleDoc(entry.file)
    return [
        `## ${name}`,
        `<span className="label-meta">${relative(join(slate, '..', '..'), entry.file)}</span>`,
        inline(entryNotes[path!] ?? sentence(doc)),
        ...(also.length ? [`Also importable as ${also.map(p => code(importPath(p))).join(', ')}.`] : []),
        ...(entry.browser ? [`A bundler that honours the \`browser\` condition gets \`${entry.browser.replace(/\.mjs$/, '')}\` instead, the same as ${code(`${name}/browser`)}.`] : []),
        ...(example ? [`\`\`\`typescript\n${example.split('\n').map(importLine).join('\n')}\n\`\`\``] : []),
        ...tables,
    ]
        .filter(Boolean)
        .join('\n\n')
}

function entriesPage(): string {
    const index = entries.map(entry => {
        const name = importPath(entry.paths[0]!)
        return `| [\`${name}\`](#${slugOf(name)}) | ${cell(inline(sentence(entryNotes[entry.paths[0]!] ?? moduleDoc(entry.file))))} | ${exportsOf(entry.file).length} |`
    })
    return [
        front('Entry points', 'Every import path of the @darkgrade/slate package and what each exports: the camera API, controls, runtime, MCP server, protocol access, the CLI and telemetry.', 'Entry points'),
        'Slate is one package with several import paths. Most code needs only the first: `Camera` and its types. The others are for a browser page that draws controls, a host that shares one camera between callers, an MCP server, raw protocol work, and the `darkgrade` command inside another executable.',
        "```typescript\nimport { Camera } from '@darkgrade/slate'\n```",
        ['| Import path | For | Exports |', '| --- | --- | --- |', ...index].join('\n'),
        `Slate needs Node ${String(manifest.engines.node).replace(/^>=/, '')} or later. \`@modelcontextprotocol/server\`, \`zod\` and \`pg\` are optional peer dependencies, needed only by the entry points that name them below.`,
        ...entries.map(entrySection),
        '## Related',
        referenceCards(PAGE.entries),
        '',
    ].join('\n\n')
}

// ------------------------------------------------------------------------------------- writing

// Every public method of Camera is on the page: a new one fails here until it is given a group.
const grouped = new Set(groups.flatMap(g => g.methods))
const typed = new Set(settingIds.flatMap(id => [`get${pascal(id)}`, `set${pascal(id)}`]))
const ungrouped = [...surfaces.keys(), 'on', 'off'].filter(name => !grouped.has(name) && !typed.has(name))
if (ungrouped.length) throw new Error(`Camera methods in no group of the reference: ${ungrouped.join(', ')}`)

const pages: [string, string][] = [
    [join(docs, 'slate/getting_started/camera.mdx'), cameraPage()],
    [join(docs, 'slate/reference/settings.mdx'), settingsPage()],
    [join(docs, 'slate/reference/types.mdx'), typesPage()],
    [join(docs, 'slate/reference/errors.mdx'), errorsPage()],
    [join(docs, 'slate/reference/entry-points.mdx'), entriesPage()],
]
const check = process.argv.includes('--check')
const stale: string[] = []
for (const [path, text] of pages) {
    const current = existsSync(path) ? readFileSync(path, 'utf8') : ''
    if (current === text) continue
    if (check) stale.push(path)
    else {
        mkdirSync(dirname(path), { recursive: true })
        writeFileSync(path, text)
    }
}
if (stale.length) {
    console.error(`Out of date (run bun apps/docs/scripts/generate-slate-reference.ts):\n${stale.join('\n')}`)
    process.exit(1)
}
console.log(check ? 'The Slate reference is up to date' : `Wrote ${pages.length} pages`)
