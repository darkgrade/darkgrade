import {
    acceleratorFromKeyPress,
    acceleratorProblem,
    acceleratorSymbols,
    DEFAULT_SHORTCUTS,
    formatAccelerator,
    NO_SHORTCUTS,
    normalizeAccelerator,
    pressToolbarButton,
    sanitizeShortcuts,
    SHORTCUT_ACTIONS,
    shortcutProblem,
    toolbarButtonDisabled,
    toolbarState,
    voiceSetupNeeded,
    windowKeyAction,
    type KeyPress,
    type ShortcutActionId,
    type ToolbarState,
} from '@shared/shortcuts'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

/** Stands in for the system's key table: what Electron's globalShortcut claims, refuses and gives back. */
const system = vi.hoisted(() => {
    const claimed = new Map<string, () => void>()
    return {
        claimed,
        /** Combinations another app holds: the system refuses them. */
        heldElsewhere: new Set<string>(),
        /** Combinations Electron cannot read: registering one throws. */
        unreadable: new Set<string>(),
        sent: [] as { channel: string; payload: unknown }[],
        userData: '',
        /** Studio's main window has the keyboard; false while another app is in front. */
        windowFocused: true,
        windowMinimized: false,
        /** What brought Studio forward, in order. */
        broughtForward: [] as string[],
    }
})

vi.mock('electron', () => {
    const window = {
        isDestroyed: () => false,
        isFocused: () => system.windowFocused,
        isMinimized: () => system.windowMinimized,
        restore: () => system.broughtForward.push('restore'),
        show: () => system.broughtForward.push('show'),
        webContents: {
            send: (channel: string, payload: unknown) => system.sent.push({ channel, payload }),
        },
    }
    return {
        app: { getPath: () => system.userData, focus: () => system.broughtForward.push('focus') },
        BrowserWindow: { getAllWindows: () => [window] },
        globalShortcut: {
            register: (accelerator: string, pressed: () => void) => {
                if (system.unreadable.has(accelerator)) throw new TypeError(`conversion failure from ${accelerator}`)
                if (system.heldElsewhere.has(accelerator) || system.claimed.has(accelerator)) return false
                system.claimed.set(accelerator, pressed)
                return true
            },
            unregister: (accelerator: string) => void system.claimed.delete(accelerator),
        },
    }
})

beforeEach(() => {
    system.claimed.clear()
    system.heldElsewhere.clear()
    system.unreadable.clear()
    system.sent.length = 0
    system.windowFocused = true
    system.windowMinimized = false
    system.broughtForward.length = 0
    system.userData = mkdtempSync(join(tmpdir(), 'studio-shortcuts-'))
    vi.resetModules()
})

const press = (code: string, modifiers: Partial<KeyPress> = {}): KeyPress => ({
    code,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    ...modifiers,
})

