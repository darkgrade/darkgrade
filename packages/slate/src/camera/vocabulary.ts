import { cameraControlDefinitions, type CameraControlId } from '@camera/controls'
import type { CameraOperationName, CameraSessionOperation } from '@camera/driver'
import type { TypedSettingId, TypedSettingMethods } from '@camera/settings/typed-settings'

/**
 * Slate's one vocabulary: a canonical name per concept, and the other words people and brands use for
 * it. Every Camera method, driver hook, MCP tool and CLI command is a canonical name here; their
 * synonyms, older names and vendor protocol words are aliases, so search finds the existing command
 * and `check:guards` refuses a new name that only rewords one. Settings keep their ids and aliases in
 * `cameraControlDefinitions` (`@camera/controls`); this module reads them from there. It imports no driver
 * code, so the CLI's help and the MCP descriptions stay light.
 *
 * Before adding a command, operation, tool or setting, look its words up with `findCameraTerm`. When
 * one answers, extend that term's aliases instead of adding a name.
 */

/**
 * The canonical word for each concept, and the words that mean it: a name is compared after these
 * are replaced (`capturePicture` reads `take photo`, `getStorageStatus` reads `get card state`).
 * Multi-word keys and synonyms are matched as whole words.
 */
export const canonicalWords: Readonly<Record<string, readonly string[]>> = {
    take: ['capture', 'shoot', 'snap', 'release', 'trigger', 'fire', 'grab', 'initiate'],
    photo: ['picture', 'pictures', 'image', 'images', 'still', 'stills', 'shot', 'snapshot', 'pic', 'photos'],
    video: ['movie', 'film', 'motion'],
    recording: ['record', 'rec', 'recorder'],
    'live view': ['liveview', 'evf', 'viewfinder', 'lv'],
    focus: ['af'],
    autofocus: ['auto focus'],
    'manual focus': ['mf'],
    media: ['content', 'contents', 'file', 'files', 'object', 'objects', 'item', 'items'],
    download: ['transfer', 'fetch', 'pull', 'copy', 'import'],
    card: ['storage', 'sd', 'slot', 'memory card', 'cards'],
    clock: ['date time', 'datetime', 'date', 'time'],
    state: ['status'],
    get: ['read', 'query'],
    list: ['enumerate', 'browse'],
    set: ['write', 'change', 'adjust', 'update', 'apply'],
    start: ['begin'],
    stop: ['end', 'halt', 'finish', 'cancel'],
    connect: ['open', 'attach'],
    disconnect: ['close', 'detach'],
    nudge: ['step'],
}

/** Words that name nothing on their own (`performAutofocus` is `autofocus`, `getCameraInfo` is `getInfo`). */
const fillerWords = new Set(['the', 'a', 'an', 'do', 'perform', 'execute', 'run', 'darkgrade', 'camera'])

/** Vendor protocol words for a concept, kept in their own namespaces (never renamed, never Slate's API). */
export type ProtocolTerms = Readonly<Partial<Record<'ptp' | 'canon' | 'nikon' | 'sony', readonly string[]>>>

interface TermEntry {
    /** Synonyms and older names, in the words a person would search for. */
    aliases: readonly string[]
    /** The vendor operations, properties and events behind it, as the protocol definitions name them. */
    protocol?: ProtocolTerms
}

interface SurfaceEntry extends TermEntry {
    summary: string
    /** The Camera operation it belongs to, if any. */
    serves?: string
}

/** Every public Camera operation that is not a typed setting, with `Camera.discover`. */
type OperationTermName = Exclude<CameraOperationName, keyof TypedSettingMethods> | 'discover'

