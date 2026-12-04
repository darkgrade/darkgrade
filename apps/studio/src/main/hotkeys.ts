import { preferences } from '@main/preferences'
import { IPC_EVENTS } from '@shared/ipc'
import {
    formatAccelerator,
    NO_SHORTCUTS,
    SHORTCUT_ACTIONS,
    type ShortcutActionId,
    type ShortcutPreferences,
    type ShortcutStatus,
} from '@shared/shortcuts'
import { app, BrowserWindow, globalShortcut } from 'electron'

/** What claims a key combination from the system: Electron's `globalShortcut`, or a stand-in in tests. */
export interface ShortcutRegistrar {
    /** False when the system would not give the combination up; may throw for one it cannot read. */
    register(accelerator: string, pressed: () => void): boolean
    unregister(accelerator: string): void
}

/**
 * Studio's system-wide shortcuts: each action's combination is claimed from the system, so it works while another app
 * is in front, and given back when it changes, is cleared, or Studio quits. A combination the system refuses is
 * reported in `status`, never retried behind the user's back.
 */
export class GlobalShortcuts {
    private wanted: ShortcutPreferences = { ...NO_SHORTCUTS }
    private claimed = new Map<ShortcutActionId, string>()
    private problems = new Map<ShortcutActionId, string>()
    private suspended = false

    constructor(
        private readonly registrar: ShortcutRegistrar,
        private readonly pressed: (action: ShortcutActionId) => void
    ) {}

    /** Claims what `shortcuts` asks for; a combination that did not change stays claimed and is not asked for again. */
    apply(shortcuts: ShortcutPreferences): ShortcutStatus {
        this.wanted = { ...shortcuts }
        if (this.suspended) return this.status()
        for (const [action, accelerator] of this.claimed) if (shortcuts[action] !== accelerator) this.release(action)
        for (const { id } of SHORTCUT_ACTIONS) {
            const accelerator = shortcuts[id]
            if (!accelerator) this.problems.delete(id)
            else if (this.claimed.get(id) !== accelerator) this.claim(id, accelerator)
        }
        return this.status()
    }

    /**
     * Gives every combination back while one is being typed into Settings (a claimed one never reaches the window),
     * and claims them again afterwards.
     */
    suspend(suspended: boolean): ShortcutStatus {
        if (suspended === this.suspended) return this.status()
        this.suspended = suspended
        if (suspended) {
            for (const action of [...this.claimed.keys()]) this.release(action)
            return this.status()
        }
        return this.apply(this.wanted)
    }

    status(): ShortcutStatus {
        return Object.fromEntries(
            SHORTCUT_ACTIONS.map(({ id }) => [
                id,
                { accelerator: this.wanted[id], problem: this.problems.get(id) ?? null },
            ])
        ) as ShortcutStatus
    }

    /** Gives every combination back, for good: at quit. */
    dispose(): void {
        for (const action of [...this.claimed.keys()]) this.release(action)
        this.wanted = { ...NO_SHORTCUTS }
        this.problems.clear()
    }

    private claim(action: ShortcutActionId, accelerator: string): void {
        let claimed = false
        try {
            claimed = this.registrar.register(accelerator, () => this.pressed(action))
        } catch {
            this.problems.set(action, `Studio can’t use ${formatAccelerator(accelerator)} as a shortcut.`)
            return
        }
        if (!claimed) {
            this.problems.set(
                action,
                `${formatAccelerator(accelerator)} is in use by macOS or another app, so it won’t reach Studio. Choose another.`
            )
            return
        }
        this.claimed.set(action, accelerator)
        this.problems.delete(action)
    }

    private release(action: ShortcutActionId): void {
        const accelerator = this.claimed.get(action)
        if (!accelerator) return
        this.registrar.unregister(accelerator)
        this.claimed.delete(action)
    }
}

/**
 * The running app's shortcuts: Electron's `globalShortcut`, following the saved preferences. A shortcut (or its
 * Camera menu item) is sent to Studio's main window, which presses the toolbar button it stands for; the window is
 * not brought forward, so the app the user is in keeps the keyboard. The one exception is a Voice press that cannot
 * start listening without a click in the window (see `start`): that brings Studio forward and says why.
 */
class StudioShortcuts {
    private readonly shortcuts = new GlobalShortcuts(
        {
            register: (accelerator, pressed) => globalShortcut.register(accelerator, pressed),
            unregister: accelerator => globalShortcut.unregister(accelerator),
        },
        action => this.press(action)
    )
    private getWindow: () => BrowserWindow | null = () => null
    private voiceSetupNeeded: () => string | null = () => null
    private stopFollowingPreferences: (() => void) | null = null

    /**
     * Claims the saved shortcuts; call once the app is ready (Electron cannot claim a key before that).
     * `voiceSetupNeeded` answers why Voice needs a click in the window before it can listen (its one-time download,
     * the microphone's permission), or null when a press can start it.
     */
    start(getWindow: () => BrowserWindow | null, voiceSetupNeeded: () => string | null = () => null): void {
        if (this.stopFollowingPreferences) return
        this.getWindow = getWindow
        this.voiceSetupNeeded = voiceSetupNeeded
        let applied = JSON.stringify(preferences.get().shortcuts)
        this.shortcuts.apply(preferences.get().shortcuts)
        this.stopFollowingPreferences = preferences.onChange(current => {
            const next = JSON.stringify(current.shortcuts)
            if (next === applied) return
            applied = next
            this.announce(this.shortcuts.apply(current.shortcuts))
        })
    }

    /** Presses an action's toolbar button in Studio's main window; nothing happens while that window is closed. */
    press(action: ShortcutActionId): void {
        const window = this.getWindow()
        if (!window || window.isDestroyed()) return
        const setupNeeded = action === 'voice' && !window.isFocused() ? this.voiceSetupNeeded() : null
        if (!setupNeeded) return window.webContents.send(IPC_EVENTS.ShortcutAction, action)
        // Nobody would see the setup step behind another app: this once, Studio takes the keyboard.
        if (window.isMinimized()) window.restore()
        window.show()
        app.focus({ steal: true })
        window.webContents.send(IPC_EVENTS.VoiceSetupNeeded, setupNeeded)
    }

    status(): ShortcutStatus {
        return this.shortcuts.status()
    }

    /** Lets Settings read a combination from the keyboard: see GlobalShortcuts.suspend. */
    suspend(suspended: boolean): ShortcutStatus {
        const status = this.shortcuts.suspend(suspended)
        this.announce(status)
        return status
    }

    /** Gives every combination back to the system; called as Studio quits. */
    stop(): void {
        this.stopFollowingPreferences?.()
        this.stopFollowingPreferences = null
        this.shortcuts.dispose()
    }

    private announce(status: ShortcutStatus): void {
        for (const window of BrowserWindow.getAllWindows())
            if (!window.isDestroyed()) window.webContents.send(IPC_EVENTS.ShortcutStatus, status)
    }
}

export const studioShortcuts = new StudioShortcuts()