describe('a key combination', () => {
    it('is saved in one spelling whatever spelling it arrives in', () => {
        expect(normalizeAccelerator('cmd+ctrl+option+v')).toBe('Control+Alt+Command+V')
        expect(normalizeAccelerator('CommandOrControl+Shift+enter')).toBe('Shift+Command+Return')
        expect(normalizeAccelerator('f13')).toBe('F13')
        expect(normalizeAccelerator('Command+Command+V')).toBeNull()
        expect(normalizeAccelerator('Hyper+V')).toBeNull()
        expect(normalizeAccelerator('Command+MediaPlayPause')).toBeNull()
        expect(normalizeAccelerator('')).toBeNull()
    })

    it('is shown with the macOS symbols, modifiers first in the system’s order', () => {
        expect(formatAccelerator('Command+Alt+Control+V')).toBe('⌃⌥⌘V')
        expect(acceleratorSymbols('Shift+Command+Return')).toEqual(['⇧', '⌘', '↩'])
        expect(acceleratorSymbols('Control+Alt+num5')).toEqual(['⌃', '⌥', 'Num 5'])
        expect(formatAccelerator('F18')).toBe('F18')
    })

    it('is read from where the key is, so Option does not change which key it is', () => {
        expect(acceleratorFromKeyPress(press('KeyV', { ctrlKey: true, altKey: true, metaKey: true }))).toBe(
            'Control+Alt+Command+V'
        )
        expect(acceleratorFromKeyPress(press('Digit8', { altKey: true, shiftKey: true }))).toBe('Alt+Shift+8')
        expect(acceleratorFromKeyPress(press('Enter', { metaKey: true }))).toBe('Command+Return')
        expect(acceleratorFromKeyPress(press('Numpad3', { ctrlKey: true }))).toBe('Control+num3')
        expect(acceleratorFromKeyPress(press('F19'))).toBe('F19')
        expect(acceleratorFromKeyPress(press('MetaLeft', { metaKey: true }))).toBeNull()
        expect(acceleratorFromKeyPress(press('AudioVolumeUp'))).toBeNull()
    })

    it('is refused when it would stop a key typing in every app, or is already the system’s', () => {
        expect(acceleratorProblem('V')).toMatch(/stop typing/)
        expect(acceleratorProblem('Shift+V')).toMatch(/stop typing/)
        expect(acceleratorProblem('Return')).toMatch(/stop typing/)
        expect(acceleratorProblem('Command+Q')).toMatch(/⌘Q is already Quit/)
        expect(acceleratorProblem('cmd+space')).toMatch(/Spotlight/)
        expect(acceleratorProblem('Command+Plus')).toMatch(/can’t use that key/)
        expect(acceleratorProblem('F13')).toBeNull()
        expect(acceleratorProblem('Shift+F5')).toBeNull()
        expect(acceleratorProblem('Control+Alt+Command+V')).toBeNull()
    })
})

describe('the shortcuts as a set', () => {
    it('gives Voice a combination to start with and leaves the camera’s buttons without one', () => {
        expect(DEFAULT_SHORTCUTS).toEqual({
            voice: 'Control+Alt+Command+V',
            takePhoto: null,
            record: null,
            autofocus: null,
        })
        expect(shortcutProblem('voice', DEFAULT_SHORTCUTS.voice!, NO_SHORTCUTS)).toBeNull()
    })

    it('refuses a combination another action has, and one the Camera menu uses for another action', () => {
        const shortcuts = { ...DEFAULT_SHORTCUTS, takePhoto: 'Control+Alt+Command+P' }
        expect(shortcutProblem('record', 'ctrl+alt+cmd+p', shortcuts)).toBe(
            '⌃⌥⌘P is already the shortcut for Take photo.'
        )
        expect(shortcutProblem('takePhoto', 'Control+Alt+Command+P', shortcuts)).toBeNull()
        expect(shortcutProblem('voice', 'Command+Return', shortcuts)).toMatch(/Take photo in Studio’s Camera menu/)
        expect(shortcutProblem('takePhoto', 'Command+Return', shortcuts)).toBeNull()
    })

    it('keeps the Camera menu’s own keys distinct, each with a modifier so none fires while typing', () => {
        const inApp = SHORTCUT_ACTIONS.map(action => normalizeAccelerator(action.inApp))
        expect(new Set(inApp).size).toBe(SHORTCUT_ACTIONS.length)
        for (const action of SHORTCUT_ACTIONS) expect(acceleratorProblem(action.inApp)).toBeNull()
    })

    it('reads saved shortcuts safely: defaults where never saved, cleared stays cleared, bad or doubled ones dropped', () => {
        expect(sanitizeShortcuts(undefined)).toEqual(DEFAULT_SHORTCUTS)
        expect(sanitizeShortcuts('nonsense')).toEqual(DEFAULT_SHORTCUTS)
        expect(sanitizeShortcuts({ voice: null })).toEqual(NO_SHORTCUTS)
        expect(sanitizeShortcuts({ takePhoto: 'cmd+alt+ctrl+p', autofocus: 'F' })).toEqual({
            ...DEFAULT_SHORTCUTS,
            takePhoto: 'Control+Alt+Command+P',
            autofocus: null,
        })
        expect(sanitizeShortcuts({ voice: 'F13', takePhoto: 'F13', record: 42 })).toEqual({
            ...NO_SHORTCUTS,
            voice: 'F13',
        })
    })
})