/** The aliases of each public operation; its summary is the method's doc comment. */
const operationTerms = {
    discover: { aliases: ['list cameras', 'find cameras', 'scan for cameras', 'detect cameras', 'enumerate devices'] },
    connect: {
        aliases: ['open camera', 'start session', 'attach camera'],
        protocol: { canon: ['CanonSetRemoteMode'], sony: ['SDIO_Connect'] },
    },
    getInfo: {
        aliases: ['device info', 'identify', 'model name', 'firmware version'],
        protocol: { ptp: ['GetDeviceInfo'], canon: ['CanonGetExtendedDeviceInfo'], sony: ['SDIO_GetExtDeviceInfo'] },
    },
    recover: { aliases: ['reset camera', 'unstick', 'reconnect', 'repair connection'], protocol: { ptp: ['ResetDevice'] } },
    disconnect: { aliases: ['close camera', 'end session'], protocol: { ptp: ['CloseSession'] } },
    getCapabilities: {
        aliases: ['get settings', 'list settings', 'get controls', 'list controls', 'list properties', 'supported operations', 'controls'],
        protocol: { ptp: ['GetDevicePropDesc'], nikon: ['GetDevicePropDescEx'], sony: ['SDIO_GetAllExtDevicePropInfo'] },
    },
    setControl: {
        aliases: ['set setting', 'set property', 'set value'],
        protocol: {
            ptp: ['SetDevicePropValue'],
            canon: ['CanonSetDevicePropValue'],
            nikon: ['SetDevicePropValueEx'],
            sony: ['SDIO_SetExtDevicePropValue'],
        },
    },
    autofocus: {
        aliases: ['focus', 'focus once', 'half press', 'half-press shutter', 'AF on', 'S1'],
        protocol: { canon: ['CanonDoAutofocus'], nikon: ['AfDrive'], sony: ['ShutterHalfReleaseButton'] },
    },
    setFocusPoint: {
        aliases: ['focus position', 'tap to focus', 'touch focus', 'touch AF', 'move focus point'],
        protocol: { canon: ['CanonTouchFramePoint'], nikon: ['ChangeAfArea'] },
    },
    resetFocusPoint: { aliases: ['centre focus point', 'center focus point', 'clear focus point'] },
    nudgeFocus: { aliases: ['manual focus', 'focus near', 'focus far', 'focus by step'], protocol: { canon: ['CanonDriveLens'], nikon: ['MfDrive'], sony: ['SDIO_ControlDevice'] } },
    zoomTo: { aliases: ['go to focal length', 'set focal length', 'zoom position', 'set zoom'], protocol: { sony: ['ZoomPosition'] } },
    startZoom: { aliases: ['zoom in', 'zoom out', 'hold zoom rocker', 'power zoom'] },
    stopZoom: { aliases: ['zoom stop'] },
    takePhoto: {
        aliases: ['capture', 'capture photo', 'shoot', 'snap', 'release shutter', 'shutter', 'press shutter', 'S2', 'remote release'],
        protocol: {
            ptp: ['InitiateCapture'],
            canon: ['CanonRemoteReleaseOn', 'CanonRemoteReleaseOff', 'CanonRemoteRelease'],
            nikon: ['InitiateCaptureRecInMedia', 'InitiateCaptureRecInSdram', 'AfCaptureSDRAM'],
            sony: ['ShutterReleaseButton', 'S1S2Button'],
        },
    },
    getLiveViewFrame: {
        aliases: ['live view', 'live preview', 'get frame', 'preview frame', 'monitor feed', 'on-screen display', 'OSD'],
        protocol: {
            canon: ['CanonGetViewfinderData', 'CanonInitiateViewfinder'],
            nikon: ['StartLiveView', 'GetLiveViewImageEx', 'GetLiveViewImg'],
        },
    },
    getRecordingState: { aliases: ['is recording', 'recording status'], protocol: { sony: ['MovieRecordingState'] } },
    startRecording: {
        aliases: ['record', 'start video', 'start movie', 'roll'],
        protocol: { nikon: ['StartMovieRecord'], sony: ['MovieRecButton'] },
    },
    stopRecording: { aliases: ['stop video', 'stop movie', 'cut'], protocol: { nikon: ['EndMovieRecord'], sony: ['MovieRecButton'] } },
    getCardStatus: {
        aliases: ['card info', 'free space', 'photos remaining', 'recording time left', 'storage info'],
        protocol: { ptp: ['GetStorageIDs', 'GetStorageInfo'] },
    },
    listMedia: {
        aliases: ['list photos', 'list clips', 'gallery', 'card index', 'browse card'],
        protocol: { ptp: ['GetObjectHandles'], sony: ['SDIO_GetContentInfoList'] },
    },
    getMediaPreview: {
        aliases: ['thumbnail', 'get thumbnail', 'media thumbnail', 'preview photo'],
        protocol: { ptp: ['GetThumb'], sony: ['SDIO_GetContentCompressedData'] },
    },
    downloadMedia: {
        aliases: ['download', 'get media', 'save to computer'],
        protocol: { ptp: ['GetObject', 'GetPartialObject'], nikon: ['GetPartialObjectEx'], sony: ['SDIO_GetPartialLargeObject'] },
    },
    getBattery: { aliases: ['battery level', 'power level', 'power source', 'charge'] },
    getOverheating: { aliases: ['temperature', 'too hot'] },
    setClock: { aliases: ['sync clock', 'set camera time'], protocol: { canon: ['CanonUtcTime'], sony: ['DateTimeSetting'] } },
    on: { aliases: ['listen', 'add listener', 'events', 'event stream'], protocol: { nikon: ['GetEvent', 'GetEventEx'], canon: ['CanonGetEventData'] } },
    off: { aliases: ['unsubscribe', 'remove listener', 'stop listening'] },
} as const satisfies Record<OperationTermName, TermEntry>

