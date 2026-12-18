import GithubSlugger from 'github-slugger'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

/**
 * Writes Slate's API reference from Slate itself: the Camera class (`slate/getting_started/camera.mdx`),
 * every setting (`slate/reference/settings.mdx`), every exported type (`types.mdx`, an index, and its five `types-*.mdx` parts), every error class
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
const { cameraMakes } = await load('vendors/vendors.ts')
const { untypedSettingValues } = await import('./untyped-setting-values')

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
/** A setting with a typed getter and setter is two operations (`getIso`, `setIso`); the rest are written by id only. */
const typedIds = settingIds.filter(id => surfaces.has(`set${id[0]!.toUpperCase()}${id.slice(1)}`))
const untypedIds = settingIds.filter(id => !typedIds.includes(id))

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
            ...(target.browser && { browser: String(target.browser.import ?? target.browser).replace(/^\.\/dist\//, '') }),
        })
}
const cameraFile = join(source, 'camera/index.ts')
// The collector imports itself through the package's `#telemetry-server/*`, which points at the build: read its source.
const paths: Record<string, string[]> = { ...parsed.options.paths, '#telemetry-server/*': [join(source, 'telemetry/server/*')] }
// It also imports Slate by its package name, which resolves to the build too.
for (const entry of entries) for (const path of entry.paths) paths[`@darkgrade/slate${path.slice(1)}`] = [entry.file]
const program = ts.createProgram([cameraFile, ...entries.map(e => e.file)], { ...parsed.options, paths, noEmit: true })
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
        .replace(/:?\s*https?:\/\/\S+/g, '.')
        .replace(/(?<!\.)\.\.$/, '.')
        // The Throws table under a method lists its errors; a bare list of them in the prose repeats it.
        .replace(/\s*Errors: (?:Camera\w+Error[,.]\s*)+/g, ' ')
        .replace(/\bdarkgrade waits\b/g, 'Slate waits')
        // Pointers into Slate's own source tree mean nothing to someone who imports the package.
        .replace(/\s*\(see `@[\w/-]+`\)/g, '')
        .replace(/\s*\(`@[\w/-]+`\)/g, '')
        .replace(/\s+From the codecs\.$/, '')
        .replace(/\s*\(see (?:USBTransportOptions\.usb|ConnectOptions)\)/g, '')
        .replace(/ Values are the canonical names of `@camera\/settings\/values`\./g, '')
        // Slate is the library, and products are listed Studio, MCP, CLI, Slate.
        .replace(/\bas the library returned it\b/g, 'as Slate returned it')
        .replace(/\bCLI and Studio use the same file\b/g, 'Studio and the CLI use the same file')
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

/**
 * What a caller passes to `Camera`: every exported type named in a public method's parameters, and the types
 * those are made of. A type a method also resolves to (a `MediaItem` handed back to a download) is a result.
 */
const passed = (() => {
    const named = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').match(/\b[A-Z]\w*/g) ?? []
    const exported = new Map(mainTypes.map(e => [e.name, e.symbol]))
    const taken = new Set<string>()
    const returned = new Set<string>()
    for (const member of cameraClass.members) {
        if (!ts.isMethodDeclaration(member) && !ts.isConstructorDeclaration(member)) continue
        if (member.modifiers?.some(m => m.kind === ts.SyntaxKind.PrivateKeyword || m.kind === ts.SyntaxKind.ProtectedKeyword)) continue
        for (const parameter of member.parameters) for (const word of named(parameter.type?.getText() ?? '')) taken.add(word)
        if (ts.isMethodDeclaration(member)) for (const word of named(member.type?.getText() ?? '')) returned.add(word)
    }
    const closed = (seed: Set<string>, stop: Set<string>) => {
        const all = new Set<string>()
        const queue = [...seed]
        for (let name = queue.pop(); name; name = queue.pop()) {
            const symbol = exported.get(name)
            if (!symbol || all.has(name) || stop.has(name)) continue
            all.add(name)
            for (const declaration of symbol.declarations ?? []) queue.push(...named(declaration.getText()))
        }
        return all
    }
    return closed(taken, returned)
})()

