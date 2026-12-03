import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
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
 * It also writes the docs' vocabulary page from `src/camera/vocabulary.ts`.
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

    const classify = (type: ts.Type): Pick<GeneratedParameter, 'type' | 'choices'> | undefined => {
        const constrained = type.flags & ts.TypeFlags.Instantiable ? (checker.getBaseConstraintOfType(type) ?? type) : type
        const present = checker.getNonNullableType(constrained)
        const members = present.isUnion() ? present.types : [present]
        if (members.every(member => member.flags & ts.TypeFlags.BooleanLike)) return { type: 'switch' }
        if (members.every(member => member.flags & ts.TypeFlags.NumberLike)) return { type: 'number' }
        if (members.every(member => member.isStringLiteral()))
            return { type: 'choice', choices: members.map(member => (member as ts.StringLiteralType).value) }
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
            const scalar = classify(type)
            if (scalar) {
                const label = method.startsWith('set') && parameter.name === 'value' ? settingLabel(method) : undefined
                parameters.push({
                    name: parameter.name,
                    ...scalar,
                    ...(!optional && { required: true as const }),
                    description: parameterDocs.get(parameter.name) ?? (label ? `the new ${label}` : parameter.name),
                    argument,
                })
                return
            }
            if (!isOptionsObject(type)) throw new Error(`${method}: cannot describe parameter ${parameter.name}`)
            for (const property of checker.getPropertiesOfType(checker.getNonNullableType(type))) {
                const propertyScalar = classify(checker.getTypeOfSymbolAtLocation(property, location))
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

const brands = { ptp: 'PTP', canon: 'Canon', nikon: 'Nikon', sony: 'Sony' } as const
const code = (text: string) => `\`${text}\``
const cells = (values: readonly string[]) => values.join(' | ')

/** Each protocol name as its definition spells it, with its brand where the name does not say it. */
function protocolCell(term: CameraTerm): string {
    return (Object.keys(brands) as (keyof typeof brands)[])
        .flatMap(brand =>
            (term.protocol[brand] ?? []).map(name =>
                brand === 'ptp' || name.toLowerCase().startsWith(brand) ? name : `${name} (${brands[brand]})`
            )
        )
        .join(', ')
}

/** The docs page listing the vocabulary, generated from `src/camera/vocabulary.ts`. */
export function vocabularyPageSource(): string {
    const terms = cameraVocabulary()
    const operations = terms.filter(term => term.kind === 'operation').map(term => {
        const cli = term.names.find(name => name.includes(' ') || name === 'cameras')
        const library = term.name === 'on' || term.name === 'off'
        return `| ${cells([
            code(term.name),
            library ? 'library only' : code(`camera_${snakeCase(term.name)}`),
            cli ? code(`darkgrade ${cli}`) : library ? '' : code(`darkgrade camera ${kebabCase(term.name)}`),
            term.aliases.join(', '),
            protocolCell(term),
        ])} |`
    })
    const settings = terms.filter(term => term.kind === 'setting').map(term => {
        const words = snakeCase(term.name), kebab = kebabCase(term.name)
        return `| ${cells([
            code(term.name),
            term.names.slice(1).map(code).join(' / '),
            `${code(`camera_get_${words}`)} / ${code(`camera_set_${words}`)}`,
            `${code(`darkgrade camera get-${kebab}`)} / ${code(`set-${kebab}`)}`,
            term.aliases.join(', '),
            protocolCell(term),
        ])} |`
    })
    // Tools and commands beside the Camera operations: the benchmark tool, the CLI's own groups and helpers.
    const surfaces = terms.filter(term => term.kind === 'surface').map(term => {
        const tool = term.names.find(name => name.startsWith('camera_'))
        const command = term.names.find(name => !name.startsWith('camera_'))
        return `| ${cells([tool ? code(tool) : '', command ? code(`darkgrade ${command}`) : '', term.summary ?? '', term.aliases.join(', ')])} |`
    })
    const rates = Object.entries(frameRateNames).map(([hundredths, name]) => `| ${cells([code(name), `${(Number(hundredths) / 100).toFixed(2)} fps`])} |`)
    const retired = Object.entries(retiredValueSpellings).flatMap(([setting, spellings]) =>
        Object.entries(spellings).map(([old, now]) => `| ${cells([code(setting), code(old), code(now)])} |`))
    const refused = Object.entries(rejectedAliases).map(([word, why]) => `| ${cells([word, why])} |`)
    const words = Object.entries(canonicalWords).map(([word, synonyms]) => `| ${cells([word, synonyms.join(', ')])} |`)
    return [
        '---',
        'title: "Vocabulary"',
        'description: "One name for each camera operation and setting on every brand, and the other words for it."',
        '---',
        '',
        "{/* Generated from packages/slate/src/camera/vocabulary.ts by `bun run --cwd packages/slate generate:operations`. Do not edit. */}",
        '',
        'Slate has one name for each thing a camera does, the same on every brand: the library method, the MCP tool and the CLI command share it. ' +
            "A brand's own word is listed beside it, so look a word up here before adding a command: if it is listed, use that command. " +
            'An alias only finds the command; it does not make an operation available on a camera.',
        '',
        '## Operations',
        '',
        '| Operation | MCP tool | CLI | Also called | Protocol |',
        '| --- | --- | --- | --- | --- |',
        ...operations,
        '',
        '## Settings',
        '',
        'Every setting is also `setControl(id, value)`, `camera_set_control` and `darkgrade camera set-control`.',
        '',
        '| Setting | Library | MCP tools | CLI | Also called | Protocol |',
        '| --- | --- | --- | --- | --- | --- |',
        ...settings,
        '',
        '## Tools and commands',
        '',
        'Beside the camera operations: the benchmark, and the CLI commands for diagnostics sharing and the CLI itself.',
        '',
        '| MCP tool | CLI | Does | Also called |',
        '| --- | --- | --- | --- |',
        ...surfaces,
        '',
        '## Values',
        '',
        'A value has one name too. Frame rates are named by their frequency, as Sony spells them (23.98p is 24000/1001):',
        '',
        '| Frame rate | Frequency |',
        '| --- | --- |',
        ...rates,
        '',
        'A camera menu\'s "24p" or "30p" is usually 23.98p or 29.97p; a true 24.00 fps is `24.00p`.',
        '',
        'Spellings retired for another name of the same value. The vocabulary guard fails if a setting offers one:',
        '',
        '| Setting | Retired | Use |',
        '| --- | --- | --- |',
        ...retired,
        '',
        'Words refused as aliases, because each already names something else:',
        '',
        '| Word | Why |',
        '| --- | --- |',
        ...refused,
        '',
        '## Words',
        '',
        'Names are compared word by word after these are replaced, so `capturePicture` reads as `takePhoto`.',
        '',
        '| Slate says | For |',
        '| --- | --- |',
        ...words,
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
