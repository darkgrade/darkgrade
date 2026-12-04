import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { cameraControlDefinitions } from '../../../packages/slate/src/camera/controls'
import { cameraVocabulary } from '../../../packages/slate/src/camera/vocabulary'
import { cameraOperations } from '../../../packages/slate/src/runtime/camera-operations'
import { kebabCase, snakeCase } from '../../../packages/slate/src/runtime/operations'

/**
 * Writes the Functionality pages (`functionality/*.mdx`) from Slate itself: every Camera operation and setting
 * with its doc comment, inputs and result as Camera declares them, and the same call on each surface (the
 * products: Studio's voice control, MCP (a request to Claude and the tool it calls), the CLI and Slate). The names come
 * from the generated operation list, so a page can't drift from what each surface accepts. The examples, the
 * page each operation belongs on and the words a person would say are this file's.
 *
 *     bun run --cwd apps/docs generate:functionality          # write the pages
 *     bun run --cwd apps/docs generate:functionality --check  # fail when a page is out of date
 */

const here = dirname(fileURLToPath(import.meta.url))
const slate = join(here, '../../../packages/slate')
const out = join(here, '../functionality')

type ControlId = keyof typeof cameraControlDefinitions

interface Example {
    /** The Slate call, as written after `await camera.` (or a whole statement). */
    library: string
    /** Inputs by parameter name, for the CLI and MCP. */
    input?: Record<string, string | number | boolean>
    /** What a person says to Studio (also typed to an agent). */
    say: string
    /** What to ask an agent, when it differs from what Studio is told. */
    ask?: string
    /** A comment on the Slate line: what it resolves to. */
    note?: string
}

/** One setting: an example value in each spelling, and how people say it. */
interface SettingExample {
    /** What it is, in a sentence. */
    what: string
    value: string | number
    say: string
    ask: string
    values: string
}