// The types reference is one index (`types.mdx`, the address it always had) and five parts, so no page of it
// nears a crawler's size limit. A type's part is decided here because every link to a type needs it.
const typeGroups: [string, (path: string, name: string) => boolean, string][] = [
    ['Options', (path, name) => /^camera\/(index|driver)\.ts$/.test(path) && passed.has(name), 'What the methods of `Camera` take.'],
    ['Results', path => /^camera\/(index|driver)\.ts$/.test(path), 'What the methods of `Camera` resolve to, and what its events carry.'],
    ['Capabilities and controls', path => /^camera\/controls\.ts$/.test(path), 'What `getCapabilities()` returns and `setControl` takes.'],
    ['Setting values', path => /^camera\/settings\/values\.ts$/.test(path), `One type per setting: the values its getter returns and its setter takes. The [settings reference](${PAGE.settings}) lists every value of each.`],
    ['Typed settings', path => /^camera\/settings\/typed-settings\.ts$/.test(path), 'The types the typed getters and setters are declared with.'],
    ['Exposure time', path => /^camera\/exposure-time\.ts$/.test(path), 'A shutter speed as a duration or an angle, whatever its spelling.'],
    ['Recovery', path => /^vendors\/generic\//.test(path), 'What `recover()` takes and reports. [Errors and recovery](/slate/guides/errors) shows when to call it.'],
    ['Identification', path => /^camera\/(identification|validated-models)/.test(path), 'Which model a camera is, and whether Slate has validated it.'],
    ['Workflows', path => /^(workflows|vendors\/camera-power)/.test(path), 'The types of the workflows built on `Camera`: [takes on several cameras](/slate/guides/video-takes), [shot analysis and setup](/slate/guides/shot-setup) and [checks before a shoot](/slate/guides/preflight).'],
    ['Protocol and transport', path => /^(ptp|transport|core)\//.test(path), 'The connection under a `Camera`: [timeouts and logging](/slate/guides/timeouts-and-logging) and [raw protocol access](/slate/guides/protocol).'],
    ['Other', () => true, ''],
]
const RUNTIME_GROUP = 'Runtime'
interface TypePart {
    page: string
    title: string
    sidebar: string
    seoTitle: string
    description: string
    lead: string
    example: string
    groups: string[]
}
const typeParts: TypePart[] = [
    {
        page: `${PAGE.types}-options`,
        title: 'Option types',
        sidebar: 'Options',
        seoTitle: 'Slate camera option types: CameraOptions, ConnectOptions',
        description: 'The TypeScript types Slate\'s Camera methods take, field by field: CameraOptions, ConnectOptions, TakePhotoOptions, LiveViewFrameOptions and the rest.',
        lead: 'The types you pass to `Camera`: its constructor options, and the options and choices of its methods.',
        example: 'CameraOptions, TakePhotoOptions',
        groups: ['Options'],
    },
    {
        page: `${PAGE.types}-results`,
        title: 'Result types',
        sidebar: 'Results',
        seoTitle: 'Slate camera result types: Photo, Clip, MediaItem',
        description: 'The TypeScript types Slate\'s Camera methods resolve to, field by field: Photo, Clip, MediaItem, LiveViewFrame, CameraInfo, Battery and CardStatus.',
        lead: 'The types `Camera` hands back: what each method resolves to, what an event carries, and what `recover()` reports.',
        example: 'Photo, RecoveryReport',
        groups: ['Results', 'Recovery'],
    },
    {
        page: `${PAGE.types}-capabilities`,
        title: 'Capability types',
        sidebar: 'Capabilities',
        seoTitle: 'Slate camera capability types: CameraCapabilities',
        description: 'The TypeScript types behind getCapabilities() and setControl in Slate: CameraCapabilities, CameraControlState, CameraControlId and camera identification.',
        lead: 'The types that say what the connected camera is and can do now: what `getCapabilities()` returns, what `setControl` takes, and which model was identified.',
        example: 'CameraCapabilities, CameraControlState',
        groups: ['Capabilities and controls', 'Identification'],
    },
    {
        page: `${PAGE.types}-setting-values`,
        title: 'Setting value types',
        sidebar: 'Setting values',
        seoTitle: 'Slate camera setting value types: Iso, ShutterSpeed',
        description: 'One TypeScript type per Slate setting, with the values it allows: Iso, ShutterSpeed, Aperture, WhiteBalance, ExposureMode and more, plus the helpers.',
        lead: 'One type per setting: the values its getter returns and its setter takes, with the types the typed getters and setters are declared with.',
        example: 'Iso, ShutterSpeed',
        groups: ['Setting values', 'Typed settings', 'Exposure time'],
    },
    {
        page: `${PAGE.types}-workflow`,
        title: 'Workflow, protocol and runtime types',
        sidebar: 'Workflows and runtime',
        seoTitle: 'Slate camera workflow, protocol and runtime types',
        description: 'The TypeScript types of Slate\'s workflows (takes on several cameras, shot setup, preflight), the connection under a Camera, and a host that shares cameras.',
        lead: 'The types around `Camera`: the workflows built on it, the connection under it, and the host that shares cameras between callers.',
        example: 'CameraClient, CameraProvider',
        groups: ['Workflows', 'Protocol and transport', 'Other', RUNTIME_GROUP],
    },
]
const partOfGroup = (group: string) => {
    const part = typeParts.find(p => p.groups.includes(group))
    if (!part) throw new Error(`The type group ${group} is on no page of the types reference`)
    return part
}
const groupOfType = (name: string, symbol: ts.Symbol) => typeGroups.find(([, belongs]) => belongs(pathOf(symbol), name))![0]

/** Where a name is documented: a Camera method, a typed getter or setter, a type or an error. */
const links = new Map<string, string>()
for (const { name, symbol } of mainTypes) links.set(name, `${partOfGroup(groupOfType(name, symbol)).page}#${name.toLowerCase()}`)
for (const { name } of mainErrors) links.set(name, `${PAGE.errors}#${name.toLowerCase()}`)
/** The types a host is written against, exported by `@darkgrade/slate/runtime` and documented with the main entry's. */
const runtimeFile = entries.find(e => e.paths.includes('./runtime'))!.file
const runtimeTypes = ['CameraClient', 'CameraProvider', 'OperationReply', 'OperationFile', 'OperationInput', 'SurfaceOperation', 'OwnershipStore'].map(name => {
    const symbol = exportsOf(runtimeFile).find(s => s.name === name)
    if (!symbol) throw new Error(`@darkgrade/slate/runtime does not export ${name}`)
    if (links.has(name)) throw new Error(`${name} is already documented`)
    return { name, symbol: resolved(symbol) }
})
for (const { name } of runtimeTypes) links.set(name, `${partOfGroup(RUNTIME_GROUP).page}#${name.toLowerCase()}`)

// ---------------------------------------------------------------- Functionality's own page map

/** The Functionality page and section of each operation and setting, read from that generator's tables. */
function functionalityMap() {
    const path = join(here, 'generate-functionality.ts')
    const file = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true)
    const literal = (node: ts.Expression): unknown => {
        if (ts.isSatisfiesExpression(node)) return literal(node.expression)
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
    const what = { ...(constant('settings') as object), ...(constant('untypedSettings') as object) } as Record<string, { what: string }>
    const found = new Map<string, { href: string; title: string; category: string; slug: string; what?: string }>()
    for (const category of categories) {
        const name = category.sidebar ?? category.title
        for (const operation of category.operations ?? [])
            found.set(operation, {
                href: `/functionality/${category.slug}#${slugOf(titles[operation]!.title)}`,
                title: titles[operation]!.title,
                category: name,
                slug: category.slug,
            })
        for (const id of category.settings ?? [])
            found.set(id, {
                href: `/functionality/${category.slug}#${settingAnchor(id)}`,
                title: definitions[id]!.label,
                category: name,
                slug: category.slug,
                ...(what[id]?.what && { what: what[id].what }),
            })
    }
    return found
}
const functionality = functionalityMap()

// ------------------------------------------------------------------ the settings reference's pages

/**
 * The settings reference is an index (`PAGE.settings`, which keeps every address the one page had) and a page
 * per Functionality area, at `PAGE.settings` + `-` + that area's slug: one page of every setting was over a
 * megabyte of HTML. A setting is documented on the page of the area Functionality shows it under, so the
 * other generators find its page from the same table (`settingReference` in generate-functionality.ts).
 */
interface SettingPart {
    /** The Functionality category's slug. */
    slug: string
    title: string
    seoTitle: string
    description: string
    lead: string
}
const settingParts: SettingPart[] = [
    {
        slug: 'exposure',
        title: 'Exposure settings',
        seoTitle: 'Slate camera exposure settings: setIso, setShutterSpeed',
        description: "Slate's exposure settings with each getter, setter and value: shutter speed, ISO, ISO control, aperture, exposure mode, compensation and metering.",
        lead: 'How bright the picture is: shutter speed, ISO, aperture and the modes around them.',
    },
    {
        slug: 'video',
        title: 'Video settings',
        seoTitle: 'Slate camera video settings: setFrameRate, setVideoFormat',
        description: "Slate's video settings and values: photo or video mode, format, quality, frame rate, audio recording and level, mic mode, wind filter, digital stabilization.",
        lead: 'What a recording is: the photo or video mode, the format, quality and frame rate, sound, and digital stabilization.',
    },
    {
        slug: 'photos',
        title: 'Photo settings',
        seoTitle: 'Slate camera photo settings: setDriveMode, setPhotoFormat',
        description: "Slate's photo settings and values: drive mode, photo format and size, aspect ratio, JPEG quality, RAW compression, flash, shutter type, silent shooting.",
        lead: 'What a photo is and how it is taken: drive mode, shutter type, silent shooting and flash, and the file the camera writes.',
    },
    {
        slug: 'color',
        title: 'Colour and look settings',
        seoTitle: 'Slate camera colour settings: setWhiteBalance and looks',
        description: "Slate's colour settings with each getter, setter and value: white balance, colour temperature in kelvin, the look, the picture profile and the color mode.",
        lead: 'The colour of the light and how the camera renders it: white balance, colour temperature, the look, the picture profile and the color mode.',
    },
    {
        slug: 'focus',
        title: 'Focus settings',
        seoTitle: 'Slate camera focus settings: setFocusMode, setFocusArea',
        description: "Slate's focus settings and values: focus mode, focus area, subject detection, detection subject, eye selection, continuous AF and the camera focus view.",
        lead: 'How the camera finds and follows a subject: focus mode and area, subject detection, and the camera focus view.',
    },
    {
        slug: 'zoom',
        title: 'Zoom and stabilisation settings',
        seoTitle: 'Slate camera zoom settings: digital zoom, stabilisation',
        description: "Slate's zoom and stabilisation settings with each getter, setter and value: image stabilisation (setImageStabilization) and digital zoom (setDigitalZoom).",
        lead: 'The two settings beside the zoom operations: image stabilisation and digital zoom.',
    },
    {
        slug: 'live-view',
        title: 'Live view settings',
        seoTitle: 'Slate camera live view settings: setLiveViewQuality',
        description: "Slate's live view setting with its getter, setter and values: live-view quality (getLiveViewQuality, setLiveViewQuality) and the vendor properties behind it.",
        lead: 'The one setting of the live picture: its quality.',
    },
]
const settingPartOf = (id: string): SettingPart => {
    const slug = functionality.get(id)?.slug
    const part = settingParts.find(p => p.slug === slug)
    if (!part) throw new Error(`The setting ${id} is on no page of the settings reference (its Functionality area is ${slug ?? 'none'})`)
    return part
}
const settingPartPage = (part: SettingPart) => `${PAGE.settings}-${part.slug}`
/** Where a setting is documented: its area's page, at its label's anchor. */
const settingHref = (id: string) => `${settingPartPage(settingPartOf(id))}#${settingAnchor(id)}`
for (const id of typedIds)
    for (const verb of ['get', 'set']) links.set(`${verb}${pascal(id)}`, `${settingPartPage(settingPartOf(id))}#${slugOf(`${verb}${pascal(id)}`)}`)
for (const part of settingParts) {
    if (part.description.length >= 160) throw new Error(`${part.slug}: the description is ${part.description.length} characters; keep it under 160`)
    if (part.seoTitle.length > 58) throw new Error(`${part.slug}: the seoTitle is ${part.seoTitle.length} characters; keep it to 58`)
}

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
        !property.getJsDocTags().some(tag => tag.name === 'internal') &&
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

function fieldBlock(tag: 'ParamField' | 'ResponseField', field: Field, options: { self?: string; nested?: string; required?: boolean; shown?: boolean } = {}): string {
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
        shown === field.type || options.shown ? '' : typeBlock(field.type),
        references.length ? `See ${references.join(', ')}.` : '',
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
    'downloadMedia.options': 'Progress, cancel, and `onChunk` to stream the file part by part.',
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
    'setFocusPoint.options': 'Whether to focus after moving the point.',
    'nudgeFocus.direction': '`near` moves focus towards the camera, `far` away from it.',
    'nudgeFocus.size': 'How big a step to take.',
    'startZoom.options': 'How fast to zoom.',
    'FocusFrame.centerY': "The centre's vertical position, 0 (top) to 1 (bottom).",
    'FocusFrame.width': 'The width, as a fraction of the picture.',
    'FocusFrame.height': 'The height, as a fraction of the picture.',
    'CameraControlSession.getCapabilities': 'The same read as `Camera.getCapabilities`.',
    'CameraControlSession.setControl': 'The same write as `Camera.setControl`.',
    'CameraIdentification.usb': 'The USB vendor and product ID that were asked about.',
    'CameraIdentification.status':
        "`matched`: one camera line is known for the ID. `ambiguous`: several share it. `identity-mismatch`: a model was given and none of them names it. `unknown`: the ID is not in Slate's list.",
    'CameraIdentification.candidates': 'The camera lines known for the ID; when a model was given and matched, only those that name it.',
    'CameraIdentityCandidate.manufacturer': 'The make.',
    'CameraIdentityCandidate.line': 'The camera line, as the source names it.',
    'CameraIdentityCandidate.models': 'The model names and aliases of the line.',
    'CameraIdentityCandidate.sources': 'The sources that associate the line with the USB ID.',
    'BenchmarkCheck.name': 'Which check.',
    'BenchmarkCheck.passed': 'Whether it succeeded.',
    'BenchmarkCheck.durationMilliseconds': 'How long it took.',
    'BenchmarkCheck.error': 'Why it did not pass: the operation failed, the deadline passed, or the run was cancelled.',
    'BenchmarkOptions.signal': 'Cancels the run.',
    'BenchmarkOptions.timeoutMilliseconds': 'The deadline for the whole run, from 1 to 300,000.',
    'BenchmarkOptions.maximumProperties': 'The most property descriptors to read, from 1 to 512.',
    'BenchmarkOptions.onProgress': 'Called with each check as it finishes.',
    'QualificationCamera.read': 'Reads the current controls.',
    'QualificationCamera.set': 'Writes one setting.',
    'VideoTakeState.id': 'The id given to the constructor.',
    'VideoTakeState.name': "The take's name, at most 100 characters; `Untitled take` when none was given.",
    'VideoTakeState.stage': 'Where the take is. `attention` and `review` wait for a person.',
    'VideoTakeState.createdAt': 'When the take was made, as an ISO 8601 time.',
    'VideoTakeState.maximumMinutes': 'The safety stop, from 1 to 120 minutes.',
    'VideoTakeState.error': 'What went wrong with the take as a whole.',
    'VideoTakeState.stopRequested': 'True once a stop was asked for.',
    'VideoTakeState.startedAt': 'When recording started, as an ISO 8601 time.',
    'VideoTakeState.stoppedAt': 'When recording stopped, as an ISO 8601 time.',
    'VideoTakeState.startSkewMilliseconds': "The time between the first camera's start and the last one's.",
    'VideoTakeState.cameras': "Each camera's part of the take.",
    'TakeCamera.prepare': 'Gets the camera ready to record.',
    'TakeCamera.start': 'Starts recording, and says whether the camera confirmed it and on what evidence.',
    'TakeCamera.stop': 'Stops recording and lists the new clips.',
    'TakeCamera.collect': 'Copies the clips off the camera, reporting progress, and returns them.',
    'TakeCamera.close': 'Releases the camera.',
    'TakeCameraState.camera': "The camera's key in the map given to `VideoTake`.",
    'TakeCameraState.state': 'Where this camera is in the take. `uncertain`: its start was sent and not confirmed.',
    'TakeCameraState.recordingConfirmed': 'Whether the camera confirmed that it was recording.',
    'TakeCameraState.startedAt': 'When its start returned, as an ISO 8601 time.',
    'TakeCameraState.stopRequestedAt': 'When its first stop attempt began, as an ISO 8601 time.',
    'TakeCameraState.stoppedAt': 'When it had stopped and its clips were found, as an ISO 8601 time.',
    'TakeCameraState.evidence': 'What the start was confirmed by, in words.',
    'TakeCameraState.error': 'What went wrong on this camera.',
    'TakeCameraState.warning': 'Something to check that did not fail the take.',
    'TakeCameraState.media': 'Its clips.',
    'TakeCameraState.transferredBytes': 'Bytes copied so far while collecting.',
    'TakeCameraState.totalBytes': 'Bytes to copy in all.',
    'TakeCameraState.transferRecovery': 'Set while an interrupted transfer is being retried.',
    'TakeMedia.id': "The clip's id on its camera.",
    'TakeMedia.filename': 'Its file name.',
    'TakeMedia.bytes': 'Its size in bytes.',
    'TakeMedia.downloadUrl': 'Where the collected copy is, once it is collected.',
    'TakeMedia.verified': 'Whether the collected copy was verified.',
    'ShotAnalysis.metrics': 'The measurements the three readings below are made from.',
    'ShotAnalysis.effectiveIso': "The ISO in the picture's EXIF, when it has one.",
    'ShotAnalysis.exposure': 'How the exposure reads: clipped or very bright, dark, or in between.',
    'ShotAnalysis.focus': 'Whether edge detail is visible. Edge contrast describes the picture; it cannot prove the subject is in focus.',
    'ShotAnalysis.colour': 'Whether near-grey pixels are neutral or carry a cast; `unknown` when the picture has too few of them.',
    'ShotAnalysis.method': 'How the picture was analysed, in words.',
    'ShotAnalysis.durationMilliseconds': 'How long the analysis took.',
    'ShotAnalysis.scene': "A local vision model's review of the subject, present only when one was already running.",
    'ShotMetrics.median': 'Median brightness (luma), 0 to 1.',
    'ShotMetrics.p95': '95th-percentile brightness, 0 to 1.',
    'ShotMetrics.clipped': 'The share of pixels clipped to white, 0 to 1.',
    'ShotMetrics.dark': 'The share of pixels darker than 0.08, 0 to 1.',
    'ShotMetrics.detail': 'Edge detail: the mean squared Laplacian of brightness.',
    'ShotMetrics.neutralPixels': 'The share of pixels that are near grey, 0 to 1.',
    'ShotMetrics.redBlueRatio': 'Red over blue across the near-grey pixels; about 1 is neutral.',
    'ShotSetupReport.status': '`verified`: the exposure measured in range and every change read back. `attention`: something still needs a person. `optimiseShot` returns only these two.',
    'ShotSetupReport.summary': 'The result in a sentence.',
    'ShotSetupReport.durationMilliseconds': 'How long the setup took.',
    'ShotSetupReport.changes': 'Each setting written: its value before and after, and whether it read back.',
    'ShotSetupReport.analysis': 'The picture after the changes.',
    'ShotSetupReport.before': 'The picture before any change.',
    'ShotSetupReport.error': 'What stopped the setup, when something did.',
    'ShotSetupReport.budgetExceeded': 'True when the time budget ran out.',
    'ShotSetupReport.imageVerified': 'Whether `analysis` is of a picture taken after the last change.',
    'ShotSetupReport.focusVerified': 'Whether focus on the subject was confirmed, by the camera or by the scene review.',
    'ShotSetupReport.exposureVerified': 'Whether the exposure measured in range with fixed ISO and shutter speed, each change read back.',
    'ShotProperty.value': 'The current value.',
    'ShotProperty.allowedValues': 'The values the camera offers now.',
    'ShotProperty.writable': 'Whether the camera accepts a write now.',
    'ShotProperty.enabled': "Whether the setting applies in the camera's current mode.",
    'CameraPower.observedAt': 'When the camera was read, as an ISO 8601 time.',
    'CameraPower.lastRefreshError': 'Why the latest read failed, when it did.',
    'CameraPower.source': 'Which reading it came from, such as `ptp-battery-level`, `canon-eos-ptp` or `sony-ptp`.',
    'CameraPower.percent': '0–100, when the camera reports a percentage.',
    'CameraPower.level': "The camera's coarse level, when it reports one.",
    'CameraPower.powerSource': 'What powers the camera; `unknown` unless the camera says.',
    'CameraPower.remainingMinutes': "The camera's own estimate of the minutes left.",
    'CameraPower.batteryPresent': 'Whether a battery is in the camera, when it says.',
    'CameraPower.raw': 'The raw property values the reading was made from.',
    'CameraPowerAssessment.status': '`pass`, `warn` or `fail` for the planned recording.',
    'CameraPowerAssessment.summary': 'The verdict in a sentence.',
    'CameraPowerAssessment.runtimeVerified': "True only when the camera's own estimate covers the planned minutes and the reserve.",
    'CameraPowerAssessment.reserveMinutes': 'The reserve that was asked for.',
    'ObjectInfo.storageID': 'The StorageID of the card the object is on.',
    'ObjectInfo.objectFormat': "The object's format code.",
    'ObjectInfo.objectFormatDecoded': 'The name of that format, or `Unknown_0x…` when Slate has none.',
    'ObjectInfo.protectionStatus': '`0` for no protection, `1` for read-only.',
    'ObjectInfo.objectCompressedSize': 'The size in bytes; `0xffffffff` when the object is 4 GiB or larger.',
    'ObjectInfo.thumbFormat': "The thumbnail's format code.",
    'ObjectInfo.thumbFormatDecoded': 'The name of that format.',
    'ObjectInfo.thumbCompressedSize': "The thumbnail's size in bytes.",
    'ObjectInfo.thumbPixWidth': "The thumbnail's width in pixels.",
    'ObjectInfo.thumbPixHeight': "The thumbnail's height in pixels.",
    'ObjectInfo.imagePixWidth': "The picture's width in pixels.",
    'ObjectInfo.imagePixHeight': "The picture's height in pixels.",
    'ObjectInfo.imageBitDepth': "The picture's bit depth.",
    'ObjectInfo.parentObject': 'The ObjectHandle of the folder it is in; `0` at the top of the card.',
    'ObjectInfo.associationType': 'For a folder, the kind of association; `0` for a file.',
    'ObjectInfo.associationDesc': 'More about the association, when the type defines it.',
    'ObjectInfo.sequenceNumber': 'Its place in a sequence, when it is part of one.',
    'ObjectInfo.filename': 'The file name on the card.',
    'ObjectInfo.captureDate': "When it was captured, as a PTP date-time string in the camera's local time.",
    'ObjectInfo.modificationDate': 'When it was last changed, in the same form.',
    'ObjectInfo.keywords': 'Keywords, when the camera sets any.',
    'TransportInterface.connect': 'Opens the device.',
    'TransportInterface.disconnect': 'Closes it.',
    'TransportInterface.send': 'Sends one container.',
    'TransportInterface.receive': 'Reads one container of up to `maxLength` bytes.',
    'TransportInterface.isConnected': 'Whether the device is open.',
    'TransportInterface.classRequestReset': "The still-image class's Device Reset Request.",
    'TransportInterface.getType': 'Which kind of transport this is.',
    'TransportInterface.on': 'Calls `handler` with each PTP event the device sends.',
    'TransportInterface.off': 'Stops `handler`.',
}
/** Documentation that replaces a doc comment written for another surface, or for two fields at once. */
const overrides: Record<string, string> = {
    'setClock.moment': 'The date and time to set. Now when not given.',
    'DiscoveredCamera.manufacturer': 'The USB manufacturer string, as the device reports it.',
    'FocusFrame.centerX': "The centre's horizontal position, 0 (left) to 1 (right).",
    'CameraOptions.transactionPolicy': 'Timeouts and DeviceBusy retries for every transaction. A field you leave out keeps its default.',
    'CameraCapabilities.controls': 'Every setting the camera has now, by id. It is what the camera reports at this moment, not a promise for the model: a mode, lens or card change can add or remove one.',
    'CameraCapabilities.advertisedOperations': 'The PTP operation codes the camera lists in its DeviceInfo, or `null` when it gives none. A listed code does not prove the operation works: `operations` says what does.',
    'CameraControlState.source': 'The protocol property behind this setting on the connected camera, kept for diagnostics. Write by `id`, never by this.',
}
/** What a type is, where its declaration has no doc comment. */
const typeNotes: Record<string, string> = {
    SurfaceOperation: 'One public `Camera` operation with its MCP tool and CLI command names, as `surfaceOperations()` lists it.',
    OwnershipStore: 'The store a `HardwareCoordinator` keeps its leases in, shared by every process that might open the same camera. You implement it.',
    CameraOptions: 'What `new Camera()` takes. Every field is optional.',
    FocusDirection: 'Which way `nudgeFocus` moves focus: `near` towards the camera, `far` away from it.',
    Photo: 'What `takePhoto` resolves to: a `CardPhoto` for the destination `card`, a `ComputerPhoto` for `computer` and `computerOnly`.',
    TakePhotoOptions: 'What `takePhoto` takes. Every field is optional.',
    LiveViewFrame: 'What `getLiveViewFrame` resolves to: one picture and the frames the camera draws over it.',
    LiveViewFrameOptions: 'What `getLiveViewFrame` takes.',
    ZoomDirection: 'Which way `startZoom` zooms: `in` towards the long end of the lens, `out` towards the wide end.',
    ZoomOptions: 'What `startZoom` takes.',
    ZoomSpeed: 'How fast `startZoom` moves the lens.',
    MediaDownloadOptions: 'Progress, cancel and streaming for `downloadMedia`.',
    MediaItem: 'One file on the card, as `listMedia` lists it.',
    MediaPreviewSize: "The sizes `getMediaPreview` returns: `thumbnail` is the small one, `preview` a larger one. A file's `previews` lists which it offers.",
    CameraEventHandler: 'A handler for `on`: called with no arguments each time the event fires.',
    CameraRecordingState: 'What `getRecordingState` resolves to. `unknown` never counts as idle.',
    CameraCapabilities: 'What `getCapabilities` resolves to: every setting, the lens, and which operations work now.',
    CameraControlId: `A setting id, such as \`iso\` or \`shutterSpeed\`. The [settings reference](${PAGE.settings}) lists every one.`,
    CameraControlInputs: 'What `setControl` accepts as a value, by setting id: an `ExposureTimeInput` for `shutterSpeed`, a number for `colorTemperature` and `audioLevel`, and a string for every other setting.',
    CameraControlState: 'One setting as the camera reports it now: its value, the values it offers, and whether it can be written.',
    UnrecognizedValues: 'Raw values the camera reported that Slate has no name for. They are shown and never written.',
    ExposureModeAlias: "The short forms `setExposureMode` also accepts: the mode-dial letters, and Canon's Av, Tv and Fv.",
    SettingInput: 'What the typed setter of a setting accepts.',
    SettingValue: 'What the typed getter of a setting returns, and its setter resolves to.',
    ExposureTimeInput: 'An `ExposureTime`, or text that `parseExposureTime` reads, such as `1/250`, `0.5"` or `180°`.',
    ExposureContext: 'The frame rate that converting between a shutter angle and a duration needs.',
    CameraRecoveryOptions: 'Limits for `recover`.',
    CameraRecoveryReport: 'What `recover` did: each software step, whether the camera answered afterwards, and whether only power or hub cycling is left.',
    CameraRecoveryStep: 'One step of a recovery and how it went.',
    VerifiedFeature: "A vendor feature confirmed on specific bodies on Darkgrade's benches, for `isVerifiedFeature`.",
    CameraIdentification: 'What `identifyCamera` makes of a USB vendor and product ID, without opening the device. Recognising an ID proves no control.',
    BenchmarkCheck: 'One check of `runBenchmark` and how it went.',
    BenchmarkOptions: 'What `runBenchmark` takes. Every field is optional.',
    QualificationCamera: 'The camera `qualifyCameraSetting` drives: one read of its controls and one write of a setting.',
    QualificationSetting: 'The settings `qualifyCameraSetting` can exercise.',
    VideoTakeState: "A take on several cameras as `VideoTake` publishes it: its stage and each camera's state. See [Record a take on several cameras](/slate/guides/video-takes).",
    TakeCamera: 'What `VideoTake` needs from each camera: the five steps of a take, which you implement over a `Camera`.',
    TakeMedia: 'One clip of a take.',
    ShotAnalysis: 'What `analyseShot` measured in a picture, and how it reads the exposure, focus and colour. See [Analyse and set up a shot](/slate/guides/shot-setup).',
    ShotMetrics: 'The numbers `measureShot` takes from the middle of a picture, leaving a 15% border out.',
    ShotSetupReport: 'What `optimiseShot` changed, and whether the result was verified.',
    ShotProperty: 'A setting as `optimiseShot` reads it: the fields of a `CameraControlState` it needs.',
    CameraPowerAssessment: 'What `assessCameraPower` concludes for a planned recording. See [Checks before a shoot](/slate/guides/preflight).',
    ObjectInfo: "A file's PTP [ObjectInfo dataset](/slate/ptp-reference/datasets/object-info-dataset), as the camera sent it. `takePhoto` returns it with `includeInfo`.",
    DeviceDescriptor: 'Which device to open: a USB filter, or a host on the network. See [Choose a camera](/slate/guides/multiple-cameras).',
    TransportInterface: 'What a transport implements to carry PTP for a `Camera`. USB is built in; `IPTransport` is [PTP/IP](/slate/getting_started/ptp-ip).',
    OperationParams: 'The parameters of a raw operation, by name, as `protocolSession(camera).send` takes them. See [Raw protocol access](/slate/guides/protocol).',
    OperationResponse: 'What a raw operation resolves to: the response code and parameters, with `data` when the operation returns any.',
    EventParams: 'The parameters of a raw event, by name.',
    PTPProtocolViolation: 'How a reply broke PTP container framing, on `PTPProtocolError.violation`.',
    LoggerConfig: 'What the `logger` option of `new Camera()` takes. See [Timeouts and logging](/slate/guides/timeouts-and-logging).',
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
    'TakePhotoOptions.includeInfo': 'false',
    'BenchmarkOptions.timeoutMilliseconds': '180000',
    'BenchmarkOptions.maximumProperties': '128',
    'LoggerConfig.maxTransactions': '1000',
}
// A transaction policy's defaults are Slate's own constant, read here so they never drift.
const { DEFAULT_TRANSACTION_POLICY } = await load('ptp/transaction-channel.ts')
for (const [field, value] of Object.entries(DEFAULT_TRANSACTION_POLICY as Record<string, unknown>))
    if (typeof value === 'number' || typeof value === 'boolean') defaults[`TransactionPolicy.${field}`] = String(value)
const defaultOf = (key: string, field: Field) => defaults[key] ?? field.default
/** A doc comment without the default it states, once the default is shown beside the field's name. */
const withoutDefault = (doc: string) => {
    const rest = doc
        .replace(/^Default:? (?:'[^']+'|\w+)[:.,]\s*/, '')
        .replace(/\s*Default (?:'[^']+'|\w+(?: m?s)?)\.$/, '')
        .replace(/\s*[(]default (?:'[^']+'|\w+)[)]/, '')
    return rest ? rest[0]!.toUpperCase() + rest.slice(1) : doc
}
const noted = (owner: string, field: Field): Field => {
    const key = `${owner}.${field.name}`
    const fallback = defaultOf(key, field)
    const doc = overrides[key] ?? (field.doc || notes[key] || '')
    return { ...field, doc: fallback ? withoutDefault(doc) : doc, ...(fallback && { default: fallback }) }
}

interface Group {
    title: string
    intro: string
    methods: string[]
    /** The guides that show these methods at work, by title. */
    guides?: [string, string][]
}
/** A line of links to the guides of a section; each must be a page of the docs. */
function guideLine(guides: [string, string][] | undefined): string {
    if (!guides?.length) return ''
    for (const [, href] of guides)
        if (!existsSync(join(docs, `${href.slice(1)}.mdx`)) && !existsSync(join(docs, href.slice(1), 'index.mdx'))) throw new Error(`No page at ${href}`)
    return `${guides.length === 1 ? 'Guide' : 'Guides'}: ${guides.map(([title, href]) => `[${title}](${href})`).join(' · ')}`
}
const groups: Group[] = [
    {
        title: 'Connection',
        intro: 'Find the attached cameras, open one, read what it is, and close it. `recover()` is for a camera that stopped answering.',
        methods: ['discover', 'connect', 'getInfo', 'recover', 'disconnect'],
        guides: [['Choose a camera', '/slate/guides/multiple-cameras'], ['Errors and recovery', '/slate/guides/errors'], ['Wi-Fi and Bluetooth', '/slate/getting_started/ptp-ip']],
    },
    {
        title: 'Settings',
        intro: `\`getCapabilities()\` is the one read behind every setting: each value, its choices now, and which operations work. \`setControl\` writes any setting by id; all but ${untypedIds.length} also have a typed getter and setter.`,
        methods: ['getCapabilities', 'setControl'],
        guides: [['Settings and values', '/slate/getting_started/controls']],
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
        guides: [['Analyse and set up a shot', '/slate/guides/shot-setup']],
    },
    {
        title: 'Video',
        intro: '`startRecording` resolves once the camera reports recording. `stopRecording` is always allowed and resolves to the finished clip.',
        methods: ['startRecording', 'stopRecording', 'getRecordingState'],
        guides: [['Record a take on several cameras', '/slate/guides/video-takes']],
    },
    {
        title: 'Files on the card',
        intro: 'Media ids survive a reconnect. Nothing on the card is ever deleted or changed.',
        methods: ['getCardStatus', 'listMedia', 'getMediaPreview', 'downloadMedia'],
    },
    {
        title: 'Battery and clock',
        intro: "What powers the camera, whether it is overheating, and the camera's date and time.",
        methods: ['getBattery', 'getOverheating', 'setClock'],
        guides: [['Checks before a shoot', '/slate/guides/preflight']],
    },
    {
        title: 'Events',
        intro: 'Named events invalidate settings, media, battery, cards and recording observations. Clear them on `disconnected`. Events are Slate only; the CLI streams them with `darkgrade camera watch`.',
        methods: ['on', 'off'],
        guides: [['Camera events', '/slate/guides/events']],
    },
]

/** What follows a method's own documentation: measurements and tables no doc comment carries. */
const after: Record<string, string> = {
    takePhoto: [
        'Which options a camera can do depends on its brand:',
        '',
        '| Option | Where |',
        '| --- | --- |',
        '| `autofocus: false` | Canon, Nikon and Sony |',
        "| `destination: 'computerOnly'` | Nikon bodies with InitiateCaptureRecInMedia, and Sony |",
        '| `download: false` | Every brand; Sony needs a card index (SDIE_ContentInfoListChanged) |',
        '| `rawCompression` | Nikon |',
        '| `includeInfo: true` | Every brand, except Sony with `download: false` |',
        '',
        '`getCapabilities().operations.takePhoto.options` says which of `withoutAutofocus`, `computerOnly`, `withoutDownload`, `rawCompression` and `includeInfo` the connected camera can do. An option it cannot do is CameraUnsupportedError, with nothing sent.',
    ].join('\n'),
    listMedia:
        "The first `listMedia()` on a full card can take a while: over standard PTP the camera describes each file in a transaction of its own. Later calls in the same session read only the files that are new.",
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
        CameraUnsupportedError: 'Reserved for a driver without named events: every current driver delivers them.',
    },
}

const errorNotes: Record<string, { when: string; handle: string }> = {
    CameraUnsupportedError: {
        when: 'The connected camera has no such operation, cannot do it in its current mode, or cannot do an option you asked for. A typed getter also throws it when the setting is absent on this camera, does not apply now, or holds a value Slate has no name for.',
        handle: 'For a method, `getCapabilities().operations[error.operation]` has the `reason`, in words you can show a person; for a setting, `getCapabilities().controls[error.operation]` shows whether it is present, `enabled` and `writable`. Nothing was sent, so calling again once the mode, lens or card changes is safe.',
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
            doc: overrides[key] ?? (capitalised(described.get(parameter) ?? '') || notes[key] || (alias ? flat(docOf(resolved(alias)) || typeNotes[resolved(alias).name] || '') : '')),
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
    const table = ['**Throws**', '', '| Error | When |', '| --- | --- |', ...rows].join('\n')
    // `on` is synchronous and sends nothing; `connect` maps every failure to the rows shown.
    const covered = (kind: string) => names.includes(kind)
    const complete = ['CameraUnsupportedError', 'CameraRefusedError', 'CameraOutcomeUnknownError'].every(covered)
    if (complete || found.name === 'on' || found.name === 'connect') return table
    return `${table}\n\nAny other failure is one of the [public errors](#errors).`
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

/**
 * Patterns that are every combination of a few parts (`a · MOV · x`, `a · MP4 · x`, ...) as one pattern
 * with the choices of each part side by side.
 */
function combined(patterns: string[]): string[] {
    const parts = patterns.map(p => p.split(' · '))
    const width = parts[0]?.length ?? 0
    if (patterns.length < 2 || width < 2 || parts.some(p => p.length !== width)) return patterns
    const choices = Array.from({ length: width }, (_, i) => [...new Set(parts.map(p => p[i]!))])
    if (choices.reduce((n, c) => n * c.length, 1) !== patterns.length) return patterns
    return [choices.map(c => (c.length === 1 ? c[0]! : `<${c.join(' / ')}>`)).join(' · ')]
}

/** The doc comment a setting's definition carries in `cameraControlDefinitions`. */
function definitionDoc(id: string): string {
    const definition = checker.getTypeAtLocation(
        fileOf(join(source, 'camera/controls.ts')).statements.flatMap(s =>
            ts.isVariableStatement(s) ? s.declarationList.declarations.filter(d => d.name.getText() === 'cameraControlDefinitions') : []
        )[0]!
    )
    return docOf(definition.getProperty(id))
}

/** A setting with no typed getter and setter: `setControl` writes it by id. Its values are the vendor properties' own. */
interface UntypedSetting {
    id: string
    label: string
    doc: string
    brands: string[]
    named: string[]
    patterns: string[]
}
const untypedSettings = untypedIds.map((id): UntypedSetting => {
    if (typedSettings.has(id)) throw new Error(`${id} is in TypedSettingTypes but has no setter among the operations`)
    const { brands, named, patterns } = untypedSettingValues(id)
    return { id, label: definitions[id]!.label, doc: definitionDoc(id), brands, named, patterns }
})

function setting(id: string): Setting {
    const typed = typedSettings.get(id)
    if (!typed) throw new Error(`${id} has no typed getter and setter`)
    const setter = instance.getProperty(`set${pascal(id)}`)!
    const signature = checker.getSignaturesOfType(checker.getTypeOfSymbolAtLocation(setter, cameraClass!), ts.SignatureKind.Call).at(-1)!
    const type = checker.getTypeOfSymbolAtLocation(signature.parameters[0]!, cameraClass!)
    const members = type.isUnion() ? type.types : [type]
    const named = members.filter(m => m.isStringLiteral()).map(m => (m as ts.StringLiteralType).value)
    const patterns = combined(
        members
            .filter(m => !m.isStringLiteral() && !(m.flags & ts.TypeFlags.Object))
            .map(m => unescaped(checker.typeToString(m)).replace(/^`|`$/g, '').replace(/\$\{number\}/g, '<number>').replace(/\$\{string\}/g, '<text>'))
    )
    const valueSymbol = main.find(e => e.name === typed.value)?.symbol
    return {
        id,
        label: definitions[id]!.label,
        ...typed,
        doc: definitionDoc(id),
        valueDoc: docOf(valueSymbol),
        named,
        patterns,
    }
}
const settings = typedIds.map(setting)
{
    const anchors = new Set(settingIds.map(settingAnchor))
    for (const s of settings)
        for (const verb of ['get', 'set'])
            if (anchors.has(slugOf(`${verb}${pascal(s.id)}`))) throw new Error(`${verb}${pascal(s.id)} would take a setting's anchor`)
}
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
            ['Rate', 'Name'],
            Object.entries(values.frameRateNames as Record<string, string>).map(([hundredths, name]) => [(Number(hundredths) / 100).toFixed(2), code(name)])
        )
    const vendorTables: Record<string, Record<string, Record<string, string>>> = { digitalZoom: values.videoValueNames, liveViewQuality: values.liveViewValueNames }
    const names = vendorTables[id]
    if (!names) return ''
    return table(
        "Each brand's own property and value, and the name Slate gives it:",
        ['Vendor value', 'Slate value'],
        Object.entries(names).flatMap(([property, map]) => Object.entries(map).map(([vendor, name]): [string, string] => [`\`${property}\` ${vendor}`, code(name)]))
    )
}

const chips = (list: string[]) => list.map(v => `\`${v.replace(/\|/g, '\\|')}\``).join(' ')

const protocolAccordion = (protocol: string[]) =>
    protocol.length
        ? ['<Accordion title="Protocol properties">', 'The properties Slate reads and writes for it, by brand.', ['| Brand | Properties |', '| --- | --- |', ...protocol.map(line => `| ${line.replace(/^\*\*(\w+)\*\* /, '$1 | ')} |`)].join('\n'), '</Accordion>'].join('\n\n')
        : ''

const writtenById = (id: string) => `[${code(`setControl('${id}', value)`)}](${links.get('setControl')})`

function untypedSettingSection(s: UntypedSetting): string {
    const self = settingHref(s.id)
    const section = functionality.get(s.id)
    const setControl = surfaces.get('setControl')!
    const count = s.named.length
    const rows: [string, string][] = [
        ['Id', `${code(s.id)}, for [\`setControl\`](${links.get('setControl')}) and \`getCapabilities().controls.${s.id}\``],
        ['Value type', code('string')],
        ['Cameras', s.brands.join(', ')],
        ...(section ? ([['How to use it', `[${section.category}: ${section.title}](${section.href})`]] as [string, string][]) : []),
        ['Search words', definitions[s.id]!.aliases.map(a => `*${a}*`).join(', ')],
    ]
    return [
        `## ${s.label}`,
        [section?.what ?? '', s.doc].filter(Boolean).map(d => prose(d, self)).join('\n\n'),
        ['| | |', '| --- | --- |', ...rows.map(([name, value]) => `| ${name} | ${cell(value)} |`)].join('\n'),
        `**Values** ${count} named value${count === 1 ? '' : 's'}${s.patterns.length ? `, and the pattern${s.patterns.length === 1 ? '' : 's'} ${chips(s.patterns)}` : ''}. A camera offers only some of them: \`getCapabilities().controls.${s.id}.allowedValues\` lists which, right now.`,
        chips(s.named),
        protocolAccordion(protocolLine(terms.get(s.id)?.protocol)),
        `It has no typed getter and setter. Write it with ${writtenById(s.id)}, which is MCP ${code(setControl.mcpTool)} and CLI ${code(setControl.cliCommand)}, and read it from \`getCapabilities().controls.${s.id}\`.`,
    ]
        .filter(Boolean)
        .join('\n\n')
}

function settingSection(s: Setting): string {
    const self = settingHref(s.id)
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
        ...(section ? ([['How to use it', `[${section.category}: ${section.title}](${section.href})`]] as [string, string][]) : []),
        ...(spellings[s.id] ? ([['`setControl` also takes', spellings[s.id]!]] as [string, string][]) : []),
        ['Search words', definitions[s.id]!.aliases.map(a => `*${a}*`).join(', ')],
        ...(retired.length ? ([['Retired spellings', retired.map(([old, now]) => `${code(old)} is now ${code(now)}`).join('; ')]] as [string, string][]) : []),
    ]
    const tables = nameTables(s.id)
    return [
        `## ${s.label}`,
        [section?.what ?? '', s.doc, s.valueDoc].filter(Boolean).map(d => prose(d, self)).join('\n\n'),
        ['| | |', '| --- | --- |', ...rows.map(([name, value]) => `| ${name} | ${cell(value)} |`)].join('\n'),
        numeric
            ? `**Values** A number on the camera's own scale. \`getCapabilities().controls.${s.id}\` gives its \`range\` or \`allowedValues\` now.`
            : [
                  `**Values** ${s.patterns.length ? `Pattern${s.patterns.length === 1 ? '' : 's'} ${chips(s.patterns)}` : ''}${s.patterns.length && count ? ', and ' : ''}${count ? `${count} named value${count === 1 ? '' : 's'}` : ''}. A camera offers only some of them: \`getCapabilities().controls.${s.id}.allowedValues\` lists which, right now.`,
                  ...(count ? [count > 12 ? [`<Accordion title="Every named value (${count})">`, chips(s.named), '</Accordion>'].join('\n\n') : chips(s.named)] : []),
              ].join('\n\n'),
        tables ? ['<Accordion title="How the names are chosen">', tables, '</Accordion>'].join('\n\n') : '',
        protocolAccordion(protocol),
        // Each method under its own name, so `setShutterSpeed` is a heading and an address, not only code.
        `### get${pascal(s.id)}`,
        // One line, not a block: a getter takes nothing, and a highlighted block per setting is what makes this page heavy.
        [code(getterSignature(s)), ...(getter ? [`MCP ${code(getter.mcpTool)}`, `CLI ${code(getter.cliCommand)}`] : [])].join(' · '),
        `### set${pascal(s.id)}`,
        setter ? `MCP ${code(setter.mcpTool)} · CLI ${code(setter.cliCommand)}` : '',
        ['```typescript', setterSignature(s), '```'].join('\n'),
        'Refuses a value the camera does not offer before sending anything, and resolves to the value read back.',
    ]
        .filter(Boolean)
        .join('\n\n')
}

// --------------------------------------------------------------------------------------- pages

const generated = "{/* Generated from Slate's source by `bun apps/docs/scripts/generate-slate-reference.ts`. Do not edit. */}"
/** `seoTitle` is the page's title in search results (the docs app reads it for `<title>`); `title` stays the short heading. */
const front = (title: string, description: string, sidebar?: string, seoTitle?: string) =>
    [
        '---',
        `title: "${title}"`,
        ...(sidebar ? [`sidebarTitle: "${sidebar}"`] : []),
        ...(seoTitle ? [`seoTitle: "${seoTitle}"`] : []),
        `description: "${description.replace(/"/g, '\\"')}"`,
        'eyebrow: "For developers"',
        '---',
        '',
        generated,
    ].join('\n')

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
                const href = settingHref(s.id)
                return `| [${s.label}](${href}) | ${['get', 'set'].map(verb => `[\`${verb}${pascal(s.id)}\`](${links.get(`${verb}${pascal(s.id)}`)})`).join(' ')} |`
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
            guideLine(group.guides),
            ...group.methods.map(methodSection),
            ...(group.title === 'Settings'
                ? [
                      '### Typed getters and setters',
                      "Each setting has a getter and a setter named after its id. The getter reads the current value; the setter accepts only that setting's values, refuses one the camera does not offer before sending anything, and resolves to the value read back. Both are `setControl` and `getCapabilities()` underneath, and each is an MCP tool and a CLI command of the same name.",
                      ['```typescript', "const speed = await camera.setShutterSpeed('1/250') // read back", "const iso = await camera.getIso() // 'ISO 800'", '```'].join('\n'),
                      `The [settings reference](${PAGE.settings}) has every value each one takes.`,
                      `${untypedSettings.length} more settings have no getter and setter of their own: ${untypedSettings.map(s => `[${s.label}](${settingHref(s.id)})`).join(', ')}. \`setControl(id, value)\` writes one and \`getCapabilities().controls\` reads it.`,
                      [`<Accordion title="Every typed getter and setter (${settings.length} settings)">`, ['| Setting | Getter and setter |', '| --- | --- |', ...settingRows].join('\n'), '</Accordion>'].join('\n\n'),
                  ]
                : []),
        ]
            .filter(Boolean)
            .join('\n\n')
    )
    return [
        front('Camera API', "Every method of Slate's Camera class, from connect and takePhoto to downloadMedia: signature, parameters, result, errors, MCP tool and CLI command.", 'Camera', 'Slate Camera API reference (TypeScript)'),
        'Everything a camera can do from your code is a method of one class, `Camera`. This page lists each one with its exact signature, what it takes, what it resolves to and how it fails.',
        '```typescript\nimport { Camera } from \'@darkgrade/slate\'\n\nconst camera = new Camera()\nawait camera.connect()\n```',
        '`Camera` picks the right driver when it connects, so no method is named after a vendor. Every method except `on` and `off` is also an MCP tool (`camera_` plus the method in snake_case) and a CLI command (`darkgrade camera` plus the method in kebab-case), with the same inputs and result. [`getCapabilities()`](#getcapabilities) says whether the connected camera can do an operation now, and why not.',
        ['| Group | Methods |', '| --- | --- |', '| [Constructor](#constructor) | `new Camera(options?)` |', ...index].join('\n'),
        referenceCards(PAGE.camera),
        '## Constructor',
        '```typescript\nnew Camera(options?: CameraOptions)\n```',
        'Makes a camera without opening it: nothing is sent until [`connect()`](#connect). Every option is optional.',
        `<Expandable title="CameraOptions fields" defaultOpen>\n\n${optionFields.join('\n\n')}\n\n</Expandable>`,
        guideLine([['Choose a camera', '/slate/guides/multiple-cameras'], ['Timeouts and logging', '/slate/guides/timeouts-and-logging']]),
        '## Errors',
        'Every operation fails in one of three ways, and the class says what happened to the camera:',
        ['| Error | Meaning |', '| --- | --- |', ...errorRows].join('\n'),
        `\`CameraConfirmationError\` (a setting did not read back) and \`CameraClipNotFoundError\` (no new clip after Stop) are kinds of \`CameraOutcomeUnknownError\`. Each error carries \`operation\`, the method name or setting id that failed. A malformed argument is refused before anything is sent: \`connect()\` and \`on()\` throw \`TypeError\`, and \`takePhoto\`, \`getMediaPreview\` and \`setClock\` throw \`CameraRefusedError\`. The [errors reference](${PAGE.errors}) has every class, its fields and how to handle it.`,
        guideLine([['Errors and recovery', '/slate/guides/errors']]),
        ...sections,
        '## Telemetry',
        'With telemetry on, each `Camera` call is recorded as one `call` entry with a `callId`, and the protocol commands it sent carry the same `callId`, so a failed call can be read with the exact exchange behind it. `darkgrade telemetry status` shows whether it is on, and `darkgrade telemetry opt-out` turns it off.',
        guideLine([['Telemetry', '/slate/guides/telemetry']]),
        '## Protocol access',
        `Raw PTP commands, property reads and writes, registries and vendor drivers live outside \`Camera\`, on \`protocolSession(camera)\` from the unsupported [\`@darkgrade/slate/protocol\`](${PAGE.entries}#darkgradeslateprotocol) entry. They share the camera's session but are not confirmed the way \`Camera\` operations are. The [PTP reference](/slate/ptp-reference) lists every operation, property and event by brand.`,
        guideLine([['Raw protocol access', '/slate/guides/protocol'], ['Host cameras for other processes', '/slate/guides/runtime']]),
        "```typescript\nimport {\n    genericOperationRegistry,\n    protocolSession,\n} from '@darkgrade/slate/protocol'\n\nconst session = protocolSession(camera)\nconst { GetDeviceInfo } = genericOperationRegistry\nconst reply = await session.send(GetDeviceInfo, {})\nconsole.log(session.vendorId, reply.data)\n```",
        '',
    ].join('\n\n')
}

