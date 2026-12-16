import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { cameraControlDefinitions, type CameraControlId } from '@camera/controls'
import { canonicalWords, cameraVocabulary, rejectedAliases, retiredValueSpellings, type CameraTerm } from '@camera/vocabulary'
import { frameRateNames } from '@camera/settings/values'
import { kebabCase, snakeCase } from '@runtime/operations'

/**
 * Generates the public operation list the MCP tools and the CLI serve, from Camera's own
 * TypeScript: every public method (and `Camera.discover`), its summary from the doc comment, and
 * its inputs from the signature. Positional parameters stay positional; an options object's
 * scalar properties become named inputs of that argument. Events (`on`, `off`) are library only.
 * Committed as `src/runtime/camera-operations.ts`, so the source tree builds without running a
 * script (Matrix and the bench CI build `src` alone); `check:guards` fails when it is out of date.
 * Run `bun run --cwd packages/slate generate:operations` after changing a Camera method.
 * It also writes the docs' vocabulary page from `src/camera/vocabulary.ts`, linking each name to the docs
 * pages that exist (Functionality sections, the PTP reference): run it again after those pages change.
 */

const packageDirectory = join(import.meta.dirname, '..')
export const cameraOperationsPath = join(packageDirectory, 'src/runtime/camera-operations.ts')
export const vocabularyPagePath = join(packageDirectory, '../../apps/docs/slate/getting_started/vocabulary.mdx')
interface GeneratedParameter {
    name: string
    type: 'text' | 'number' | 'switch' | 'choice' | 'time'
    choices?: string[]
    required?: true
    description: string
    /** The method argument this input fills, counting from 0. */
    argument: number
    /** Set when the input is a property of an options object in that argument. */
    property?: string
}

interface GeneratedOperation {
    name: string
    static?: true
    summary: string
    parameters: GeneratedParameter[]
}

const libraryOnlyMethods = new Set(['on', 'off', 'constructor'])

function firstSentence(text: string): string {
    const flattened = text.replace(/\s+/g, ' ').trim()
    const match = /^(.+?[.!?])(?:\s|$)/.exec(flattened.replace(/\b(e\.g|i\.e|etc)\./g, '$1․'))
    return (match ? match[1]! : flattened).replace(/․/g, '.').replace(/\.$/, '')
}

function createChecker(): { checker: ts.TypeChecker; camera: ts.ClassDeclaration; controls?: ts.Symbol } {
    const configPath = join(packageDirectory, 'tsconfig.json')
    const parsed = ts.getParsedCommandLineOfConfigFile(configPath, {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => {} })
    if (!parsed) throw new Error(`Cannot read ${configPath}`)
    const cameraFile = join(packageDirectory, 'src/camera/index.ts')
    const controlsFile = join(packageDirectory, 'src/camera/controls.ts')
    const program = ts.createProgram([cameraFile, controlsFile], { ...parsed.options, noEmit: true })
    const checker = program.getTypeChecker()
    const source = program.getSourceFile(cameraFile)
    const camera = source?.statements.find(
        (statement): statement is ts.ClassDeclaration => ts.isClassDeclaration(statement) && statement.name?.text === 'Camera'
    )
    if (!camera) throw new Error('Camera class not found in src/camera/index.ts')
    const controlsSource = program.getSourceFile(controlsFile)
    const controls = controlsSource && checker.getSymbolAtLocation(controlsSource)
    const definitions = controls && checker.getExportsOfModule(controls).find(symbol => symbol.name === 'cameraControlDefinitions')
    return { checker, camera, controls: definitions }
}