/** The driver contract's own hooks (`CameraSession`) that are not Camera methods. */
const driverTerms = {
    openSession: {
        summary: "The driver's half of connect: opens the session and the vendor's own setup",
        serves: 'connect',
        aliases: [],
        protocol: { ptp: ['OpenSession'], sony: ['SDIO_OpenSession'] },
    },
    subscribe: { summary: "The driver's half of on: delivers settingsChanged and mediaAdded", serves: 'on', aliases: [] },
    availability: { summary: 'Whether one operation can run now, for getCapabilities().operations', serves: 'getCapabilities', aliases: [] },
    capabilitiesObserved: { summary: 'Told each fresh getCapabilities observation', serves: 'getCapabilities', aliases: [] },
    settingWritten: { summary: 'Told after setControl confirmed a write', serves: 'setControl', aliases: [] },
} as const satisfies Record<Exclude<CameraSessionOperation, CameraOperationName>, SurfaceEntry>

/**
 * The vendor properties behind each setting, as `@vendors/<vendor>/control-properties` maps them: a
 * vendor's own property under its brand, and a standard PTP name under `ptp` (also where a vendor
 * redefines that property with its own codec, as Sony and Nikon do for WhiteBalance and FocusMode).
 * Written out here, not imported, so this module stays free of codecs and driver code;
 * `tests/camera-operations.test.ts` checks it against the maps. Sony's photo/video switch is composed
 * from ExposureProgramMode (`@vendors/photo-video-mode`), which stays exposureMode's word.
 */
