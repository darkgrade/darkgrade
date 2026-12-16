import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import GithubSlugger from 'github-slugger'
import ts from 'typescript'
import { cameraControlDefinitions, isNumericControl } from '../../../packages/slate/src/camera/controls'
import { cameraVocabulary } from '../../../packages/slate/src/camera/vocabulary'
import {
    argumentUsage,
    cameraCommandOperations,
    globalFlags,
    resolveCommand,
    rootCommand,
    visibleFlags,
    type CommandDefinition,
} from '../../../packages/slate/src/cli/commands'
import { cameraOperations } from '../../../packages/slate/src/runtime/camera-operations'
import {
    kebabCase,
    readOperationInput,
    snakeCase,
    type OperationParameter,
} from '../../../packages/slate/src/runtime/operations'
import { untypedSettingValues } from './untyped-setting-values'

/**
 * Writes the Functionality pages (`functionality/*.mdx`), the CLI command reference (`cli/commands.mdx`) and the
 * MCP tool reference (`ai/tools.mdx`) from Slate itself. Names, inputs, result fields and accepted values are
 * read from Camera's declarations, the generated operation list and the CLI's own command tree, so a page cannot
 * drift from what each product accepts. The plain-language text, the examples and the page each operation
 * belongs on are this file's; every example is checked against the source before a page is written (a setting
 * value against the setter's type, or against the vendor properties behind a setting with no setter of its own,
 * a CLI line against the command tree, an MCP call against the operation's inputs, a Slate snippet by the type
 * checker).
 *
 *     bun run --cwd apps/docs generate:functionality          # write the pages
 *     bun run --cwd apps/docs generate:functionality --check  # fail when a page is out of date
 */

const here = dirname(fileURLToPath(import.meta.url))
const slate = join(here, '../../../packages/slate')
const out = join(here, '../functionality')

type ControlId = keyof typeof cameraControlDefinitions
type Input = Record<string, string | number | boolean>

/** The id the site gives a heading: the same slugger the renderer uses. */
const slug = (text: string) => new GithubSlugger().slug(text)
const pascal = (id: string) => id[0]!.toUpperCase() + id.slice(1)
const capabilitiesLink = '[what the camera can do](/functionality/connection#what-the-camera-can-do)'

// ---------------------------------------------------------------------------------------------- settings

/** One setting: what it is, an example value, where it is in Studio and how people say it. */
interface SettingExample {
    /** What it is, in plain words. */
    what: string
    /** The summary table's line, under 60 characters. */
    short: string
    /** The value every tab sets. */
    value: string | number
    /** Where the control is in Studio's window, as a sentence; settings without one are set by voice. */
    sidebar?: string
    /** What to say to Studio to set it, and to ask for it. */
    say: string
    ask: string
    /** A few common values, shown on the Values line; each must be one the setter accepts. */
    common?: string[]
    /** How the values are written, in a sentence. */
    explain?: string
    /** A setting to set first (colour temperature needs a white balance of Color Temperature). */
    before?: { id: ControlId; value: string }
    /** Replaces the value patterns read from the type, when those do not read well. */
    patterns?: string[]
    /** Short notes under the tabs. */
    notes?: string[]
}

/**
 * A setting with no getter, setter, tool or command of its own: it is set by id (`setControl`) and read from what
 * the camera can do. Its values and brands are read from the vendor properties behind it.
 */
interface UntypedSettingExample {
    /** What it is, on which brand and when the camera lists it, in plain words. Each brand it names is checked. */
    what: string
    /** The summary table's line, under 60 characters. */
    short: string
    /** The value every tab sets: one of the values the vendor properties name. */
    value: string
    /** What to ask Claude to set it. */
    say: string
    /** Values of other settings the text names in code, which are not checked against this one's. */
    others?: string[]
    /** Where the control is in Studio's window, as a sentence. Left out where Studio's source has not been checked. */
    sidebar?: string
}

const untypedSettings = {
    isoControlMode: {
        what: 'On a Sony in video mode, whether the camera picks the ISO (`Auto`) or you do (`Manual`): the switch of its Flexible Exposure mode. It is listed only in video mode, on a camera that reports the switch. Setting [ISO](#iso) flips it for you: a number switches to `Manual`, and `Auto` to `Auto`.',
        short: 'Auto or manual ISO on a Sony in video mode.',
        value: 'Manual',
        say: 'Set ISO control to manual',
    },
    colorMode: {
        what: 'Which family of colour settings a Canon uses: `Picture Style`, `Custom Picture` or `Color Filter`. While it is `Color Filter`, the [picture profile](#picture-profile) is the colour filter.',
        short: 'The colour family a Canon uses.',
        value: 'Picture Style',
        say: 'Set color mode to Picture Style',
    },
    digitalStabilization: {
        what: "Nikon's Electronic VR: steadies video inside the camera by cropping the picture, separately from [image stabilisation](/functionality/zoom#image-stabilisation). It is listed only on a Nikon in video mode that reports it, and is read-only when the camera does not offer both `On` and `Off`.",
        short: "Nikon's Electronic VR, for video.",
        value: 'On',
        say: 'Turn on digital stabilization',
    },
    windFilter: {
        what: "The wind filter of a Canon's built-in microphone. It is listed only on a Canon in video mode while [audio recording](#audio-recording) reads `On`, with the choices that camera offers.",
        short: "The wind filter of a Canon's built-in mic.",
        value: 'On',
        say: 'Turn on the wind filter',
    },
    microphoneLevelMode: {
        what: "Whether a Canon sets the recording level of its built-in microphone itself (`Auto`) or leaves it to you (`Manual`). In `Manual` the [audio level](#audio-level) can be set. It is listed only on a Canon in video mode while [audio recording](#audio-recording) reads `On`.",
        short: "Auto or manual level for a Canon's built-in mic.",
        value: 'Manual',
        say: 'Set the built-in mic mode to manual',
        others: ['On'],
    },
    cameraFocusView: {
        what: "A Nikon's own focus-check magnifier. `Full frame` is the whole picture; a value such as `1024 px wide` is the width of the magnified area, in pixels. It does not move the lens or crop what is recorded, and the live view on your computer may stay unmagnified. While it is magnified, [Focus on a point](/functionality/focus#focus-on-a-point) is unavailable: set it back to `Full frame` first. It is listed only where a Nikon reports the area sizes it offers.",
        short: "A Nikon's focus-check magnifier.",
        value: 'Full frame',
        say: 'Set the camera focus view to full frame',
    },
    silentShooting: {
        what: "The camera's silent shooting switch, on a Sony or a Canon that reports one. It is separate from [shutter type](#shutter-type), which says which shutter takes the photo.",
        short: "The camera's silent shooting switch.",
        value: 'On',
        say: 'Turn on silent shooting',
    },
} satisfies Partial<Record<ControlId, UntypedSettingExample>>

type UntypedControlId = keyof typeof untypedSettings
type TypedControlId = Exclude<ControlId, UntypedControlId>
const isUntyped = (id: ControlId): id is UntypedControlId => id in untypedSettings

const settings: Record<TypedControlId, SettingExample> = {
    shutterSpeed: {
        what: 'How long the shutter stays open for each picture. Faster freezes motion; slower lets in more light.',
        short: 'How long the shutter stays open.',
        value: '1/250',
        sidebar: 'In the sidebar, choose Exposure › Shutter.',
        say: 'Shutter to 1/250',
        ask: 'What shutter speed am I at?',
        common: ['1/250', '30"', '180°', 'Bulb'],
        explain: '`1/250` is a fraction of a second, `30"` is seconds, and `180°` is a [shutter angle](/overview/glossary#shutter-angle) in video',
        notes: ["In a shell, quote a value in seconds: `npx darkgrade camera set-shutter-speed '30\"'`."],
    },
    aperture: {
        what: 'How wide the lens opens. A lower f-number lets in more light and blurs the background more.',
        short: 'How wide the lens opens.',
        value: 'f/2.8',
        sidebar: 'In the sidebar, choose Exposure › Aperture.',
        say: 'Aperture to f/2.8',
        ask: "What's the aperture?",
        common: ['f/2.8', 'f/8', 'Auto'],
        explain: 'The f-numbers available depend on the lens',
    },
    iso: {
        what: "The sensor's sensitivity. Higher is brighter in low light, with more noise.",
        short: "The sensor's sensitivity to light.",
        value: 'ISO 800',
        sidebar: 'In the sidebar, choose Exposure › ISO.',
        say: 'Set ISO to 800',
        ask: "What's my ISO?",
        common: ['ISO 100', 'ISO 800', 'Auto'],
    },
    exposureMode: {
        what: 'Who picks the exposure: you (Manual), the camera (Program, Auto), or the two of you (aperture or shutter priority).',
        short: 'Manual, priority modes, program or auto.',
        value: 'Manual',
        sidebar: 'In the sidebar, choose Exposure › Mode.',
        say: 'Switch to manual',
        ask: 'What exposure mode is it in?',
        common: ['Manual', 'Aperture priority', 'Shutter priority', 'Program'],
        explain: 'The dial letters `M` `A` `S` `P` `Av` `Tv` are accepted too',
    },
    exposureCompensation: {
        what: "Makes the picture brighter or darker than the camera's meter would choose, in stops. It applies when the camera sets part of the exposure itself.",
        short: 'Brighter or darker than the meter, in stops.',
        value: '+0.7',
        sidebar: 'In the sidebar, choose Exposure › Exposure comp.',
        say: 'Compensation to plus two thirds',
        ask: "What's exposure compensation at?",
        common: ['+0.7', '0.0', '-1.0'],
        explain: 'A signed number of [stops](/overview/glossary#stop) with one decimal',
    },
    meteringMode: {
        what: 'Which part of the frame the camera measures light from.',
        short: 'Which part of the frame is metered.',
        value: 'Spot',
        sidebar: 'In the sidebar, choose Exposure › Metering.',
        say: 'Spot metering',
        ask: 'How is it metering?',
        common: ['Multi', 'Center-weighted', 'Spot'],
    },
    photoVideoMode: {
        what: 'Whether the camera is set up for photos or for video. Taking a photo or starting a recording switches it for you and switches it back.',
        short: 'Whether the camera shoots photos or video.',
        value: 'video',
        sidebar: 'In the sidebar, click Photo or Movie at the top of Recording.',
        say: 'Switch to video',
        ask: 'Is it in photo or video mode?',
        common: ['photo', 'video'],
    },
    driveMode: {
        what: 'What one press of the shutter does: one photo, a burst, a self-timer, or an exposure bracket.',
        short: 'Single, burst, self-timer or bracket.',
        value: 'Continuous high',
        sidebar: 'In the sidebar, choose Recording › Photo › Drive mode.',
        say: 'Drive mode to continuous high',
        ask: "What's the drive mode?",
        common: ['Single', 'Continuous high', 'Continuous low', 'Self-timer 10 s', 'Self-timer 2 s'],
        explain: 'Brackets are named by step and frame count, such as `Continuous bracket 1.0 EV 3 frames`',
    },
    whiteBalance: {
        what: 'Which light the camera corrects colour for: a preset such as Daylight, auto, or a temperature in Kelvin.',
        short: 'The light the camera corrects colour for.',
        value: 'Daylight',
        sidebar: 'In the sidebar, choose Colour › White balance.',
        say: 'White balance to daylight',
        ask: "What's the white balance?",
        common: ['Auto', 'Daylight', 'Shade', 'Cloudy', 'Tungsten', 'Color Temperature'],
    },
    colorTemperature: {
        what: 'White balance as a temperature in Kelvin: lower is cooler (bluer), higher is warmer. It applies only while [white balance](#white-balance) is `Color Temperature`; under a preset, reading or setting it fails.',
        short: 'White balance as a number in Kelvin.',
        value: 5600,
        sidebar: 'In the sidebar, choose Colour › Temperature.',
        say: 'Colour temperature to 5600',
        ask: "What's the colour temperature?",
        before: { id: 'whiteBalance', value: 'Color Temperature' },
        explain: 'a number in Kelvin, such as `5600`',
        notes: [
            'In Studio, “warmer” or “cooler” moves it in steps ([`adjust_color_temperature`](/ai/studio-tools#adjust_color_temperature)).',
        ],
    },
    pictureStyle: {
        what: "The camera's colour and contrast look. A Sony Creative Look, a Canon Picture Style and a Nikon Picture Control are all this one setting.",
        short: "The camera's colour and contrast look.",
        value: 'Portrait',
        sidebar: 'In the sidebar, choose Colour › Look.',
        say: 'Use the portrait look',
        ask: 'Which look is it using?',
        common: ['Standard', 'Portrait', 'Neutral', 'Vivid', 'Landscape', 'Monochrome'],
    },
    pictureProfile: {
        what: 'Gamma and log modes for video you plan to grade: Sony picture profiles, Nikon tone modes. On a Canon it is the colour filter while [color mode](#color-mode) is `Color Filter`. Otherwise it is listed in video mode only and cannot be set: it reads `Canon Log off` while Canon Log is off.',
        short: 'Gamma and log modes for grading.',
        value: 'PP8',
        sidebar: 'In the sidebar, choose Colour › Picture profile.',
        say: 'Picture profile 8',
        ask: 'Which picture profile is on?',
        common: ['Off', 'PP8', 'N-Log', 'HLG'],
    },
    focusMode: {
        what: 'How the camera focuses: once and lock (AF-S), keep following the subject (AF-C), or by hand (MF).',
        short: 'Single, continuous or manual focus.',
        value: 'AF-C',
        sidebar: 'In the sidebar, choose Focus › Mode.',
        say: 'Continuous autofocus',
        ask: "What's the focus mode?",
        common: ['AF-S', 'AF-C', 'MF'],
    },
    focusArea: {
        what: 'Where in the frame autofocus looks: the whole frame, a zone, or a spot.',
        short: 'Where in the frame autofocus looks.',
        value: 'Zone',
        sidebar: 'In the sidebar, choose Focus › Area.',
        say: 'Zone focus area',
        ask: 'Which focus area is it using?',
        common: ['Wide', 'Zone', 'Center', 'Spot M', 'Tracking'],
    },
    subjectDetection: {
        what: 'Whether autofocus finds and follows a subject, such as a face or an eye, on its own.',
        short: 'Whether autofocus finds a subject itself.',
        value: 'On',
        sidebar: 'In the sidebar, switch Focus › Eye tracking on or off.',
        say: 'Turn on subject detection',
        ask: 'Is subject detection on?',
        common: ['On', 'Off'],
    },
    detectionSubject: {
        what: 'What subject detection looks for: people, animals, vehicles.',
        short: 'What subject detection looks for.',
        value: 'Animals',
        sidebar: 'In the sidebar, choose Focus › Subject. It is hidden while Eye tracking is off.',
        say: 'Detect animals',
        ask: 'What is it detecting?',
        common: ['People', 'Animals', 'Birds', 'Vehicles'],
    },
    eyeSelection: {
        what: 'Which eye the camera focuses on when it detects a face. On Nikon, `Auto` is subject detection looking for people.',
        short: 'Which eye to focus on.',
        value: 'Left',
        sidebar: 'In the sidebar, choose Focus › Eye. It is hidden while Eye tracking is off.',
        say: 'Focus on the left eye',
        ask: 'Which eye is it using?',
        common: ['Auto', 'Left', 'Right'],
    },
    continuousAutofocus: {
        what: "Keep focusing before you press: Canon's Continuous AF, Sony's Pre-AF, and on Nikon the AF-C focus mode (AF-F in video).",
        short: 'Keep focusing before the press.',
        value: 'On',
        sidebar: 'In the sidebar, switch Focus › Continuous AF on or off.',
        say: 'Turn on continuous AF',
        ask: 'Is continuous AF on?',
        common: ['On', 'Off'],
    },
    photoFormat: {
        what: 'What a photo is saved as: RAW, JPEG, HEIF, or RAW with a JPEG or HEIF beside it.',
        short: 'RAW, JPEG, HEIF, or RAW with a JPEG.',
        value: 'RAW+JPEG',
        sidebar: 'In the sidebar, choose Recording › Photo › Format.',
        say: 'Shoot RAW plus JPEG',
        ask: 'What format are photos saved in?',
        common: ['RAW', 'JPEG', 'HEIF', 'RAW+JPEG', 'RAW+HEIF', 'JPEG Fine'],
        explain: 'Canon sizes combine, as in `RAW+L` or `cRAW+M1`',
    },
    photoSize: {
        what: 'The pixel size of JPEG and HEIF photos.',
        short: 'The pixel size of JPEG and HEIF photos.',
        value: 'Large',
        sidebar: 'In the sidebar, choose Recording › Photo › Size.',
        say: 'Large photos',
        ask: 'What size are the photos?',
        common: ['Large', 'Medium', 'Small'],
        explain: 'Some cameras name a size by its width and height in pixels instead',
    },
    aspectRatio: {
        what: 'The shape of the photo, or a crop of the sensor.',
        short: 'The shape of the photo.',
        value: '16:9',
        sidebar: 'In the sidebar, choose Recording › Photo › Aspect.',
        say: 'Aspect ratio sixteen by nine',
        ask: "What's the aspect ratio?",
        common: ['3:2', '16:9', '4:3', '1:1'],
    },
    jpegQuality: {
        what: 'How much a JPEG is compressed: finer keeps more detail in a bigger file.',
        short: 'How much a JPEG is compressed.',
        value: 'Fine',
        sidebar: 'In the sidebar, choose Recording › Photo › JPEG quality.',
        say: 'Fine JPEG quality',
        ask: "What's the JPEG quality?",
        common: ['Extra Fine', 'Fine', 'Standard', 'Normal'],
    },
    rawCompression: {
        what: 'How RAW files are compressed: lossless, compressed, or high efficiency.',
        short: 'How RAW files are compressed.',
        value: 'Lossless',
        sidebar: 'In the sidebar, choose Recording › Photo › RAW compression.',
        say: 'Lossless RAW',
        ask: 'How are RAW files compressed?',
        common: ['Lossless', 'Compressed', 'High efficiency'],
    },
    flashMode: {
        what: 'Whether and how the flash fires.',
        short: 'Whether and how the flash fires.',
        value: 'Off',
        sidebar: 'In the sidebar, choose Recording › Photo › Flash.',
        say: 'Turn the flash off',
        ask: "What's the flash set to?",
        common: ['Off', 'Auto', 'Fill', 'Rear sync'],
    },
    imageStabilization: {
        what: "Steadies the picture against camera shake, in the lens, in the body, or both, as the camera's menu offers it. On a Canon the choices are `Normal` and `Off`, never `On`: `Off` forces lens stabilisation off and `Normal` stops forcing it, which does not say that the lens's own switch or Movie Digital IS is on.",
        short: 'Steadies the picture against shake.',
        value: 'On',
        sidebar: 'In the sidebar, choose Lens › Stabilisation.',
        say: 'Turn on stabilisation',
        ask: 'Is stabilisation on?',
        common: ['On', 'Off', 'Normal', 'Active'],
    },
    audioLevel: {
        what: "How loud sound is recorded, on the camera's own scale (Canon 0 to 63, Nikon 1 to 20, Sony the range it reports). Whether sound is recorded at all is [Audio recording](#audio-recording).",
        short: 'How loud sound is recorded.',
        value: 15,
        sidebar: 'In the sidebar, choose Recording › Video › Audio level.',
        say: 'Audio level to 15',
        ask: "What's the audio level?",
        explain: "a number on the camera's own scale, such as `15`",
    },
    shutterType: {
        what: 'Which shutter takes the photo: mechanical, electronic (silent), or electronic first curtain.',
        short: 'Mechanical, electronic or first curtain.',
        value: 'Electronic',
        sidebar: 'In the sidebar, choose Recording › Photo › Shutter type.',
        say: 'Use the electronic shutter',
        ask: 'Which shutter is it using?',
        common: ['Auto', 'Mechanical', 'Electronic', 'Electronic front curtain'],
    },
    videoFormat: {
        what: 'The codec and file type a recording is saved in.',
        short: 'The codec and file type of a recording.',
        value: 'XAVC S 4K',
        sidebar: 'In the sidebar, choose Recording › Video › Format.',
        say: 'Record XAVC S 4K',
        ask: 'What video format is it?',
        common: ['XAVC S 4K', 'XAVC HS 4K', 'H.265 10-bit (MOV)', 'ProRes 422 HQ 10-bit (MOV)'],
        explain:
            'The first two are Sony names and the last two Nikon. Canon has one value for size, rate, file type and compression together, such as `4K 23.98 fps · MP4 · IPB (Standard)`',
        patterns: ['<size> <rate> fps · MOV|MP4 · ALL-I|IPB (Standard)|IPB (Light)'],
    },
    videoQuality: {
        what: 'The frame size of a recording (Canon, Nikon) or its bit rate and colour sampling (Sony). On Sony, 4K or HD is part of the [video format](#video-format).',
        short: 'Frame size, or bit rate on Sony.',
        value: '3840x2160',
        sidebar: 'In the sidebar, choose Recording › Video › Quality.',
        say: 'Video quality to 3840 by 2160',
        ask: "What's the video quality?",
        common: ['3840x2160', '1920x1080', '100M 4:2:0 10-bit'],
        explain: 'A frame size on Canon and Nikon; a bit rate with its sampling on Sony',
    },
    frameRate: {
        what: 'Frames per second. Names follow the camera: Nikon lists real frequencies (`29.97p`, `23.98p`), while Sony lists both `24p` and `23.98p`.',
        short: 'Frames per second.',
        value: '23.98p',
        sidebar: 'In the sidebar, choose Recording › Video › Frame rate.',
        say: 'Frame rate to 23.98',
        ask: "What's the frame rate?",
        common: ['23.98p', '24p', '25p', '29.97p', '59.94p', '120p'],
    },
    audioRecording: {
        what: 'Whether a recording has sound.',
        short: 'Whether a recording has sound.',
        value: 'On',
        sidebar: 'In the sidebar, choose Recording › Video › Audio.',
        say: 'Record sound',
        ask: 'Is it recording sound?',
        common: ['On', 'Off', 'On (manual level)'],
    },
    digitalZoom: {
        what: 'Zooming past the lens inside the camera: Clear Image Zoom, Hi-Res Zoom, digital teleconverters.',
        short: 'Zooming past the lens, in the camera.',
        value: 'Off',
        sidebar: 'In the sidebar, choose Lens › Digital zoom.',
        say: 'Turn off digital zoom',
        ask: 'Is digital zoom on?',
        common: ['Off', 'Clear Image Zoom', 'Digital Zoom'],
    },
    liveViewQuality: {
        what: 'The size and quality of live-view pictures: sharper, or faster.',
        short: 'Sharper or faster live-view pictures.',
        value: 'High',
        sidebar: 'Under the picture, click HQ, MQ or LQ to step to the next quality the camera offers.',
        say: 'High quality live view',
        ask: "What's the live-view quality?",
        common: ['Low', 'Medium', 'High'],
    },
}