function generate(): GeneratedOperation[] {
    const { checker, camera, controls } = createChecker()
    const declarations = camera.name ? checker.getSymbolAtLocation(camera.name) : undefined
    if (!declarations) throw new Error('Camera has no symbol')
    const instanceType = checker.getDeclaredTypeOfSymbol(declarations)
    const staticType = checker.getTypeOfSymbolAtLocation(declarations, camera)

    const settingLabel = (method: string): string | undefined => {
        if (!controls) return undefined
        const id = method.slice(3, 4).toLowerCase() + method.slice(4)
        const definition = checker.getTypeOfSymbol(controls).getProperty(id)
        const label = definition && checker.getTypeOfSymbol(definition).getProperty('label')
        const labelType = label && checker.getTypeOfSymbol(label)
        if (!labelType?.isStringLiteral()) return undefined
        // `Shutter speed` reads `shutter speed` mid-sentence; `ISO` stays `ISO`.
        return /^[A-Z][a-z]/.test(labelType.value) ? labelType.value[0]!.toLowerCase() + labelType.value.slice(1) : labelType.value
    }

    const describe = (symbol: ts.Symbol): string => ts.displayPartsToString(symbol.getDocumentationComment(checker))

    /** The string literals a type is written with, in the order its declaration lists them (through aliases). */
    const declaredLiterals = (node: ts.TypeNode | undefined, seen = new Set<ts.Node>()): string[] => {
        if (!node || seen.has(node)) return []
        seen.add(node)
        if (ts.isParenthesizedTypeNode(node)) return declaredLiterals(node.type, seen)
        if (ts.isUnionTypeNode(node)) return node.types.flatMap(member => declaredLiterals(member, seen))
        if (ts.isLiteralTypeNode(node) && ts.isStringLiteralLike(node.literal)) return [node.literal.text]
        if (!ts.isTypeReferenceNode(node)) return []
        const named = checker.getSymbolAtLocation(node.typeName)
        const target = named && named.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(named) : named
        return (target?.declarations ?? []).flatMap(declaration => (ts.isTypeAliasDeclaration(declaration) ? declaredLiterals(declaration.type, seen) : []))
    }

    /**
     * The checker lists a union's members in the order it first met each literal, so a default
     * (`speed = 'medium'`) comes first. Where the declaration spells the same choices out, its order is used.
     */
    const inDeclaredOrder = (choices: string[], declaration: ts.Declaration | undefined): string[] => {
        const typed = declaration && (ts.isParameter(declaration) || ts.isPropertySignature(declaration)) ? declaration.type : undefined
        const declared = [...new Set(declaredLiterals(typed))]
        return declared.length === choices.length && choices.every(choice => declared.includes(choice)) ? declared : choices
    }

    const classify = (type: ts.Type, declaration?: ts.Declaration): Pick<GeneratedParameter, 'type' | 'choices'> | undefined => {
        const constrained = type.flags & ts.TypeFlags.Instantiable ? (checker.getBaseConstraintOfType(type) ?? type) : type
        const present = checker.getNonNullableType(constrained)
        const members = present.isUnion() ? present.types : [present]
        if (members.every(member => member.flags & ts.TypeFlags.BooleanLike)) return { type: 'switch' }
        if (members.every(member => member.flags & ts.TypeFlags.NumberLike)) return { type: 'number' }
        if (members.every(member => member.isStringLiteral()))
            return { type: 'choice', choices: inDeclaredOrder(members.map(member => (member as ts.StringLiteralType).value), declaration) }
        if (members.length === 1 && present.getSymbol()?.name === 'Date') return { type: 'time' }
        // Text reaches what the library also accepts in other forms (a shutter duration object).
        if (members.some(member => member.flags & ts.TypeFlags.StringLike)) return { type: 'text' }
        return undefined
    }

    const isOptionsObject = (type: ts.Type) => {
        const present = checker.getNonNullableType(type)
        return !!(present.flags & ts.TypeFlags.Object) && present.getCallSignatures().length === 0 && present.getSymbol()?.name !== 'Date'
    }

    const parametersOf = (signature: ts.Signature, method: string, location: ts.Node): GeneratedParameter[] => {
        const parameterDocs = new Map(
            signature
                .getJsDocTags()
                .filter(tag => tag.name === 'param' && tag.text)
                .map(tag => {
                    const [name, ...text] = tag.text!
                    return [ts.displayPartsToString([name!]), ts.displayPartsToString(text).replace(/^\s*-?\s*/, '')] as const
                })
        )
        const parameters: GeneratedParameter[] = []
        signature.getParameters().forEach((parameter, argument) => {
            const declaration = parameter.valueDeclaration
            if (declaration && ts.isParameter(declaration) && declaration.dotDotDotToken) return
            const type = checker.getTypeOfSymbolAtLocation(parameter, location)
            const optional = !!(declaration && ts.isParameter(declaration) && (declaration.questionToken || declaration.initializer))
            const scalar = classify(type, declaration)
            if (scalar) {
                const label = method.startsWith('set') && parameter.name === 'value' ? settingLabel(method) : undefined
                // The library takes a Date; the tools and commands made from this list take it as text.
                const documented = parameterDocs.get(parameter.name)
                const described = scalar.type === 'time' ? documented?.replace(/^[^;,.]*/, clause => `${clause} (ISO 8601)`) : documented
                parameters.push({
                    name: parameter.name,
                    ...scalar,
                    ...(!optional && { required: true as const }),
                    description: described ?? (label ? `the new ${label}` : parameter.name),
                    argument,
                })
                return
            }
            if (!isOptionsObject(type)) throw new Error(`${method}: cannot describe parameter ${parameter.name}`)
            for (const property of checker.getPropertiesOfType(checker.getNonNullableType(type))) {
                const propertyScalar = classify(checker.getTypeOfSymbolAtLocation(property, location), property.valueDeclaration)
                if (!propertyScalar) continue
                parameters.push({
                    name: property.name,
                    ...propertyScalar,
                    ...(!optional && !(property.flags & ts.SymbolFlags.Optional) && { required: true as const }),
                    description: describe(property).replace(/\s+/g, ' ').trim() || property.name,
                    argument,
                    property: property.name,
                })
            }
        })
        return parameters
    }

    const operationOf = (symbol: ts.Symbol, isStatic: boolean): GeneratedOperation | undefined => {
        const name = symbol.name
        if (libraryOnlyMethods.has(name) || name.startsWith('_') || name === 'prototype') return undefined
        const declaration = symbol.valueDeclaration ?? symbol.declarations?.[0]
        if (declaration && ts.getCombinedModifierFlags(declaration) & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected)) return undefined
        const signatures = checker.getTypeOfSymbolAtLocation(symbol, camera).getCallSignatures()
        // The last overload is the general one (takePhoto's `destination?: PhotoDestination`).
        const signature = signatures.at(-1)
        if (!signature) return undefined
        const label = /^[gs]et[A-Z]/.test(name) ? settingLabel(name) : undefined
        const documented = firstSentence(describe(symbol))
        const summary =
            documented ||
            (label && name.startsWith('get') ? `The current ${label}` : '') ||
            (label ? `Sets the ${label} and returns the value read back` : name)
        return { name, ...(isStatic && { static: true as const }), summary, parameters: parametersOf(signature, name, camera) }
    }

    return [
        ...checker.getPropertiesOfType(staticType).flatMap(symbol => operationOf(symbol, true) ?? []),
        ...checker.getPropertiesOfType(instanceType).flatMap(symbol => operationOf(symbol, false) ?? []),
    ]
}

