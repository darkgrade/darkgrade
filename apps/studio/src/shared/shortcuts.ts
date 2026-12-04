/**
 * Studio's keyboard shortcuts: the actions a key can press, the system-wide combination saved for each (an Electron
 * accelerator such as `Control+Alt+Command+V`), and how a combination is read from the keyboard, checked and shown.
 * Every action is one of the toolbar's buttons; a shortcut presses that button and nothing more.
 */

import type { CameraState } from '@shared/ipc'

/**
 * The toolbar buttons a shortcut can press, in the order Settings and the Camera menu list them. `inApp` is the
 * Camera menu's key; `windowKey` is the single key that presses the button while Studio's window has the keyboard
 * and nothing is being typed (Return takes a photo and F focuses, like a tethering app).
 */
export const SHORTCUT_ACTIONS = [
    {
        id: 'voice',
        label: 'Voice',
        menuLabel: 'Voice',
        description: 'Starts listening. Press it again to stop; what you said is still carried out.',
        inApp: 'Command+L',
        windowKey: null,
        refused: "Couldn't switch voice",
    },
    {
        id: 'takePhoto',
        label: 'Take photo',
        menuLabel: 'Take Photo',
        description: 'Takes a photo, as the shutter button under the picture does.',
        inApp: 'Command+Return',
        windowKey: 'Return',
        refused: "Couldn't take a photo",
    },
    {
        id: 'record',
        label: 'Start or stop recording',
        menuLabel: 'Start or Stop Recording',
        description: 'Starts recording video, or stops the recording that is running.',
        inApp: 'Shift+Command+R',
        windowKey: null,
        refused: "Couldn't start recording",
    },
    {
        id: 'autofocus',
        label: 'Autofocus',
        menuLabel: 'Autofocus',
        description: 'Focuses once with the camera’s current focus area.',
        inApp: 'Shift+Command+A',
        windowKey: 'F',
        refused: "Couldn't autofocus",
    },
] as const

export type ShortcutAction = (typeof SHORTCUT_ACTIONS)[number]
export type ShortcutActionId = ShortcutAction['id']

/** Each action's system-wide combination, or null when it has none. */
export type ShortcutPreferences = Record<ShortcutActionId, string | null>

/**
 * Only Voice has a combination to start with: it is the one meant to be pressed from another app, and three modifiers
 * keep it clear of macOS and creative apps. The shutter, recording and autofocus have none until one is chosen, so
 * Studio claims no key from other apps, and never fires the camera, unasked.
 */
export const DEFAULT_SHORTCUTS: ShortcutPreferences = {
    voice: 'Control+Alt+Command+V',
    takePhoto: null,
    record: null,
    autofocus: null,
}

/** No action has a combination. */
export const NO_SHORTCUTS: ShortcutPreferences = { voice: null, takePhoto: null, record: null, autofocus: null }

export function shortcutAction(id: ShortcutActionId): ShortcutAction {
    return SHORTCUT_ACTIONS.find(action => action.id === id)!
}

/** The action a single key presses in Studio's window (`KeyboardEvent.key`: `Enter`, `f`), or null for any other key. */
export function windowKeyAction(key: string): ShortcutActionId | null {
    const pressed = canonicalKey(key)
    return SHORTCUT_ACTIONS.find(action => action.windowKey !== null && action.windowKey === pressed)?.id ?? null
}

/** Whether each action's combination is claimed, and why not when it could not be. */
export type ShortcutStatus = Record<ShortcutActionId, { accelerator: string | null; problem: string | null }>

// ------------------------------------------------------------ combinations

const MODIFIERS = ['Control', 'Alt', 'Shift', 'Command'] as const
type Modifier = (typeof MODIFIERS)[number]

const MODIFIER_ALIASES: Record<string, Modifier> = {
    control: 'Control',
    ctrl: 'Control',
    alt: 'Alt',
    option: 'Alt',
    shift: 'Shift',
    command: 'Command',
    cmd: 'Command',
    commandorcontrol: 'Command',
    cmdorctrl: 'Command',
    meta: 'Command',
    super: 'Command',
}

const MODIFIER_SYMBOLS: Record<Modifier, string> = { Control: '⌃', Alt: '⌥', Shift: '⇧', Command: '⌘' }