export const settingProtocolTerms: Readonly<Partial<Record<CameraControlId, ProtocolTerms>>> = {
    shutterSpeed: {
        ptp: ['ExposureTime'],
        canon: ['CanonShutterSpeed'],
        nikon: ['NikonPhotoShutterSpeed', 'NikonMovieShutterSpeed'],
        sony: ['ShutterSpeed'],
    },
    iso: { ptp: ['ExposureIndex'], canon: ['CanonIso'], nikon: ['NikonMovieISO'], sony: ['Iso'] },
    aperture: { ptp: ['FNumber'], canon: ['CanonAperture'], nikon: ['NikonMovieFNumber'], sony: ['Aperture'] },
    exposureMode: { ptp: ['ExposureProgramMode'], canon: ['CanonAutoExposureMode','CanonSoftwareExposureDial'] },
    exposureCompensation: {
        ptp: ['ExposureBiasCompensation'],
        canon: ['CanonExpCompensation'],
        nikon: ['NikonMovieExposureBiasCompensation'],
        sony: ['ExposureCompensation'],
    },
    meteringMode: { ptp: ['ExposureMeteringMode'], canon: ['CanonMeteringMode'], nikon: ['NikonMovieExposureMeteringMode'] },
    photoVideoMode: { nikon: ['LiveViewSelector'] },
    driveMode: { ptp: ['StillCaptureMode'], canon: ['CanonDriveBracket', 'CanonDriveMode'], nikon: ['NikonDriveBracket'] },
    whiteBalance: { ptp: ['WhiteBalance'], canon: ['CanonWhiteBalance'], nikon: ['NikonMovieWhiteBalance'] },
    colorTemperature: {
        canon: ['CanonColorTemperature', 'CanonColorTemperature2', 'CanonColorTemperature3', 'CanonColorTemperature4'],
        nikon: ['NikonWhiteBalanceKelvin', 'NikonMovieWhiteBalanceKelvin'],
        sony: ['ColorTemperature'],
    },
    pictureStyle: {
        canon: ['CanonPictureStyle'],
        nikon: ['NikonPictureControl', 'NikonMoviePictureControl'],
        sony: ['CreativeLook', 'CreativeStyle'],
    },
    colorMode: { canon: ['CanonColorMode'] },
    cameraFocusView: { nikon: ['NikonLiveViewZoomArea'] },
    digitalStabilization: { nikon: ['NikonElectronicVR'] },
    windFilter: { canon: ['CanonBuiltInWindFilter'] },
    microphoneLevelMode: { canon: ['CanonBuiltInMicMode'] },
    pictureProfile: {
        canon: ['CanonLogGamma', 'CanonColorFilter'],
        nikon: ['NikonToneMode', 'NikonMovieH265ToneMode', 'NikonMovieProResToneMode', 'NikonMovieNRawToneMode', 'NikonMovieProResRawToneMode'],
        sony: ['PictureProfile'],
    },
    focusMode: {
        ptp: ['FocusMode'],
        canon: ['CanonFocusMode', 'CanonMovieServoAutofocus'],
        nikon: ['NikonStillFocusMode', 'NikonMovieFocusMode'],
    },
    focusArea: {
        canon: ['CanonLiveViewAutofocusMode'],
        nikon: ['NikonStillFocusMeteringMode', 'FocusMeteringMode', 'NikonMovieFocusMeteringMode'],
        sony: ['FocusArea'],
    },
    subjectDetection: {
        canon: ['CanonSubjectDetection'],
        nikon: ['NikonSubjectDetection', 'NikonMovieSubjectDetection'],
        sony: ['SubjectRecognitionInAF'],
    },
    detectionSubject: {
        canon: ['CanonDetectionSubject'],
        nikon: ['NikonDetectionSubject', 'NikonMovieDetectionSubject'],
        sony: ['RecognitionTarget'],
    },
    eyeSelection: { canon: ['CanonEyeDetection'], nikon: ['NikonEyeSelection', 'NikonMovieEyeSelection'], sony: ['RightLeftEyeSelect'] },
    continuousAutofocus: {
        canon: ['CanonContinuousAutofocus'],
        nikon: ['NikonContinuousAutofocus', 'NikonMovieContinuousAutofocus'],
        sony: ['PreAF'],
    },
    photoFormat: {
        canon: ['CanonImageFormat', 'CanonImageFormatSd'],
        nikon: ['NikonPhotoFileFormat'],
        sony: ['StillFileFormat', 'CompressionSetting'],
    },
    photoSize: { ptp: ['ImageSize'], canon: ['CanonPhotoSize'], sony: ['SonyImageSize'] },
    aspectRatio: { canon: ['CanonMultiAspect'], nikon: ['NikonCaptureAreaCrop'], sony: ['AspectRatio'] },
    jpegQuality: { canon: ['CanonJpegQuality'], nikon: ['NikonJpegQuality'], sony: ['JpegQuality'] },
    rawCompression: { canon: ['CanonRawCompression'], nikon: ['NikonRawCompression'], sony: ['RawFileCompressionType'] },
    flashMode: { ptp: ['FlashMode'] },
    videoFormat: { canon: ['CanonMovieFormat', 'CanonMovieRecord'], nikon: ['NikonMovieFileType'], sony: ['MovieFileFormat'] },
    videoQuality: { canon: ['CanonMovieFrameSize'], nikon: ['NikonMovieFrameSize'], sony: ['MovieRecordingSetting'] },
    frameRate: { canon: ['CanonMovieFrameRate'], nikon: ['NikonMovieFrameRate'], sony: ['MovieRecordingFrameRate'] },
    imageStabilization: {
        canon: ['CanonLensIsSetting'],
        nikon: ['NikonVibrationReduction', 'NikonMovieVibrationReduction'],
        sony: ['ImageStabilizationSteadyShot', 'MovieImageStabilizationSteadyShot'],
    },
    silentShooting: { canon: ['CanonSilentShutter'], sony: ['SilentMode'] },
    isoControlMode: { sony: ['GainControlSetting'] },
    shutterType: { canon: ['CanonShutterType'], nikon: ['NikonShutterType'], sony: ['ShutterType'] },
    audioLevel: { canon: ['CanonMovieRecVolumeIntMic'], nikon: ['NikonMovieMicrophoneLevelValue'], sony: ['AudioInputMasterLevel'] },
    audioRecording: { canon: ['CanonMovieSoundRecording'], nikon: ['NikonMovieMicrophoneLevel'], sony: ['AudioRecording'] },
    digitalZoom: { canon: ['CanonDigitalZoom'], nikon: ['NikonHiResZoom'], sony: ['ZoomSetting'] },
    liveViewQuality: { canon: ['CanonLiveViewQuality'], nikon: ['NikonLiveViewImageSize'], sony: ['LiveViewImageQuality'] },
}