// -------------------------------------------------------------------------------------------- operations

/** The Studio tab: where it is on screen, what to say, or what Studio does on its own. */
interface StudioTab {
    /** Where it is in the window. */
    where?: string[]
    /** What to say after clicking the microphone under the picture. */
    say?: string[]
    /** A line after the spoken ones. */
    after?: string[]
}

interface ExtraInput {
    name: string
    type: string
    description: string
}

/** A second example under the main one, for the products it applies to. */
interface ExtraGroup {
    title: string
    text?: string
    studio?: string[]
    /** The inputs of the tool call, checked like the main one, then lines after it. */
    input?: Input
    mcpAfter?: string[]
    cli?: string[]
    slate?: string[]
}

interface Example {
    /** The section's heading, in plain words. */
    title: string
    /** The summary table's line, under 60 characters. */
    short: string
    /** What it does, in a sentence or two, for a reader who has never written code. */
    what: string
    studio: StudioTab
    /** What to ask Claude, and the inputs of the tool call it makes (as Studio's server takes them). */
    ask: string
    input?: Input
    /** Tool calls that come first, such as the list an id is read from. */
    mcpBefore?: string[]
    /** Lines after the tool call. */
    mcpAfter?: string[]
    /** The CLI tab, whole: comment lines start with `#`. */
    cli: string[]
    /** The Slate tab, whole. */
    slate: string[]
    more?: ExtraGroup[]
    /** Replaces the placeholder descriptions in the generated operation list, by input name. */
    inputs?: Record<string, string>
    /** Inputs only Slate has. */
    slateInputs?: ExtraInput[]
    /** What comes back when it is not an object with fields, and anything to add when it is. */
    returns?: string
    /** Fields whose own fields get a table of their own. */
    nested?: string[]
    /** Behaviour a reader must know, as short plain notes. */
    notes?: string[]
    /** More links for the Slate reference line. */
    see?: string[]
}

const listMediaId = "ID=$(npx darkgrade camera list-media --json | jq -r '.[0].id')"

