import { cameraVocabulary, findCameraTerm, vocabularyFailures, type CameraTerm, type PublishedName } from '@camera/vocabulary'
import { cameraToolDefinitions } from '@runtime/mcp'
import { surfaceOperation, surfaceOperations } from '@runtime/operations'
import { cameraOperationsPath, cameraOperationsSource } from '@scripts/generate-camera-operations'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

describe('generated camera operations', () => {
    it("reads inputs from Camera's signatures and summaries from its doc comments", () => {
        expect(surfaceOperation('setFocusPoint')?.parameters).toEqual([
            expect.objectContaining({ name: 'x', type: 'number', required: true, argument: 0 }),
            expect.objectContaining({ name: 'y', type: 'number', required: true, argument: 1 }),
            expect.objectContaining({ name: 'autofocus', type: 'switch', argument: 2, property: 'autofocus' }),
        ])
        expect(surfaceOperation('takePhoto')?.parameters.find(parameter => parameter.name === 'destination')?.choices).toEqual([
            'card',
            'computer',
            'computerOnly',
        ])
        expect(surfaceOperation('setColorTemperature')?.parameters).toEqual([expect.objectContaining({ type: 'number', required: true })])
        expect(surfaceOperation('stopRecording')?.summary).toMatch(/^Stops, waits until a finished clip is on the card/)
        expect(surfaceOperation('getIso')?.summary).toBe('The current ISO')
    })
})

describe('the source tree', () => {
    // Matrix and the bench CI build a candidate's `src` alone and never run its scripts.
    it('builds from src alone: every aliased import resolves inside src', () => {
        const root = join(import.meta.dirname, '..')
        const tsconfig: { compilerOptions: { paths: Record<string, string[]> } } = JSON.parse(readFileSync(join(root, 'tsconfig.json'), 'utf8'))
        const paths = Object.entries(tsconfig.compilerOptions.paths).map(([alias, [target]]) => [
            alias.replace(/\*$/, ''),
            target!.replace(/\*$/, ''),
        ])
        const outside: string[] = []
        for (const file of readdirSync(join(root, 'src'), { recursive: true, encoding: 'utf8' }).filter(name => /\.tsx?$/.test(name))) {
            for (const [, specifier] of readFileSync(join(root, 'src', file), 'utf8').matchAll(/(?:from|import)\s*\(?\s*['"](@[^'"]+)['"]/g)) {
                const mapping = paths.find(([alias]) => specifier!.startsWith(alias!))
                if (mapping && !mapping[1]!.startsWith('src/')) outside.push(`${file}: ${specifier}`)
            }
        }
        expect(outside).toEqual([])
    })

    it('carries the operation list the generator writes from Camera today', { timeout: 60_000 }, () => {
        expect(readFileSync(cameraOperationsPath, 'utf8')).toBe(cameraOperationsSource())
    })
})

describe('the vocabulary', () => {
    // What check:guards publishes, short of a running host: Camera's operations, their MCP tools and commands.
    const published: PublishedName[] = surfaceOperations().flatMap(operation => [
        { surface: 'Camera method' as const, name: operation.name },
        { surface: 'MCP tool' as const, name: operation.mcpTool },
        { surface: 'CLI command' as const, name: operation.cliCommand.replace(/^darkgrade /, '') },
    ])
    const failuresAbout = (name: string, names = published, terms?: readonly CameraTerm[]) =>
        vocabularyFailures(names, terms).filter(failure => failure.includes(name))

    it('finds the one operation for another word, a vendor term or an older name', () => {
        const meaning = (word: string) => findCameraTerm(word)?.term.name
        expect(['shoot', 'release shutter', 'capturePicture', 'camera_shoot', 'RemoteReleaseOn', 'InitiateCapture'].map(meaning)).toEqual(
            Array(6).fill('takePhoto')
        )
        expect(meaning('getEvfFrame')).toBe('getLiveViewFrame')
        expect(meaning('startMovie')).toBe('startRecording')
        expect(meaning('getStorageStatus')).toBe('getCardStatus')
        expect(meaning('setDateTime')).toBe('setClock')
        expect(meaning('ChangeAfArea')).toBe('setFocusPoint')
        expect(meaning('setNefCompression')).toBe('rawCompression')
        expect(meaning('setExposureTime')).toBe('shutterSpeed')
        expect(findCameraTerm('camera_take_photo')).toMatchObject({ match: 'name', term: { name: 'takePhoto' } })
        expect(findCameraTerm('levitate')).toBeUndefined()
    })

    it('passes every published name, and refuses a new command that rewords an existing one, naming it', () => {
        expect(vocabularyFailures(published).filter(failure => !failure.includes('names nothing'))).toEqual([])
        const capturePhoto = failuresAbout('capturePhoto', [...published, { surface: 'Camera method', name: 'capturePhoto' }])
        expect(capturePhoto).toEqual([expect.stringMatching(/^Camera method capturePhoto is another name for takePhoto .*use takePhoto/)])
        const shoot = failuresAbout('camera_shoot', [...published, { surface: 'MCP tool', name: 'camera_shoot' }])
        expect(shoot).toEqual([expect.stringMatching(/^MCP tool camera_shoot is another name for takePhoto/)])
        const nef = failuresAbout('set-nef', [...published, { surface: 'CLI command', name: 'camera set-nef-compression' }])
        expect(nef).toEqual([expect.stringMatching(/another name for rawCompression/)])
        const unknown = failuresAbout('levitate', [...published, { surface: 'MCP tool', name: 'camera_levitate' }])
        expect(unknown).toEqual([expect.stringMatching(/camera_levitate is not in the vocabulary/)])
    })

    it('refuses an alias under two canonical names, and a name no surface publishes', () => {
        const extra: CameraTerm = { name: 'snapshot', kind: 'operation', names: ['snapshot'], aliases: ['shoot'], protocol: {} }
        const conflicts = vocabularyFailures(published, [...cameraVocabulary(), extra]).filter(failure => failure.startsWith('Vocabulary conflict'))
        expect(conflicts).toEqual(expect.arrayContaining([expect.stringMatching(/snapshot.*takePhoto/)]))
        expect(failuresAbout('snapshot', published, [...cameraVocabulary(), extra])).toEqual(
            expect.arrayContaining([expect.stringMatching(/Vocabulary name snapshot \(snapshot\) names nothing/)])
        )
    })

    it('puts the other words in each MCP tool description', () => {
        const description = (name: string) => cameraToolDefinitions().find(tool => tool.name === name)?.description
        expect(description('camera_take_photo')).toMatch(/Also called: .*shoot.*release shutter/)
        expect(description('camera_take_photo')).toMatch(/Protocol: .*CanonRemoteReleaseOn/)
        expect(description('camera_set_raw_compression')).toMatch(/NEF compression/)
    })
})