/** Other names a surface gives a Camera operation, each canonical on that surface. */
const surfaceNames: Partial<Record<OperationTermName, readonly string[]>> = {
    discover: ['cameras'],
    on: ['camera watch'],
}

/** MCP tools and CLI commands that are not Camera methods, by tool name or command path. */
const surfaceTerms: Record<string, SurfaceEntry & { names?: readonly string[] }> = {
    runBenchmark: {
        summary: 'Reads every advertised operation, event and safe setting of an idle camera into a shared profile',
        names: ['camera_run_benchmark', 'telemetry benchmark'],
        aliases: ['profile camera', 'deep benchmark', 'camera profile'],
    },
    camera: { summary: 'The CLI group of camera operations', aliases: [] },
    doctor: { summary: 'Checks this computer and any attached camera', aliases: ['diagnose', 'check setup', 'health check'] },
    mcp: { summary: 'Serves the camera tools to an AI app over MCP', aliases: ['mcp server', 'serve tools', 'model context protocol'] },
    bench: { summary: "Serves Darkgrade's own bench: every attached camera and the hardware around them", aliases: ['camera bench', 'test bench', 'hardware bench'] },
    telemetry: { summary: 'The CLI group of diagnostics sharing commands', aliases: ['diagnostics sharing'] },
    'telemetry status': { summary: 'Shows the sharing preference', aliases: ['sharing status'] },
    'telemetry opt-in': { summary: 'Shares diagnostics', aliases: ['enable sharing', 'start sharing'] },
    'telemetry opt-out': { summary: 'Stops sharing diagnostics', aliases: ['disable sharing', 'stop sharing'] },
    'telemetry delete': { summary: 'Turns sharing off and deletes what was shared', aliases: ['delete diagnostics', 'withdraw'] },
    'telemetry whoami': { summary: 'Prints the diagnostic ID', aliases: ['diagnostic id', 'installation id'] },
    'telemetry login': { summary: 'Links an email to contributions', aliases: ['link email'] },
    'telemetry logout': { summary: 'Removes the linked email', aliases: ['unlink email'] },
    completions: { summary: 'Prints a shell completion script', aliases: ['completion script', 'tab completion'] },
    man: { summary: 'Opens the manual page', aliases: ['manual'] },
    help: { summary: 'Shows help for a command', aliases: ['usage'] },
    version: { summary: 'Prints the version', aliases: [] },
}