const operations: Record<string, Example> = {
    discover: {
        title: 'Find cameras',
        short: 'List the cameras plugged in.',
        what: 'Lists the cameras plugged in over USB, without opening any of them.',
        studio: {
            where: [
                'The camera pill above the picture names the camera Studio controls. Studio controls one camera at a time.',
                'With several cameras plugged in, click the pill and choose one under Cameras.',
            ],
        },
        ask: 'Which cameras are plugged in?',
        cli: ['npx darkgrade cameras'],
        slate: [
            "import { Camera } from '@darkgrade/slate'",
            '',
            'const cameras = await Camera.discover()',
            '// [{ vendorId, productId, model, … }]',
        ],
        returns:
            '`npx darkgrade cameras --json` prints `{ "cameras": [...] }`. Each entry adds `usbId`, `vendor` and `state` (`ready`, or `other-mode` for a camera in card-reader mode), and leaves out `manufacturer`.',
    },
    connect: {
        title: 'Connect',
        short: 'Open the camera.',
        what: 'Opens the camera so you can control it. Everything else on these pages needs an open camera.',
        studio: {
            where: [
                'Plug the camera in over USB. Studio connects on its own.',
                'To connect by hand, click the camera pill above the picture, then Connect.',
            ],
        },
        ask: 'Connect to my camera',
        cli: [
            '# Every command opens the camera and closes it when done,',
            '# so you never need to run this yourself.',
            'npx darkgrade camera connect',
        ],
        slate: ["import { Camera } from '@darkgrade/slate'", '', 'const camera = new Camera()', 'await camera.connect()'],
        inputs: { observeOnly: 'Default false. True reads everything but changes no setting on the camera.' },
        slateInputs: [
            {
                name: 'device',
                type: 'DeviceDescriptor',
                description:
                    'Which camera to open, when several are attached. See [`connect`](/slate/getting_started/camera#connect).',
            },
        ],
        notes: [
            'If no camera is found, check the camera first: it must be on, connected with a USB cable that carries data, and set for remote control (Sony: PC Remote). See [Set up the camera](/slate/getting_started/camera-compatibility#set-up-the-camera).',
            'On a Mac, the system claims a camera as soon as it is plugged in. Studio, the CLI and Slate stop its camera service for as long as they hold the camera over USB. If connecting still fails with an access or busy error, another program has the camera: see [Could not claim the USB device](/overview/errors#could-not-claim-the-usb-device).',
            'Over Wi-Fi or Ethernet, only Slate opens a camera: see [Wi-Fi with PTP/IP](/slate/getting_started/ptp-ip).',
        ],
    },
    getInfo: {
        title: 'Camera info',
        short: 'Make, model, firmware and connection.',
        what: "Reads the camera's make, model and firmware version, and how it is connected.",
        studio: {
            where: ['The camera pill above the picture names the camera. Click it for its details.'],
            say: ['Which camera is this?'],
        },
        ask: 'Which camera is this?',
        cli: ['npx darkgrade camera get-info'],
        slate: ['const info = await camera.getInfo()', '// { manufacturer, model, firmware, connection, … }'],
    },
    getCapabilities: {
        title: 'What the camera can do',
        short: 'Every setting, its choices, and what works right now.',
        what: "Reads every setting's current value and the values it accepts, which operations the camera can do right now (with the reason when it can't), and the lens. Read it before you change anything: a camera only accepts the values it lists here.",
        studio: {
            where: [
                'The sidebar shows every setting your camera reports, each with its current value. Open one to see the values it takes right now.',
                'A greyed-out setting cannot change in the current mode. A greyed-out button says why when you hover over it.',
            ],
            say: ['What are my settings?'],
        },
        ask: 'What can my camera do right now?',
        cli: ['npx darkgrade camera get-capabilities --json'],
        slate: [
            'const capabilities = await camera.getCapabilities()',
            'console.log(capabilities.controls.iso?.allowedValues)',
            'console.log(capabilities.operations?.takePhoto?.supported)',
        ],
        nested: ['lens'],
        returns:
            'Each entry of `controls` has the fields listed under [Set any setting](#set-any-setting). Each entry of `operations` is `{ supported, reason?, options? }`: `reason` says why not, in words you can act on, and `options` covers optional parts such as a live-view overlay.',
    },
    setControl: {
        title: 'Set any setting',
        short: 'Change a setting by its id.',
        what: 'Changes any setting by its id and answers with what the camera reports afterwards. It is for scripts and code that pick the setting as they run. Every setting also has a section of its own, linked under Setting ids below.',
        studio: {
            say: ['Set drive mode to single'],
            after: ['Any setting the sidebar lists works by name.'],
        },
        ask: 'Set ISO to 800',
        input: { id: 'iso', value: 'ISO 800' },
        cli: ["npx darkgrade camera set-control iso 'ISO 800'"],
        slate: ["const state = await camera.setControl('iso', 'ISO 800')", "console.log(state.value) // 'ISO 800'"],
        inputs: {
            id: 'A setting id, such as `iso`: see Setting ids, below.',
            value: "One of the setting's allowed values: text, or a number for colour temperature and audio level.",
            framesPerSecond:
                'Only for shutter speed, and only to convert between a shutter angle and a duration.',
        },
        notes: [
            'In Slate, shutter speed also takes an exposure-time object: see [`setControl`](/slate/getting_started/camera#setcontrol).',
        ],
    },
    recover: {
        title: 'Recover a stuck camera',
        short: 'Bring back a camera that stopped answering.',
        what: 'Brings back a camera that stopped answering, in software: it tries a fresh connection, then a camera reset, then a USB port reset, and stops at the first that works. Nothing is unplugged or power-cycled.',
        studio: {
            where: [
                'Studio reconnects on its own when the camera stops answering. Meanwhile the camera pill reads Reconnecting…',
                'A notice under the pill says how it ended.',
            ],
        },
        ask: 'My camera stopped answering. Recover it',
        cli: ['npx darkgrade camera recover'],
        slate: [
            'const report = await camera.recover()',
            '// recover closes the connection, so open it again',
            'if (report.recovered) await camera.connect()',
        ],
        inputs: {
            stepTimeoutMilliseconds: 'The longest each step may take. Default 8 seconds.',
            waitForDeviceMilliseconds: 'How long to wait for the camera to show up on USB. Default 20 seconds.',
            allowPortReset:
                'Default true. Turn it off when other software on this computer must keep its connection to the USB port.',
        },
        nested: ['steps'],
        notes: [
            'The connection is closed afterwards. Connect again to use the camera.',
            'When `needsPhysicalAction` is true, software could not bring the camera back: unplug it, or turn it off and on.',
        ],
    },
    disconnect: {
        title: 'Disconnect',
        short: 'Close the camera and put it back as it was.',
        what: 'Closes the camera and puts it back the way it was.',
        studio: {
            where: [
                'Click the camera pill above the picture, then Disconnect.',
                'Quitting Studio or unplugging the camera closes it too.',
                'Greyed out during a take Studio started; one started on the camera keeps running.',
            ],
        },
        ask: 'Disconnect the camera',
        cli: [
            '# Every command closes the camera when it is done,',
            '# so you never need to run this yourself.',
            'npx darkgrade camera disconnect',
        ],
        slate: ['await camera.disconnect()'],
    },
    autofocus: {
        title: 'Autofocus',
        short: 'Focus once and say whether it locked.',
        what: "Focuses once, using the camera's current [focus area](#focus-area), and tells you whether focus locked.",
        studio: { where: ['Click Autofocus under the picture, or press F.'], say: ['Focus'] },
        ask: 'Focus',
        cli: ['npx darkgrade camera autofocus'],
        slate: ['const result = await camera.autofocus()', "// 'acquired', 'not-acquired' or 'unknown'"],
        returns:
            '`acquired`: the camera reported focus. `not-acquired`: it could not focus (low contrast, too dark, too close). `unknown`: the camera focused for a while but reports nothing either way (Canon\'s timed hold, Sony in movie mode).',
    },
    setFocusPoint: {
        title: 'Focus on a point',
        short: 'Focus on a spot in the frame.',
        what: 'Moves the focus point to a spot in the picture and focuses there. The spot is two numbers from 0 to 1: `0, 0` is the top-left corner and `1, 1` the bottom-right.',
        studio: { where: ['Click the picture where you want focus.'], say: ['Focus on the background'] },
        ask: 'Focus on the middle of the frame',
        input: { x: 0.5, y: 0.5 },
        cli: [
            '# Focuses there. The focus point and area go back',
            '# when the command ends.',
            'npx darkgrade camera set-focus-point 0.5 0.5',
        ],
        slate: [
            'await camera.setFocusPoint(0.5, 0.5)',
            '',
            '// move the point without focusing',
            'await camera.setFocusPoint(0.3, 0.6, { autofocus: false })',
        ],
        inputs: {
            x: 'From 0 (left) to 1 (right).',
            y: 'From 0 (top) to 1 (bottom).',
            autofocus: 'Default true: focus once at the point. False only moves the point.',
        },
        notes: [
            'Where the focus area has no position (Sony Wide, Zone and Center; Canon Wide), the camera is switched to a spot or a single point, and on Sony [subject detection](#subject-detection) is paused so it does not pull focus back to a face.',
            "On Nikon in Auto Area, the camera's tracking starts at the point, on the face or eye there if it detected one.",
            '[Reset the focus point](#reset-the-focus-point), or disconnecting, puts both back.',
        ],
    },
    resetFocusPoint: {
        title: 'Reset the focus point',
        short: 'Put the focus point back in the centre.',
        what: 'Puts the focus point back in the centre, and the focus area and subject detection back as they were before [Focus on a point](#focus-on-a-point) changed them.',
        studio: { where: ['In the sidebar, under Focus, click Reset to centre beside Focus point.'], say: ['Reset the focus point'] },
        ask: 'Put the focus point back in the centre',
        cli: [
            '# Rarely needed here: set-focus-point puts the point back',
            '# when its command ends.',
            'npx darkgrade camera reset-focus-point',
        ],
        slate: ['await camera.resetFocusPoint()'],
    },
    nudgeFocus: {
        title: 'Nudge manual focus',
        short: 'Step focus nearer or farther.',
        what: 'Moves manual focus one small, medium or large step nearer or farther.',
        studio: {
            where: ['In the sidebar, under Focus, click a Manual focus step: nearer on the left, farther on the right.'],
            say: ['Focus a little closer'],
        },
        ask: 'Focus a little closer',
        input: { direction: 'near', size: 'small' },
        cli: ['npx darkgrade camera nudge-focus near small'],
        slate: ["const nudge = await camera.nudgeFocus('near', 'small')", '// { atLimit: false }'],
        inputs: {
            direction: '`near` moves focus towards the camera, `far` away from it.',
            size: 'How far to move.',
        },
        notes: [
            '`atLimit` is true when the lens reached the end of its travel. That is not an error.',
            'Sony: only with focus mode MF or DMF.',
            'Nikon: only in an autofocus mode such as AF-S, not MF.',
            'Canon: never reports `atLimit`.',
        ],
    },
    zoomTo: {
        title: 'Zoom to a focal length',
        short: 'Go to 35 mm, for example.',
        what: 'Zooms to a focal length, such as 35 mm, and tells you where the lens stopped.',
        studio: {
            where: ['In the sidebar, under Lens, type a focal length in Zoom to and press Return.'],
            say: ['Zoom to 35 millimetres'],
        },
        ask: 'Zoom to 35 millimetres',
        input: { focalLengthMillimetres: 35 },
        cli: ['npx darkgrade camera zoom-to 35'],
        slate: ['const focalLength = await camera.zoomTo(35)', '// 35: where the lens stopped, in millimetres'],
        inputs: { focalLengthMillimetres: 'The focal length to go to, in millimetres, such as 35.' },
        returns: 'A number: the focal length, in millimetres, where the lens stopped, read back from the camera.',
        notes: [
            'Needs a power-zoom lens that reports its focal length.',
            "Asked for a focal length past the lens's range, it stops at the end. If the lens cannot get within a millimetre of what you asked for, you get an error that says where it is.",
        ],
    },
    startZoom: {
        title: 'Start zooming',
        short: 'Zoom in or out until stopped.',
        what: 'Zooms in or out like holding the zoom rocker, until you stop it.',
        studio: {
            where: ['In the sidebar, under Lens, hold the zoom-in or zoom-out button. Let go to stop.'],
            say: ['Zoom in'],
            after: ['A spoken zoom goes a third tighter or wider, or to the end for “all the way”.'],
        },
        ask: 'Zoom in slowly',
        input: { direction: 'in', speed: 'slow' },
        mcpAfter: ['', 'The zoom runs until camera_stop_zoom, or for 10 seconds.'],
        cli: [
            '# Holds until Ctrl-C or --duration (1s or more),',
            '# then stops the zoom.',
            'npx darkgrade camera start-zoom in slow --duration 2s',
        ],
        slate: ["await camera.startZoom('in', { speed: 'slow' })", '// …later', 'await camera.stopZoom()'],
        inputs: {
            direction: '`in` zooms towards telephoto, `out` towards wide.',
            speed: 'How fast to zoom.',
        },
        notes: ['The zoom stops by itself after 10 seconds.'],
    },
    stopZoom: {
        title: 'Stop zooming',
        short: 'Stop the zoom.',
        what: 'Stops a zoom that [Start zooming](#start-zooming) began.',
        studio: { where: ['Let go of the zoom button. A spoken zoom stops by itself.'] },
        ask: 'Stop zooming',
        cli: [
            '# Rarely needed here: start-zoom stops the zoom itself',
            '# when it ends.',
            'npx darkgrade camera stop-zoom',
        ],
        slate: ['await camera.stopZoom()'],
        notes: [
            'Always allowed, even while something else is running.',
            'It returns once the lens has come to rest, which takes up to 2.5 seconds on Sony.',
        ],
    },
    takePhoto: {
        title: 'Take a photo',
        short: 'Take one photo and get its file name.',
        what: 'Takes one photo and returns once the camera has saved it, with its file name and size.',
        studio: {
            where: ['Click Take photo under the picture, or press Return. The photo is copied to your Mac too.'],
            say: ['Take a photo'],
            after: ['A photo taken by voice is copied to your Mac too.'],
        },
        ask: 'Take a photo',
        cli: ['npx darkgrade camera take-photo'],
        slate: ['const photo = await camera.takePhoto()', "// { destination: 'card', mediaId, name, sizeBytes }"],
        more: [
            {
                title: 'Get the photo on your computer',
                text: 'Ask for the photo to come to the computer too. It is still saved on the card, unless you choose `computerOnly`.',
                studio: [
                    'The Take photo button does this every time: the photo is also copied to Darkgrade Studio in your Pictures folder.',
                ],
                input: { destination: 'computer' },
                mcpAfter: [
                    '',
                    "Studio's server saves the file in Studio's download folder; your own server saves it where its saveFile says.",
                ],
                cli: [
                    "# Saved in this folder under the camera's own file name.",
                    '# --output picks another name.',
                    'npx darkgrade camera take-photo --destination computer',
                ],
                slate: [
                    "import { writeFile } from 'node:fs/promises'",
                    '',
                    "const photo = await camera.takePhoto({ destination: 'computer' })",
                    'await writeFile(photo.name, photo.data) // photo.data: the bytes',
                ],
            },
        ],
        inputs: {
            autofocus: 'Default true: focus before the shutter. False takes the photo without waiting for focus.',
            destination:
                'Default `card`. `computer` saves the photo to the card and also returns its bytes. `computerOnly` sends it to the computer without saving it to the card.',
            download:
                'Default true. False keeps every byte of the photo on the camera. Only with destination `card`.',
            rawCompression:
                '[RAW compression](/functionality/photos#raw-compression) for this photo only, put back afterwards, such as `Lossless`.',
            includeInfo:
                "Also return the camera's own description of the photo (its PTP [ObjectInfo](/slate/ptp-reference/datasets/object-info-dataset)), as `info`.",
        },
        notes: [
            'The shutter command is sent once. If the camera never confirms the photo, you get an error, never a second photo.',
            'Refused while the camera is recording.',
            'A camera in video mode is switched to photo mode for the shot, and switched back afterwards.',
            'Over MCP, Claude gets the file name and size, never the picture. To show Claude a photo, ask for its [preview](/functionality/media#preview-a-file).',
        ],
    },
    getLiveViewFrame: {
        title: 'Read a live-view frame',
        short: 'The current picture, as a JPEG.',
        what: 'Reads the picture the camera sees right now as a JPEG, with the focus boxes the camera draws on it.',
        studio: {
            where: ['The picture in the Studio window is the live view.'],
            after: ['To have Studio measure it, click the microphone and ask “Am I clipping anywhere?”'],
        },
        ask: 'What does the camera see?',
        cli: [
            'npx darkgrade camera get-live-view-frame --output frame.jpg',
            '',
            "# With the camera's on-screen display: also writes",
            '# frame-overlay.png.',
            'npx darkgrade camera get-live-view-frame --overlay \\',
            '  --output frame.jpg',
        ],
        slate: [
            'const frame = await camera.getLiveViewFrame()',
            '// frame.jpeg: the picture',
            '// frame.focusFrames: the focus boxes',
        ],
        inputs: { overlay: "Also read the camera's own on-screen display, as a picture to lay over the frame." },
        nested: ['focusFrames', 'overlay'],
        notes: [
            "It waits for the camera's next frame, so calling it in a loop never asks faster than the camera makes frames.",
            `The overlay is the camera's own on-screen display as a transparent PNG the size of its screen. Today Sony cameras offer it; Canon and Nikon do not. See ${capabilitiesLink} for whether yours does.`,
        ],
    },
    getRecordingState: {
        title: 'Recording state',
        short: 'Whether the camera is recording.',
        what: 'Tells you whether the camera is recording right now.',
        studio: {
            where: [
                'The dot in the camera pill pulses red while the camera records, and REC shows on the picture.',
                'Click the pill for the Recording row: Yes, No, Starting, Stopping, Unconfirmed, Ended or Not reported by this camera.',
            ],
            say: ['Are we recording?'],
        },
        ask: 'Are we recording?',
        cli: ['npx darkgrade camera get-recording-state'],
        slate: ['const state = await camera.getRecordingState()', "// 'idle', 'recording', …"],
        returns: '`unknown` means the camera did not say. It never counts as idle.',
    },
    startRecording: {
        title: 'Start recording',
        short: 'Start a video recording.',
        what: 'Gets the camera ready (video mode, a card to record to), starts recording, and returns once the camera says it is recording.',
        studio: {
            where: ['Click Record video under the picture, or press ⇧⌘R.'],
            say: ['Start recording'],
            after: ['A take started by voice shows REC and the Stop recording button too.'],
        },
        ask: 'Start recording',
        cli: [
            '# Records for 10 seconds, then stops and prints the clip.',
            '# Without --duration, Ctrl-C stops it.',
            'npx darkgrade camera start-recording --duration 10s',
        ],
        slate: ['await camera.startRecording()', '// …later', 'const clip = await camera.stopRecording()'],
        notes: [
            'The record command is sent once and never repeated.',
            "Sound is recorded as [Audio recording](#audio-recording), or the camera's own menu, left it.",
            'On the CLI the command stays in the foreground for the whole take: see [Commands that hold](/cli/output#commands-that-hold).',
        ],
    },
    stopRecording: {
        title: 'Stop recording',
        short: 'Stop and get the finished clip.',
        what: 'Stops the recording, waits until the finished clip is on the card, puts the camera back as it was, and gives you the clip.',
        studio: {
            where: ['Click Stop recording under the picture, or press ⇧⌘R.'],
            say: ['Cut'],
            after: ['Either one also ends a take started by voice, by an AI app or on the camera itself.'],
        },
        ask: 'Stop recording',
        cli: [
            '# Only for a recording started elsewhere:',
            '# start-recording stops its own.',
            'npx darkgrade camera stop-recording',
        ],
        slate: ['const clip = await camera.stopRecording()', '// { mediaId, name, sizeBytes }'],
        notes: [
            'Always allowed, even while something else is running.',
            'If the camera stopped but no new clip appeared on the card, you get an error ([`CameraClipNotFoundError`](/slate/reference/errors#cameraclipnotfounderror) in Slate).',
        ],
    },
    getCardStatus: {
        title: 'Card space',
        short: 'Free space, photos and recording time left.',
        what: 'For each card slot: the free space, how many photos still fit and how much recording time is left, as the camera reports them now.',
        studio: {
            where: ['The camera pill shows the space left on the card. Click it for the photos and video that still fit.'],
            say: ['How much space is left?'],
        },
        ask: 'How much space is left on the card?',
        cli: ['npx darkgrade camera get-card-status'],
        slate: ['const cards = await camera.getCardStatus()', '// one entry per card slot'],
    },
    listMedia: {
        title: 'List photos and clips',
        short: 'The photos and clips on the card, newest first.',
        what: 'Lists the photos and clips on the card, newest first. Each has an id that the preview and the download take.',
        studio: {
            where: ['In the sidebar, open Card to see the files on the card. Type in its search box to find a file by name, type or date.'],
            say: ["What's on the card?"],
        },
        ask: "What's on the card?",
        cli: ['npx darkgrade camera list-media --json'],
        slate: ['const items = await camera.listMedia() // newest first'],
        notes: [
            'An id stays the same after a reconnect, for as long as the file is on the card.',
            'The first list on a full card can be slow, because some cameras describe each file separately.',
        ],
    },
    getMediaPreview: {
        title: 'Preview a file',
        short: 'A small JPEG of a photo or clip.',
        what: 'Gets a JPEG picture of a photo or clip on the card: a small thumbnail, or a larger preview where the camera has one.',
        studio: { where: ['In the sidebar, open Card and click a file to see it large.'] },
        ask: 'Show me the last photo',
        mcpBefore: ['→ camera_list_media {}', '  then, with the id of the newest item:'],
        input: { id: '…', size: 'preview' },
        cli: [
            listMediaId,
            'npx darkgrade camera get-media-preview "$ID" --size preview \\',
            '  --output preview.jpg',
        ],
        slate: [
            'const [item] = await camera.listMedia() // newest first',
            "const jpeg = await camera.getMediaPreview(item.id, 'preview')",
        ],
        inputs: {
            id: 'The id of a file, from [List photos and clips](#list-photos-and-clips).',
            size: 'Default `thumbnail`. `preview` is a larger JPEG. Each file in the list says which sizes it has, as `previews`.',
        },
        returns:
            "The JPEG's bytes in Slate. The CLI saves them as `<name>-preview.jpg` unless `--output` names one, and MCP shows Claude the picture.",
    },
    downloadMedia: {
        title: 'Download a file',
        short: 'Copy a photo or clip off the card.',
        what: 'Copies a photo or clip off the card to your computer. Nothing on the card is deleted or changed.',
        studio: {
            where: [
                'In the sidebar, open Card, hover over a file and click its download arrow.',
                'To copy several, tick their checkboxes and click Download. Download all copies every file, and Download results the files a search found.',
                'A download shows how much has arrived and the time left, with Cancel.',
                'Files go to the folder named at the bottom of Card: Darkgrade Studio in your Pictures folder, unless you change it.',
            ],
        },
        ask: 'Download the last clip',
        mcpBefore: ['→ camera_list_media {}', '  then, with the id of the newest item:'],
        input: { id: '…' },
        mcpAfter: ['', "Claude gets the file's name and size, not the file."],
        cli: [
            listMediaId,
            '# Without --output, it is saved under its name on the card.',
            'npx darkgrade camera download-media "$ID" --output clip.mp4',
        ],
        slate: [
            "import { writeFile } from 'node:fs/promises'",
            '',
            'const [item] = await camera.listMedia() // newest first',
            'const bytes = await camera.downloadMedia(item.id)',
            'await writeFile(item.name, bytes)',
        ],
        more: [
            {
                title: 'Progress and cancel',
                text: 'Slate reports progress as the file arrives and can cancel part-way. MCP and the CLI run a download to the end.',
                slate: [
                    'const controller = new AbortController()',
                    'const bytes = await camera.downloadMedia(item.id, {',
                    '    onProgress: (received, total) => console.log(received, total),',
                    '    signal: controller.signal, // controller.abort() cancels',
                    '})',
                ],
            },
            {
                title: 'Stream a large file',
                text: 'With `onChunk`, Slate hands the file over part by part instead of returning it, so a long clip is never held in memory. Slate waits for your handler before it asks the camera for the next part.',
                slate: [
                    "import { appendFile } from 'node:fs/promises'",
                    '',
                    'await camera.downloadMedia(item.id, {',
                    '    // Parts arrive in file order, each after the last was written.',
                    '    onChunk: chunk => appendFile(item.name, chunk),',
                    '})',
                ],
            },
        ],
        inputs: { id: 'The id of a file, from [List photos and clips](#list-photos-and-clips).' },
        slateInputs: [
            {
                name: 'onProgress',
                type: '(receivedBytes, totalBytes) => void',
                description: 'Called after each part of the file arrives.',
            },
            { name: 'signal', type: 'AbortSignal', description: 'Cancels the download between parts.' },
            {
                name: 'onChunk',
                type: '(chunk, offsetBytes) => void | Promise<void>',
                description:
                    'Streams the file instead of returning it. Called with each part in file order, about 10 MB each; `offsetBytes` is where the part starts in the file. Slate waits for it before reading the next part, and the returned data is then empty. If it throws, the download stops between parts and rejects with an error whose `cause` is what it threw.',
            },
        ],
        returns:
            "The file's bytes in Slate, or an empty array when `onChunk` streamed them. The CLI saves them under the file's own name on the card, unless `--output` names a file. When the card cannot be listed, the name is `<id>-download` (`<id>-download.jpg` for a JPEG).",
        notes: [
            "Over MCP the file is not sent to Claude. Studio's server saves it in Studio's download folder, `darkgrade mcp` in `Pictures/Darkgrade` in your home folder, and your own server where its [`saveFile`](/ai/server#save-photos-and-downloads) says. The reply names the path.",
        ],
    },
    getBattery: {
        title: 'Battery',
        short: 'Charge, minutes left and power source.',
        what: 'Reads the battery level, the minutes the camera expects to last, and whether it runs on battery, USB or mains power.',
        studio: {
            where: ['The camera pill shows the battery. Click it for the time left.'],
            say: ["How's the battery?"],
        },
        ask: "How's the battery?",
        cli: ['npx darkgrade camera get-battery'],
        slate: ['const battery = await camera.getBattery()', '// { percent, level, minutesRemaining, powerSource }'],
        notes: ['A field the camera does not report is left out, never guessed.'],
        see: ['[Will the battery last the take?](/slate/guides/preflight#battery)'],
    },
    getOverheating: {
        title: 'Overheating',
        short: 'Whether the camera is heating up.',
        what: 'Reads whether the camera is warm (heating up) or hot (about to stop or turn off).',
        studio: {
            where: ['The camera pill warns when the camera warms up.'],
            say: ['Is the camera overheating?'],
        },
        ask: 'Is the camera overheating?',
        cli: ['npx darkgrade camera get-overheating'],
        slate: ['const { level } = await camera.getOverheating()', "// 'normal' | 'warm' | 'hot'"],
        notes: ['Sony and Canon report it; a Nikon in live view, or with it off only when too hot to start it.'],
    },
    setClock: {
        title: 'Set the clock',
        short: "Set the camera's date and time.",
        what: "Sets the camera's date and time, to now unless you give a time, so file dates line up with your computer's.",
        studio: {
            where: ["Studio sets the camera's clock from your Mac when it connects, then once an hour."],
        },
        ask: "Set the camera's clock",
        cli: [
            'npx darkgrade camera set-clock',
            '',
            '# or a time of your own',
            'npx darkgrade camera set-clock --moment 2026-12-03T09:00:00',
        ],
        slate: ['await camera.setClock() // now', "await camera.setClock(new Date('2026-12-03T09:00:00'))"],
        inputs: {
            moment: 'The date and time to set. Now when left out. A `Date` in Slate; ISO 8601 text, such as `2026-12-03T09:00:00`, in MCP and on the CLI.',
        },
    },
}