/** Keys by their place on the keyboard (`KeyboardEvent.code`), as Electron names them and as macOS draws them. */
const NAMED_KEYS: Record<string, { key: string; symbol: string }> = {
    Space: { key: 'Space', symbol: 'Space' },
    Enter: { key: 'Return', symbol: '↩' },
    NumpadEnter: { key: 'Return', symbol: '↩' },
    Tab: { key: 'Tab', symbol: '⇥' },
    Escape: { key: 'Escape', symbol: '⎋' },
    Backspace: { key: 'Backspace', symbol: '⌫' },
    Delete: { key: 'Delete', symbol: '⌦' },
    ArrowUp: { key: 'Up', symbol: '↑' },
    ArrowDown: { key: 'Down', symbol: '↓' },
    ArrowLeft: { key: 'Left', symbol: '←' },
    ArrowRight: { key: 'Right', symbol: '→' },
    Home: { key: 'Home', symbol: '↖' },
    End: { key: 'End', symbol: '↘' },
    PageUp: { key: 'PageUp', symbol: '⇞' },
    PageDown: { key: 'PageDown', symbol: '⇟' },
    Minus: { key: '-', symbol: '-' },
    Equal: { key: '=', symbol: '=' },
    Comma: { key: ',', symbol: ',' },
    Period: { key: '.', symbol: '.' },
    Slash: { key: '/', symbol: '/' },
    Backslash: { key: '\\', symbol: '\\' },
    BracketLeft: { key: '[', symbol: '[' },
    BracketRight: { key: ']', symbol: ']' },
    Semicolon: { key: ';', symbol: ';' },
    Quote: { key: "'", symbol: "'" },
    Backquote: { key: '`', symbol: '`' },
    NumpadDecimal: { key: 'numdec', symbol: 'Num .' },
    NumpadAdd: { key: 'numadd', symbol: 'Num +' },
    NumpadSubtract: { key: 'numsub', symbol: 'Num -' },
    NumpadMultiply: { key: 'nummult', symbol: 'Num *' },
    NumpadDivide: { key: 'numdiv', symbol: 'Num /' },
}

const KEY_SYMBOLS = new Map(Object.values(NAMED_KEYS).map(named => [named.key.toLowerCase(), named]))
const FUNCTION_KEY = /^F([1-9]|1[0-9]|2[0-4])$/i

/** A key as Electron names it, from a name in any case; null for one Studio does not offer. */
function canonicalKey(name: string): string | null {
    if (/^[a-z0-9]$/i.test(name)) return name.toUpperCase()
    if (FUNCTION_KEY.test(name)) return name.toUpperCase()
    if (/^num[0-9]$/i.test(name)) return name.toLowerCase()
    if (name.toLowerCase() === 'enter') return 'Return'
    if (name.toLowerCase() === 'esc') return 'Escape'
    return KEY_SYMBOLS.get(name.toLowerCase())?.key ?? null
}

interface Combination {
    modifiers: Modifier[]
    key: string
}

function parseAccelerator(accelerator: string): Combination | null {
    const parts = accelerator.split('+').map(part => part.trim())
    const key = canonicalKey(parts.at(-1) ?? '')
    if (!key) return null
    const held = new Set<Modifier>()
    for (const part of parts.slice(0, -1)) {
        const modifier = MODIFIER_ALIASES[part.toLowerCase()]
        if (!modifier || held.has(modifier)) return null
        held.add(modifier)
    }
    return { modifiers: MODIFIERS.filter(modifier => held.has(modifier)), key }
}

/**
 * A combination in the one spelling Studio saves and compares (`Control+Alt+Shift+Command+Key`), from any spelling
 * Electron takes; null when it is not a combination Studio offers.
 */
export function normalizeAccelerator(accelerator: string): string | null {
    const combination = parseAccelerator(accelerator)
    return combination ? [...combination.modifiers, combination.key].join('+') : null
}

/** A combination's keys as macOS draws them, modifiers first: `['⌃', '⌥', '⌘', 'V']`. */
export function acceleratorSymbols(accelerator: string): string[] {
    const combination = parseAccelerator(accelerator)
    if (!combination) return [accelerator]
    const { key } = combination
    const symbol = /^num[0-9]$/.test(key) ? `Num ${key.slice(3)}` : (KEY_SYMBOLS.get(key.toLowerCase())?.symbol ?? key)
    return [...combination.modifiers.map(modifier => MODIFIER_SYMBOLS[modifier]), symbol]
}

/** A combination in one string, as a menu shows it: `⌃⌥⌘V`. */
export function formatAccelerator(accelerator: string): string {
    return acceleratorSymbols(accelerator).join('')
}