describe('a shortcut pressing its toolbar button', () => {
    const idle: ToolbarState = {
        connected: true,
        busy: false,
        readingCard: false,
        previewOpen: false,
        recording: false,
        cameraRefuses: { takePhoto: null, autofocus: null, startRecording: null },
    }
    function pressed(action: ShortcutActionId, state: ToolbarState): { refusal: string | null; called: string[] } {
        const called: string[] = []
        const refusal = pressToolbarButton(action, state, {
            toggleVoice: () => called.push('toggleVoice'),
            takePhoto: () => called.push('takePhoto'),
            autofocus: () => called.push('autofocus'),
            startRecording: () => called.push('startRecording'),
            stopRecording: () => called.push('stopRecording'),
        })
        return { refusal, called }
    }

    it('calls that button’s handler, once, and no other', () => {
        expect(pressed('voice', idle)).toEqual({ refusal: null, called: ['toggleVoice'] })
        expect(pressed('takePhoto', idle)).toEqual({ refusal: null, called: ['takePhoto'] })
        expect(pressed('autofocus', idle)).toEqual({ refusal: null, called: ['autofocus'] })
        expect(pressed('record', idle)).toEqual({ refusal: null, called: ['startRecording'] })
        expect(pressed('record', { ...idle, recording: true })).toEqual({ refusal: null, called: ['stopRecording'] })
    })

    it('does not press a disabled button, and says why', () => {
        for (const action of ['takePhoto', 'autofocus', 'record'] as const) {
            expect(pressed(action, { ...idle, connected: false })).toEqual({
                refusal: 'No camera is connected.',
                called: [],
            })
            expect(pressed(action, { ...idle, busy: true })).toEqual({ refusal: 'The camera is busy.', called: [] })
            expect(pressed(action, { ...idle, readingCard: true }).called).toEqual([])
            expect(pressed(action, { ...idle, previewOpen: true }).called).toEqual([])
        }
    })

    it('gives the camera’s own reason for an action it cannot do in its current mode', () => {
        const movieMode = {
            ...idle,
            cameraRefuses: { ...idle.cameraRefuses, takePhoto: 'The camera is in movie mode' },
        }
        expect(pressed('takePhoto', movieMode)).toEqual({ refusal: 'The camera is in movie mode', called: [] })
        expect(pressed('autofocus', movieMode).called).toEqual(['autofocus'])
    })

    it('is pressed by the window’s own keys through the same door: Return and F do nothing the buttons would not', () => {
        expect(windowKeyAction('Enter')).toBe('takePhoto')
        expect(windowKeyAction('f')).toBe('autofocus')
        expect(windowKeyAction('F')).toBe('autofocus')
        for (const key of ['r', 'v', ' ', 'Escape', 'F5', 'Shift']) expect(windowKeyAction(key)).toBeNull()

        // The camera says what it cannot do now (CameraState.actions): its key is as dead as its button, for that reason.
        const supported = { supported: true, reason: null }
        const camera = {
            connected: true,
            recording: false,
            actions: {
                autofocus: { supported: false, reason: 'The lens is set to manual focus' },
                takePhoto: { supported: false, reason: 'Put the lever at Photo' },
                startRecording: supported,
                setFocusPoint: supported,
                resetFocusPoint: supported,
                nudgeFocus: supported,
                zoomTo: supported,
            },
        }
        const studio = { busy: false, readingCard: false, previewOpen: false }
        const movieMode = toolbarState(camera, studio)
        expect(pressed(windowKeyAction('Enter')!, movieMode)).toEqual({ refusal: 'Put the lever at Photo', called: [] })
        expect(pressed(windowKeyAction('f')!, movieMode)).toEqual({
            refusal: 'The lens is set to manual focus',
            called: [],
        })
        expect(pressed('record', movieMode).called).toEqual(['startRecording'])
        // What the button shows as disabled is exactly what a press is refused for.
        for (const action of SHORTCUT_ACTIONS)
            expect(toolbarButtonDisabled(action.id, movieMode)).toBe(pressed(action.id, movieMode).refusal)

        // Until the camera has said anything, and once it is gone, its own reasons hold nothing back.
        const unread = toolbarState({ ...camera, actions: null }, studio)
        expect(pressed(windowKeyAction('Enter')!, unread).called).toEqual(['takePhoto'])
        const gone = toolbarState({ ...camera, connected: false }, studio)
        expect(pressed(windowKeyAction('Enter')!, gone).refusal).toBe('No camera is connected.')
    })

    it('still switches voice with no camera, and still stops a recording while the camera is busy', () => {
        expect(pressed('voice', { ...idle, connected: false, busy: true }).called).toEqual(['toggleVoice'])
        expect(pressed('record', { ...idle, recording: true, busy: true, readingCard: true }).called).toEqual([
            'stopRecording',
        ])
    })
})