/** A section written by hand: something Camera has that is not an operation. */
interface CustomSection {
    title: string
    short: string
    body: string[]
}

const eventsCli = ['# Prints a line per event until Ctrl-C or --duration.', 'npx darkgrade camera watch --json']
const eventsSlate = [
    "const onMedia = () => console.log('a new photo or clip')",
    "camera.on('mediaAdded', onMedia)",
    "camera.on('settingsChanged', () => console.log('a setting changed'))",
    '',
    "camera.off('mediaAdded', onMedia)",
]

const eventsSection: CustomSection = {
    title: 'Events',
    short: 'Hear when a setting changes or a file lands.',
    body: [
        'The camera says when a setting changes on it, for example when someone turns a dial, and when a new photo or clip lands on the card. An event says that something changed, not what: read the settings or the file list again to find out.',
        '',
        tabs({
            studio: ['Studio updates by itself when a setting changes on the camera, and lists new photos and clips as they land.'],
            mcp: ['There is no tool for events. Read the camera again:', '', '→ camera_get_capabilities {}', '→ camera_list_media {}'],
            cli: eventsCli,
            slate: eventsSlate,
        }),
        '',
        '| Event | Means |',
        '| --- | --- |',
        '| `settingsChanged` | A setting changed on the camera. |',
        '| `mediaAdded` | A new photo or clip is on the card. |',
        '',
        'Slate reference: [`on`](/slate/getting_started/camera#on) · [`off`](/slate/getting_started/camera#off) · [Events guide](/slate/guides/events) · [`watch` on the CLI](/cli/output#watch-for-events)',
    ],
}

interface Category {
    slug: string
    /** The page's heading: its name, then the task where the name alone shares no word with `seoTitle`. */
    title: string
    /** The short name: the sidebar, the last breadcrumb step and this category's heading in the two references. */
    sidebar?: string
    /** The page's title in search results: the task in the words people search. */
    seoTitle: string
    description: string
    intro: string
    operations?: string[]
    settings?: ControlId[]
    /** Hand-written sections, each after the operation it names. */
    custom?: { after: string; section: CustomSection }[]
}