const settings: Record<ControlId, SettingExample> = {
    shutterSpeed: {
        what: 'How long the shutter stays open, as a duration, or as an angle in video.',
        value: '1/250',
        say: 'Shutter to 1/250',
        ask: 'What shutter speed am I at?',
        values: "`'1/250'` `'30\"'` `'180°'` `'Bulb'`",
    },
    aperture: {
        what: 'How wide the lens opens: depth of field, and how much light gets in.',
        value: 'f/2.8',
        say: 'Aperture to f/2.8',
        ask: "What's the aperture?",
        values: "`'f/2.8'` `'Auto'`",
    },
    iso: {
        what: "The sensor's sensitivity: brighter in low light, at the cost of noise.",
        value: 'ISO 800',
        say: 'Set ISO to 800',
        ask: "What's my ISO?",
        values: "`'ISO 800'` `'Auto'`",
    },
    exposureMode: {
        what: 'Who picks the exposure: you (Manual), the camera, or the two of you (aperture or shutter priority).',
        value: 'Manual',
        say: 'Switch to manual',
        ask: 'What exposure mode is it in?',
        values: "`'Manual'` `'Aperture priority'`; `M` `A` `S` `P` `Av` `Tv` are accepted",
    },
    exposureCompensation: {
        what: "Brighter or darker than the camera's meter would choose, in stops, outside Manual.",
        value: '+0.7',
        say: 'Exposure compensation plus two thirds',
        ask: "What's the exposure compensation?",
        values: "`'+0.7'` `'-1.0'` `'0.0'`",
    },
    meteringMode: {
        what: 'Which part of the frame the camera measures light from.',
        value: 'Spot',
        say: 'Spot metering',
        ask: 'How is it metering?',
        values: "`'Multi'` `'Spot'`",
    },
    photoVideoMode: {
        what: 'Whether the camera is set up for photos or for video. Photos and recordings switch it for you and switch it back.',
        value: 'video',
        say: 'Switch to video',
        ask: 'Is it in photo or video mode?',
        values: "`'photo'` `'video'`",
    },
    driveMode: {
        what: 'One photo per press, a burst, a self-timer, or an exposure bracket.',
        value: 'Continuous high',
        say: 'Continuous high drive',
        ask: "What's the drive mode?",
        values: "`'Single'` `'Continuous high'` `'Single bracket 1.0 EV 3 frames'`",
    },
    whiteBalance: {
        what: 'Which light the camera corrects colour for: a preset, auto, or a Kelvin temperature.',
        value: 'Daylight',
        say: 'White balance to daylight',
        ask: "What's the white balance?",
        values: "`'Daylight'` `'Shade'` `'Tungsten'`",
    },
    colorTemperature: {
        what: 'White balance as a colour temperature in Kelvin, where the camera offers it.',
        value: 5600,
        say: 'Set the white balance to 5600 Kelvin',
        ask: "What's the colour temperature?",
        values: '`5600` (Kelvin, a number)',
    },
    pictureStyle: {
        what: "The camera's colour and contrast look: a Sony Creative Look, a Canon Picture Style, a Nikon Picture Control.",
        value: 'Portrait',
        say: 'Use the portrait look',
        ask: 'Which look is it using?',
        values: "`'Standard'` `'Portrait'`",
    },
    pictureProfile: {
        what: 'Gamma and log modes for video grading: Sony picture profiles, Nikon tone modes.',
        value: 'PP8',
        say: 'Picture profile 8',
        ask: 'Which picture profile is on?',
        values: "`'PP8'` `'N-Log'` `'HLG'` `'Off'`",
    },
    focusMode: {
        what: 'Focus once and lock (AF-S), keep following (AF-C), or focus by hand (MF).',
        value: 'AF-C',
        say: 'Continuous autofocus',
        ask: "What's the focus mode?",
        values: "`'AF-S'` `'AF-C'` `'MF'`",
    },
    focusArea: {
        what: 'Where in the frame autofocus looks: the whole frame, a zone, or a spot.',
        value: 'Zone',
        say: 'Zone focus area',
        ask: 'Which focus area is it using?',
        values: "`'Wide'` `'Zone'` `'Spot M'`",
    },
    subjectDetection: {
        what: 'Whether autofocus finds and tracks a subject on its own.',
        value: 'On',
        say: 'Turn on subject detection',
        ask: 'Is subject detection on?',
        values: "`'On'` `'Off'`",
    },
    detectionSubject: {
        what: 'What subject detection looks for: people, animals, vehicles.',
        value: 'Animals',
        say: 'Detect animals',
        ask: 'What is it detecting?',
        values: "`'People'` `'Animals'` `'Vehicles'`",
    },
    eyeSelection: {
        what: 'Which eye eye-detection focuses on.',
        value: 'Left',
        say: 'Focus on the left eye',
        ask: 'Which eye is it using?',
        values: "`'Auto'` `'Left'` `'Right'`",
    },
    continuousAutofocus: {
        what: "Canon's Continuous AF: keeps the lens roughly focused before the press, then locks like One-Shot. Present only where the camera offers it.",
        value: 'On',
        say: 'Turn on continuous AF',
        ask: 'Is continuous AF on?',
        values: "`'On'` `'Off'`",
    },
    photoFormat: {
        what: 'What a photo is saved as: RAW, JPEG, HEIF, or RAW with a JPEG beside it.',
        value: 'RAW+JPEG',
        say: 'Shoot RAW plus JPEG',
        ask: 'What format are photos saved in?',
        values: "`'RAW'` `'RAW+JPEG'` `'JPEG'` `'HEIF'`",
    },
    photoSize: {
        what: 'The pixel size of JPEG and HEIF photos.',
        value: 'Large',
        say: 'Large photos',
        ask: 'What size are the photos?',
        values: "`'Large'` `'Medium'` `'Small'`",
    },
    aspectRatio: {
        what: 'The shape of the photo, or a crop of the sensor.',
        value: '16:9',
        say: 'Aspect ratio sixteen by nine',
        ask: "What's the aspect ratio?",
        values: "`'3:2'` `'16:9'` `'1:1'`",
    },
    jpegQuality: {
        what: 'How much a JPEG is compressed.',
        value: 'Fine',
        say: 'Fine JPEG quality',
        ask: "What's the JPEG quality?",
        values: "`'Fine'` `'Normal'`",
    },
    rawCompression: {
        what: 'How RAW files are compressed: lossless, compressed, or high efficiency.',
        value: 'Lossless',
        say: 'Lossless RAW',
        ask: 'How are RAW files compressed?',
        values: "`'Lossless'` `'Compressed'` `'High efficiency'`",
    },
    flashMode: {
        what: 'Whether and how the flash fires.',
        value: 'Off',
        say: 'Turn the flash off',
        ask: "What's the flash set to?",
        values: "`'Off'` `'Fill'`",
    },
    imageStabilization: {
        what: "Lens and in-body stabilisation together, as the camera's menu offers it.",
        value: 'On',
        say: 'Turn on stabilisation',
        ask: 'Is stabilisation on?',
        values: "`'On'` `'Off'`, and a brand's own modes",
    },
    audioLevel: {
        what: "The level sound is recorded at, on the camera's own scale (Canon 0 to 63, Nikon 1 to 20, Sony its advertised range). Whether sound is recorded at all is Audio recording.",
        value: 15,
        say: 'Audio level to 15',
        ask: "What's the audio level?",
        values: "the camera's own scale, a number: read its `range` first",
    },
    shutterType: {
        what: 'Mechanical, electronic or electronic first curtain: silent shooting, and how fast motion is drawn.',
        value: 'Electronic',
        say: 'Use the electronic shutter',
        ask: 'Which shutter is it using?',
        values: "`'Mechanical'` `'Electronic'` `'Electronic front curtain'`",
    },
    videoFormat: {
        what: 'The codec and file type a recording is saved in.',
        value: 'XAVC S',
        say: 'Record XAVC S',
        ask: 'What video format is it recording?',
        values: "`'XAVC S'` `'H.265'` `'ProRes 422 HQ'`",
    },
    videoQuality: {
        what: 'The frame size (Canon, Nikon) or the bit rate and sampling (Sony) of a recording.',
        value: '3840x2160',
        say: 'Record in 4K',
        ask: "What's the video quality?",
        values: "a frame size (`'3840x2160'`) on Canon and Nikon, a bit rate (`'45M 4:2:0 10-bit'`) on Sony",
    },
    frameRate: {
        what: "Frames per second, spelled by real frequency: a menu's 30p is `29.97p`, its 24p `23.98p`.",
        value: '23.98p',
        say: 'Frame rate to 24p',
        ask: "What's the frame rate?",
        values: "`'23.98p'` `'25p'` `'59.94p'`; a true 24 fps is `'24.00p'`",
    },
    audioRecording: {
        what: 'Whether a recording has sound.',
        value: 'On',
        say: 'Record sound',
        ask: 'Is it recording sound?',
        values: "`'On'` `'Off'`",
    },
    digitalZoom: {
        what: 'Zooming past the lens in the camera: Clear Image Zoom, Hi-Res Zoom, digital teleconverters.',
        value: 'Off',
        say: 'Turn off digital zoom',
        ask: 'Is digital zoom on?',
        values: "`'Off'` `'Clear Image Zoom'`",
    },
    liveViewQuality: {
        what: 'The size and quality of live-view frames: sharper, or faster.',
        value: 'High',
        say: 'High quality live view',
        ask: "What's the live-view quality?",
        values: "`'High'` `'Low'`",
    },
}