export type CameraTermKind = 'operation' | 'setting' | 'driver' | 'surface'

export interface CameraTerm {
    /** The canonical name: a Camera method, a setting id, a driver hook, or a tool or command. */
    name: string
    kind: CameraTermKind
    /** Every canonical surface name: the method, a setting's getter and setter, `cameras` for discover. */
    names: readonly string[]
    aliases: readonly string[]
    protocol: ProtocolTerms
    /** Present for terms with no Camera doc comment of their own. */
    summary?: string
    serves?: string
}

let vocabulary: readonly CameraTerm[] | undefined

// These IDs are accepted by setControl but have no dedicated accessor. Type-check the
// distinction without pulling the vendor value tables into the vocabulary importer.
const genericControls = { isoControlMode: true, silentShooting: true, colorMode: true, microphoneLevelMode: true, windFilter: true, digitalStabilization: true, cameraFocusView: true } satisfies Record<Exclude<CameraControlId,TypedSettingId>,true>

/** Every canonical term: operations, settings, driver hooks, then tools and commands. */
export function cameraVocabulary(): readonly CameraTerm[] {
    vocabulary ??= [
        ...Object.entries(operationTerms).map(
            ([name, entry]): CameraTerm => ({
                name,
                kind: 'operation',
                names: [name, ...(surfaceNames[name as OperationTermName] ?? [])],
                aliases: entry.aliases,
                protocol: 'protocol' in entry ? entry.protocol : {},
            })
        ),
        ...(Object.keys(cameraControlDefinitions) as CameraControlId[]).map(
            (id): CameraTerm => ({
                name: id,
                kind: 'setting',
                names: id in genericControls ? [id] : [id, ...['get', 'set'].map(verb => `${verb}${id[0]!.toUpperCase()}${id.slice(1)}`)],
                aliases: cameraControlDefinitions[id].aliases,
                protocol: settingProtocolTerms[id] ?? {},
                summary: cameraControlDefinitions[id].label,
            })
        ),
        ...Object.entries(driverTerms).map(
            ([name, entry]): CameraTerm => ({
                name,
                kind: 'driver',
                names: [name],
                aliases: entry.aliases,
                protocol: 'protocol' in entry ? entry.protocol : {},
                summary: entry.summary,
                serves: entry.serves,
            })
        ),
        ...Object.entries(surfaceTerms).map(
            ([name, entry]): CameraTerm => ({
                name,
                kind: 'surface',
                names: entry.names ?? [name],
                aliases: entry.aliases,
                protocol: entry.protocol ?? {},
                summary: entry.summary,
                ...(entry.serves && { serves: entry.serves }),
            })
        ),
    ]
    return vocabulary
}

const synonyms = new Map<string, string[]>(
    Object.entries(canonicalWords).flatMap(([canonical, words]) =>
        words.map(word => [word, canonical.split(' ')] as [string, string[]])
    )
)
const longestSynonym = Math.max(...[...synonyms.keys()].map(word => word.split(' ').length))

/**
 * The words a name means, in canonical words: split at case changes, `_`, `-`, `/` and spaces, lowercased,
 * synonyms replaced and filler words dropped. Names that mean the same read the same.
 */