const categories: Category[] = [
    {
        slug: 'connection',
        title: 'Connect and read capabilities',
        seoTitle: 'Connect a camera to your computer and read what it can do',
        sidebar: 'Connection',
        description:
            'Find a Sony, Canon or Nikon camera attached to your computer, open it, read what it can do right now, set any setting by id, and recover it.',
        intro: 'Remote control starts here: find the Sony, Canon or Nikon camera attached to your computer, open it, and ask what it offers. What a camera can do depends on its model, its mode and its lens, so read [What the camera can do](#what-the-camera-can-do) before changing anything.',
        operations: ['discover', 'connect', 'getInfo', 'getCapabilities', 'setControl', 'recover', 'disconnect'],
        custom: [{ after: 'disconnect', section: eventsSection }],
    },
    {
        slug: 'exposure',
        title: 'Exposure: shutter speed, aperture and ISO',
        sidebar: 'Exposure',
        seoTitle: 'Set shutter speed, aperture and ISO from your computer',
        description:
            'Set shutter speed, aperture, ISO, exposure mode, compensation and metering on a Sony, Canon or Nikon camera, with the MCP tool, CLI command and Slate method.',
        intro: 'Set and read shutter speed, aperture, ISO and the modes around them from your computer. Values are written the same on Sony, Canon and Nikon: `1/250`, `f/2.8`, `ISO 800`.',
        settings: ['exposureMode', 'shutterSpeed', 'aperture', 'iso', 'isoControlMode', 'exposureCompensation', 'meteringMode'],
    },
    {
        slug: 'focus',
        title: 'Focus: autofocus and manual focus',
        sidebar: 'Focus',
        seoTitle: 'Autofocus and manual focus from your computer',
        description:
            'Autofocus a Sony, Canon or Nikon camera from your computer, focus on a point in the frame, nudge manual focus, and set focus mode, area and subject detection.',
        intro: 'Focus a Sony, Canon or Nikon camera from your computer: autofocus once or on a point, move manual focus a step at a time, and choose how the camera finds and follows a subject.',
        operations: ['autofocus', 'setFocusPoint', 'resetFocusPoint', 'nudgeFocus'],
        settings: ['focusMode', 'focusArea', 'subjectDetection', 'detectionSubject', 'eyeSelection', 'continuousAutofocus', 'cameraFocusView'],
    },
    {
        slug: 'zoom',
        title: 'Zoom and stabilisation',
        seoTitle: 'Power zoom and image stabilisation from your computer',
        sidebar: 'Zoom and stabilisation',
        description:
            'Zoom a power-zoom lens on a Sony, Canon or Nikon camera from your computer, to a focal length or like a zoom rocker, and set digital zoom and stabilisation.',
        intro: `Zoom a Sony, Canon or Nikon camera from your computer. Zooming needs a [power-zoom lens](/overview/glossary#power-zoom): see ${capabilitiesLink} for whether zoom is available. Digital zoom and stabilisation are settings, set like any other.`,
        operations: ['zoomTo', 'startZoom', 'stopZoom'],
        settings: ['digitalZoom', 'imageStabilization'],
    },
    {
        slug: 'photos',
        title: 'Photos: take a photo from your computer',
        sidebar: 'Photos',
        seoTitle: 'Take a photo from your computer (tethered capture)',
        description:
            'Take a photo on a Sony, Canon or Nikon camera from your computer, to the card or the computer, and set drive mode, shutter type, flash, format and quality.',
        intro: 'Take a photo on a Sony, Canon or Nikon camera from your computer and get its file name back once the camera has saved it. This is tethered shooting: the computer fires the shutter and can receive the file. The settings below decide what the file is.',
        operations: ['takePhoto'],
        settings: [
            'driveMode',
            'shutterType',
            'silentShooting',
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
        seoTitle: 'Camera live view on your computer',
        description:
            'Read the live view of a Sony, Canon or Nikon camera on your computer as JPEG frames, with its focus frames and on-screen display, and set live-view quality.',
        intro: 'Live view is what a Sony, Canon or Nikon camera sees right now, sent to your computer one JPEG at a time: for a monitor, a focus aid, or an AI model that looks at the shot.',
        operations: ['getLiveViewFrame'],
        settings: ['liveViewQuality'],
    },
    {
        slug: 'video',
        title: 'Video: start and stop recording from your computer',
        sidebar: 'Video',
        seoTitle: 'Start and stop camera video recording from your computer',
        description:
            'Start and stop video recording on a Sony, Canon or Nikon camera from your computer, with the clip confirmed on the card, and set format, frame rate and sound.',
        intro: 'Start a recording on a Sony, Canon or Nikon camera from your computer, stop it, and get the finished clip from the card. The settings below decide what is recorded.',
        operations: ['startRecording', 'stopRecording', 'getRecordingState'],
        settings: [
            'photoVideoMode',
            'videoFormat',
            'videoQuality',
            'frameRate',
            'audioRecording',
            'audioLevel',
            'microphoneLevelMode',
            'windFilter',
            'digitalStabilization',
        ],
    },
    {
        slug: 'color',
        title: 'Colour and look: white balance and picture style',
        sidebar: 'Colour and look',
        seoTitle: 'Set white balance and picture style from your computer',
        description:
            'Set white balance, colour temperature in Kelvin, the look (picture style, picture control, creative look) and picture profile on a Sony, Canon or Nikon camera.',
        intro: 'Set the colour of a Sony, Canon or Nikon camera from your computer: white balance sets the colour of the light; the look and the picture profile set how the camera renders colour and contrast.',
        settings: ['whiteBalance', 'colorTemperature', 'pictureStyle', 'pictureProfile', 'colorMode'],
    },
    {
        slug: 'media',
        title: 'Card and files',
        seoTitle: "List and download files from the camera's card",
        description:
            'Read free space per card slot on a Sony, Canon or Nikon camera, list its photos and clips, preview one and download it. Nothing on the card is changed.',
        intro: 'See how much space the card in a Sony, Canon or Nikon camera has, list the photos and clips on it, look at one, and copy it to your computer. Nothing on the card is ever deleted or changed.',
        operations: ['getCardStatus', 'listMedia', 'getMediaPreview', 'downloadMedia'],
    },
    {
        slug: 'power',
        title: 'Battery and clock',
        seoTitle: 'Read camera battery level and set its clock',
        description:
            'Read the battery level, minutes left and power source of a Sony, Canon or Nikon camera from your computer, and set its date and time.',
        intro: "What powers a Sony, Canon or Nikon camera and how long it will last, whether it is overheating, and the camera's clock, read and set from your computer.",
        operations: ['getBattery', 'getOverheating', 'setClock'],
    },
]

/**
 * A setting's entry in Slate's settings reference: the page of the area that shows it here
 * (`/slate/reference/settings-` and this category's slug; generate-slate-reference.ts writes those pages from
 * this table), at the setting's label.
 */
function settingReference(id: ControlId): string {
    const category = categories.find(c => c.settings?.includes(id))
    if (!category) throw new Error(`The setting ${id} is on no Functionality page`)
    return `/slate/reference/settings-${category.slug}#${slug(cameraControlDefinitions[id].label)}`
}

const settingsIntro = `Your camera takes only the values it offers right now and refuses the rest: ${capabilitiesLink} lists them. Every change answers with the value the camera reports afterwards, so you know it took.`
const readingNote =
    "Each example has a tab per product. Pick yours once and every example follows. In Studio, the microphone that starts [voice](/studio/voice) is under the picture. MCP tabs show the tool Claude calls on Studio; on [your own server](/ai/server#what-differs-from-studio) the tools also take `camera`. Each CLI command opens the camera, does one thing and closes it."

// ------------------------------------------------------------------------- field descriptions the source lacks

/** Descriptions for result fields, by `Type.field` then by field name; these win over the doc comment. */
const fieldDocs: Record<string, string> = {
    'CameraCapabilities.inspector':
        'For an app that draws a settings panel: the settings and actions to show, section by section, in order.',
    'CameraCapabilities.shortcuts':
        'The setting behind a dedicated button of such a panel: `previewQuality` is the id of the live-view quality setting.',
    'CameraCapabilities.shortcutLabels': "Short labels for that button's values, such as `HQ`. They add no values.",
    'CameraCapabilities.groups':
        'The settings the camera reports, grouped and ordered for display. Being listed does not make a setting writable.',
    vendorId: 'The USB vendor id.',
    productId: 'The USB product id.',
    'DiscoveredCamera.serialNumber': 'The USB serial number, when the device reports one.',
    'DiscoveredCamera.manufacturer': 'The make, as the device reports it over USB.',
    'DiscoveredCamera.model': 'The model, as the device reports it over USB.',
    firmware: 'The firmware version, as the camera reports it.',
    'CameraInfo.lensMount': 'The lens mount (E, A, Z, F, RF), for model families whose name gives it.',
    'CameraInfo.connection': '`ip` is a network connection over Wi-Fi or Ethernet; `wifi` is a camera maker’s own Wi-Fi link.',
    observedAt: 'When this was read, in milliseconds since 1970.',
    'CameraCapabilities.controls':
        'Each setting the camera reports now, by id: its value, the values it accepts and whether it can be changed.',
    advertisedOperations: 'The raw operation codes the camera lists, for diagnostics; null when it lists none.',
    'CameraCapabilities.lens': 'The lens on the camera; left out when the camera reports nothing about it.',
    'CameraCapabilities.operations': 'Each operation, whether it can run right now, and the reason when it cannot.',
    'CameraLens.name': "The lens's name; null when the camera does not report it.",
    'CameraLens.focalLengthMillimetres': 'The focal length now, in millimetres; null when the camera does not report it.',
    'CameraControlState.id': "The setting's id, such as `iso`.",
    label: "The setting's name for people, such as `ISO`.",
    aliases: 'Other words for the setting, for search.',
    'CameraControlState.source': 'The camera property behind the setting, for diagnostics.',
    'CameraControlState.value':
        'The current value. Left out when the setting does not apply right now, such as colour temperature under a white balance preset.',
    allowedValues: 'The values the camera accepts right now.',
    'CameraControlState.writable': 'False when the camera reports the setting as read-only.',
    enabled: 'False when the setting does not apply in the current mode.',
    range: 'For numeric settings: the minimum, maximum and step.',
    exposureTime: 'For shutter speed: the value as a duration or an angle, in numbers.',
    unrecognized: 'Values the camera reported that have no name yet. They are never writable.',
    'CameraRecoveryReport.recovered': 'True when the camera answered again after one of the steps.',
    needsPhysicalAction: 'True when software could not bring the camera back: unplug it, or turn it off and on.',
    steps: 'Each recovery step tried, in order, and whether it worked.',
    'CameraRecoveryReport.durationMilliseconds': 'How long recovery took.',
    identity: 'The camera that answered, when one did: its make, model and firmware.',
    'CameraRecoveryStep.step':
        '`enumerate`: waiting for the camera on USB. `session`: a fresh connection. `device-reset`: a camera reset. `port-reset`: a USB port reset.',
    'CameraRecoveryStep.ok': 'Whether the camera answered after this step.',
    'CameraRecoveryStep.durationMilliseconds': 'How long the step took.',
    'CameraRecoveryStep.detail': 'Why the step failed, when it did.',
    destination: 'Where the photo went.',
    'Photo.mediaId':
        "The photo's id on the card, the same one [the file list](/functionality/media#list-photos-and-clips) gives it. Left out for `computerOnly`, and on a camera that cannot list its card.",
    'Photo.sizeBytes': 'The size of the file, in bytes.',
    'Photo.info':
        "With `includeInfo`: the camera's own description of the photo, a PTP [ObjectInfo](/slate/ptp-reference/datasets/object-info-dataset).",
    data: "The photo's bytes, for `computer` and `computerOnly`.",
    focusFrames: "The camera's focus, face and tracking boxes; empty when it draws none.",
    'FocusFrame.kind': "What the box marks: the camera's focus area, a detected face, or a tracked subject.",
    centerX: 'The centre of the box, from 0 (left) to 1 (right).',
    centerY: 'The centre of the box, from 0 (top) to 1 (bottom).',
    'FocusFrame.width': 'The width of the box, as a fraction of the picture.',
    'FocusFrame.height': 'The height of the box, as a fraction of the picture.',
    'Clip.mediaId':
        "The clip's id on the card, the same one [the file list](/functionality/media#list-photos-and-clips) gives it.",
    'Clip.sizeBytes': 'The size of the clip, in bytes; left out when the camera cannot state it (over 4 GiB).',
    'CardStatus.slot': 'The card slot: 1 for the first.',
    capacityBytes: 'The size of the card, in bytes.',
    freeBytes: 'The space left, in bytes.',
    photosRemaining: 'How many photos still fit at the current format.',
    recordingSecondsRemaining: 'The recording time left, in seconds, at the current video settings.',
    'MediaItem.id': 'The id that the preview and the download take. It stays the same after a reconnect.',
    'MediaItem.kind': 'Whether the file is a photo, a clip, or something else.',
    'MediaItem.slot': 'The card slot the file is in: 1 for the first.',
    'MediaItem.sizeBytes': 'The size of the file, in bytes.',
    'MediaItem.capturedAt': "When it was taken, in the camera's local time, such as `2026-11-24T14:05:09`.",
    widthPixels: 'The width of the picture, in pixels.',
    heightPixels: 'The height of the picture, in pixels.',
    'MediaItem.previews': 'The preview sizes this file has: `thumbnail`, `preview`, or both.',
    'Battery.minutesRemaining': "The camera's own estimate of the minutes left.",
    'Battery.powerSource': 'What powers the camera; `unknown` unless the camera says.',
    batteryPresent: 'Whether a battery is in the camera, when the camera reports it.',
}

/** Types too long to read in a table, by `Type.field`. */
const fieldTypes: Record<string, string> = {
    'CameraCapabilities.controls': 'object, by setting id',
    'CameraCapabilities.operations': 'object, by operation name',
    'CameraControlState.source': '{ name, code, protocol }',
    'CameraControlState.range': '{ minimum, maximum, step }',
    'CameraControlState.unrecognized': '{ value?, choices? }',
    'CameraRecoveryReport.identity': '{ manufacturer, model, firmware }',
}

// ---------------------------------------------------------------------------------- Slate's own declarations

const byName = new Map(cameraOperations.map(o => [o.name, o]))
const terms = new Map(cameraVocabulary().map(t => [t.name, t]))
const quote = (value: string | number | boolean) =>
    typeof value === 'string' ? `'${value.replace(/'/g, "\\'")}'` : String(value)
const shell = (value: string | number | boolean) =>
    typeof value === 'string' && /[^\w./:+-]/.test(value) ? `'${value}'` : String(value)
const cell = (text: string) => text.replace(/\|/g, '\\|').replace(/\n/g, ' ')
const chips = (values: readonly string[]) => values.map(v => `\`${cell(v)}\``).join(' ')

const untypedSlate = (id: UntypedControlId): string[] => [
    `const state = await camera.setControl(${quote(id)}, ${quote(untypedSettings[id].value)})`,
    `console.log(state.value) // ${quote(untypedSettings[id].value)}`,
]

const settingSlate = (id: TypedControlId): string[] => {
    const example = settings[id]
    const read = `const ${id} = await camera.get${pascal(id)}()`
    const comment = `// ${quote(example.value)}`
    return [
        ...(example.before ? [`await camera.set${pascal(example.before.id)}(${quote(example.before.value)})`] : []),
        `await camera.set${pascal(id)}(${quote(example.value)})`,
        ...(`${read} ${comment}`.length < 76 ? [`${read} ${comment}`] : [read, comment]),
    ]
}

/** Every Slate snippet on the pages, for the type checker: a wrong value or method name fails the run. */
const snippets: { where: string; lines: string[] }[] = [
    ...Object.entries(operations).flatMap(([name, example]) => [
        { where: name, lines: example.slate },
        ...(example.more ?? []).flatMap(extra =>
            extra.slate ? [{ where: `${name}: ${extra.title}`, lines: [...leadIn(example.slate, extra.slate), ...extra.slate] }] : []
        ),
    ]),
    ...(Object.keys(settings) as TypedControlId[]).map(id => ({ where: id, lines: settingSlate(id) })),
    ...(Object.keys(untypedSettings) as UntypedControlId[]).map(id => ({ where: id, lines: untypedSlate(id) })),
    { where: 'events', lines: eventsSlate },
]

/** A follow-up snippet reuses names the main one made (`item`); the checker gets those lines first. */
function leadIn(main: string[], extra: string[]): string[] {
    return main.filter(line => /^const \[?item\]? = /.test(line) && !extra.some(other => other === line))
}

const snippetFile = join(slate, 'src/__functionality-snippets.ts')
const snippetText = [
    "import { Camera } from '@camera/index'",
    "import { appendFile, writeFile } from 'node:fs/promises'",
    ...snippets.map(({ lines }, index) => {
        const body = lines.filter(line => !line.startsWith('import '))
        const own = body.some(line => line.includes('new Camera()'))
        return `export async function snippet${index}(${own ? '' : 'camera: Camera'}) {\n${body.join('\n')}\n}`
    }),
].join('\n')

const parsed = ts.getParsedCommandLineOfConfigFile(
    join(slate, 'tsconfig.json'),
    {},
    { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => {} }
)
if (!parsed) throw new Error('Cannot read Slate tsconfig')
const cameraFile = join(slate, 'src/camera/index.ts')
const options = { ...parsed.options, noEmit: true }
const host = ts.createCompilerHost(options)
const readSource = host.getSourceFile.bind(host)
host.getSourceFile = (fileName, languageVersion, ...rest) =>
    fileName === snippetFile
        ? ts.createSourceFile(fileName, snippetText, languageVersion, true)
        : readSource(fileName, languageVersion, ...rest)
const fileExists = host.fileExists.bind(host)
host.fileExists = fileName => fileName === snippetFile || fileExists(fileName)
const program = ts.createProgram([cameraFile, snippetFile], options, host)
const checker = program.getTypeChecker()

{
    // Unused names are how examples read (`const photo = …` with nothing after it), so those are not errors here.
    const unused = new Set([6133, 6192, 6196, 6198])
    const source = program.getSourceFile(snippetFile)!
    const problems = program.getSemanticDiagnostics(source).filter(d => !unused.has(d.code))
    if (problems.length) {
        const starts = snippets.map((_, index) => snippetText.indexOf(`function snippet${index}(`))
        const report = problems.map(problem => {
            const index = starts.findLastIndex(start => start <= (problem.start ?? 0))
            return `${snippets[index]?.where}: ${ts.flattenDiagnosticMessageText(problem.messageText, ' ')}`
        })
        throw new Error(`A Slate example does not type-check:\n${report.join('\n')}`)
    }
}

const camera = program
    .getSourceFile(cameraFile)
    ?.statements.find((s): s is ts.ClassDeclaration => ts.isClassDeclaration(s) && s.name?.text === 'Camera')
if (!camera) throw new Error('No Camera class')
const instance = checker.getTypeAtLocation(camera)
const statics = checker.getTypeOfSymbolAtLocation(checker.getSymbolAtLocation(camera.name!)!, camera)

const tidy = (text: string) =>
    text
        .replace(/import\("[^"]+"\)\./g, '')
        .replace(/Uint8Array<ArrayBufferLike>/g, 'Uint8Array')
        .replace(/\s+/g, ' ')
        .trim()
const flat = (text: string) => text.replace(/\s+/g, ' ').trim()
const docOf = (symbol: ts.Symbol) => flat(ts.displayPartsToString(symbol.getDocumentationComment(checker)))

/** The members of a union as written, never cut inside `<…>`, `{…}` or `(…)`. */
function unionParts(text: string): string[] {
    const parts: string[] = []
    let depth = 0
    let current = ''
    for (const character of text) {
        if ('<{(['.includes(character)) depth++
        if ('>})]'.includes(character)) depth--
        if (character === '|' && depth === 0) {
            parts.push(current.trim())
            current = ''
        } else current += character
    }
    parts.push(current.trim())
    return parts.filter(Boolean)
}

/** A type as its declaration wrote it, so unions keep their order (`'empty' | 'low' | …`). */
function declaredType(symbol: ts.Symbol, fallback: ts.Type): string {
    const declaration = symbol.declarations?.find(
        (d): d is ts.PropertySignature | ts.PropertyDeclaration => (ts.isPropertySignature(d) || ts.isPropertyDeclaration(d)) && !!d.type
    )
    return tidy(
        declaration?.type?.getText() ??
            checker.typeToString(fallback, camera, ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.UseAliasDefinedOutsideCurrentScope)
    )
}

interface Field {
    name: string
    types: string[]
    doc: string
    optional: boolean
}

/** The fields of an object type (or of each member of a union of them), described. */
function fieldsOf(type: ts.Type, owner: string): Field[] {
    const members = (type.isUnion() ? type.types : [type]).filter(member => member.flags & ts.TypeFlags.Object)
    const fields = new Map<string, Field & { seen: number }>()
    for (const member of members)
        for (const property of checker.getPropertiesOfType(member)) {
            const field = fields.get(property.name) ?? { name: property.name, types: [], doc: '', optional: false, seen: 0 }
            field.seen++
            const propertyType = checker.getTypeOfSymbolAtLocation(property, camera!)
            for (const part of unionParts(declaredType(property, propertyType)))
                if (part === 'undefined') field.optional = true
                else if (!field.types.includes(part)) field.types.push(part)
            if (property.flags & ts.SymbolFlags.Optional) field.optional = true
            field.doc ||= docOf(property)
            fields.set(property.name, field)
        }
    return [...fields.values()].map(field => {
        const doc = fieldDocs[`${owner}.${field.name}`] ?? fieldDocs[field.name] ?? field.doc
        if (!doc) throw new Error(`No description for ${owner}.${field.name}: add one to fieldDocs`)
        return { name: field.name, types: field.types, doc, optional: field.optional || field.seen < members.length }
    })
}

interface Declared {
    /** The result's type by name (`CameraInfo`, `MediaItem[]`), or `void`. */
    returns: string
    /** The object the fields belong to; for a list, its entries. */
    owner: string
    list: boolean
    type: ts.Type
    fields: Field[]
    /** For a result that is one of a few words: the words, in declaration order. */
    literals: string[]
}

function declared(name: string, isStatic = false): Declared {
    const symbol = (isStatic ? statics : instance).getProperty(name)
    if (!symbol) throw new Error(`Camera has no ${name}`)
    const signatures = checker.getSignaturesOfType(checker.getTypeOfSymbolAtLocation(symbol, camera!), ts.SignatureKind.Call)
    // The last signature is the widest overload (`takePhoto(options?): Promise<Photo>`).
    const result = signatures[signatures.length - 1]!.getReturnType()
    const type = checker.getPromisedTypeOfPromise(result) ?? result
    const returns = tidy(
        checker.typeToString(type, camera, ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.UseAliasDefinedOutsideCurrentScope)
    )
    const list = checker.isArrayType(type)
    const element = list ? checker.getTypeArguments(type as ts.TypeReference)[0]! : type
    const owner = returns.replace(/\[\]$/, '')
    const bytes = ['Uint8Array', 'Date'].includes(element.getSymbol()?.name ?? '')
    const members = element.isUnion() ? element.types : [element]
    const literals = members.every(member => member.isStringLiteral())
        ? unionParts(
              tidy((element.aliasSymbol?.declarations?.[0] as ts.TypeAliasDeclaration | undefined)?.type.getText() ?? '')
          ).map(part => part.replace(/^'|'$/g, ''))
        : []
    const fields = bytes || literals.length ? [] : fieldsOf(element, owner)
    return { returns, owner, list, type: element, fields, literals }
}

/** The type of one field of a result, for its own table: `FocusFrame` from `focusFrames: FocusFrame[]`. */
function nestedFields(found: Declared, field: string): { owner: string; fields: Field[] } {
    const members = (found.type.isUnion() ? found.type.types : [found.type]).filter(member => member.flags & ts.TypeFlags.Object)
    const property = members.map(member => member.getProperty(field)).find(Boolean)
    if (!property) throw new Error(`${found.owner} has no field ${field}`)
    let type = checker.getNonNullableType(checker.getTypeOfSymbolAtLocation(property, camera!))
    if (checker.isArrayType(type)) type = checker.getTypeArguments(type as ts.TypeReference)[0]!
    const owner = tidy(checker.typeToString(type, camera, ts.TypeFormatFlags.UseAliasDefinedOutsideCurrentScope))
    return { owner, fields: fieldsOf(type, owner) }
}

// ------------------------------------------------------------------------------------- values of a setting

/** Every value a setting's setter accepts, from its type: the named ones, and the patterns (`ISO <number>`). */
function valuesOf(id: TypedControlId): { named: string[]; patterns: string[]; accepts: (value: string | number) => boolean } {
    const symbol = instance.getProperty(`set${pascal(id)}`)!
    const signature = checker.getSignaturesOfType(checker.getTypeOfSymbolAtLocation(symbol, camera!), ts.SignatureKind.Call).at(-1)!
    const type = checker.getTypeOfSymbolAtLocation(signature.parameters[0]!, camera!)
    const members = type.isUnion() ? type.types : [type]
    const named = members.filter(m => m.isStringLiteral()).map(m => (m as ts.StringLiteralType).value)
    const templates = members
        .filter(m => !m.isStringLiteral() && !(m.flags & (ts.TypeFlags.Object | ts.TypeFlags.Number)))
        .map(m =>
            checker
                .typeToString(m, undefined, ts.TypeFormatFlags.NoTruncation)
                .replace(/^`|`$/g, '')
                .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
        )
    const matchers = templates.map(
        template =>
            new RegExp(
                `^${template
                    .split(/(\$\{number\}|\$\{string\})/)
                    .map(part =>
                        part === '${number}' ? '\\d+(\\.\\d+)?' : part === '${string}' ? '.+' : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
                    )
                    .join('')}$`
            )
    )
    const numeric = members.some(m => m.flags & ts.TypeFlags.Number)
    const patterns = templates
        .filter(template => !template.includes('unknown'))
        .map(template => template.replace(/\$\{number\}/g, '<number>').replace(/\$\{string\}/g, '<text>'))
    return {
        named,
        patterns,
        accepts: value =>
            typeof value === 'number' ? numeric : named.includes(value) || matchers.some(matcher => matcher.test(value)),
    }
}

/** Above this many named values a page shows the common ones and links to the settings reference for the rest. */
const LONGEST_VALUE_LIST = 40

function valuesBlock(id: TypedControlId): string {
    const example = settings[id]
    const { named, patterns, accepts } = valuesOf(id)
    for (const value of [example.value, ...(example.common ?? [])])
        if (!accepts(value)) throw new Error(`${id}: ${JSON.stringify(value)} is not a value set${pascal(id)} accepts`)
    const reference = settingReference(id)
    if (isNumericControl(id))
        return `**Values** ${example.explain}. See ${capabilitiesLink} for the range (minimum, maximum and step) or the list your camera takes.`
    const common = example.common ?? named.slice(0, 4)
    const explain = example.explain ? ` ${example.explain}.` : ''
    const shown = example.patterns ?? patterns
    // The common values lead, in the order a person would list them; the rest follow as the type lists them.
    const all = [...common.filter(value => named.includes(value)), ...named.filter(value => !common.includes(value))]
    const more = shown.length || named.some(value => !common.includes(value)) ? ' and more' : ''
    if (!more) return `**Values** ${chips(common)}.${explain}`
    if (named.length > LONGEST_VALUE_LIST)
        return `**Values** ${chips(common)} and more.${explain} The [settings reference](${reference}) lists all ${named.length}.`
    return [
        `**Values** ${chips(common)}${more}.${explain}`,
        '',
        `<Accordion title="All values (${named.length}${shown.length ? ', plus patterns' : ''})">`,
        '',
        ...(shown.length ? [`Written as ${chips(shown)}${all.length ? ', or one of:' : '.'}`, ''] : []),
        ...(all.length ? [chips(all), ''] : []),
        '</Accordion>',
    ].join('\n')
}

// ------------------------------------------------------------------------------------------- the four tabs

const said = (phrase: string) => `“${phrase}”`
const asked = (phrase: string) => `“${phrase.replace(/[^.?!]$/, '$&.')}”`
const microphone = 'click the microphone and'

/** `say “Focus”.` or `ask “Are we recording?”`: a question is asked, and ends the line itself. */
const spoken = (phrases: string[]) => {
    const question = phrases.every(phrase => phrase.endsWith('?'))
    return `${question ? 'ask' : 'say'} ${phrases.map(said).join(' or ')}${question ? '' : '.'}`
}

/** A Studio tab is a few sentences, one a line: where it is on screen, then what to say. */
function studioLines(tab: StudioTab): string[] {
    return [
        ...(tab.where ?? []),
        ...(tab.say ? [`${tab.where ? `Or ${microphone}` : `C${microphone.slice(1)}`} ${spoken(tab.say)}`] : []),
        ...(tab.after ?? []),
    ]
}

const json = (input: Input) => JSON.stringify(input).replace(/":/g, '": ').replace(/,"/g, ', "')
const tool = (name: string, input: Input = {}) => `→ camera_${snakeCase(name)} ${json(input)}`

/** Operations Studio runs itself, so its server offers no tool for them. */
const studioOwned = new Set(['discover', 'connect', 'disconnect', 'recover'])
/** Operations `darkgrade mcp` does itself: it holds one camera and opens it on first use. */
const hostOwned = new Set(['connect', 'disconnect'])

function mcpLines(name: string, example: Example): string[] {
    if (studioOwned.has(name))
        return [
            'Studio holds the camera itself, so its server has no tool for this. On your own server:',
            '',
            tool(name, name === 'discover' ? {} : { camera: 'main', ...example.input }),
        ]
    return [`Ask Claude: ${asked(example.ask)}`, ...(example.mcpBefore ?? []), ...(example.input || !example.mcpBefore ? [tool(name, example.input)] : []), ...(example.mcpAfter ?? [])]
}

/** One call on each product, in the order of the archetypes: Studio, MCP, CLI, Slate. A tab left out is not shown. */
function tabs(content: { studio?: string[]; mcp?: string[]; cli?: string[]; slate?: string[] }): string {
    const fence = (language: string, title: string, lines: string[] | undefined) => {
        if (!lines) return []
        // The page wraps a text fence like prose, so only code has a line limit.
        const long = language === 'text' ? undefined : lines.find(line => line.length > 75)
        if (long) throw new Error(`A code line is ${long.length} characters, over 75: ${long}`)
        return ['```' + `${language} ${title}`, ...lines, '```', '']
    }
    return [
        '<CodeGroup>',
        ...fence('text', 'Studio', content.studio),
        ...fence('text', 'MCP', content.mcp),
        ...fence('bash', 'CLI', content.cli),
        ...fence('typescript', 'Slate', content.slate),
    ]
        .slice(0, -1)
        .concat('</CodeGroup>')
        .join('\n')
}

// ----------------------------------------------------------------------- checks of the examples themselves

/** Shell words of one command line: quotes removed, `"$ID"` kept as written. */
function shellWords(line: string): string[] {
    const words: string[] = []
    for (const match of line.matchAll(/'([^']*)'|"([^"]*)"|(\S+)/g)) words.push(match[1] ?? match[2] ?? match[3]!)
    return words
}

/** Every `npx darkgrade …` line must be one the CLI's own command tree accepts, with inputs the operation takes. */
function checkCli(where: string, lines: string[]): void {
    const joined = lines
        .filter(line => !line.startsWith('#'))
        .join('\n')
        .replace(/\\\n\s*/g, '')
        .split('\n')
    for (const line of joined) {
        const start = line.indexOf('npx darkgrade ')
        if (start < 0) {
            if (line.trim()) throw new Error(`${where}: not a darkgrade command: ${line}`)
            continue
        }
        if (/<[a-z-]+>/.test(line)) throw new Error(`${where}: a placeholder would be read by the shell: ${line}`)
        const words = shellWords(line.slice(start + 'npx darkgrade '.length).split(' | ')[0]!.replace(/\)$/, ''))
        const { path, remaining } = resolveCommand(words)
        const command = path[path.length - 1]!
        if (command.commands) throw new Error(`${where}: no such command: ${line}`)
        const flags = [...(command.flags ?? []), ...globalFlags]
        const positionals: string[] = []
        const given = new Map<string, string | true>()
        for (let index = 0; index < remaining.length; index++) {
            const word = remaining[index]!
            if (!word.startsWith('-')) {
                positionals.push(word)
                continue
            }
            const flag = flags.find(candidate => word === `--${candidate.name}`)
            if (!flag) throw new Error(`${where}: ${command.name} has no flag ${word}: ${line}`)
            given.set(flag.name, flag.value ? remaining[++index]! : true)
        }
        const expected = command.arguments ?? []
        if (positionals.length > expected.length || positionals.length < expected.filter(a => a.required).length)
            throw new Error(`${where}: ${command.name} takes ${expected.length} argument(s): ${line}`)
        const operation = path[1]?.name === 'camera' ? cameraCommandOperations.get(command.name) : undefined
        if (!operation) continue
        const input: Record<string, unknown> = {}
        operation.parameters
            .filter(parameter => parameter.required)
            .forEach((parameter, index) => (input[parameter.name] = positionals[index]))
        for (const parameter of operation.parameters.filter(candidate => !candidate.required)) {
            const flag = kebabCase(parameter.name)
            if (parameter.type === 'switch') {
                if (given.has(`no-${flag}`)) input[parameter.name] = false
                else if (given.has(flag)) input[parameter.name] = true
            } else if (given.has(flag)) input[parameter.name] = given.get(flag)
        }
        readOperationInput(operation, input)
    }
}

/** An MCP example's inputs must be ones the tool takes (the `camera` of your own server aside). */
function checkTool(name: string, input: Input = {}): void {
    const operation = byName.get(name)
    if (!operation) throw new Error(`No operation ${name}`)
    const { camera: _camera, ...rest } = input
    readOperationInput(operation, rest)
}

// ---------------------------------------------------------------------------------------- inputs and results

/** Low, medium, high: the ladders people say in order, which the operation table lists default first. */
const ladders: readonly (readonly string[])[] = [
    ['slow', 'medium', 'fast'],
    ...Object.values(settings).flatMap(setting => (setting.common ? [setting.common] : [])),
]

/** A choice list in the order a person would say it, when it is one of the ladders; else as the source lists it. */
function inOrder(choices: readonly string[]): readonly string[] {
    const ladder = ladders.find(ladder => ladder.length === choices.length && choices.every(choice => ladder.includes(choice)))
    return ladder ?? choices
}

const cliSpelling = (parameter: OperationParameter) =>
    parameter.required
        ? kebabCase(parameter.name) === parameter.name
            ? ''
            : `<${kebabCase(parameter.name)}>`
        : parameter.type === 'switch'
          ? `--[no-]${kebabCase(parameter.name)}`
          : `--${kebabCase(parameter.name)}`

function typeOf(parameter: OperationParameter, name: string): string {
    if (name === 'setControl' && parameter.name === 'id') return 'a setting id'
    if (parameter.choices) return parameter.choices.length > 8 ? 'one of the values the setting lists' : chips([...inOrder(parameter.choices)])
    if (parameter.type === 'switch') return 'true or false'
    if (parameter.type === 'time') return 'a date and time'
    if (parameter.type === 'number') return 'a number'
    return name === 'setControl' && parameter.name === 'value' ? 'text or a number' : 'text'
}

function inputsBlock(name: string, example: Example): string {
    const operation = byName.get(name)!
    if (!operation.parameters.length && !example.slateInputs?.length) return ''
    const rows = operation.parameters.map(parameter => {
        const description = example.inputs?.[parameter.name] ?? parameter.description
        if (description.replace(/\W/g, '').toLowerCase() === parameter.name.toLowerCase())
            throw new Error(`${name}.${parameter.name} has a placeholder description: add one to inputs`)
        const spelling = cliSpelling(parameter)
        const first = [
            `**\`${parameter.name}\`**`,
            typeOf(parameter, name),
            parameter.required ? 'required' : '',
            spelling ? `CLI \`${spelling}\`` : '',
        ]
        return `- ${first.filter(Boolean).join(' · ')}<br/>${flatSentence(description)}`
    })
    for (const extra of example.slateInputs ?? [])
        rows.push(`- **\`${extra.name}\`** · \`${extra.type}\` · Slate only<br/>${extra.description}`)
    return ['<Accordion title="Inputs">', '', ...rows, '', '</Accordion>'].join('\n')
}

const flatSentence = (text: string) => {
    const sentence = text.trim().replace(/^[a-z]/, letter => letter.toUpperCase())
    return /[.!?)]$/.test(sentence) ? sentence : `${sentence}.`
}

/** A field's type for a reader: literal words in JSON's double quotes, long generics by a plain name. */
function fieldType(owner: string, field: Field): string {
    const plain = fieldTypes[`${owner}.${field.name}`]
    if (plain) return plain.startsWith('{') ? `\`${plain}\`` : plain
    return field.types.map(part => `\`${cell(part.replace(/^'(.*)'$/, '"$1"'))}\``).join(' ')
}

function fieldTable(owner: string, fields: Field[]): string[] {
    return fields.map(
        field => `- **\`${field.name}\`** · ${fieldType(owner, field)}${field.optional ? ' · optional' : ''}<br/>${field.doc}`
    )
}

/** The reference page that documents a type: one of the five parts of the types reference, else its index. */
const typePages = ['options', 'results', 'capabilities', 'setting-values', 'workflow'].map(part => {
    const file = join(here, `../slate/reference/types-${part}.mdx`)
    return { part, text: existsSync(file) ? readFileSync(file, 'utf8') : '' }
})
const typeLink = (name: string) => {
    const page = typePages.find(candidate => candidate.text.includes(`\n### ${name}\n`))
    return `[\`${name}\`](/slate/reference/types${page ? `-${page.part}` : ''}#${name.toLowerCase()})`
}
const asJson = (what: string) =>
    `[MCP](/ai/results#what-a-tool-returns) and the [CLI](/cli/output#json-results) return the same ${what} as JSON.`

/** What becomes of an operation's bytes on the CLI and over MCP, where the JSON holds `{ file, bytes }` instead. */
const bytesNotes: Record<string, string> = {
    takePhoto:
        "A photo sent to the computer is never inside the JSON: `data` becomes `{ file, bytes }`. The CLI saves the photo in the current folder under the camera's own file name, unless `--output` names a file. Over MCP the photo is not attached.",
    getLiveViewFrame:
        'The pictures are never inside the JSON: `jpeg` and `png` become `{ file, bytes }`. MCP attaches the frame for Claude to look at, and the overlay too when you ask for it. The CLI saves the frame as `live-view-frame.jpg` and the overlay as `live-view-overlay.png`; with `--output frame.jpg`, the overlay goes to `frame-overlay.png`.',
}

function returnsBlock(name: string, example: Example, found: Declared): string {
    if (found.returns === 'void') return ''
    const lines = ['<Accordion title="What you get back">', '']
    if (found.literals.length) {
        lines.push(`One of ${chips(found.literals)}. ${example.returns ?? ''}`.trim(), '', asJson('word'))
    } else if (!found.fields.length) {
        if (!example.returns) throw new Error(`${name} returns ${found.returns}: say what that is in returns`)
        lines.push(example.returns)
    } else {
        const what = found.list ? `a list of ${typeLink(found.owner)}` : `a ${typeLink(found.owner)}`
        const lead = name === 'discover' ? `Slate returns ${what}, and \`camera_discover\` the same fields.` : `Slate returns ${what}. ${asJson('fields')}`
        lines.push(lead, '', ...fieldTable(found.owner, found.fields))
        for (const field of example.nested ?? []) {
            const nested = nestedFields(found, field)
            lines.push('', found.fields.find(f => f.name === field)?.types.some(t => t.endsWith('[]')) ? `Each entry of \`${field}\`:` : `The fields of \`${field}\`:`, '', ...fieldTable(nested.owner, nested.fields))
        }
        if (bytesNotes[name]) lines.push('', bytesNotes[name]!)
        if (name === 'stopRecording')
            lines.push('', '`npx darkgrade camera start-recording --json` prints `{ "stopped": true, "clip": { … } }` when it ends.')
        if (example.returns) lines.push('', example.returns)
    }
    lines.push('', '</Accordion>')
    return lines.join('\n')
}

/** Other words people use for it, then where a developer reads on: one closing line a section. */
function aliasLine(name: string, title: string): string {
    const heading = title.toLowerCase()
    const aliases = (terms.get(name)?.aliases ?? []).filter(
        alias => alias.toLowerCase() !== heading && !/[a-z][A-Z]/.test(alias) && !heading.split(/\s+/).includes(alias.toLowerCase())
    )
    return aliases.length
        ? `Also called ${aliases
              .slice(0, 12)
              .map(a => `*${a}*`)
              .join(', ')}.`
        : ''
}

const closing = (aliases: string, links: string[]) => `${aliases ? `${aliases} ` : ''}Slate reference: ${links.join(' · ')}`

const compact = (lines: string[]) => lines.filter((line, i, all) => !(line === '' && all[i - 1] === '')).join('\n')

// ------------------------------------------------------------------------------------------------ sections

function operationSection(name: string): string {
    const example = operations[name]
    if (!example) throw new Error(`No example for ${name}`)
    const operation = byName.get(name)!
    const found = declared(name, !!operation.static)
    checkCli(name, example.cli)
    if (!studioOwned.has(name) && (example.input || !example.mcpBefore)) checkTool(name, example.input)
    const method = name === 'discover' ? 'Camera.discover' : name
    const settingIds =
        name === 'setControl'
            ? [
                  '<Accordion title="Setting ids">',
                  '',
                  '| Id | Setting |',
                  '| --- | --- |',
                  ...categories.flatMap(category =>
                      (category.settings ?? []).map(
                          id => `| \`${id}\` | [${cameraControlDefinitions[id].label}](/functionality/${category.slug}#${slug(cameraControlDefinitions[id].label)}) |`
                      )
                  ),
                  '',
                  '</Accordion>',
              ]
            : []
    return compact([
        `## ${example.title}`,
        '',
        example.what,
        '',
        tabs({ studio: studioLines(example.studio), mcp: mcpLines(name, example), cli: example.cli, slate: example.slate }),
        '',
        ...(example.more ?? []).flatMap(extra => {
            if (extra.cli) checkCli(`${name}: ${extra.title}`, extra.cli)
            if (extra.input) checkTool(name, extra.input)
            const mcp = extra.input && [tool(name, extra.input), ...(extra.mcpAfter ?? [])]
            return [`**${extra.title}.** ${extra.text ?? ''}`.trim(), '', tabs({ studio: extra.studio, mcp, cli: extra.cli, slate: extra.slate }), '']
        }),
        inputsBlock(name, example),
        '',
        ...settingIds,
        '',
        returnsBlock(name, example, found),
        '',
        ...(example.notes ?? []).map(note => `- ${note}`),
        '',
        closing(aliasLine(name, example.title), [`[\`${method}\`](/slate/getting_started/camera#${slug(method)})`, ...(example.see ?? [])]),
    ])
}

/** The brands a sentence names, among the three the pages cover. */
const brandsNamed = (text: string) => ['Sony', 'Canon', 'Nikon'].filter(brand => text.includes(brand))

/** A setting with no tool or command of its own, shown the way it is set: by id. Studio's tab waits for `sidebar`. */
function untypedSettingSection(id: UntypedControlId): string {
    const label = cameraControlDefinitions[id].label
    const example: UntypedSettingExample = untypedSettings[id]
    const { named, patterns, brands, accepts } = untypedSettingValues(id)
    if (!accepts(example.value)) throw new Error(`${id}: ${JSON.stringify(example.value)} is not a value its vendor properties name`)
    for (const [, value] of example.what.matchAll(/`([^`]+)`/g))
        if (!accepts(value!) && !example.others?.includes(value!)) throw new Error(`${id}: the text names ${JSON.stringify(value)}, which is not a value its vendor properties name`)
    if (brandsNamed(example.what).sort().join() !== [...brands].sort().join())
        throw new Error(`${id}: the text names ${brandsNamed(example.what).join(', ') || 'no brand'}, and its properties are ${brands.join(', ')}`)
    const input = { id, value: example.value }
    const cli = [`npx darkgrade camera set-control ${id} ${shell(example.value)}`]
    checkCli(id, cli)
    checkTool('setControl', input)
    return compact([
        `## ${label}`,
        '',
        example.what,
        '',
        tabs({
            ...(example.sidebar && { studio: [example.sidebar] }),
            mcp: [`Ask Claude: ${asked(example.say)}`, tool('setControl', input)],
            cli,
            slate: untypedSlate(id),
        }),
        '',
        `**Values** ${chips(named)}${patterns.length ? `, or ${chips(patterns)}` : ''}.`,
        '',
        `It has no tool or command of its own: set it by id, as above, and read it from ${capabilitiesLink}.`,
        '',
        closing(aliasLine(id, label), [`[${label}](${settingReference(id)})`]),
    ])
}