describe('claiming shortcuts from the system', () => {
    it('claims what is asked, swaps a changed one, leaves an unchanged one alone and gives back a cleared one', async () => {
        const { GlobalShortcuts } = await import('@main/hotkeys')
        const fired: ShortcutActionId[] = []
        const registered: string[] = []
        const shortcuts = new GlobalShortcuts(
            {
                register: (accelerator, callback) => {
                    registered.push(accelerator)
                    system.claimed.set(accelerator, callback)
                    return true
                },
                unregister: accelerator => void system.claimed.delete(accelerator),
            },
            action => fired.push(action)
        )

        shortcuts.apply({ ...DEFAULT_SHORTCUTS, takePhoto: 'F13' })
        expect([...system.claimed.keys()]).toEqual(['Control+Alt+Command+V', 'F13'])
        system.claimed.get('F13')!()
        system.claimed.get('Control+Alt+Command+V')!()
        expect(fired).toEqual(['takePhoto', 'voice'])

        const status = shortcuts.apply({ ...DEFAULT_SHORTCUTS, takePhoto: 'F14', record: 'F15' })
        expect([...system.claimed.keys()].sort()).toEqual(['Control+Alt+Command+V', 'F14', 'F15'])
        expect(registered).toEqual(['Control+Alt+Command+V', 'F13', 'F14', 'F15'])
        expect(status.takePhoto).toEqual({ accelerator: 'F14', problem: null })

        shortcuts.apply(NO_SHORTCUTS)
        expect(system.claimed.size).toBe(0)
    })

    it('gives everything back while Settings reads a new combination, then claims the saved ones again', async () => {
        const { GlobalShortcuts } = await import('@main/hotkeys')
        const { globalShortcut } = await import('electron')
        const shortcuts = new GlobalShortcuts(globalShortcut, () => {})
        shortcuts.apply(DEFAULT_SHORTCUTS)
        shortcuts.suspend(true)
        expect(system.claimed.size).toBe(0)
        // Saved while suspended: kept, and claimed only once the recorder is done.
        shortcuts.apply({ ...DEFAULT_SHORTCUTS, voice: 'F16' })
        expect(system.claimed.size).toBe(0)
        shortcuts.suspend(false)
        expect([...system.claimed.keys()]).toEqual(['F16'])
        shortcuts.dispose()
        expect(system.claimed.size).toBe(0)
    })

    it('says so when another app holds the combination or Electron cannot read it, and recovers when it changes', async () => {
        const { GlobalShortcuts } = await import('@main/hotkeys')
        const { globalShortcut } = await import('electron')
        const shortcuts = new GlobalShortcuts(globalShortcut, () => {})
        system.heldElsewhere.add('Control+Alt+Command+V')
        system.unreadable.add('F20')

        const status = shortcuts.apply({ ...DEFAULT_SHORTCUTS, record: 'F20', autofocus: 'F17' })
        expect(status.voice.problem).toMatch(/⌃⌥⌘V is in use by macOS or another app/)
        expect(status.record.problem).toMatch(/can’t use F20/)
        expect(status.autofocus.problem).toBeNull()
        expect([...system.claimed.keys()]).toEqual(['F17'])

        const fixed = shortcuts.apply({ ...NO_SHORTCUTS, voice: 'Control+Alt+Command+L', autofocus: 'F17' })
        expect(fixed.voice).toEqual({ accelerator: 'Control+Alt+Command+L', problem: null })
        expect(fixed.record).toEqual({ accelerator: null, problem: null })
    })
})