export function vocabularyKey(name: string): string {
    const words = name
        .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
        .toLowerCase()
        .split(/[\s_\-/]+/)
        .filter(Boolean)
    const read: string[] = []
    for (let index = 0; index < words.length; ) {
        let length = Math.min(longestSynonym, words.length - index)
        for (; length > 0; length--) {
            const replacement = synonyms.get(words.slice(index, index + length).join(' '))
            if (replacement) {
                read.push(...replacement)
                break
            }
        }
        if (length === 0) read.push(words[index]!)
        index += Math.max(length, 1)
    }
    const meaningful = read.filter(word => !fillerWords.has(word))
    return (meaningful.length ? meaningful : read).join(' ')
}

/** A setting's alias also names its getter and setter: `set NEF compression` is `setRawCompression`. */
function aliasForms(term: CameraTerm): string[] {
    return term.kind === 'setting' ? term.aliases.flatMap(alias => [alias, `get ${alias}`, `set ${alias}`]) : [...term.aliases]
}

const protocolWords = (term: CameraTerm) => Object.values(term.protocol).flat()

export interface CameraTermMatch {
    term: CameraTerm
    /** `name` when the words are a canonical surface name, otherwise the alias or protocol word they matched. */
    match: 'name' | 'alias' | 'protocol'
    word: string
}

interface VocabularyIndex {
    byKey: Map<string, CameraTermMatch>
    /** Protocol words are exact identifiers, matched as written (case aside), with or without the brand prefix. */
    byProtocolName: Map<string, CameraTermMatch>
    conflicts: string[]
}

const protocolName = (word: string) => word.toLowerCase().replace(/^(canon|nikon|sony)(?=[a-z])/, '')

let index: VocabularyIndex | undefined

function vocabularyIndex(terms: readonly CameraTerm[] = cameraVocabulary()): VocabularyIndex {
    if (terms === vocabulary && index) return index
    const byKey = new Map<string, CameraTermMatch>()
    const byProtocolName = new Map<string, CameraTermMatch>()
    const conflicts: string[] = []
    const describe = (found: CameraTermMatch) => (found.match === 'name' ? found.word : `${found.term.name}'s alias "${found.word}"`)
    for (const match of ['name', 'alias'] as const)
        for (const term of terms)
            for (const word of match === 'name' ? term.names : aliasForms(term)) {
                const key = vocabularyKey(word)
                const existing = byKey.get(key)
                if (!existing) byKey.set(key, { term, match, word })
                else if (existing.term !== term) conflicts.push(`${describe({ term, match, word })} reads the same as ${describe(existing)}`)
            }
    // A vendor operation can serve several Slate operations (Sony's MovieRecButton starts and stops): the first keeps it.
    for (const term of terms)
        for (const word of protocolWords(term))
            for (const name of new Set([word.toLowerCase(), protocolName(word)]))
                if (!byProtocolName.has(name)) byProtocolName.set(name, { term, match: 'protocol', word })
    const built = { byKey, byProtocolName, conflicts }
    if (terms === vocabulary) index = built
    return built
}

/** A name as written, without separators, case or the `camera` prefix of MCP tools and CLI commands. */
const literal = (name: string) => {
    const bare = name.toLowerCase().replace(/[\s_\-/]+/g, '')
    return bare.startsWith('camera') && bare.length > 'cameras'.length ? bare.slice('camera'.length) : bare
}

/**
 * The canonical term a name, alias or protocol word means, if Slate already has one: `capturePhoto`,
 * `camera_shoot` and `RemoteReleaseOn` all find takePhoto. `match` is `name` only for a canonical
 * name itself (on any surface's spelling); a rewording of one is an `alias` match.
 */
export function findCameraTerm(name: string, terms?: readonly CameraTerm[]): CameraTermMatch | undefined {
    const { byKey, byProtocolName } = vocabularyIndex(terms)
    const found = byKey.get(vocabularyKey(name))
    if (found?.match === 'name' && found.term.names.some(canonical => literal(canonical) === literal(name)))
        return { ...found, word: name }
    const protocol = byProtocolName.get(name.toLowerCase())
    if (protocol) return protocol
    return found && { ...found, match: 'alias' }
}