const operations: Record<string, Example> = {
    discover: {
        library: 'Camera.discover()',
        say: 'Which cameras are plugged in?',
        note: 'the attached cameras, without opening them',
    },
    connect: {
        library: 'connect()',
        say: 'Studio connects to the camera as soon as it is plugged in.',
        ask: 'Connect to my camera',
    },
    disconnect: {
        library: 'disconnect()',
        say: 'Studio closes the camera when you quit or unplug it.',
        ask: 'Disconnect the camera',
    },
    getInfo: { library: 'getInfo()', say: 'Which camera is this?', note: '{ manufacturer, model, firmware, … }' },
    recover: { library: 'recover()', say: 'Fix the camera', note: 'then connect() again' },
    getCapabilities: {
        library: 'getCapabilities()',
        say: 'What are my settings?',
        note: '{ controls, operations, lens }',
    },
    setControl: {
        library: "setControl('iso', 'ISO 800')",
        input: { id: 'iso', value: 'ISO 800' },
        say: 'Set ISO to 800',
        note: 'the value read back',
    },
    autofocus: { library: 'autofocus()', say: 'Focus', note: "'acquired', 'not-acquired' or 'unknown'" },
    setFocusPoint: {
        library: 'setFocusPoint(0.5, 0.4)',
        input: { x: 0.5, y: 0.4 },
        say: 'Focus on the middle of the frame',
    },
    resetFocusPoint: { library: 'resetFocusPoint()', say: 'Put the focus point back in the centre' },
    nudgeFocus: {
        library: "nudgeFocus('near', 'small')",
        input: { direction: 'near', size: 'small' },
        say: 'Focus a little closer',
        note: '{ atLimit }',
    },
    zoomTo: {
        library: 'zoomTo(35)',
        input: { focalLengthMillimetres: 35 },
        say: 'Zoom to 35',
        note: 'where the lens landed, in millimetres',
    },
    startZoom: {
        library: "startZoom('in', { speed: 'slow' })",
        input: { direction: 'in', speed: 'slow' },
        say: 'Zoom in slowly',
    },
    stopZoom: { library: 'stopZoom()', say: 'Stop zooming' },
    takePhoto: {
        library: "takePhoto({ destination: 'computer' })",
        input: { destination: 'computer' },
        say: 'Take a photo',
        note: '{ mediaId, name, sizeBytes, data }',
    },
    getLiveViewFrame: {
        library: 'getLiveViewFrame()',
        say: 'What does the camera see?',
        note: '{ jpeg, focusFrames, overlay? }',
    },
    getRecordingState: { library: 'getRecordingState()', say: 'Are we recording?', note: "'idle', 'recording', …" },
    startRecording: { library: 'startRecording()', say: 'Start recording' },
    stopRecording: { library: 'stopRecording()', say: 'Cut', note: 'the finished clip on the card' },
    getCardStatus: {
        library: 'getCardStatus()',
        say: 'How much space is left on the card?',
        note: 'one entry per slot',
    },
    listMedia: { library: 'listMedia()', say: "What's on the card?", note: 'newest first' },
    getMediaPreview: {
        library: "getMediaPreview(item.id, 'thumbnail')",
        input: { id: '<id>', size: 'thumbnail' },
        say: 'Show me the last photo',
        note: 'JPEG bytes',
    },
    downloadMedia: {
        library: 'downloadMedia(item.id)',
        input: { id: '<id>' },
        say: 'Download the last clip',
        note: "the file's bytes",
    },
    getBattery: {
        library: 'getBattery()',
        say: "How's the battery?",
        note: '{ percent, level, minutesRemaining, powerSource }',
    },
    setClock: { library: 'setClock()', say: "Set the camera's clock", note: 'now, unless you pass a Date' },
}