/** The module the list is committed as, generated from Camera's current source. */
export function cameraOperationsSource(): string {
    return (
        '// Generated by scripts/generate-camera-operations.ts from Camera\'s signatures and doc comments.\n' +
        '// Do not edit: run `bun run --cwd packages/slate generate:operations`.\n' +
        'import type { CameraOperationDescription } from \'@runtime/operations\'\n\n' +
        `export const cameraOperations: readonly CameraOperationDescription[] = ${JSON.stringify(generate(), null, 4)}\n`
    )
}

const brands = { ptp: 'PTP', sony: 'Sony', canon: 'Canon', nikon: 'Nikon' } as const
type Brand = keyof typeof brands
const code = (text: string) => `\`${text}\``
const link = (text: string, href: string | undefined) => (href ? `[${text}](${href})` : text)
const row = (values: readonly string[]) => `| ${values.join(' | ')} |`
const pascal = (name: string) => name[0]!.toUpperCase() + name.slice(1)

const docsDirectory = join(packageDirectory, '../../apps/docs')
const cameraPage = '/slate/getting_started/camera'
const settingsPage = '/slate/reference/settings'
const capabilities = '/functionality/connection#what-the-camera-can-do'
const setAnySetting = '/functionality/connection#set-any-setting'

/** Heading ids as the docs site assigns them (github-slugger): repeats on a page are numbered from 2. */
function headingIds() {
    const seen = new Map<string, number>()
    return (heading: string) => {
        const base = heading.replace(/`/g, '').toLowerCase().replace(/[^\p{L}\p{N}_\- ]/gu, '').replace(/ /g, '-')
        const count = seen.get(base) ?? 0
        seen.set(base, count + 1)
        return count ? `${base}-${count + 1}` : base
    }
}

const docsPage = (path: string) => readFileSync(join(docsDirectory, path), 'utf8').replace(/```[\s\S]*?```/g, '').split('\n')

/**
 * The Functionality section of each operation and setting, by the Slate reference it names: every section of
 * `apps/docs/functionality/*.mdx` has a `Slate reference:` line linking the method or setting it shows. A
 * setting's section is also found by its heading, which is the setting's label.
 */
function functionalitySections(): Map<string, { title: string; href: string }> {
    const sections = new Map<string, { title: string; href: string }>()
    const labels = new Map<string, string>(Object.values(cameraControlDefinitions).map(({ label }) => [label, `${settingsPage}#${headingIds()(label)}`]))
    const directory = join(docsDirectory, 'functionality')
    for (const file of existsSync(directory) ? readdirSync(directory).filter(name => name.endsWith('.mdx')).sort() : []) {
        const id = headingIds()
        let section: { title: string; href: string } | undefined
        const add = (reference: string) => section && !sections.has(reference) && sections.set(reference, section)
        for (const line of docsPage(`functionality/${file}`)) {
            const heading = /^#{2,6} (.+)$/.exec(line)
            if (heading) {
                section = { title: heading[1]!, href: `/functionality/${file.replace(/\.mdx$/, '')}#${id(heading[1]!)}` }
                if (labels.has(section.title)) add(labels.get(section.title)!)
            }
            const references = line.split('Slate reference:')[1]
            for (const [, reference] of references?.matchAll(/\]\((\/slate\/[^)]+)\)/g) ?? []) add(reference!)
        }
    }
    return sections
}

/** Each definition the PTP reference lists, by brand and name, with the page and anchor of its entry. */
function protocolEntries(): Record<Brand, Map<string, string>> {
    const reference = join(docsDirectory, 'slate/ptp-reference')
    const entries = { ptp: new Map(), sony: new Map(), canon: new Map(), nikon: new Map() } as Record<Brand, Map<string, string>>
    for (const brand of Object.keys(brands) as Brand[]) {
        const folder = brand === 'ptp' ? '' : `vendors/${brand}/`
        if (!existsSync(join(reference, folder))) continue
        // Operations before properties before events, so a name two kinds share reads as the operation.
        const rank = (file: string) => ['operation', 'property', 'event'].findIndex(kind => file.includes(kind))
        const files = readdirSync(join(reference, folder)).filter(name => name.endsWith('-definitions.mdx'))
        for (const file of files.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))) {
            const id = headingIds()
            for (const line of docsPage(`slate/ptp-reference/${folder}${file}`)) {
                const heading = /^## ((\S+) \(`0x[0-9a-f]+`\))$/i.exec(line)
                if (!heading) continue
                const href = `/slate/ptp-reference/${folder}${file.replace(/\.mdx$/, '')}#${id(heading[1]!)}`
                if (!entries[brand].has(heading[2]!)) entries[brand].set(heading[2]!, href)
            }
        }
    }
    return entries
}