function settingsPages(): [string, string][] {
    // Typed or not, in the order Slate defines them.
    const every: (Setting | UntypedSetting)[] = settingIds.map(id => settings.find(s => s.id === id) ?? untypedSettings.find(s => s.id === id)!)
    const isTyped = (s: Setting | UntypedSetting): s is Setting => 'value' in s
    const inPart = (part: SettingPart) => every.filter(s => settingPartOf(s.id) === part)
    const used = settingParts.filter(part => inPart(part).length)
    const methods = (s: Setting | UntypedSetting) => (isTyped(s) ? ['get', 'set'].map(verb => `${verb}${pascal(s.id)}`) : [])
    // The index keeps every address the single page had: a setting's label and its getter and setter.
    const anchors = new Set(every.flatMap(s => [settingAnchor(s.id), ...methods(s).map(slugOf)]))
    const untypedNote = (here: UntypedSetting[]) =>
        here.length
            ? ` ${here.map(s => `[${s.label}](#${settingAnchor(s.id)})`).join(', ')} ${here.length === 1 ? 'has' : 'have'} no getter and setter: \`setControl\` writes ${here.length === 1 ? 'it' : 'them'} and \`getCapabilities().controls\` reads ${here.length === 1 ? 'it' : 'them'}.`
            : ''
    for (const title of [...used.map(part => part.title), 'Related'])
        if (anchors.has(slugOf(title))) throw new Error(`The heading ${title} would take a setting's anchor`)
    const partCards = (skip?: SettingPart) =>
        [
            '<CardGroup cols={2}>',
            ...used.filter(part => part !== skip).map(part => `<Card title="${part.title}" icon="sliders-horizontal" href="${settingPartPage(part)}">\n${part.lead}\n</Card>`),
            '</CardGroup>',
        ].join('\n')
    const index = [
        front(
            'Settings reference',
            `Every Slate setting with its typed getter and setter (getIso, setShutterSpeed, setWhiteBalance), on ${used.length} pages by area. Find any setting or method by name here.`,
            'Settings',
            'Slate camera settings: getters, setters and values'
        ),
        `Every setting a camera can have, under one id and one spelling of its values on every brand. Read and write one with its typed getter and setter (\`get\` or \`set\` and the id: \`getIso\`, \`setIso\`), or with [\`setControl\`](${links.get('setControl')}) by id. ${untypedSettings.length} settings have no getter and setter and are written by id only: the tables below say which.`,
        "```typescript\n// Typed: only an Iso compiles.\nawait camera.setIso('ISO 800')\n// By id: for a UI that lists every setting.\nawait camera.setControl('iso', 'ISO 800')\n\nconst { controls } = await camera.getCapabilities()\nconsole.log(controls.iso?.value, controls.iso?.allowedValues)\n```",
        `A camera has only some of these settings, and offers only some values of each: \`getCapabilities().controls\` is what the connected camera has now, as a [\`CameraControlState\`](${links.get('CameraControlState')}) per id. A setter refuses a value the camera does not offer with [\`CameraRefusedError\`](${links.get('CameraRefusedError')}) before sending anything; a getter throws [\`CameraUnsupportedError\`](${links.get('CameraUnsupportedError')}) when the setting is absent or does not apply in the current mode.`,
        guideLine([['Settings and values', '/slate/getting_started/controls']]),
        `The ${every.length} settings are on ${used.length} pages, one per area. This page names every setting with its getter and setter, and links to where each is documented with its values and the vendor properties behind it.`,
        ['| Page | Settings |', '| --- | --- |', ...used.map(part => `| [${part.title}](${settingPartPage(part)}) | ${inPart(part).map(s => `[${s.label}](${settingHref(s.id)})`).join(' · ')} |`)].join('\n'),
        // A link to a setting or a method on this page from before it was divided (`#iso`, `#setiso`) lands on its name here, one click from its page.
        ...used.flatMap(part => [
            `## ${part.title}`,
            `${part.lead} [Open ${part.title.toLowerCase()}](${settingPartPage(part)}).`,
            [
                '| Setting | Getter and setter |',
                '| --- | --- |',
                ...inPart(part).map(
                    s =>
                        `| <span id="${settingAnchor(s.id)}">[${s.label}](${settingHref(s.id)})</span> | ${
                            isTyped(s)
                                ? methods(s)
                                      .map(name => `<span id="${slugOf(name)}">[\`${name}\`](${links.get(name)})</span>`)
                                      .join(' ')
                                : `By id only: ${writtenById(s.id)}`
                        } |`
                ),
            ].join('\n'),
        ]),
        '## Related',
        referenceCards(PAGE.settings),
        '',
    ].join('\n\n')
    const parts = used.map((part): [string, string] => {
        const here = inPart(part)
        const area = functionality.get(here[0]!.id)!
        return [
            `${settingPartPage(part).slice(1)}.mdx`,
            [
                front(part.title, part.description, area.category, part.seoTitle),
                `${part.lead} This is one of the ${used.length} pages of the [settings reference](${PAGE.settings}), which names every setting. [${area.category}](${area.href.split('#')[0]}) shows ${here.length === 1 ? 'it' : 'each'} at work in Studio, MCP, the CLI and Slate.`,
                `Read and write ${here.length === 1 ? 'it' : 'one'} with its typed getter and setter, or with [\`setControl\`](${links.get('setControl')}) by id.${untypedNote(here.filter(s => !isTyped(s)) as UntypedSetting[])} A camera offers only some values of ${here.length === 1 ? 'it' : 'each'}: \`getCapabilities().controls\` lists them now. A setter refuses a value the camera does not offer with [\`CameraRefusedError\`](${links.get('CameraRefusedError')}) before sending anything; a getter throws [\`CameraUnsupportedError\`](${links.get('CameraUnsupportedError')}) when the setting is absent or does not apply in the current mode.`,
                ['| Setting | Id | Getter and setter |', '| --- | --- | --- |', ...here.map(s => `| [${s.label}](#${settingAnchor(s.id)}) | ${code(s.id)} | ${isTyped(s) ? methods(s).map(name => `[\`${name}\`](#${slugOf(name)})`).join(' ') : `By id only: ${writtenById(s.id)}`} |`)].join('\n'),
                ...here.map(s => (isTyped(s) ? settingSection(s) : untypedSettingSection(s))),
                '## Other settings',
                partCards(part),
                '## Related',
                referenceCards(''),
                '',
            ].join('\n\n'),
        ]
    })
    return [['slate/reference/settings.mdx', index], ...parts]
}

// --------------------------------------------------------------------------------------- types


/** A conditional type, one branch per line, a nested one indented under its `:`. */
function conditionalLines(node: ts.ConditionalTypeNode, indent: string): string[] {
    const branch = (mark: string, type: ts.TypeNode): string[] => {
        const text = `${indent}    ${mark} ${typeText(type)}`
        if (text.length <= WIDTH || !ts.isConditionalTypeNode(type)) return [text]
        const [first, ...rest] = conditionalLines(type, `${indent}    `)
        return [`${indent}    ${mark} ${first!.trim()}`, ...rest]
    }
    return [`${indent}${typeText(node.checkType)} extends ${typeText(node.extendsType)}`, ...branch('?', node.trueType), ...branch(':', node.falseType)]
}

/** A line of a declaration that would scroll sideways, broken where TypeScript itself would break it. */
function fitLine(line: string): string[] {
    if (line.length <= WIDTH) return [line]
    const pad = /^\s*/.exec(line)![0]
    const head = /^type (\w+)<(.+)> =$/.exec(line)
    if (head) return [`type ${head[1]}<`, ...splitTop(head[2]!, ',').map(p => `    ${p},`), '> =']
    const member = /^(\s*\[.+\]): (.+)$/.exec(line)
    if (member) return [`${member[1]}:`, `${pad}    ${member[2]}`]
    const keyed = /^(\s*)(\w+\??: \w+)<(.+)>$/.exec(line)
    if (keyed) return [`${keyed[1]}${keyed[2]}<`, ...splitTop(keyed[3]!, ',').map((p, i, all) => `${pad}    ${p}${i < all.length - 1 ? ',' : ''}`), `${pad}>`]
    const generic = /^(\s*)(\| )?(\w+)<(.+)>$/.exec(line)
    if (generic) {
        const inner = `${pad}${generic[2] ? '  ' : ''}`
        return [`${pad}${generic[2] ?? ''}${generic[3]}<`, ...splitTop(generic[4]!, ',').map((p, i, all) => `${inner}    ${p}${i < all.length - 1 ? ',' : ''}`), `${inner}>`]
    }
    return [line]
}

/** A type alias as it is declared: a union one member per line once it is long. */
function aliasBlock(name: string, node: ts.TypeNode, generics: string): string {
    const head = `type ${name}${generics} =`
    const text = typeText(node)
    const fitted = (lines: string[]) => lines.flatMap(line => line.split('\n')).flatMap(fitLine).join('\n')
    if (`${head} ${text}`.length <= WIDTH) return `${head} ${text}`
    if (ts.isUnionTypeNode(node)) return fitted([head, ...node.types.flatMap(t => pretty(`| ${typeText(t)}`, '    '))])
    if (ts.isConditionalTypeNode(node)) return fitted([head, ...conditionalLines(node, '    ')])
    if (!node.getText().includes('\n') && text.length <= WIDTH - 4) return fitted([head, `    ${text}`])
    const lines = node.getText().split('\n')
    const indent = Math.min(...lines.slice(1).filter(l => l.trim()).map(l => /^\s*/.exec(l)![0].length))
    const dedented = [lines[0]!, ...lines.slice(1).map(l => l.slice(Number.isFinite(indent) ? indent : 0))]
    const wrapped = dedented.flatMap(line => {
        if (line.length <= WIDTH || !line.includes(' ? ')) return [line]
        const pad = /^\s*/.exec(line)![0]
        const [first, ...rest] = line.trim().split(/ (?=[?:] )/)
        return [pad + first, ...rest.map(part => `${pad}    ${part}`)]
    })
    return fitted([`${head} ${wrapped[0]}`, ...wrapped.slice(1)])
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

/** What a type is, said before a doc comment that opens with a caveat. */
const typeLeads: Record<string, string> = {
    TakeCameraState: "One camera's part in a take: its state, when it started and stopped, and its clips.",
    CameraPower: "A camera's battery and power reading, as `readCameraPower` returns it.",
    ExposureTime: 'A shutter speed as a duration in seconds, an angle in degrees, or a named mode.',
    FocusResult: 'Whether `autofocus` confirmed focus.',
}

/** What a type is: its doc comment, else the setting it is the value of, else this file's note. */
function typeDoc(name: string, symbol: ts.Symbol): string {
    const ofSetting = valueTypeSetting.get(name)
    const doc = docOf(symbol) || typeNotes[name] || (ofSetting && functionality.get(ofSetting.id)?.what) || ''
    return typeLeads[name] ? `${typeLeads[name]}${doc.startsWith('- ') ? '\n\n' : ' '}${doc}` : doc
}

function typeSection(name: string, symbol: ts.Symbol): string {
    const self = links.get(name)!
    const declaration = symbol.declarations?.find(d => ts.isInterfaceDeclaration(d) || ts.isTypeAliasDeclaration(d))
    if (!declaration) return [`### ${name}`, prose(typeDoc(name, symbol), self)].join('\n\n')
    const generics = declaration.typeParameters ? `<${declaration.typeParameters.map(t => flat(t.getText())).join(', ')}>` : ''
    const type = checker.getDeclaredTypeOfSymbol(symbol)
    const isInterface = ts.isInterfaceDeclaration(declaration)
    const literal = !isInterface && ts.isTypeLiteralNode(declaration.type)
    const listed = isInterface || literal
    const heritage = isInterface ? (declaration.heritageClauses ?? []).map(h => flat(h.getText())).join(' ') : ''
    const fields = listed ? fieldsOf(type, declaration).map(f => noted(name, f)) : []
    // The whole shape first, as TypeScript reads it; what each field means is under it.
    const shape = fields.flatMap(f => {
        const start = `    ${f.name}${f.optional ? '?' : ''}: `
        const call = /^(<[^(]*>)?\((.+)\) => (.+)$/.exec(f.type)
        if ((start + f.type).length <= WIDTH || !call) return pretty(start + f.type).map((line, i) => (i ? `    ${line}` : line))
        return [`${start}${call[1] ?? ''}(`, ...splitTop(call[2]!, ',').map(p => `        ${p},`), `    ) => ${call[3]}`]
    }).flatMap(fitLine)
    const opening = `${isInterface ? 'interface' : 'type'} ${name}${generics}${heritage ? ` ${heritage}` : ''}${isInterface ? '' : ' ='} {`
    const head = listed
        ? [...(opening.length <= WIDTH ? [opening] : [opening.replace(/ extends /, '\n    extends ')]), ...shape, '}'].join('\n')
        : aliasBlock(name, (declaration as ts.TypeAliasDeclaration).type, generics)
    const ofSetting = valueTypeSetting.get(name)
    const references = listed ? typeLinks(heritage, self) : typeLinks(flat((declaration as ts.TypeAliasDeclaration).type.getText()), self)
    const described = prose(typeDoc(name, symbol), self)
    const unlinked = references.filter(reference => !described.includes(reference.slice(reference.indexOf(']('))))
    return [
        `### ${name}`,
        described,
        ['```typescript', head, '```'].join('\n'),
        ...(fields.length
            ? [[`<Expandable title="${name} fields"${fields.length <= 3 ? ' defaultOpen' : ''}>`, ...fields.map(f => fieldBlock('ResponseField', f, { self, shown: true })), '</Expandable>'].join('\n\n')]
            : []),
        listed ? '' : resolvedValues(symbol, head),
        ...(unlinked.length ? [`${listed ? 'Extends' : 'Uses'} ${unlinked.join(', ')}.`] : []),
        ofSetting ? `The value of the [${ofSetting.label}](${settingHref(ofSetting.id)}) setting.` : '',
        name === 'CameraMake' ? makesTable() : '',
    ]
        .filter(Boolean)
        .join('\n\n')
}

/** Every make in `cameraMakes`, with what to set on the camera: read from Slate, so it cannot drift. */
function makesTable(): string {
    const cell = (text: string) => text.replace(/\|/g, '\\|')
    const rows = (cameraMakes as { make: string; vendorId: number; usbSetup: string; utility?: string }[]).map(
        m => `| ${m.make} | \`0x${m.vendorId.toString(16).padStart(4, '0')}\` | ${cell(m.usbSetup)} | ${m.utility ?? ''} |`
    )
    return ['| Make | USB vendor id | What to set on the camera | Its own tethering app |', '| --- | --- | --- | --- |', ...rows].join('\n')
}

/** The types reference: `[path, text]` of its index and of each part. */
function typesPages(): [string, string][] {
    const grouped = typeGroups.map(([title, , intro]) => ({ title, intro, types: [] as typeof mainTypes }))
    for (const entry of mainTypes) grouped.find(g => g.title === groupOfType(entry.name, entry.symbol))!.types.push(entry)
    grouped.push({
        title: RUNTIME_GROUP,
        intro: 'What a host that shares cameras is written against. These are imported from `@darkgrade/slate/runtime`, not the main entry. [Host cameras for other processes](/slate/guides/runtime) shows them at work.',
        types: runtimeTypes,
    })
    const used = grouped.filter(g => g.types.length)
    const typeAnchors = new Set([...mainTypes, ...runtimeTypes].map(t => t.name.toLowerCase()))
    const partTitles = typeParts.map(p => p.title)
    for (const title of [...used.map(g => g.title), ...partTitles, 'Related'])
        if (typeAnchors.has(slugOf(title))) throw new Error(`The heading ${title} would take a type's anchor`)
    if (new Set([...used.map(g => slugOf(g.title)), ...partTitles.map(slugOf)]).size !== used.length + partTitles.length) throw new Error('Two headings of the types index share an anchor')
    const groupsOf = (part: TypePart) => used.filter(g => partOfGroup(g.title) === part)
    const countOf = (part: TypePart) => groupsOf(part).reduce((n, g) => n + g.types.length, 0)
    const partCards = (skip?: TypePart) =>
        [
            '<CardGroup cols={2}>',
            ...typeParts.filter(p => p !== skip).map(p => `<Card title="${p.title}" icon="braces" href="${p.page}">\n${p.lead}\n</Card>`),
            '</CardGroup>',
        ].join('\n')
    const index = [
        front('Types reference', 'Every type exported by @darkgrade/slate, on five pages: options, results, capabilities, setting values and workflow types. Find any type by name here.', 'Types', 'Slate camera library: TypeScript types reference'),
        `Every type you can import from \`@darkgrade/slate\`, as its source declares it, on ${typeParts.length} pages. This page names every one and links to where it is documented field by field.`,
        "```typescript\nimport type { CameraCapabilities, Photo } from '@darkgrade/slate'\n```",
        ['| Page | Types | What is on it |', '| --- | --- | --- |', ...typeParts.map(p => `| [${p.title}](${p.page}) | ${countOf(p)} | ${cell(p.lead)} |`)].join('\n'),
        'A field ending in `?` may be absent: Slate leaves out what a camera does not report, and never guesses it.',
        // A link to a type on this page from before it was divided (`#photo`) lands on the type's name here, one click from its page.
        '<span id="options-and-results" />',
        ...typeParts.flatMap(part => [
            `## ${part.title}`,
            `${part.lead} [Open ${part.title.toLowerCase()}](${part.page}).`,
            ...groupsOf(part).flatMap(g => [
                `### ${g.title}`,
                g.types.map(t => `<span id="${t.name.toLowerCase()}">[\`${t.name}\`](${links.get(t.name)})</span>`).join(' · '),
            ]),
        ]),
        '## Related',
        referenceCards(PAGE.types),
        '',
    ].join('\n\n')
    const parts = typeParts.map((part): [string, string] => {
        const groups = groupsOf(part)
        const contents = groups.map(g => `| [${g.title}](#${slugOf(g.title)}) | ${g.types.map(t => `[\`${t.name}\`](#${t.name.toLowerCase()})`).join(' ')} |`)
        return [
            `${part.page.slice(1)}.mdx`,
            [
                front(part.title, part.description, part.sidebar, part.seoTitle),
                `${part.lead} This is one of the ${typeParts.length} pages of the [types reference](${PAGE.types}), which names every type. A field ending in \`?\` may be absent: Slate leaves out what a camera does not report, and never guesses it.`,
                `\`\`\`typescript\nimport type { ${part.example} } from '@darkgrade/slate${part.groups.includes(RUNTIME_GROUP) ? '/runtime' : ''}'\n\`\`\``,
                ['| Group | Types |', '| --- | --- |', ...contents].join('\n'),
                ...groups.flatMap(g => [`## ${g.title}`, inline(g.intro), ...g.types.map(t => typeSection(t.name, t.symbol))].filter(Boolean)),
                '## Other types',
                partCards(part),
                '## Related',
                referenceCards(''),
                '',
            ].join('\n\n'),
        ]
    })
    return [['slate/reference/types.mdx', index], ...parts]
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

const publicErrorNames = ['CameraUnsupportedError', 'CameraRefusedError', 'CameraOutcomeUnknownError']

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
        note && !publicErrorNames.includes(name) ? '' : prose(docOf(symbol), self),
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
        `| [\`${e.name}\`](#${e.name.toLowerCase()}) | ${cell(inline(sentences(docOf(e.symbol) || errorNotes[e.name]?.when || '', 2)))} |`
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
        front('Errors reference', 'Every error class Slate throws: the three public Camera errors and their kinds, the PTP protocol errors, their fields, when each is thrown and what to do.', 'Errors', 'Slate camera error classes: Camera and PTP errors'),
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
        guideLine([['Errors and recovery', '/slate/guides/errors']]),
        '## Camera errors',
        ['| Error | Meaning |', '| --- | --- |', ...cameraErrors.map(row)].join('\n'),
        "Each carries `operation`, so a host can say which request failed without reading the message. An argument of the wrong shape is not a camera outcome: `connect()` and `on()` throw a plain `TypeError` for one, before anything is sent. A failed device selection before any command (no matching USB device, or several) is rethrown as it is.",
        ...(mappingDoc ? ['<Accordion title="How connection failures become these errors">', prose(mappingDoc.replace(/^Runs a connection operation and reports its failure/, '`connect`, `getInfo`, `recover` and `disconnect` report a failure')), '</Accordion>'] : []),
        '## Protocol errors',
        `The failures of the connection under a \`Camera\`: a cable, a transport or a camera that misbehaves. They reach you directly from raw calls on \`protocolSession(camera)\`, and as the \`cause\` of a Camera error. Every one carries the operation and transaction it happened in.`,
        ['| Error | Meaning |', '| --- | --- |', ...protocolErrors.map(row)].join('\n'),
        ...cameraErrors.map(e => errorSection(e.name, e.symbol)),
        ...protocolErrors.map(e => errorSection(e.name, e.symbol)),
        ...(others.length
            ? [
                  '## Errors of other entry points',
                  `Thrown by code outside \`Camera\`, and exported from the [entry point](${PAGE.entries}) named.`,
                  ['| Error | Import from, and meaning |', '| --- | --- |', ...others.map(e => `| ${code(e.name)} | ${code(importPath(e.path))} ${cell(inline(summaryOf(e.symbol)))} |`)].join('\n'),
              ]
            : []),
        '## Related',
        referenceCards(PAGE.errors),
        '',
    ].join('\n\n')
}

// -------------------------------------------------------------------------------- entry points

/**
 * One line about an export whose doc comment is missing, or states a caveat before saying what the export is.
 * Each line is what the source does, read from its body.
 */
const policy = DEFAULT_TRANSACTION_POLICY as Record<string, number>
const exportNotes: Record<string, string> = {
    analyseShot: "Measures a picture's exposure, focus detail and colour, optionally with a vision-model review of the subject, as a `ShotAnalysis`.",
    describeShot: 'Reads `ShotMetrics` as words: exposure `balanced`, `bright` or `dark`; focus `detail-visible` or `soft`; colour `neutral`, `cast` or `unknown`.',
    measureShot: 'Measures RGB pixels (three bytes each, `width` by `height`) into `ShotMetrics`.',
    optimiseShot: 'Sets a shot up from a picture within a time budget: chooses among the values the camera offers, applies them through your callback and reports each change as a `ShotSetupReport`.',
    chooseIso: 'The ISO among the values the camera offers that best corrects the analysed exposure; `undefined` when none applies or it is already set.',
    subjectFocusVerified: 'Whether focus on the subject is verified: the camera confirmed focus, or a confident scene review saw the subject sharp. Edge contrast alone never counts.',
    assessCameraPower: "Whether the battery lasts a planned recording with a reserve (5 minutes unless given), from the camera's own runtime estimate, never from the percentage.",
    cameraControlContract: 'Each qualification setting from one read of the controls: whether it is present and writable, its value and its choices.',
    qualifyCameraSetting: 'Writes one setting to a value the camera offers, reads it back and restores the original, also after a failed or ambiguous write. The caller owns the camera throughout.',
    runBenchmark: "Reads a connected, idle camera's full advertised inventory and a bounded number of numeric property descriptors, and reports each check.",
    configureSlateTelemetry: 'Sets the diagnostics client Slate reports to, or clears it with `undefined`. A browser application supplies its own persistent store this way.',
    observeCameraEvents: 'Counts the events a protocol session delivers during an operation, by code and name.',
    exposureSeconds: 'An exposure time in seconds. An angle needs `context.framesPerSecond`; a named value such as Bulb gives `undefined`.',
    parseExposureTime: 'Reads text such as `1/250`, `0.5"`, `180°` or `bulb`, or an `ExposureTime` object, into an `ExposureTime`. Throws on input it cannot read.',
    resolveCameraControl: 'The setting id for a name or alias, ignoring case, spaces, hyphens and underscores; `undefined` when none matches.',
    isValidatedModel: 'Whether a model name is in `validatedCameraModels`, ignoring case and extra spaces.',
    isVerifiedFeature: 'Whether a vendor feature is confirmed on that model in `verifiedFeatureModels`.',
    DEFAULT_TRANSACTION_POLICY: `The \`TransactionPolicy\` a camera uses unless told otherwise: ${policy.timeoutMilliseconds! / 1000} s per phase, up to ${policy.deviceBusyRetries} DeviceBusy retries within ${policy.deviceBusyBudgetMilliseconds! / 1000} s.`,
    FocusResult: 'Whether `autofocus` confirmed focus: `acquired`, `not-acquired` or `unknown`.',
    CameraEventName: 'The session and status events `on` delivers.',
    CameraPower: "A camera's battery and power reading, as `readCameraPower` returns it.",
    TakeCameraState: "One camera's part in a take: its state, when it started and stopped, and its clips.",
    ExposureTime: 'A shutter speed as a duration in seconds, an angle in degrees, or a named mode (`bulb`, `time`, `flash-sync`, `auto`).',
    HardwareBusyError: 'Another operation or process holds the camera. Carries `status` (409), `code` (`HARDWARE_BUSY`) and `retryAfterMilliseconds`.',
    TelemetryError: 'The collector refuses a request: `status` is the HTTP status to answer with, `retryAfterSeconds` when to try again.',
    InvalidMatrixCursor: 'A page of the Matrix export was asked for with a cursor the collector cannot read.',
    MatrixExportChanged: 'The Matrix export changed or expired between pages: restart the synchronisation from its first page.',
}

/** What is written about an export: this file's note, else its doc comment's first sentence. Empty when nothing is. */
function describedOf(symbol: ts.Symbol): string {
    if (exportNotes[symbol.name]) return exportNotes[symbol.name]!
    // A setting's value type without a doc comment is described by its setting, as on the types page.
    const ofSetting = !docOf(symbol) && valueTypeSetting.get(symbol.name)
    const what = ofSetting && mainTypes.some(e => e.symbol === symbol) ? functionality.get(ofSetting.id)?.what : undefined
    if (what) return sentence(what)
    const doc = sentence(docOf(symbol))
    // What an export does to data is the privacy policy's to say, not a table cell's: such a line gives way to the signature.
    if (doc && !/sanitiz|never retain|\blocal\b|credential|encrypt/i.test(doc)) return doc
    if (errorNotes[symbol.name]) return sentence(errorNotes[symbol.name]!.when)
    if (typeNotes[symbol.name] && [...mainTypes, ...runtimeTypes].some(e => e.symbol === symbol)) return sentence(typeNotes[symbol.name]!.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1'))
    return ''
}

/** One line about an export: what is written about it, else what its declaration says. */
function summaryOf(symbol: ts.Symbol): string {
    const described = describedOf(symbol)
    if (described) return described
    const declaration = symbol.valueDeclaration ?? symbol.declarations?.[0]
    if (!declaration) return ''
    /** The first few keys of an object, when its type is too long to show whole. */
    const keysOf = (type: ts.Type) => {
        const keys = checker.getPropertiesOfType(type).map(m => m.name)
        if (!keys.length) return ''
        return `${keys.length} ${keys.length === 1 ? 'entry' : 'entries'}: ${keys.slice(0, 4).map(k => `\`${k}\``).join(', ')}${keys.length > 4 ? ', …' : ''}.`
    }
    const short = (text: string) => (text.length <= 96 ? `\`${text.replace(/`/g, "'")}\`` : '')
    if (ts.isFunctionDeclaration(declaration)) {
        const parameters = declaration.parameters.map(p => `${p.name.getText()}${p.questionToken || p.initializer ? '?' : ''}`).join(', ')
        const signature = checker.getSignatureFromDeclaration(declaration)
        const returns = signature ? tidy(checker.typeToString(signature.getReturnType())) : 'void'
        return short(`(${parameters}) => ${returns}`) || `\`(${parameters})\``
    }
    if (ts.isTypeAliasDeclaration(declaration)) {
        const type = checker.getDeclaredTypeOfSymbol(symbol)
        const members = type.isUnion() ? type.types.filter(m => m.isStringLiteral()).map(m => (m as ts.StringLiteralType).value) : []
        return (
            short(typeText(declaration.type)) ||
            (members.length ? `One of ${members.length} names: ${members.slice(0, 4).map(m => `\`${m}\``).join(', ')}, ….` : '') ||
            (isRecord(type) ? `Has ${checker.getPropertiesOfType(type).slice(0, 6).map(m => `\`${m.name}\``).join(', ')}${checker.getPropertiesOfType(type).length > 6 ? ', …' : ''}.` : '') ||
            `A ${ts.isConditionalTypeNode(declaration.type) ? 'conditional' : ts.isMappedTypeNode(declaration.type) ? 'mapped' : 'computed'} type; its declaration is in \`${pathOf(symbol)}\`.`
        )
    }
    if (ts.isInterfaceDeclaration(declaration) || ts.isClassDeclaration(declaration)) {
        const hidden = (member: ts.Symbol) =>
            (member.declarations ?? []).some(
                d => ts.canHaveModifiers(d) && (ts.getModifiers(d) ?? []).some(m => m.kind === ts.SyntaxKind.PrivateKeyword || m.kind === ts.SyntaxKind.ProtectedKeyword)
            )
        const members = checker
            .getPropertiesOfType(checker.getDeclaredTypeOfSymbol(symbol))
            .filter(m => !hidden(m) && !m.name.startsWith('_'))
            .map(m => m.name)
        if (kindOf(symbol) === 'class' && isError(symbol)) {
            const own = members.filter(m => !['name', 'message', 'stack', 'cause'].includes(m))
            return `An error${own.length ? ` with ${own.map(m => `\`${m}\``).join(', ')}` : ''}.`
        }
        return members.length ? `Has ${members.slice(0, 6).map(m => `\`${m}\``).join(', ')}${members.length > 6 ? ', …' : ''}.` : ''
    }
    if (ts.isVariableDeclaration(declaration)) {
        const type = checker.getTypeAtLocation(declaration)
        const call = type.getCallSignatures()[0]
        if (call) return `\`(${call.parameters.map(p => p.name).join(', ')})\``
        // How long something is kept is the privacy policy's to say: such a constant shows its type, not its value.
        if (/RETENTION/.test(symbol.name)) return short(tidy(checker.typeToString(checker.getBaseTypeOfLiteralType(type))))
        const text = tidy(checker.typeToString(type))
        // An address is shown as what it is, not where it points.
        if (/^"https?:/.test(text)) return '`string`: a URL.'
        return short(text) || keysOf(type)
    }
    if (ts.isEnumDeclaration(declaration)) return `An enum: ${declaration.members.slice(0, 4).map(m => `\`${m.name.getText()}\``).join(', ')}${declaration.members.length > 4 ? ', …' : ''}.`
    return ''
}

/** The type pages of the PTP reference, by the name each heading documents. */
const protocolTypes = new Map<string, string>()
for (const page of ['codec', 'datatype', 'event', 'format', 'operation', 'parameter', 'property', 'response', 'type-helpers']) {
    const path = join(docs, 'slate/ptp-reference/types', `${page}.mdx`)
    if (!existsSync(path)) continue
    for (const line of readFileSync(path, 'utf8').split('\n')) {
        const name = /^## (\w+)$/.exec(line)?.[1]
        if (name && !protocolTypes.has(name)) protocolTypes.set(name, `/slate/ptp-reference/types/${page}#${name.toLowerCase()}`)
    }
}

