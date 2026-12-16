import {
    cameraVocabulary,
    findCameraTerm,
    settingProtocolTerms,
    valueVocabularyFailures,
    vocabularyFailures,
    type CameraTerm,
    type ProtocolTerms,
    type PublishedName,
} from '@camera/vocabulary'
import * as standard from '@ptp/definitions/property-definitions'
import { cameraToolDefinitions } from '@runtime/mcp'
import { Camera } from '@camera/index'
import { protocolSession } from '@camera/protocol-session'
import { runOperation, surfaceOperation, surfaceOperations, suspendsNativePreview } from '@runtime/operations'
import { fakeTransport } from '@tests/fixtures/camera-fixtures'
import { cameraOperationsPath, cameraOperationsSource } from '@scripts/generate-camera-operations'
import { canonControlProperties } from '@vendors/canon/control-properties'
import type { ControlPropertyMap } from '@vendors/control-properties'
import { standardControlProperties } from '@vendors/generic/control-properties'
import { nikonMovieControlProperties, nikonPhotoControlProperties } from '@vendors/nikon/control-properties'
import { sonyControlProperties, sonyMovieControlProperties } from '@vendors/sony/control-properties'
import type { SonyCamera } from '@vendors/sony/sony-camera'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

describe('generated camera operations', () => {
    it('suspends native preview for exclusive operations and either way of changing capture mode', () => {
        for (const name of ['takePhoto', 'startRecording', 'setPhotoVideoMode', 'listMedia', 'getMediaPreview', 'downloadMedia'])
            expect(suspendsNativePreview(name, {})).toBe(true)
        expect(suspendsNativePreview('setControl', { id: 'photoVideoMode' })).toBe(true)
        expect(suspendsNativePreview('setControl', { id: 'whiteBalance' })).toBe(false)
        expect(suspendsNativePreview('getCapabilities', {})).toBe(false)
    })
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

    it('lists choices in the order their type declares them, not default-first', () => {
        // ZoomOptions.speed defaults to 'medium', which the type checker would otherwise list first.
        expect(surfaceOperation('startZoom')?.parameters.find(parameter => parameter.name === 'speed')?.choices).toEqual(['slow', 'medium', 'fast'])
        expect(surfaceOperation('nudgeFocus')?.parameters.find(parameter => parameter.name === 'size')?.choices).toEqual(['small', 'medium', 'large'])
    })

    it('says a time is ISO 8601 text on the surfaces, where the library takes a Date', () => {
        expect(surfaceOperation('setClock')?.parameters).toEqual([
            expect.objectContaining({ name: 'moment', type: 'time', description: 'the date and time to set (ISO 8601); now when not given' }),
        ])
        const cameraSource = readFileSync(join(import.meta.dirname, '../src/camera/index.ts'), 'utf8')
        expect(cameraSource).toContain('@param moment the date and time to set; now when not given')
        expect(surfaceOperation('getBattery')?.summary).toMatch(/battery, USB, DC or PoE/)
    })
})