function settingSection(id: ControlId): string {
    if (isUntyped(id)) return untypedSettingSection(id)
    const label = cameraControlDefinitions[id].label
    const example = settings[id]
    const setter = `set${pascal(id)}`
    const getter = `get${pascal(id)}`
    const value = example.value
    const before = example.before
    const cli = [
        ...(before ? [`npx darkgrade camera set-${kebabCase(before.id)} ${shell(before.value)}`] : []),
        `npx darkgrade camera set-${kebabCase(id)} ${shell(value)}`,
        `npx darkgrade camera get-${kebabCase(id)}`,
    ]
    checkCli(id, cli)
    checkTool(setter, { value })
    if (before) checkTool(`set${pascal(before.id)}`, { value: before.value })
    return compact([
        `## ${label}`,
        '',
        example.what,
        '',
        tabs({
            studio: [
                ...(example.sidebar ? [example.sidebar] : []),
                `${example.sidebar ? `Or ${microphone}` : `C${microphone.slice(1)}`} say ${said(example.say)}, or ask ${said(example.ask)}`,
            ],
            mcp: [
                `Ask Claude: ${asked(example.say)}`,
                ...(before ? [tool(`set${pascal(before.id)}`, { value: before.value })] : []),
                tool(setter, { value }),
                '',
                `Ask Claude: ${asked(example.ask)}`,
                tool(getter),
            ],
            cli,
            slate: settingSlate(id),
        }),
        '',
        valuesBlock(id),
        '',
        ...(example.notes ?? []).map(note => `- ${note}`),
        '',
        closing(aliasLine(id, label), [`[${label}](${settingReference(id)})`]),
    ])
}