/** What macOS and Studio's own menus already use; claiming one system-wide would break it everywhere. */
const RESERVED = new Map<string, string>(
    (
        [
            ['Command+Space', 'Spotlight'],
            ['Control+Space', 'switching input sources'],
            ['Control+Command+Space', 'the emoji picker'],
            ['Alt+Command+Space', 'Finder search'],
            ['Command+Tab', 'switching apps'],
            ['Command+`', 'switching windows'],
            ['Command+Q', 'Quit'],
            ['Control+Command+Q', 'locking the screen'],
            ['Command+W', 'Close'],
            ['Command+H', 'Hide'],
            ['Alt+Command+H', 'Hide Others'],
            ['Command+M', 'Minimise'],
            ['Command+,', 'Settings'],
            ['Command+A', 'Select All'],
            ['Command+C', 'Copy'],
            ['Command+V', 'Paste'],
            ['Command+X', 'Cut'],
            ['Command+Z', 'Undo'],
            ['Shift+Command+Z', 'Redo'],
            ['Command+R', 'Reload'],
            ['Command+0', 'Actual Size'],
            ['Command+=', 'Zoom In'],
            ['Command+-', 'Zoom Out'],
            ['Control+Command+F', 'full screen'],
            ['Alt+Command+Escape', 'Force Quit'],
            ['Shift+Command+3', 'screenshots'],
            ['Shift+Command+4', 'screenshots'],
            ['Shift+Command+5', 'screenshots'],
        ] as const
    ).map(([accelerator, use]) => [normalizeAccelerator(accelerator)!, use])
)

/**
 * Why a combination cannot be a system-wide shortcut, or null when it can. A system-wide shortcut takes its keys
 * from every app, so a key that types (alone or with Shift) is refused; a function key may stand alone.
 */
export function acceleratorProblem(accelerator: string): string | null {
    const combination = parseAccelerator(accelerator)
    if (!combination) return 'Studio can’t use that key in a shortcut.'
    const typesText = combination.modifiers.every(modifier => modifier === 'Shift')
    if (typesText && !FUNCTION_KEY.test(combination.key))
        return 'Hold ⌃, ⌥ or ⌘ as well, or use a function key: a shortcut works in every app, so this key would stop typing.'
    const reservedFor = RESERVED.get(normalizeAccelerator(accelerator)!)
    if (reservedFor) return `${formatAccelerator(accelerator)} is already ${reservedFor} on this Mac.`
    return null
}

/**
 * Why `accelerator` cannot be the shortcut for `actionId`: it is not a usable combination, another action has it, or
 * the Camera menu already uses it for something else. Null when it can.
 */
export function shortcutProblem(
    actionId: ShortcutActionId,
    accelerator: string,
    shortcuts: ShortcutPreferences
): string | null {
    const problem = acceleratorProblem(accelerator)
    if (problem) return problem
    const normalized = normalizeAccelerator(accelerator)
    for (const other of SHORTCUT_ACTIONS) {
        if (other.id === actionId) continue
        const taken = shortcuts[other.id]
        if (taken && normalizeAccelerator(taken) === normalized)
            return `${formatAccelerator(accelerator)} is already the shortcut for ${other.label}.`
        if (normalizeAccelerator(other.inApp) === normalized)
            return `${formatAccelerator(accelerator)} is ${other.label} in Studio’s Camera menu.`
    }
    return null
}

/** The keys held in one key press, as a `KeyboardEvent` reports them. */
export interface KeyPress {
    code: string
    metaKey: boolean
    ctrlKey: boolean
    altKey: boolean
    shiftKey: boolean
}

function heldModifiers(press: KeyPress): Modifier[] {
    const held: Record<Modifier, boolean> = {
        Control: press.ctrlKey,
        Alt: press.altKey,
        Shift: press.shiftKey,
        Command: press.metaKey,
    }
    return MODIFIERS.filter(modifier => held[modifier])
}

/** The modifiers held so far, as symbols, for a recorder to show while it waits for a key. */
export function heldModifierSymbols(press: KeyPress): string[] {
    return heldModifiers(press).map(modifier => MODIFIER_SYMBOLS[modifier])
}

/**
 * The combination a key press makes, read from the key's place on the keyboard (so ⌥, which changes the character a
 * key types, does not change the key). Null while only modifiers are held, or for a key Studio does not offer.
 */
export function acceleratorFromKeyPress(press: KeyPress): string | null {
    const { code } = press
    const key = /^Key[A-Z]$/.test(code)
        ? code.slice(3)
        : /^Digit[0-9]$/.test(code)
          ? code.slice(5)
          : /^Numpad[0-9]$/.test(code)
            ? `num${code.slice(6)}`
            : FUNCTION_KEY.test(code)
              ? code
              : (NAMED_KEYS[code]?.key ?? null)
    if (!key) return null
    return [...heldModifiers(press), key].join('+')
}

/**
 * Saved shortcuts made safe to use: an action that was never saved gets its default, a cleared one stays cleared, and
 * a combination Studio cannot use, or one an earlier action already has, is cleared.
 */