/** The guide that shows an entry point at work. */
const entryGuides: Record<string, [string, string][]> = {
    '.': [['Quickstart', '/slate/getting_started/quickstart']],
    './controls': [['Settings and values', '/slate/getting_started/controls']],
    './protocol': [['Raw protocol access', '/slate/guides/protocol'], ['Wi-Fi and Bluetooth', '/slate/getting_started/ptp-ip']],
    './runtime': [['Host cameras for other processes', '/slate/guides/runtime']],
    './runtime/mcp': [['MCP', '/ai']],
    './cli': [['CLI', '/cli']],
    './telemetry': [['Telemetry', '/slate/guides/telemetry']],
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
    './telemetry/server': "import { createTelemetry } from '@darkgrade/slate/telemetry/server'",
}

/** An import that would scroll sideways is written one name per line. */
function importLine(line: string): string {
    const found = /^import \{ (.+) \} from ('.+')$/.exec(line)
    if (!found || line.length <= 76) return line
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
    const named = (e: { name: string; symbol: ts.Symbol }, withProtocol = false) => {
        const documented = [...main, ...runtimeTypes].some(m => m.name === e.name && m.symbol === e.symbol) || path === '.'
        const href = (documented ? links.get(e.name) : undefined) ?? (withProtocol && /^ptp\//.test(pathOf(e.symbol)) ? protocolTypes.get(e.name) : undefined)
        const variable = e.symbol.valueDeclaration
        const arrow = kindOf(e.symbol) === 'const' && variable && ts.isVariableDeclaration(variable) && variable.initializer && ts.isArrowFunction(variable.initializer)
        const label = `${e.name}${kindOf(e.symbol) === 'function' || arrow ? '()' : ''}`
        return href ? `[\`${label}\`](${href})` : code(label)
    }
    const row = (e: { name: string; symbol: ts.Symbol }) => `| ${named(e)} | ${cell(inline(describedOf(e.symbol)))} |`
    // The tables hold the exports something is written about; the rest are named in one line under them.
    const bare = exported.filter(e => !describedOf(e.symbol))
    const folded = exported.length > 30
    const tables = kinds.flatMap(([title, list]) => {
        const rows = exported.filter(e => list.includes(kindOf(e.symbol)) && !bare.includes(e))
        if (!rows.length) return []
        const table = ['| Export | What it is |', '| --- | --- |', ...rows.map(row)].join('\n')
        return [rows.length > 12 || folded ? [`<Accordion title="${title} (${rows.length})">`, table, '</Accordion>'].join('\n\n') : [`**${title}**`, table].join('\n\n')]
    })
    if (bare.length) {
        const names = bare.map(e => named(e, true)).join(' ')
        tables.push(bare.length > 12 || folded ? [`<Accordion title="Also exported (${bare.length})">`, names, '</Accordion>'].join('\n\n') : `Also exported: ${names}`)
    }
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
        guideLine(entryGuides[path!]),
        ...(tables.length > 1 && tables.every(t => t.startsWith('<Accordion')) ? [['<AccordionGroup>', ...tables, '</AccordionGroup>'].join('\n\n')] : tables),
    ]
        .filter(Boolean)
        .join('\n\n')
}