function customSection(section: CustomSection): string {
    if (section === eventsSection) checkCli('events', eventsCli)
    return compact([`## ${section.title}`, '', ...section.body])
}

/** A page's sections in order, each with its heading and its line for the summary table. */
function sectionsOf(category: Category): { title: string; short: string; text: string }[] {
    const short = (title: string, text: string) => {
        if (text.length >= 60) throw new Error(`The summary of ${title} is ${text.length} characters; keep it under 60`)
        return text
    }
    return [
        ...(category.operations ?? []).flatMap(name => {
            const example = operations[name]!
            return [
                { title: example.title, short: short(example.title, example.short), text: operationSection(name) },
                ...(category.custom ?? [])
                    .filter(custom => custom.after === name)
                    .map(({ section }) => ({ title: section.title, short: short(section.title, section.short), text: customSection(section) })),
            ]
        }),
        ...(category.settings ?? []).map(id => {
            const label = cameraControlDefinitions[id].label
            return { title: label, short: short(label, (isUntyped(id) ? untypedSettings[id] : settings[id]).short), text: settingSection(id) }
        }),
    ]
}

const generatedNote =
    '{/* Generated from Slate by `bun run --cwd apps/docs generate:functionality` (scripts/generate-functionality.ts). Do not edit. */}'

function page(category: Category): string {
    const sections = sectionsOf(category)
    const anchors = sections.map(section => slug(section.title))
    const repeated = anchors.find((anchor, index) => anchors.indexOf(anchor) !== index)
    if (repeated) throw new Error(`${category.slug} has two sections with the anchor #${repeated}`)
    return [
        '---',
        `title: "${category.title}"`,
        `seoTitle: "${category.seoTitle}"`,
        ...(category.sidebar ? [`sidebarTitle: "${category.sidebar}"`] : []),
        `description: "${category.description.replace(/"/g, '\\"')}"`,
        '---',
        '',
        generatedNote,
        '',
        category.intro,
        '',
        ...(category.settings ? [settingsIntro, ''] : []),
        '| What | Does |',
        '| --- | --- |',
        ...sections.map(section => `| [${section.title}](#${slug(section.title)}) | ${cell(section.short)} |`),
        '',
        readingNote,
        '',
        sections.map(section => section.text).join('\n\n'),
        '',
    ].join('\n')
}

// ------------------------------------------------------ the CLI and MCP references: every command and tool

/** Where an operation or a setting's getter and setter is documented, and what to call it there. */
function home(name: string): { link: string; title: string; short: string; setting?: ControlId } {
    for (const category of categories) {
        if (category.operations?.includes(name)) {
            const example = operations[name]!
            return { link: `/functionality/${category.slug}#${slug(example.title)}`, title: example.title, short: example.short }
        }
        const setting = (category.settings ?? []).find(id => name === `get${pascal(id)}` || name === `set${pascal(id)}`)
        if (setting && !isUntyped(setting)) {
            const label = cameraControlDefinitions[setting].label
            return { link: `/functionality/${category.slug}#${slug(label)}`, title: label, short: settings[setting].short, setting }
        }
    }
    throw new Error(`Not on any Functionality page: ${name}`)
}

/** One row per operation, a setting's getter and setter together, in page order. */
function rowsOf(category: Category): { names: string[]; link: string; title: string; short: string; setting: boolean }[] {
    return [
        ...(category.operations ?? []).map(name => ({ names: [name], ...home(name), setting: false })),
        // A setting with no getter and setter has no tool or command: `setControl` takes its id.
        ...(category.settings ?? [])
            .filter(id => !isUntyped(id))
            .map(id => ({ names: [`get${pascal(id)}`, `set${pascal(id)}`], ...home(`get${pascal(id)}`), setting: true })),
    ]
}


