import { preferences } from '@main/preferences'
import { rendererDocumentUrl } from '@main/renderer-security'
import { app, BrowserWindow, type BrowserWindowConstructorOptions } from 'electron'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

/** The built main process's folder; the preload, renderer and icon sit beside it. */
export const mainDirectory = fileURLToPath(new URL('.', import.meta.url))

/** The one renderer document every Studio window loads (a window picks its view by hash). */
export const studioRendererUrl = rendererDocumentUrl(
    pathToFileURL(join(mainDirectory, '../renderer/index.html')).href,
    app.isPackaged,
    process.env.ELECTRON_RENDERER_URL
)

/** The renderer document at one hash route (`preferences`, `perf`). */
export function studioRouteUrl(route: string): string {
    const url = new URL(studioRendererUrl)
    url.hash = route
    return url.href
}

/**
 * The end-to-end walk's launch (`STUDIO_E2E_BACKGROUND=1`, set by e2e/run-each-camera.ts): Studio runs with no Dock
 * icon and its windows are never shown, so it cannot take the keyboard from whoever is working on this Mac. The
 * windows still lay out and paint, which is all the walk's screenshots need. Unset, nothing here applies.
 */
export const runsInBackground = process.env.STUDIO_E2E_BACKGROUND === '1'

/** Call before the app is ready: keeps a background launch from activating, now or when something asks for focus. */
export function stayInBackground(): void {
    if (!runsInBackground) return
    if (process.platform === 'darwin') {
        app.setActivationPolicy('accessory')
        app.dock?.hide()
    }
    app.focus = () => {}
}

/**
 * A Studio window: on macOS the system's sidebar material and dimming (from Developer Mode ›
 * Appearance), elsewhere the dark background, and the sandboxed preload. It follows a material
 * change live, with a short fade, until it closes.
 */
export function createStudioWindow(options: BrowserWindowConstructorOptions): BrowserWindow {
    const window = new BrowserWindow({
        ...options,
        ...(runsInBackground && { show: false, paintWhenInitiallyHidden: true }),
        ...(process.platform === 'darwin'
            ? {
                  vibrancy: preferences.get().windowMaterial,
                  visualEffectState: preferences.get().dimWhenInactive
                      ? ('followWindow' as const)
                      : ('active' as const),
                  backgroundColor: '#00000000',
              }
            : { backgroundColor: '#07090b' }),
        webPreferences: {
            preload: join(mainDirectory, '../preload/index.cjs'),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            // A window that is never shown would otherwise stop its timers and frames.
            ...(runsInBackground && { backgroundThrottling: false }),
        },
    })
    if (runsInBackground) window.show = window.showInactive = window.focus = () => {}
    let material = preferences.get().windowMaterial
    const stopFollowingMaterial = preferences.onChange(current => {
        if (process.platform !== 'darwin' || current.windowMaterial === material) return
        material = current.windowMaterial
        if (!window.isDestroyed()) window.setVibrancy(material, { animationDuration: 200 })
    })
    window.on('closed', stopFollowingMaterial)
    return window
}