function entriesPage(): string {
    const index = entries.map(entry => {
        const name = importPath(entry.paths[0]!)
        return `| [\`${name}\`](#${slugOf(name)}) | ${cell(inline(sentence(entryNotes[entry.paths[0]!] ?? moduleDoc(entry.file))))} |`
    })
    return [
        front('Entry points', 'Every import path of the @darkgrade/slate package and what each exports: the camera API, controls, runtime, MCP server, protocol access, the CLI and telemetry.', 'Entry points', '@darkgrade/slate entry points: camera, protocol, runtime'),
        'Slate is one package with several import paths. Most code needs only the first: `Camera` and its types. The others are for a browser page that draws controls, a host that shares one camera between callers, an MCP server, raw protocol work, and the `darkgrade` command inside another executable.',
        "```typescript\nimport { Camera } from '@darkgrade/slate'\n```",
        ['| Import path | For |', '| --- | --- |', ...index].join('\n'),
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
const typed = new Set(typedIds.flatMap(id => [`get${pascal(id)}`, `set${pascal(id)}`]))
const ungrouped = [...surfaces.keys(), 'on', 'off'].filter(name => !grouped.has(name) && !typed.has(name))
if (ungrouped.length) throw new Error(`Camera methods in no group of the reference: ${ungrouped.join(', ')}`)

const pages: [string, string][] = [
    [join(docs, 'slate/getting_started/camera.mdx'), cameraPage()],
    ...settingsPages().map(([path, text]): [string, string] => [join(docs, path), text]),
    ...typesPages().map(([path, text]): [string, string] => [join(docs, path), text]),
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