/** A command's flags as the CLI declares them, without the two every camera command has. */
function flagList(command: CommandDefinition, skip: readonly string[] = ['camera', 'json']): string {
    const flags = visibleFlags(command).filter(flag => !skip.includes(flag.name))
    const names = new Set(flags.map(flag => flag.name))
    return flags
        .filter(flag => !(flag.name.startsWith('no-') && names.has(flag.name.slice(3))))
        .map(flag => {
            const name = names.has(`no-${flag.name}`) ? `--[no-]${flag.name}` : `--${flag.name}`
            if (!flag.value) return `${flag.short ? `\`-${flag.short}\`, ` : ''}\`${name}\``
            const choices = inOrder(flag.value.split('|'))
            if (choices.length > 1 && choices.length <= 4) return `\`${name}\` (${choices.map(choice => `\`${choice}\``).join(', ')})`
            return `\`${name} <${choices.length > 1 ? 'value' : flag.value}>\``
        })
        .join(', ')
}

/** An argument as the CLI's help writes it; a choice list with a space in it (`3:2 (APS-C crop)`) reads as `<value>`. */
const argumentPart = (argument: NonNullable<CommandDefinition['arguments']>[number]) =>
    argument.choices?.some(choice => choice.includes(' '))
        ? `<${argument.name}>`
        : argumentUsage(argument.choices ? { ...argument, choices: [...inOrder(argument.choices)] } : argument)

const usage = (command: CommandDefinition, prefix = '') =>
    [`${prefix}${command.name}`, ...(command.arguments ?? []).map(argumentPart)].map(part => `\`${cell(part)}\``).join(' ')

/** Where the commands that are not camera operations are documented. */
/** `label` is the link's text: the name of the page or section it opens. */
const commandHomes: Record<string, { section: string; link: string; label: string; does?: string }> = {
    cameras: { section: 'This computer', link: '/cli/install#list-cameras', label: 'List cameras' },
    doctor: { section: 'This computer', link: '/cli/install#check-your-setup', label: 'Check your setup' },
    mcp: { section: 'AI apps', link: '/cli/mcp', label: 'Serve your camera to an AI app' },
    bench: {
        section: 'AI apps',
        link: '/slate/getting_started/vocabulary#tools-and-commands',
        label: 'Camera bench',
        does: 'Run the separate `bench` command on your PATH to serve all attached cameras and bench hardware over MCP',
    },
    'camera watch': {
        section: 'Events',
        link: '/cli/output#watch-for-events',
        label: 'Watch for events',
        does: 'Print a line each time a setting changes on the camera or a new photo or clip lands, until Ctrl-C or `--duration`. With `--json`, each line is `{"event": …, "at": …}`',
    },
    'telemetry benchmark': { section: 'Diagnostics sharing', link: '/cli/telemetry#benchmark-your-camera', label: 'Benchmark your camera' },
    'telemetry status': { section: 'Diagnostics sharing', link: '/cli/telemetry#see-the-sharing-preference', label: 'See the sharing preference' },
    'telemetry opt-in': { section: 'Diagnostics sharing', link: '/cli/telemetry#turn-sharing-off-or-on', label: 'Turn sharing off or on' },
    'telemetry opt-out': { section: 'Diagnostics sharing', link: '/cli/telemetry#turn-sharing-off-or-on', label: 'Turn sharing off or on' },
    'telemetry delete': { section: 'Diagnostics sharing', link: '/cli/telemetry#delete-what-was-shared', label: 'Delete what was shared' },
    'telemetry whoami': { section: 'Diagnostics sharing', link: '/cli/telemetry#your-diagnostic-id', label: 'Your diagnostic ID' },
    'telemetry login': { section: 'Diagnostics sharing', link: '/cli/telemetry#link-an-email', label: 'Link an email' },
    'telemetry logout': { section: 'Diagnostics sharing', link: '/cli/telemetry#link-an-email', label: 'Link an email' },
    completions: { section: 'Shell', link: '/cli/install#tab-completion', label: 'Tab completion' },
    man: { section: 'Shell', link: '/cli/install#the-manual-page', label: 'The manual page' },
    help: { section: 'Shell', link: '/cli/install#get-help-in-the-terminal', label: 'Get help in the terminal' },
    version: { section: 'Shell', link: '/cli/install#run-or-install', label: 'Run or install' },
}

/** Every command that runs something, by its words after `darkgrade`. */
function leaves(command: CommandDefinition, path: string[] = []): { line: string; command: CommandDefinition }[] {
    return (command.commands ?? []).flatMap(child =>
        child.commands ? leaves(child, [...path, child.name]) : [{ line: [...path, child.name].join(' '), command: child }]
    )
}

function commandReference(): string {
    const all = leaves(rootCommand)
    const placed = new Set<string>()
    const find = (line: string) => {
        const leaf = all.find(candidate => candidate.line === line)
        if (!leaf) throw new Error(`The CLI has no command ${line}`)
        placed.add(line)
        return leaf.command
    }
    const table = (rows: string[]) => ['| Command | Does |', '| --- | --- |', ...rows].join('\n')
    const flagsLine = (command: CommandDefinition, skip?: readonly string[]) => {
        const flags = flagList(command, skip)
        return flags ? `<br/>Flags: ${flags}` : ''
    }
    const cameraSections = categories.map(category => {
        const rows = rowsOf(category)
            .filter(row => row.names[0] !== 'discover')
            .map(row => {
                const commands = row.names.map(name => find(`camera ${kebabCase(name)}`))
                const does = row.setting ? `Read or set [${row.title}](${row.link}).` : `[${row.title}](${row.link}). ${row.short}`
                return `| ${commands.map(command => usage(command)).join('<br/>')} | ${cell(does)}${commands.map(command => flagsLine(command)).join('')} |`
            })
        const note =
            category.slug === 'connection'
                ? [
                      '',
                      '`connect` and `disconnect` exist to match Slate: every other command connects and disconnects by itself. To list cameras without opening one, use [`cameras`](#this-computer). `recover` exits 0 whether or not the camera came back: read `recovered` in its result.',
                  ]
                : []
        return [`## ${category.sidebar ?? category.title}`, '', table(rows), ...note].join('\n')
    })
    const otherSections = ['Events', 'AI apps', 'This computer', 'Diagnostics sharing', 'Shell'].map(section => {
        const rows = Object.entries(commandHomes)
            .filter(([, entry]) => entry.section === section)
            .map(([line, entry]) => {
                const command = find(line)
                const words = line.split(' ')
                const prefix = line === 'camera watch' ? '' : words.slice(0, -1).join(' ')
                const does = entry.does ?? command.summary
                const skip = line === 'camera watch' ? ['camera', 'json'] : []
                return `| ${usage(command, prefix ? `${prefix} ` : '')} | ${cell(does)}. [${entry.label}](${entry.link})${flagsLine(command, skip)} |`
            })
        const lead =
            section === 'Events'
                ? ['`watch` is a camera command too: run it as `npx darkgrade camera watch`. [Events](/functionality/connection#events) shows the same on every product.', '']
                : section === 'Diagnostics sharing'
                  ? ['[Benchmark and sharing](/cli/telemetry) explains each of these.', '']
                  : []
        return [`## ${section}`, '', ...lead, table(rows)].join('\n')
    })
    const missing = all.map(leaf => leaf.line).filter(line => !placed.has(line))
    if (missing.length) throw new Error(`Not in the command reference: ${missing.join(', ')}`)
    return [
        '---',
        'title: "Command reference"',
        'seoTitle: "darkgrade CLI command reference"',
        'sidebarTitle: "Commands"',
        'description: "Every darkgrade command with its arguments and flags, from darkgrade camera take-photo to darkgrade camera set-iso, grouped like the Functionality pages."',
        'eyebrow: "For hackers"',
        '---',
        '',
        generatedNote,
        '',
        'Run a camera command as `npx darkgrade camera <command>`: it opens the camera, does one thing and closes it. Run the commands from [This computer](#this-computer) on as `npx darkgrade <command>`. Required inputs come in order; the rest are flags.',
        '',
        `Every camera command also takes \`--camera VID:PID\`, to choose between several cameras (\`VID:PID:SERIAL\` for two of the same model), and \`--json\`, written after the command, plus the [global flags](/cli#global-flags). \`--duration\` takes \`10s\`, \`2m\` or \`1h\`, from 1 second to 24 hours; a bare number is seconds. A negative number, such as an exposure compensation of \`-1.0\`, is read as a value. Every word after \`--\` is a value too, never a flag. [Output and scripting](/cli/output) covers \`--json\`, \`--output\` and the commands that hold.`,
        '',
        'On a Mac, if a command fails with an access or busy error, see [If a ready camera will not open](/cli/install#if-a-ready-camera-will-not-open).',
        '',
        [...cameraSections, ...otherSections].join('\n\n'),
        '',
    ].join('\n')
}

function argumentType(parameter: OperationParameter): string {
    const optional = parameter.required ? '' : '?'
    const type = parameter.choices
        ? parameter.choices.length <= 4
            ? inOrder(parameter.choices).map(choice => `"${choice}"`).join(' | ')
            : 'string'
        : parameter.type === 'switch'
          ? 'boolean'
          : parameter.type === 'number'
            ? 'number'
            : 'string'
    return `\`${cell(`${parameter.name}${optional}: ${type}`)}\`${parameter.type === 'time' ? ' (ISO 8601)' : ''}`
}

function toolReference(): string {
    const placed = new Set<string>()
    const table = (rows: string[]) => ['| Tool | Does |', '| --- | --- |', ...rows].join('\n')
    const sections = categories.map(category => {
        const rows = rowsOf(category).map(row => {
            row.names.forEach(name => placed.add(name))
            const parameters = row.names.flatMap(name => byName.get(name)!.parameters)
            // `darkgrade mcp` holds one camera and connects by itself (hostOwnedOperations in Slate's runtime/mcp.ts).
            const own = row.names.some(name => hostOwned.has(name))
                ? ' Your own server only.'
                : row.names.some(name => studioOwned.has(name))
                  ? ' Served by `darkgrade mcp` and your own server.'
                  : ''
            const does = row.setting ? `Read or set [${row.title}](${row.link}).` : `[${row.title}](${row.link}). ${row.short}${own}`
            const takes = parameters.length ? `<br/>${row.setting ? 'Set takes' : 'Takes'} ${parameters.map(argumentType).join(', ')}` : ''
            return `| ${row.names.map(name => `\`camera_${snakeCase(name)}\``).join('<br/>')} | ${cell(does)}${takes} |`
        })
        const note =
            category.slug === 'connection'
                ? [
                      '',
                      'Studio holds the camera itself, so its server leaves out `camera_discover`, `camera_connect`, `camera_recover` and `camera_disconnect`. [`darkgrade mcp`](/cli/mcp) leaves out `camera_connect` and `camera_disconnect`: it opens the camera the first time a tool needs it.',
                  ]
                : []
        return [`## ${category.sidebar ?? category.title}`, '', table(rows), ...note].join('\n')
    })
    const missing = cameraOperations.map(o => o.name).filter(name => !placed.has(name))
    if (missing.length) throw new Error(`Not in the tool reference: ${missing.join(', ')}`)
    return [
        '---',
        'title: "Tool reference"',
        'seoTitle: "Camera MCP tool reference: every camera_ tool"',
        'sidebarTitle: "Tools"',
        'description: "Every camera_ MCP tool, from camera_take_photo to camera_set_iso, with its arguments and their types, grouped like the Functionality pages."',
        'eyebrow: "For AI directors"',
        '---',
        '',
        generatedNote,
        '',
        "Every tool is a camera operation in snake_case, with the same argument names as Slate. Served by Studio, tools act on the camera Studio has open. Served by [`npx darkgrade mcp`](/cli/mcp), tools take no `camera` argument and the server connects for you. On [your own server](/ai/server#what-differs-from-studio), every tool except `camera_discover` also takes `camera: string`, the name your server knows the camera by.",
        '',
        'Each tool links to its section in Functionality, with an example and what it returns. An argument with `?` is optional. A setting\'s `value` must be spelled as its section lists it, and be one your camera offers right now: [`camera_get_capabilities`](/functionality/connection#what-the-camera-can-do) says which. [Results and safety](/ai/results) covers what a tool returns, which tools change the camera and what happens when one fails.',
        '',
        "Studio also serves tools of its own, such as `adjust_exposure` and `analyze_frame`: see [Studio's own tools](/ai/studio-tools).",
        '',
        sections.join('\n\n'),
        '',
        '## Benchmark',
        '',
        table([
            '| `camera_run_benchmark` | Reads what an idle camera offers (its operations, events and numeric settings) and saves a profile. It takes no photo and records nothing, and can take up to three minutes. Studio does not serve it, `darkgrade mcp` lists it but cannot run it, and on your own server it fails unless your server offers a benchmark. [What differs from Studio](/ai/server#what-differs-from-studio)<br/>Takes `camera: string` on your own server only |',
        ]),
        '',
    ].join('\n')
}

// --------------------------------------------------------------------------------------------------- write

const check = process.argv.includes('--check')
mkdirSync(out, { recursive: true })
const stale: string[] = []
const files: [string, string][] = [
    ...categories.map((category): [string, string] => [join(out, `${category.slug}.mdx`), page(category)]),
    [join(here, '../cli/commands.mdx'), commandReference()],
    [join(here, '../ai/tools.mdx'), toolReference()],
]
const covered = new Set([
    ...categories.flatMap(c => c.operations ?? []),
    ...categories.flatMap(c => (c.settings ?? []).flatMap(id => (isUntyped(id) ? [] : [`get${pascal(id)}`, `set${pascal(id)}`]))),
])
// Every setting Slate defines is on one page, and is written the way Camera offers it: with its own setter, or by id.
for (const id of Object.keys(cameraControlDefinitions) as ControlId[]) {
    const pages = categories.filter(category => category.settings?.includes(id))
    if (pages.length !== 1) throw new Error(`The setting ${id} is on ${pages.length} Functionality pages; give it one`)
    const setter = instance.getProperty(`set${pascal(id)}`) !== undefined
    if (setter === isUntyped(id))
        throw new Error(setter ? `${id} has a typed setter: move it from untypedSettings to settings` : `${id} has no typed setter: describe it in untypedSettings`)
    if (!isUntyped(id) && !settings[id]) throw new Error(`The setting ${id} has no example in settings`)
}
const missing = cameraOperations.map(o => o.name).filter(name => !covered.has(name))
if (missing.length) throw new Error(`Not on any Functionality page: ${missing.join(', ')}`)
// A search title is cut at about 60 characters in a result, and two pages with one title compete for it.
const searchTitles = files.map(([path, text]) => [path, /^seoTitle: "(.*)"$/m.exec(text)?.[1] ?? ''] as const)
for (const [path, title] of searchTitles) {
    if (!title || title.length >= 60) throw new Error(`${path} needs a seoTitle under 60 characters: "${title}"`)
    if (searchTitles.filter(([, other]) => other === title).length > 1) throw new Error(`Two pages share the seoTitle "${title}"`)
}
// The two reference descriptions name a command and a tool: both must exist.
for (const name of ['takePhoto', 'setIso']) {
    if (!byName.has(name)) throw new Error(`The reference descriptions name ${name}, which is not a camera operation`)
    if (resolveCommand(['camera', kebabCase(name)]).path.length !== 3) throw new Error(`The CLI has no command camera ${kebabCase(name)}`)
}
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
if (stale.length) {
    console.error(`Out of date (run bun run --cwd apps/docs generate:functionality):\n${stale.join('\n')}`)
    process.exit(1)
}
console.log(check ? 'Generated pages are up to date' : `Wrote ${files.length} pages`)