/** The docs page listing the vocabulary, generated from `src/camera/vocabulary.ts`. */
export function vocabularyPageSource(): string {
    const terms = cameraVocabulary()
    const sections = functionalitySections()
    const entries = protocolEntries()
    const words = (term: CameraTerm, shown: string) => term.aliases.filter(alias => alias.toLowerCase() !== shown.toLowerCase()).join(', ')

    /** What a row calls its operation or setting: the Functionality heading (a setting's label), its section and its Slate reference. */
    const shown = (term: CameraTerm) => {
        const method = term.name === 'discover' ? 'Camera.discover' : term.name
        const label = term.kind === 'setting' ? (term.summary ?? term.name) : undefined
        const reference = label ? `${settingsPage}#${headingIds()(label)}` : `${cameraPage}#${method.replace('.', '').toLowerCase()}`
        const section = sections.get(reference)
        const title = label ?? section?.title ?? pascal(term.name.replace(/([a-z])([A-Z])/g, (_, a: string, b: string) => `${a} ${b.toLowerCase()}`))
        // A setting is documented on the settings reference's page for its Functionality area:
        // `/functionality/exposure#iso` is on `/slate/reference/settings-exposure#iso`.
        const area = label ? /^\/functionality\/([a-z-]+)#/.exec(section?.href ?? '')?.[1] : undefined
        const documented = area ? `${settingsPage}-${area}#${headingIds()(label!)}` : reference
        return { title, name: link(code(label ? term.name : method), documented), section: link(title, section?.href) }
    }

    /** A term's protocol names by brand, each linked to its PTP reference entry where the reference has one. */
    const protocolRow = (term: CameraTerm): string[] => {
        const lines = (Object.keys(brands) as Brand[]).flatMap(brand => {
            const names = term.protocol[brand] ?? []
            const found = (name: string) => entries[brand].get(name) ?? entries[brand].get(`${brands[brand]}${name}`)
            return names.length ? [`**${brands[brand]}** ${names.map(name => link(code(name), found(name))).join(', ')}`] : []
        })
        return lines.length ? [row([shown(term).title, lines.join('<br/>')])] : []
    }
    const protocolTable = (title: string, intro: string, kind: 'operation' | 'setting') => [
        `<Accordion title="${title}">`,
        '',
        intro,
        '',
        `| ${pascal(kind)} | Protocol names |`,
        '| --- | --- |',
        ...terms.filter(term => term.kind === kind).flatMap(protocolRow),
        '',
        '</Accordion>',
    ]

    const operations = terms.filter(term => term.kind === 'operation').map(term => {
        const { title, name, section } = shown(term)
        const command = term.names.find(surface => surface.includes(' ') || surface === 'cameras')
        // Only the names that do not follow the spelling rule are written out.
        const other = libraryOnlyMethods.has(term.name)
            ? command ? `no MCP tool · CLI ${code(`darkgrade ${command}`)}` : 'Slate only'
            : command ? `CLI ${code(`darkgrade ${command}`)}` : ''
        return row([section, `${name}${other && ` · ${other}`}<br/>${words(term, title)}`])
    })
    const settings = terms.filter(term => term.kind === 'setting').map(term => {
        const { title, name, section } = shown(term)
        return row([section, `${name}${term.names.length === 1 ? " · generic control" : ""}<br/>${words(term, title)}`])
    })
    // Tools and commands beside the Camera operations: the benchmark tool, the CLI's own groups and helpers.
    const surfaces = terms.filter(term => term.kind === 'surface').map(term =>
        row([
            term.names.map(name => code(name.startsWith('camera_') ? name : `darkgrade ${name}`)).join('<br/>'),
            `${term.summary}.${term.aliases.length ? ` Also called ${term.aliases.map(alias => `*${alias}*`).join(', ')}.` : ''}`,
        ])
    )
    const rates = Object.values(frameRateNames).map(code).join(', ')
    const retired = Object.entries(retiredValueSpellings).flatMap(([setting, spellings]) =>
        [...new Set(Object.values(spellings))].map(now => {
            const old = Object.keys(spellings).filter(spelling => spellings[spelling] === now).map(code)
            return `- ${link(code(setting), sections.get(`${settingsPage}#${headingIds()(cameraControlDefinitions[setting as CameraControlId]?.label ?? setting)}`)?.href)}: ${old.join(' and ')} ${old.length > 1 ? 'are' : 'is'} now ${code(now)}.`
        }))
    const refused = Object.entries(rejectedAliases).map(([word, why]) => row([word, why]))
    const matched = Object.entries(canonicalWords).map(([word, synonyms]) => row([word, synonyms.join(', ')]))
    const example = { operation: 'takePhoto', setting: 'whiteBalance' }
    const spelled = (name: string) => [code(`camera_${snakeCase(name)}`), code(`darkgrade camera ${kebabCase(name)}`), code(`${name}()`)]
    const [operationNames, getterNames, setterNames] = [example.operation, `get${pascal(example.setting)}`, `set${pascal(example.setting)}`].map(spelled)
    return [
        '---',
        'title: "Camera vocabulary"',
        'sidebarTitle: "Vocabulary"',
        'seoTitle: "Camera terms by brand: Sony, Canon and Nikon names"',
        'description: "Look up a camera word, including Sony, Canon and Nikon\'s own (SteadyShot, picture style, picture control), and get its MCP tool, CLI command and Slate method."',
        '---',
        '',
        "{/* Generated from packages/slate/src/camera/vocabulary.ts by `bun run --cwd packages/slate generate:operations`. Do not edit. */}",
        '',
        'Slate has one name for each thing a camera does, the same on every brand. ' +
            'Search this page for the word you know, such as *half press*, *SteadyShot* or *kelvin*: its row has the name.',
        '',
        `A word here only finds the name. Whether your camera can do it is in [what the camera can do](${capabilities}).`,
        '',
        '## One name, spelled for each product',
        '',
        `A name is snake_case after \`camera_\` as an MCP tool, kebab-case after \`darkgrade camera\` in the CLI, and camelCase in Slate. A typed setting has a getter and a setter. Here are ${code(example.operation)} and the ${code(example.setting)} setting:`,
        '',
        '| Product | Spelling |',
        '| --- | --- |',
        ...(['MCP', 'CLI', 'Slate'] as const).map((product, index) =>
            row([
                link(product, ['/ai/tools', '/cli/commands', cameraPage][index]),
                `${operationNames![index]}<br/>${getterNames![index]}<br/>${setterNames![index]}`,
            ])
        ),
        '',
        'The tables below give the Slate name and write out the few names that differ. ' +
            'In Studio you click or say it: the first link in each row shows how, beside the other three products.',
        '',
        'The other words work where you type them:',
        '',
        "- **MCP.** Each camera tool's description lists these words, so an AI app can find the tool by any of them.",
        '- **CLI.** Type another word for a command and the error names the one to use: ' +
            '`darkgrade camera half-press` answers `Use "darkgrade camera autofocus"`.',
        '',
        '## Operations',
        '',
        '| Operation | Name, also called |',
        '| --- | --- |',
        ...operations,
        '',
        ...protocolTable(
            'Protocol names behind each operation',
            'The PTP operations, properties and events behind each method, as Slate names them. A linked name has an entry in the [PTP reference](/slate/ptp-reference).',
            'operation'
        ),
        '',
        '## Settings',
        '',
        `Each setting has an id. Typed settings have getters, setters, tools and commands spelled from their ids as above. Generic controls have no dedicated accessor; [set any setting](${setAnySetting}) takes the id itself.`,
        '',
        '| Setting | Id, also called |',
        '| --- | --- |',
        ...settings,
        '',
        ...protocolTable(
            'Protocol properties behind each setting',
            'The PTP properties each setting reads and writes, as Slate names them. A linked name has an entry in the [PTP reference](/slate/ptp-reference).',
            'setting'
        ),
        '',
        '## Tools and commands',
        '',
        'Beside the camera operations: the benchmark, and the CLI commands for diagnostics sharing and the CLI itself. ' +
            'The [tool reference](/ai/tools) and the [command reference](/cli/commands) have their inputs.',
        '',
        '| Tool or command | Does |',
        '| --- | --- |',
        ...surfaces,
        '',
        '## Values',
        '',
        `A value has one name too. ${link('Frame rates', sections.get(`${settingsPage}#frame-rate`)?.href)} are named by their frequency, as Sony spells them:`,
        '',
        `${rates}.`,
        '',
        '`23.98p` is 24000/1001 frames a second. A camera menu\'s "24p" or "30p" is usually `23.98p` or `29.97p`; a true 24.00 fps is `24.00p`.',
        '',
        'Some spellings were retired for another name of the same value:',
        '',
        ...retired,
        '',
        '## Words',
        '',
        'A name that is not listed is still found when its words mean the same. ' +
            'Names are compared word by word after the words below are replaced, so `capturePicture` reads as `takePhoto`.',
        '',
        '<Accordion title="Words Slate reads as the same">',
        '',
        '| Slate says | For |',
        '| --- | --- |',
        ...matched,
        '',
        '</Accordion>',
        '',
        '<Accordion title="Adding a name (contributors)">',
        '',
        'Look a word up here before you add a method, tool, command or setting. ' +
            'If a row has it, add the word to that row in `packages/slate/src/camera/vocabulary.ts` ' +
            "(a setting's words are in `controls.ts` beside it) instead of adding a name.",
        '',
        '`bun run --cwd packages/slate check:guards` fails when a published name only rewords an existing one, ' +
            'when a setting offers a retired spelling, and when a term takes one of these refused words:',
        '',
        '| Word | Why |',
        '| --- | --- |',
        ...refused,
        '',
        '</Accordion>',
        '',
        '## Related',
        '',
        '<CardGroup cols={2}>',
        `<Card title="Camera API" icon="code" href="${cameraPage}">`,
        'Every method with its signature, result and errors.',
        '</Card>',
        `<Card title="Settings reference" icon="sliders" href="${settingsPage}">`,
        'Every setting id with its values.',
        '</Card>',
        '<Card title="Tool reference" icon="sparkles" href="/ai/tools">',
        'Every MCP tool and its arguments.',
        '</Card>',
        '<Card title="Command reference" icon="terminal" href="/cli/commands">',
        'Every CLI command and its flags.',
        '</Card>',
        '</CardGroup>',
        '',
    ].join('\n')
}

const writeIfChanged = (path: string, content: string) => {
    if (!existsSync(path) || readFileSync(path, 'utf8') !== content) writeFileSync(path, content)
}

/** Writes the list and the vocabulary page when they changed; returns their paths. */
export function writeCameraOperations(): string {
    writeIfChanged(cameraOperationsPath, cameraOperationsSource())
    writeIfChanged(vocabularyPagePath, vocabularyPageSource())
    return `${cameraOperationsPath}\n${vocabularyPagePath}`
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) console.log(writeCameraOperations())