describe('Studio’s shortcuts, from preferences to the window', () => {
    it('saves shortcuts cleaned up, and reads them back after a restart', async () => {
        const first = (await import('@main/preferences')).preferences
        expect(first.get().shortcuts).toEqual(DEFAULT_SHORTCUTS)
        first.set({ shortcuts: { voice: 'cmd+alt+ctrl+space', takePhoto: 'F13', record: 'F13', autofocus: 'Q' } })
        const cleaned = { voice: 'Control+Alt+Command+Space', takePhoto: 'F13', record: null, autofocus: null }
        expect(first.get().shortcuts).toEqual(cleaned)

        vi.resetModules()
        const restarted = (await import('@main/preferences')).preferences
        expect(restarted.get().shortcuts).toEqual(cleaned)
    })

    it('repairs a preferences file edited by hand, and keeps one from before shortcuts existed working', async () => {
        const path = join(system.userData, 'preferences.json')
        writeFileSync(path, JSON.stringify({ developerMode: true }))
        expect((await import('@main/preferences')).preferences.get().shortcuts).toEqual(DEFAULT_SHORTCUTS)

        vi.resetModules()
        writeFileSync(path, JSON.stringify({ shortcuts: { voice: 'Command+Q', takePhoto: ['F13'] } }))
        const { preferences } = await import('@main/preferences')
        expect(preferences.get().shortcuts).toEqual(NO_SHORTCUTS)
    })

    it('sends a pressed shortcut to the window, follows a change in Settings, and lets go of every key at quit', async () => {
        const { IPC_EVENTS } = await import('@shared/ipc')
        const { preferences } = await import('@main/preferences')
        const { studioShortcuts } = await import('@main/hotkeys')
        const { BrowserWindow } = await import('electron')
        const window = BrowserWindow.getAllWindows()[0]

        studioShortcuts.start(() => window)
        system.claimed.get('Control+Alt+Command+V')!()
        expect(system.sent).toEqual([{ channel: IPC_EVENTS.ShortcutAction, payload: 'voice' }])

        system.sent.length = 0
        system.heldElsewhere.add('F13')
        preferences.set({ shortcuts: { ...DEFAULT_SHORTCUTS, voice: 'F18', record: 'F13' } })
        expect([...system.claimed.keys()]).toEqual(['F18'])
        expect(system.sent).toHaveLength(1)
        expect(system.sent[0].channel).toBe(IPC_EVENTS.ShortcutStatus)
        expect(system.sent[0].payload).toMatchObject({
            voice: { accelerator: 'F18', problem: null },
            record: { accelerator: 'F13', problem: expect.stringMatching(/in use/) },
        })
        expect(studioShortcuts.status().record.problem).toMatch(/in use/)

        // A change to another setting neither re-claims nor re-announces.
        system.sent.length = 0
        preferences.set({ developerMode: true })
        expect(system.sent).toEqual([])

        // The Camera menu's item takes the same road as the key.
        studioShortcuts.press('takePhoto')
        expect(system.sent).toEqual([{ channel: IPC_EVENTS.ShortcutAction, payload: 'takePhoto' }])

        studioShortcuts.stop()
        expect(system.claimed.size).toBe(0)
        preferences.set({ shortcuts: { ...DEFAULT_SHORTCUTS, voice: 'F19' } })
        expect(system.claimed.size).toBe(0)
    })

    it('brings Studio forward for a Voice press from another app only when voice cannot start without a click, and says why', async () => {
        const { IPC_EVENTS } = await import('@shared/ipc')
        const { studioShortcuts } = await import('@main/hotkeys')
        const { BrowserWindow } = await import('electron')
        const window = BrowserWindow.getAllWindows()[0]
        const readiness = { enginePhase: 'not-downloaded', microphoneAccess: 'granted' }
        studioShortcuts.start(
            () => window,
            () => voiceSetupNeeded(readiness)
        )
        const voiceKey = system.claimed.get('Control+Alt+Command+V')!

        // Studio in front: the press opens the panel, where Set up voice is in plain sight.
        voiceKey()
        expect(system.broughtForward).toEqual([])
        expect(system.sent).toEqual([{ channel: IPC_EVENTS.ShortcutAction, payload: 'voice' }])

        // Behind another app, minimised: the setup step would go unseen, so Studio comes forward to it.
        system.sent.length = 0
        system.windowFocused = false
        system.windowMinimized = true
        voiceKey()
        expect(system.broughtForward).toEqual(['restore', 'show', 'focus'])
        expect(system.sent).toEqual([
            { channel: IPC_EVENTS.VoiceSetupNeeded, payload: expect.stringMatching(/one-time download/) },
        ])

        // Set up, but macOS has not allowed the microphone: forward again, for that reason.
        system.sent.length = 0
        system.broughtForward.length = 0
        system.windowMinimized = false
        readiness.enginePhase = 'idle'
        readiness.microphoneAccess = 'denied'
        voiceKey()
        expect(system.broughtForward).toEqual(['show', 'focus'])
        expect(system.sent).toEqual([
            { channel: IPC_EVENTS.VoiceSetupNeeded, payload: expect.stringMatching(/Privacy & Security › Microphone/) },
        ])

        // Voice ready: the press switches it from the background and the other app keeps the keyboard.
        system.sent.length = 0
        system.broughtForward.length = 0
        readiness.microphoneAccess = 'granted'
        voiceKey()
        expect(system.broughtForward).toEqual([])
        expect(system.sent).toEqual([{ channel: IPC_EVENTS.ShortcutAction, payload: 'voice' }])

        // The camera's shortcuts never take the keyboard, whatever voice needs.
        system.sent.length = 0
        readiness.enginePhase = 'not-downloaded'
        studioShortcuts.press('takePhoto')
        expect(system.broughtForward).toEqual([])
        expect(system.sent).toEqual([{ channel: IPC_EVENTS.ShortcutAction, payload: 'takePhoto' }])
        studioShortcuts.stop()
    })

    it('knows when voice needs a click first: before its download, and until macOS allows the microphone', () => {
        expect(voiceSetupNeeded({ enginePhase: 'not-downloaded', microphoneAccess: 'granted' })).toMatch(/Set up voice/)
        expect(voiceSetupNeeded({ enginePhase: 'idle', microphoneAccess: 'not-determined' })).toMatch(/when macOS asks/)
        expect(voiceSetupNeeded({ enginePhase: 'ready', microphoneAccess: 'restricted' })).toMatch(/System Settings/)
        for (const enginePhase of ['idle', 'starting', 'downloading', 'ready', 'error'])
            expect(voiceSetupNeeded({ enginePhase, microphoneAccess: 'granted' })).toBeNull()
    })

    it('does nothing, and does not throw, when a shortcut fires with the main window closed', async () => {
        const { studioShortcuts } = await import('@main/hotkeys')
        studioShortcuts.start(() => null)
        system.claimed.get('Control+Alt+Command+V')!()
        expect(system.sent).toEqual([])
        studioShortcuts.stop()
    })
})