export function sanitizeShortcuts(saved: unknown): ShortcutPreferences {
    const source = saved && typeof saved === 'object' ? (saved as Record<string, unknown>) : {}
    const shortcuts: ShortcutPreferences = { ...NO_SHORTCUTS }
    for (const action of SHORTCUT_ACTIONS) {
        const value = source[action.id]
        const savedCombination = typeof value === 'string' ? normalizeAccelerator(value) : null
        const wanted = action.id in source ? savedCombination : DEFAULT_SHORTCUTS[action.id]
        // The actions after this one are still empty here, so of two that share a combination the first keeps it.
        if (wanted && !shortcutProblem(action.id, wanted, shortcuts)) shortcuts[action.id] = wanted
    }
    return shortcuts
}

// ----------------------------------------------------------------- actions

/** What the toolbar's buttons go by: the same things that disable them. */
export interface ToolbarState {
    connected: boolean
    /** A camera request is running. */
    busy: boolean
    /** Studio is reading the card, downloading from it or opening a preview. */
    readingCard: boolean
    /** A file preview covers the toolbar. */
    previewOpen: boolean
    recording: boolean
    /** The camera's own reason it cannot do one of these now (its button is off and says so on hover); null when it can. */
    cameraRefuses: { takePhoto: string | null; autofocus: string | null; startRecording: string | null }
}

/** The toolbar's state from the camera's own (its connection, its take, what it says each action can do) and Studio's. */
export function toolbarState(
    camera: Pick<CameraState, 'connected' | 'recording' | 'actions'>,
    studio: Pick<ToolbarState, 'busy' | 'readingCard' | 'previewOpen'>
): ToolbarState {
    const refuses = (name: 'takePhoto' | 'autofocus' | 'startRecording'): string | null => {
        const availability = camera.connected ? camera.actions?.[name] : undefined
        return availability && !availability.supported ? availability.reason : null
    }
    return {
        ...studio,
        connected: camera.connected,
        recording: camera.recording,
        cameraRefuses: {
            takePhoto: refuses('takePhoto'),
            autofocus: refuses('autofocus'),
            startRecording: refuses('startRecording'),
        },
    }
}

/** The toolbar buttons' own handlers. */
export interface ToolbarHandlers {
    toggleVoice(): void
    takePhoto(): void
    autofocus(): void
    startRecording(): void
    stopRecording(): void
}

/** Why Focus, the shutter and Record are disabled now, or null while they can be pressed. */
function cameraButtonsDisabled(state: ToolbarState): string | null {
    if (!state.connected) return 'No camera is connected.'
    if (state.previewOpen) return 'Close the file preview first.'
    if (state.readingCard) return 'Studio is reading the card.'
    if (state.busy) return 'The camera is busy.'
    return null
}

/**
 * Why an action's toolbar button is disabled now, or null while it can be pressed: the one answer the button itself,
 * its keys and its shortcuts all go by. Voice is never disabled, and Stop recording needs only a camera.
 */
export function toolbarButtonDisabled(actionId: ShortcutActionId, state: ToolbarState): string | null {
    if (actionId === 'voice') return null
    if (actionId === 'record' && state.recording) return state.connected ? null : 'No camera is connected.'
    const button = actionId === 'record' ? 'startRecording' : actionId
    return cameraButtonsDisabled(state) ?? state.cameraRefuses[button]
}

/**
 * Presses the toolbar button a shortcut or key stands for, through that button's own handler. A button that is
 * disabled is not pressed: the reason comes back instead (null when it was pressed).
 */
export function pressToolbarButton(
    actionId: ShortcutActionId,
    state: ToolbarState,
    handlers: ToolbarHandlers
): string | null {
    const disabled = toolbarButtonDisabled(actionId, state)
    if (disabled) return disabled
    if (actionId === 'voice') handlers.toggleVoice()
    else if (actionId !== 'record') handlers[actionId]()
    else if (state.recording) handlers.stopRecording()
    else handlers.startRecording()
    return null
}

// ------------------------------------------------------------- voice setup

/** What a Voice press from another app needs to know: the speech engine's phase and macOS's word on the microphone. */
export interface VoiceReadiness {
    enginePhase: string
    /** `systemPreferences.getMediaAccessStatus('microphone')`: `granted`, `denied`, `restricted`, `not-determined`. */
    microphoneAccess: string
}

/**
 * Why Voice cannot start listening without a click in Studio's window: its one-time download has not been agreed to,
 * or macOS has not allowed the microphone. Null when a press can start it from the background.
 */
export function voiceSetupNeeded(readiness: VoiceReadiness): string | null {
    if (readiness.enginePhase === 'not-downloaded')
        return 'Voice needs a one-time download before it can listen. Press Set up voice to start it.'
    if (readiness.microphoneAccess === 'granted') return null
    return readiness.microphoneAccess === 'not-determined'
        ? 'Voice needs the microphone. Allow it when macOS asks.'
        : 'Voice needs the microphone. Allow Darkgrade Studio in System Settings › Privacy & Security › Microphone.'
}