interface Category {
    slug: string
    title: string
    sidebar?: string
    description: string
    intro: string
    operations?: string[]
    settings?: ControlId[]
    after?: string
}

const categories: Category[] = [
    {
        slug: 'connection',
        title: 'Connect and read capabilities',
        sidebar: 'Connection',
        description:
            'Find attached cameras, open one, ask what it can do right now, set any setting by id, and recover a camera that stopped answering.',
        intro: 'Every session starts here: find the camera, open it, and ask what it offers. `getCapabilities()` is the source of truth for everything else on these pages, since what a camera can do depends on its model, its mode and the lens on it.',
        operations: ['discover', 'connect', 'getInfo', 'getCapabilities', 'setControl', 'recover', 'disconnect'],
    },
    {
        slug: 'exposure',
        title: 'Exposure',
        description:
            'Shutter speed, aperture, ISO, exposure mode, exposure compensation and metering, read and set the same way on every brand.',
        intro: "The exposure triangle and the modes around it. Each setter accepts one spelling on every brand (`'1/250'`, `'f/2.8'`, `'ISO 800'`), refuses a value the camera doesn't offer before sending anything, and resolves to the value the camera read back.",
        settings: ['exposureMode', 'shutterSpeed', 'aperture', 'iso', 'exposureCompensation', 'meteringMode'],
    },
    {
        slug: 'focus',
        title: 'Focus',
        description:
            'Autofocus once, focus on a point in the frame, nudge manual focus, and the focus mode, area and subject detection settings.',
        intro: 'Focus once or on a point, move manual focus a step at a time, and choose how the camera finds and follows a subject.',
        operations: ['autofocus', 'setFocusPoint', 'resetFocusPoint', 'nudgeFocus'],
        settings: [
            'focusMode',
            'focusArea',
            'subjectDetection',
            'detectionSubject',
            'eyeSelection',
            'continuousAutofocus',
        ],
    },
    {
        slug: 'zoom',
        title: 'Zoom and stabilisation',
        sidebar: 'Zoom and stabilisation',
        description:
            'Zoom a power-zoom lens to a focal length or like a zoom rocker, digital zoom, and lens and in-body stabilisation.',
        intro: '`zoomTo`, `startZoom` and `stopZoom` need a power-zoom lens; `getCapabilities()` says whether the lens on the camera has one.',
        operations: ['zoomTo', 'startZoom', 'stopZoom'],
        settings: ['digitalZoom', 'imageStabilization'],
    },
    {
        slug: 'photos',
        title: 'Photos',
        description:
            'Take a photo to the card or the computer, and the drive mode, shutter type, flash, format, size, aspect ratio and quality settings.',
        intro: '`takePhoto` resolves only once the camera shows the new file, and the shutter command is never sent twice. The settings below decide what that file is.',
        operations: ['takePhoto'],
        settings: [
            'driveMode',
            'shutterType',
            'flashMode',
            'photoFormat',
            'photoSize',
            'aspectRatio',
            'jpegQuality',
            'rawCompression',
        ],
    },
    {
        slug: 'live-view',
        title: 'Live view',
        description:
            "Read the camera's live picture as JPEG frames with its focus frames and on-screen display, and set live-view quality.",
        intro: 'Each frame is a JPEG of what the camera sees now, with its focus frames, for a monitor, a focus aid or a vision model.',
        operations: ['getLiveViewFrame'],
        settings: ['liveViewQuality'],
    },
    {
        slug: 'video',
        title: 'Video',
        description:
            'Start and stop recording with the finished clip confirmed on the card, and the video format, quality, frame rate and sound settings.',
        intro: '`startRecording` gets the camera ready (video mode, the card) and resolves once it is recording; `stopRecording` waits for the finished clip and puts the camera back.',
        operations: ['startRecording', 'stopRecording', 'getRecordingState'],
        settings: ['photoVideoMode', 'videoFormat', 'videoQuality', 'frameRate', 'audioRecording', 'audioLevel'],
    },
    {
        slug: 'color',
        title: 'Colour and look',
        description:
            'White balance, colour temperature in Kelvin, the look (picture style, picture control, creative look) and picture profiles.',
        intro: 'A Sony Creative Look, a Canon Picture Style and a Nikon Picture Control are all one setting, the look. Picture profiles carry gamma and log modes.',
        settings: ['whiteBalance', 'colorTemperature', 'pictureStyle', 'pictureProfile'],
    },
    {
        slug: 'media',
        title: 'Card and files',
        description:
            'Free space per card slot, the photos and clips on the card, previews, and downloads with progress. Nothing on the card is changed.',
        intro: 'Media ids survive a reconnect, and nothing on the card is ever deleted or changed.',
        operations: ['getCardStatus', 'listMedia', 'getMediaPreview', 'downloadMedia'],
        after: "The first `listMedia()` on a full card can be slow: some cameras describe each file separately. Nikon bodies don't offer a bulk file list in PTP mode, and a Z6 III answers in about 45 ms per file, so 945 files take about 42 seconds. A second `listMedia()` in the same connection takes no time.",
    },
    {
        slug: 'power',
        title: 'Battery and clock',
        description: "The battery level, minutes left and power source, and setting the camera's date and time.",
        intro: "What powers the camera and how long it will last, and the camera's clock, so file dates line up with the computer's.",
        operations: ['getBattery', 'setClock'],
    },
]