describe('files an operation returns', () => {
    const jpeg = Uint8Array.of(0xff, 0xd8, 0xff, 0xd9)
    const png = Uint8Array.of(0x89, 0x50, 0x4e, 0x47)
    function sonyCamera() {
        const camera = new Camera({ vendorId: 0x054c, transport: fakeTransport(), firstContact: false })
        return { camera, driver: protocolSession(camera).driver as SonyCamera }
    }

    it("saves a download under the file's own name on the card, and under its id when the card cannot be listed", async () => {
        const { camera, driver } = sonyCamera()
        vi.spyOn(driver, 'downloadMedia').mockResolvedValue(Uint8Array.of(1, 2, 3))
        const listed = vi.spyOn(driver, 'listMedia').mockResolvedValue([{ id: 'clip-7', name: 'C0007.MP4', kind: 'clip', slot: 1, previews: [] }])
        const named = await runOperation(camera, 'downloadMedia', { id: 'clip-7' })
        expect(named.files).toEqual([expect.objectContaining({ role: 'download', name: 'C0007.MP4', mimeType: 'video/mp4' })])
        expect(named.result).toEqual({ file: 'C0007.MP4', bytes: 3 })
        listed.mockRejectedValue(new Error('the card could not be listed'))
        expect((await runOperation(camera, 'downloadMedia', { id: 'clip-7' })).files[0]?.name).toBe('clip-7-download')
    })

    it("names a preview after the card file, not the whole media id", async () => {
        const { camera, driver } = sonyCamera()
        vi.spyOn(driver, 'getMediaPreview').mockResolvedValue(jpeg as never)
        const outcome = await runOperation(camera, 'getMediaPreview', { id: 'ptp:20001:a194829:26089226:DSC_2089.NEF' })
        expect(outcome.files[0]?.name).toBe('DSC_2089-preview.jpg')
    })

    it('names a live-view frame and its overlay without repeating the operation', async () => {
        const { camera, driver } = sonyCamera()
        vi.spyOn(driver, 'getLiveViewFrame').mockResolvedValue({ jpeg, focusFrames: [], overlay: { png } })
        const outcome = await runOperation(camera, 'getLiveViewFrame', { overlay: true })
        expect(outcome.files.map(file => [file.role, file.name])).toEqual([['frame', 'live-view-frame.jpg'], ['overlay', 'live-view-overlay.png']])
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

    it('offers no retired value spelling and takes no refused alias, naming what to use instead', () => {
        const offered = Object.fromEntries(
            surfaceOperations()
                .filter(operation => /^set[A-Z]/.test(operation.name))
                .map(operation => [operation.name[3]!.toLowerCase() + operation.name.slice(4), (operation.parameters.find(p => p.name === 'value')?.choices ?? []).map(String)])
        )
        expect(offered.aspectRatio).toContain('3:2 (APS-C crop)')
        expect(valueVocabularyFailures(offered)).toEqual([])
        // Canon's 1.6x crop and Nikon's DX crop are one APS-C crop: offering either again fails.
        expect(valueVocabularyFailures({ aspectRatio: ['3:2', '3:2 (DX crop)'] })).toEqual([
            expect.stringMatching(/aspectRatio offers 3:2 \(DX crop\), a retired spelling: name it 3:2 \(APS-C crop\)/),
        ])
        const zoom = cameraVocabulary().find(term => term.name === 'digitalZoom')!
        expect(valueVocabularyFailures({}, [{ ...zoom, aliases: [...zoom.aliases, 'Teleconverter'] }])).toEqual([
            expect.stringMatching(/digitalZoom takes the alias "Teleconverter", which is refused: it is an optical lens adapter/),
        ])
    })

    it('names each frame rate once, by its exact frequency, as Sony spells it', async () => {
        const { frameRateNames } = await import('@camera/settings/values')
        expect(new Set(Object.values(frameRateNames)).size).toBe(Object.keys(frameRateNames).length)
        // A true 24.00 is Sony's 24.00p; the 24000/1001 a menu calls 24p is 23.98p.
        expect(frameRateNames[2400]).toBe('24.00p')
        expect(frameRateNames[2398]).toBe('23.98p')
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

    it("lists each setting's vendor properties as its control-properties maps do, and finds the setting by them", () => {
        const standardNames = new Set<string>(Object.values(standard).flatMap(entry => (typeof entry === 'object' && 'name' in entry ? [entry.name] : [])))
        const maps: [keyof ProtocolTerms, ControlPropertyMap][] = [
            ['ptp', standardControlProperties],
            ['canon', canonControlProperties],
            ['nikon', nikonPhotoControlProperties],
            ['nikon', nikonMovieControlProperties],
            ['sony', sonyControlProperties],
            ['sony', sonyMovieControlProperties],
        ]
        const expected: Record<string, Partial<Record<keyof ProtocolTerms, string[]>>> = {}
        for (const [brand, map] of maps)
            for (const [id, properties] of Object.entries(map))
                for (const { name } of properties ?? []) {
                    const words = ((expected[id] ??= {})[standardNames.has(name) ? 'ptp' : brand] ??= [])
                    if (!words.includes(name)) words.push(name)
                }
        const sorted = (terms: Record<string, ProtocolTerms>) =>
            Object.fromEntries(
                Object.entries(terms).map(([id, protocol]) => [
                    id,
                    Object.fromEntries(Object.entries(protocol).map(([brand, words]) => [brand, [...words].sort()])),
                ])
            )
        expect(sorted(settingProtocolTerms as Record<string, ProtocolTerms>)).toEqual(sorted(expected))

        const meaning = (word: string) => findCameraTerm(word)
        expect(meaning('LiveViewSelector')).toMatchObject({ match: 'protocol', term: { name: 'photoVideoMode' } })
        expect(meaning('CanonAutoExposureMode')).toMatchObject({ match: 'protocol', term: { name: 'exposureMode' } })
        expect(meaning('ExposureProgramMode')).toMatchObject({ match: 'protocol', term: { name: 'exposureMode' } })
        expect(meaning('exposureProgramMode')?.term.name).toBe('exposureMode')
        expect(meaning('MovieRecordingSetting')).toMatchObject({ match: 'protocol', term: { name: 'videoQuality' } })
        expect(vocabularyFailures([]).filter(failure => failure.startsWith('Vocabulary conflict'))).toEqual([])
    })

    it("names each operation's protocol words as that brand's definitions do", () => {
        const root = join(import.meta.dirname, '../src')
        const folders: Record<keyof ProtocolTerms, string> = { ptp: 'ptp/definitions', canon: 'vendors/canon', nikon: 'vendors/nikon', sony: 'vendors/sony' }
        const sources = Object.fromEntries(
            Object.entries(folders).map(([brand, folder]) => [
                brand,
                readdirSync(join(root, folder), { recursive: true, encoding: 'utf8' })
                    .filter(name => name.endsWith('-definitions.ts'))
                    .map(name => readFileSync(join(root, folder, name), 'utf8'))
                    .join('\n'),
            ])
        )
        const unnamed: string[] = []
        for (const term of cameraVocabulary().filter(term => term.kind === 'operation'))
            for (const [brand, words] of Object.entries(term.protocol))
                for (const word of words) {
                    const defined = new RegExp(`export const ${word}\\b|name: '${word}'|'${word}',`)
                    if (!defined.test(`${sources[brand]}\n${brand === 'ptp' ? '' : sources.ptp}`)) unnamed.push(`${term.name}: ${brand} ${word}`)
                }
        expect(unnamed).toEqual([])
    })

    it("finds each brand's word for a setting", () => {
        const meaning = (word: string) => findCameraTerm(word)?.term.name
        expect(['Still/Movie/S&Q', 'S&Q', 'still/movie', 'video mode'].map(meaning)).toEqual(Array(4).fill('photoVideoMode'))
        expect(['movie rec size', 'frame size', 'set frame size'].map(meaning)).toEqual(Array(3).fill('videoQuality'))
        expect(['AF-S', 'AF-C', 'AF-F', 'DMF', 'One-Shot', 'AI Servo'].map(meaning)).toEqual(Array(6).fill('focusMode'))
        expect(meaning('shooting mode')).toBe('exposureMode')
    })

    it('puts the other words in each MCP tool description', () => {
        const description = (name: string) => cameraToolDefinitions().find(tool => tool.name === name)?.description
        expect(description('camera_take_photo')).toMatch(/Also called: .*shoot.*release shutter/)
        expect(description('camera_take_photo')).not.toMatch(/Protocol:/)
        expect(description('camera_set_raw_compression')).toMatch(/NEF compression/)
    })
})

it('keeps generic-only settings discoverable without inventing published accessors', () => {
    for (const id of ['silentShooting','isoControlMode']) expect(cameraVocabulary().find(t=>t.name===id)?.names).toEqual([id])
    expect(cameraVocabulary().find(t=>t.name==='exposureMode')?.names).toEqual(['exposureMode','getExposureMode','setExposureMode'])
})