/** One name a surface publishes: a Camera method or driver hook, an MCP tool or a CLI command path. */
export interface PublishedName {
    surface: 'Camera method' | 'CameraSession member' | 'MCP tool' | 'CLI command'
    name: string
}

/**
 * What `check:guards` reports about the vocabulary: aliases that read the same under two canonical
 * names, and published names that are not canonical, naming the existing term when one means the same.
 */
/**
 * Value spellings retired for another name of the same thing: no setting may offer one again. Canon's
 * "1.6x crop" and Nikon's "DX crop" are both an APS-C crop of a 3:2 frame (2026-12-02).
 */
export const retiredValueSpellings: Readonly<Record<string, Readonly<Record<string, string>>>> = {
    aspectRatio: { '3:2 (1.6x crop)': '3:2 (APS-C crop)', '3:2 (DX crop)': '3:2 (APS-C crop)' },
}

/** Words refused as aliases, and why: each already names something else a reader would mean. */
export const rejectedAliases: Readonly<Record<string, string>> = {
    teleconverter: 'an optical lens adapter, not the digital zoom setting (digital teleconverter is the setting)',
    'still crop': 'no camera menu, SDK or reference names it',
}

/**
 * The value rules: no setting offers a retired spelling (`retiredValueSpellings`), and no term takes a
 * rejected alias (`rejectedAliases`). `values` is each setting's offered value names, as the generated
 * operation table lists them for its setter.
 */
export function valueVocabularyFailures(
    values: Readonly<Record<string, readonly string[]>>,
    terms: readonly CameraTerm[] = cameraVocabulary()
): string[] {
    const failures: string[] = []
    for (const [setting, retired] of Object.entries(retiredValueSpellings))
        for (const value of values[setting] ?? [])
            if (value in retired)
                failures.push(`${setting} offers ${value}, a retired spelling: name it ${retired[value]} (src/camera/vocabulary.ts retiredValueSpellings).`)
    const rejected = new Map(Object.entries(rejectedAliases).map(([word, why]) => [vocabularyKey(word), { word, why }]))
    for (const term of terms)
        for (const alias of term.aliases) {
            const refused = rejected.get(vocabularyKey(alias))
            if (refused) failures.push(`${term.name} takes the alias "${alias}", which is refused: it is ${refused.why}.`)
        }
    return failures
}

export function vocabularyFailures(published: readonly PublishedName[], terms: readonly CameraTerm[] = cameraVocabulary()): string[] {
    const { conflicts } = vocabularyIndex(terms)
    const failures = conflicts.map(conflict => `Vocabulary conflict: ${conflict}. Give each word one canonical name.`)
    for (const { surface, name } of published) {
        const found = findCameraTerm(name, terms)
        if (found?.match === 'name') continue
        if (found)
            failures.push(
                `${surface} ${name} is another name for ${found.term.name} (it reads "${vocabularyKey(name)}", as ${found.term.name}'s ` +
                    `${found.match === 'protocol' ? 'protocol word' : found.term.names.includes(found.word) ? 'name' : 'alias'} "${found.word}" does): ` +
                    `use ${found.term.name}, and add any new word to its aliases in src/camera/vocabulary.ts.`
            )
        else
            failures.push(
                `${surface} ${name} is not in the vocabulary. Look its words up with findCameraTerm; ` +
                    'if no existing term does the same, add it as a canonical name in src/camera/vocabulary.ts.'
            )
    }
    const publishedKeys = new Set(published.map(({ name }) => vocabularyKey(name)))
    if (published.length)
        for (const term of terms)
            for (const name of term.names)
                // A setting's id is what setControl takes; its getter and setter are what surfaces publish.
                if (!(term.kind === 'setting' && name === term.name) && !publishedKeys.has(vocabularyKey(name)))
                    failures.push(`Vocabulary name ${name} (${term.name}) names nothing any surface publishes: remove it.`)
    return failures
}