// ---- Slate's own declarations ----

const parsed = ts.getParsedCommandLineOfConfigFile(
    join(slate, 'tsconfig.json'),
    {},
    { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => {} }
)
if (!parsed) throw new Error('Cannot read Slate tsconfig')
const cameraFile = join(slate, 'src/camera/index.ts')
const program = ts.createProgram([cameraFile], { ...parsed.options, noEmit: true })
const checker = program.getTypeChecker()
const camera = program
    .getSourceFile(cameraFile)
    ?.statements.find((s): s is ts.ClassDeclaration => ts.isClassDeclaration(s) && s.name?.text === 'Camera')
if (!camera) throw new Error('No Camera class')
const instance = checker.getTypeAtLocation(camera)
const statics = checker.getTypeOfSymbolAtLocation(checker.getSymbolAtLocation(camera.name!)!, camera)

const tidy = (text: string) =>
    text.replace(/import\("[^"]+"\)\./g, '').replace(/Uint8Array<ArrayBufferLike>/g, 'Uint8Array')
const flat = (text: string) => text.replace(/\s+/g, ' ').trim()
const doc = (symbol: ts.Symbol) => flat(ts.displayPartsToString(symbol.getDocumentationComment(checker)))

interface Declared {
    doc: string
    signature: string
    returns: string
    fields: { name: string; type: string; doc: string; optional: boolean }[]
}

function declared(name: string, isStatic = false): Declared {
    const owner = isStatic ? statics : instance
    const symbol = owner.getProperty(name)
    if (!symbol) throw new Error(`Camera has no ${name}`)
    const signatures = checker.getSignaturesOfType(
        checker.getTypeOfSymbolAtLocation(symbol, camera!),
        ts.SignatureKind.Call
    )
    const signature = signatures[signatures.length - 1]!
    const promised = (type: ts.Type) => checker.getPromisedTypeOfPromise(type) ?? type
    const results = signatures.map(s => promised(s.getReturnType()))
    const returns = [
        ...new Set(results.map(t => checker.typeToString(t, camera, ts.TypeFormatFlags.NoTruncation))),
    ].join(' | ')
    const fields = new Map<string, { name: string; types: Set<string>; doc: string; optional: boolean; seen: number }>()
    const shown = (type: ts.Type) =>
        tidy(
            checker.typeToString(
                type,
                camera,
                ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.UseAliasDefinedOutsideCurrentScope
            )
        )
    let objects = 0
    for (const result of results) {
        const element = checker.isArrayType(result) ? checker.getTypeArguments(result as ts.TypeReference)[0]! : result
        if (
            !(element.flags & ts.TypeFlags.Object) ||
            element.getCallSignatures().length ||
            ['Uint8Array', 'Date'].includes(element.getSymbol()?.name ?? '')
        )
            continue
        objects++
        for (const property of checker.getPropertiesOfType(element)) {
            const field = fields.get(property.name) ?? {
                name: property.name,
                types: new Set<string>(),
                doc: '',
                optional: false,
                seen: 0,
            }
            field.seen++
            const type = shown(checker.getTypeOfSymbolAtLocation(property, camera!))
            for (const part of type.split(' | ')) part === 'undefined' ? (field.optional = true) : field.types.add(part)
            if (property.flags & ts.SymbolFlags.Optional) field.optional = true
            field.doc ||= doc(property)
            fields.set(property.name, field)
        }
    }
    const listed = [...fields.values()].map(field => {
        const types = [...field.types]
        const type = types.length > 5 ? [...types.slice(0, 4), '…'].join(' | ') : types.join(' | ')
        return { name: field.name, type, doc: field.doc, optional: field.optional || field.seen < objects }
    })
    const text = checker.signatureToString(
        signature,
        camera,
        ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.WriteArrowStyleSignature
    )
    return { doc: doc(symbol), signature: text, returns: tidy(returns), fields: listed }
}

// ---- writing ----

const byName = new Map(cameraOperations.map(o => [o.name, o]))
const terms = new Map(cameraVocabulary().map(t => [t.name, t]))
const quote = (value: string | number | boolean) =>
    typeof value === 'string' ? `'${value.replace(/'/g, "\\'")}'` : String(value)
const shell = (value: string | number | boolean) =>
    typeof value === 'string' && /[^\w./:<>+-]/.test(value) ? `'${value}'` : String(value)
const cell = (text: string) => text.replace(/\|/g, '\\|').replace(/\n/g, ' ')

function cli(name: string, input: Record<string, string | number | boolean> = {}): string {
    const operation = byName.get(name)!
    const words = name === 'discover' ? ['npx darkgrade cameras'] : [`npx darkgrade camera ${kebabCase(name)}`]
    for (const parameter of operation.parameters.filter(p => p.required)) {
        const value = input[parameter.name]
        if (value !== undefined) words.push(shell(value))
    }
    for (const parameter of operation.parameters.filter(p => !p.required)) {
        const value = input[parameter.name]
        if (value === undefined) continue
        if (parameter.type === 'switch')
            words.push(value ? `--${kebabCase(parameter.name)}` : `--no-${kebabCase(parameter.name)}`)
        else words.push(`--${kebabCase(parameter.name)} ${shell(value)}`)
    }
    if (name === 'takePhoto' && input.destination === 'computer') words.push('--output photo.jpg')
    if (name === 'getLiveViewFrame') words.push('--output frame.jpg')
    if (name === 'downloadMedia') words.push('--output clip.mp4')
    if (name === 'startZoom' || name === 'startRecording') words.push('--duration 2s')
    return words.join(' ')
}

const mcp = (name: string, input: Record<string, string | number | boolean> = {}) =>
    `→ camera_${snakeCase(name)} ${JSON.stringify(input).replace(/":/g, '": ').replace(/,"/g, ', "')}`

/** One call on each product, in the order of the archetypes: Studio, MCP, CLI, Slate. */
function group(tabs: { slate: string; cli: string; mcp: string; voice: string; ask: string }): string {
    return [
        '<CodeGroup>',
        '```text Studio',
        tabs.voice,
        '```',
        '',
        '```text MCP',
        `Ask Claude: ${tabs.ask}`,
        '',
        tabs.mcp,
        '```',
        '',
        '```bash CLI',
        tabs.cli,
        '```',
        '',
        '```typescript Slate',
        tabs.slate,
        '```',
        '</CodeGroup>',
    ].join('\n')
}

const studioOwned = new Set(['discover', 'connect', 'disconnect', 'recover'])
const said = (phrase: string, name: string) =>
    studioOwned.has(name) && !phrase.endsWith('?') && !phrase.startsWith('Fix') ? phrase : `“${phrase}”`
const typed = (phrase: string) => `“${phrase.replace(/[^.?!]$/, '$&.')}”`

function aliasLine(name: string): string {
    const aliases = terms.get(name)?.aliases ?? []
    return aliases.length
        ? `Also called ${aliases
              .slice(0, 8)
              .map(a => `*${a}*`)
              .join(', ')}.`
        : ''
}

function parameterTable(name: string): string {
    const operation = byName.get(name)!
    if (!operation.parameters.length) return ''
    const rows = operation.parameters.map(p => {
        const type = p.choices
            ? p.choices.map(c => `\`${c}\``).join(' ')
            : `\`${p.type === 'switch' ? 'boolean' : p.type === 'time' ? 'Date' : p.type === 'text' ? 'string' : p.type}\``
        return `| \`${p.name}\`${p.required ? ' *required*' : ''}<br/>${type} | ${cell(p.description)} |`
    })
    return ['#### Parameters', '', '| Name | Description |', '| --- | --- |', ...rows].join('\n')
}

function returnsBlock(found: Declared): string {
    if (found.returns === 'void') return ''
    const lines = ['#### Returns', '', `\`${found.returns}\``]
    if (found.fields.length && found.fields.length <= 14) {
        lines.push('', '| Field | Description |', '| --- | --- |')
        for (const field of found.fields)
            lines.push(
                `| \`${field.name}\`${field.optional ? ' *optional*' : ''}<br/>\`${cell(field.type)}\` | ${cell(field.doc)} |`
            )
    }
    return lines.join('\n')
}

function operationSection(name: string): string {
    const example = operations[name]
    if (!example) throw new Error(`No example for ${name}`)
    const operation = byName.get(name)!
    const found = declared(name, !!operation.static)
    const call = name === 'discover' ? `await ${example.library}` : `await camera.${example.library}`
    const library = `${example.note ? `// ${example.note}\n` : ''}const result = ${call}`
    const heading = name === 'discover' ? 'Camera.discover' : name
    return [
        `## ${heading}`,
        '',
        `<span className="label-meta">camera_${snakeCase(name)} · darkgrade camera ${kebabCase(name)}</span>`,
        '',
        found.doc || operation.summary + '.',
        '',
        group({
            slate:
                name === 'connect' ||
                name === 'disconnect' ||
                name === 'stopZoom' ||
                name === 'startRecording' ||
                name === 'resetFocusPoint' ||
                name === 'startZoom' ||
                name === 'setClock' ||
                name === 'setFocusPoint'
                    ? call
                    : library,
            cli: cli(name, example.input),
            mcp: name === 'discover' ? mcp(name) : mcp(name, example.input),
            voice: said(example.say, name),
            ask: typed(example.ask ?? example.say),
        }),
        '',
        parameterTable(name),
        '',
        returnsBlock(found),
        '',
        aliasLine(name),
    ]
        .filter((line, i, all) => !(line === '' && all[i - 1] === ''))
        .join('\n')
}

function settingSection(id: ControlId): string {
    const definition = cameraControlDefinitions[id]
    const example = settings[id]
    const pascal = id[0]!.toUpperCase() + id.slice(1)
    const setter = `set${pascal}`
    const getter = `get${pascal}`
    const setDoc = declared(setter).doc
    const getFound = declared(getter)
    const note = (definition as { description?: string }).description
    const value = example.value
    return [
        `## ${definition.label}`,
        '',
        `<span className="label-meta">${id} · camera_set_${snakeCase(id)} · darkgrade camera set-${kebabCase(id)}</span>`,
        '',
        [example.what, setDoc].filter(Boolean).join(' '),
        ...(note ? ['', note] : []),
        '',
        group({
            slate: `// resolves to the value the camera read back\nconst ${id} = await camera.${setter}(${quote(value)})\nconsole.log(await camera.${getter}())`,
            cli: `${cli(setter, { value })}\n${cli(getter)}`,
            mcp: mcp(setter, { value }),
            voice: `“${example.say}”\n“${example.ask}”`,
            ask: typed(example.say),
        }),
        '',
        `**Values:** ${example.values}. \`getCapabilities().controls.${id}.allowedValues\` lists what this camera offers now.`,
        '',
        getFound.returns.length > 90
            ? `**Returns:** the value read back, one of the camera's \`allowedValues\`.`
            : `**Returns:** \`${getFound.returns}\`.`,
        '',
        aliasLine(id),
    ]
        .filter((line, i, all) => !(line === '' && all[i - 1] === ''))
        .join('\n')
}

function summaryTable(category: Category): string {
    const rows = [
        ...(category.operations ?? []).map(name => {
            const heading = name === 'discover' ? 'Camera.discover' : name
            return `| [\`${heading}\`](#${heading.toLowerCase().replace(/[^a-z0-9]/g, '')}) | ${cell(byName.get(name)!.summary)} |`
        }),
        ...(category.settings ?? []).map(id => {
            const label = cameraControlDefinitions[id].label
            return `| [${label}](#${label
                .toLowerCase()
                .replace(/[^\p{L}\p{N}]+/gu, '-')
                .replace(
                    /^-|-$/g,
                    ''
                )}) | \`get${id[0]!.toUpperCase()}${id.slice(1)}\` / \`set${id[0]!.toUpperCase()}${id.slice(1)}\` |`
        }),
    ]
    return ['| | |', '| --- | --- |', ...rows].join('\n')
}

function page(category: Category): string {
    const front = [
        '---',
        `title: "${category.title}"`,
        ...(category.sidebar ? [`sidebarTitle: "${category.sidebar}"`] : []),
        `description: "${category.description.replace(/"/g, '\\"')}"`,
        '---',
        '',
        "{/* Generated from Slate's Camera by `bun run --cwd apps/docs generate:functionality` (scripts/generate-functionality.ts). Do not edit. */}",
        '',
        category.intro,
        '',
        summaryTable(category),
        '',
        '<Tip>\n  Every example comes four ways, one for each product: **Studio** (press Voice and say it), **MCP** (ask Claude, and the tool it calls), the **CLI**, and **Slate** in TypeScript. Pick yours and every example in the docs follows it.\n</Tip>',
        '',
    ]
    const sections = [
        ...(category.operations ?? []).map(operationSection),
        ...(category.settings ?? []).map(settingSection),
    ]
    return [...front, sections.join('\n\n'), ...(category.after ? ['', category.after] : []), ''].join('\n')
}

// ---- the CLI and MCP references: every command and tool, by the same groups ----

const anchorOf = (category: Category, name: string) => {
    const setting = (category.settings ?? []).find(id =>
        [`get${id[0]!.toUpperCase()}${id.slice(1)}`, `set${id[0]!.toUpperCase()}${id.slice(1)}`].includes(name)
    )
    if (setting)
        return cameraControlDefinitions[setting].label
            .toLowerCase()
            .replace(/[^\p{L}\p{N}]+/gu, '-')
            .replace(/^-|-$/g, '')
    return (name === 'discover' ? 'Camera.discover' : name).toLowerCase().replace(/[^a-z0-9]/g, '')
}
const namesOf = (category: Category) => [
    ...(category.operations ?? []),
    ...(category.settings ?? []).flatMap(id => [
        `set${id[0]!.toUpperCase()}${id.slice(1)}`,
        `get${id[0]!.toUpperCase()}${id.slice(1)}`,
    ]),
]

function cliInputs(name: string): string {
    const operation = byName.get(name)!
    return [
        ...operation.parameters.filter(p => p.required).map(p => `\`<${kebabCase(p.name)}>\``),
        ...operation.parameters
            .filter(p => !p.required)
            .map(p => (p.type === 'switch' ? `\`--[no-]${kebabCase(p.name)}\`` : `\`--${kebabCase(p.name)}\``)),
    ].join(' ')
}

function mcpInputs(name: string): string {
    return byName
        .get(name)!
        .parameters.map(p => `\`${p.name}\`${p.required ? '' : '?'}`)
        .join(' ')
}

function reference(kind: 'cli' | 'mcp'): string {
    const front =
        kind === 'cli'
            ? [
                  '---',
                  'title: "Command reference"',
                  'sidebarTitle: "Commands"',
                  'description: "Every darkgrade camera command with its arguments and flags, grouped like the Functionality pages."',
                  'eyebrow: "For hackers"',
                  '---',
                  '',
                  "{/* Generated from Slate's Camera by `bun run --cwd apps/docs generate:functionality` (scripts/generate-functionality.ts). Do not edit. */}",
                  '',
                  'Every command is `npx darkgrade camera <command>`, except `npx darkgrade cameras`. Required inputs come in order; the rest are flags. Each links to its section in Functionality, with what it does and what it returns. Every command also takes `--json`, `--camera VID:PID` and the [global flags](/cli#every-command).',
              ]
            : [
                  '---',
                  'title: "Tool reference"',
                  'sidebarTitle: "Tools"',
                  'description: "Every camera_ MCP tool with its arguments, grouped like the Functionality pages."',
                  'eyebrow: "For AI directors"',
                  '---',
                  '',
                  "{/* Generated from Slate's Camera by `bun run --cwd apps/docs generate:functionality` (scripts/generate-functionality.ts). Do not edit. */}",
                  '',
                  "Every tool is a Slate operation in snake_case, with the same arguments. Served by Studio, tools act on the camera Studio has open; served from your own process, every tool but `camera_discover` also takes `camera`, the camera's identity. Each links to its section in Functionality, with what it does and what it returns.",
              ]
    const sections = categories.map(category => {
        const rows = namesOf(category).map(name => {
            const link = `/functionality/${category.slug}#${anchorOf(category, name)}`
            const summary = cell(byName.get(name)!.summary)
            return kind === 'cli'
                ? `| [\`${name === 'discover' ? 'cameras' : kebabCase(name)}\`](${link}) | ${cliInputs(name)} | ${summary} |`
                : `| [\`camera_${snakeCase(name)}\`](${link}) | ${mcpInputs(name)} | ${summary} |`
        })
        return [
            `## ${category.sidebar ?? category.title}`,
            '',
            `| ${kind === 'cli' ? 'Command' : 'Tool'} | ${kind === 'cli' ? 'Inputs' : 'Arguments'} | Does |`,
            '| --- | --- | --- |',
            ...rows,
        ].join('\n')
    })
    return [...front, '', sections.join('\n\n'), ''].join('\n')
}

const check = process.argv.includes('--check')
mkdirSync(out, { recursive: true })
const stale: string[] = []
const files: [string, string][] = [
    ...categories.map((category): [string, string] => [join(out, `${category.slug}.mdx`), page(category)]),
    [join(here, '../cli/commands.mdx'), reference('cli')],
    [join(here, '../ai/tools.mdx'), reference('mcp')],
]
for (const [path, text] of files) {
    mkdirSync(dirname(path), { recursive: true })
    let current = ''
    try {
        current = readFileSync(path, 'utf8')
    } catch {}
    if (current === text) continue
    if (check) stale.push(path)
    else writeFileSync(path, text)
}
const covered = new Set([
    ...categories.flatMap(c => c.operations ?? []),
    ...categories.flatMap(c =>
        (c.settings ?? []).flatMap(id => [
            `get${id[0]!.toUpperCase()}${id.slice(1)}`,
            `set${id[0]!.toUpperCase()}${id.slice(1)}`,
        ])
    ),
])
const missing = cameraOperations.map(o => o.name).filter(name => !covered.has(name))
if (missing.length) throw new Error(`Not on any Functionality page: ${missing.join(', ')}`)
if (stale.length) {
    console.error(`Out of date (run bun run --cwd apps/docs generate:functionality):\n${stale.join('\n')}`)
    process.exit(1)
}
console.log(check ? 'Generated pages are up to date' : `Wrote ${files.length} pages`)
