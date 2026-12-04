import { ColorPanel } from '@renderer/components/ColorPanel'
import { FocusPanel } from '@renderer/components/FocusPanel'
import { LensPanel } from '@renderer/components/LensPanel'
import { LiveViewPanel } from '@renderer/components/LiveViewPanel'
import { RecordingPanel } from '@renderer/components/RecordingPanel'
import { SettingsPanel } from '@renderer/components/SettingsPanel'
import { DEFAULT_PREVIEW_ASSISTS } from '@renderer/gpu/assists'
import {
    CAMERA_ACTION_NAMES,
    CAMERA_CONTROL_NAMES,
    type CameraActions,
    type CameraControl,
    type CameraControlName,
    type CameraControls,
    type CameraState,
} from '@shared/ipc'
import { toolbarState, type ShortcutStatus } from '@shared/shortcuts'
import { cloneElement, createElement, Fragment, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@renderer/lib/live-frame-store', () => ({ useHasLiveFrame: () => true, useFocusFrames: () => [] }))
vi.mock('@renderer/gpu/LivePicture', () => ({ LivePicture: () => createElement('div') }))
vi.mock('@renderer/components/VisionOverlays', () => ({ VisionOverlayLayer: () => null }))
vi.mock('@renderer/components/PreviewQuality', () => ({ PreviewQuality: () => null }))
/** What a tip says, as words: its keycaps and lines run together with single spaces. */
const tipWords = (tip: ReactNode): string =>
    typeof tip === 'string'
        ? tip
        : renderToStaticMarkup(createElement(Fragment, null, tip)).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
// A tip is its trigger with the tip's words beside it, so a test can read what hovering would say.
vi.mock('@renderer/components/HoverTip', () => ({
    HoverTip: ({ tip, render, children }: { tip: ReactNode; render: ReactElement; children: ReactNode }) =>
        cloneElement(render as ReactElement<Record<string, unknown>>, { 'data-tip': tipWords(tip) }, children),
}))

const available: CameraActions = Object.fromEntries(
    CAMERA_ACTION_NAMES.map(name => [name, { supported: true, reason: null }])
) as CameraActions

function controls(reported: Partial<Record<CameraControlName, CameraControl>>): CameraControls {
    return Object.fromEntries(CAMERA_CONTROL_NAMES.map(name => [name, reported[name] ?? null])) as CameraControls
}

function state(overrides: Partial<CameraState>): CameraState {
    return {
        connected: true,
        phase: 'connected',
        vendor: 'Canon',
        model: 'Test camera',
        battery: null,
        card: null,
        lens: { name: 'RF 24-105mm', focalLengthMillimetres: 50, zoom: { supported: true, reason: null } },
        clock: null,
        controls: controls({}),
        osdOverlay: null,
        clickToFocus: true,
        actions: available,
        liveView: true,
        recording: false,
        recordingState: 'idle',
        settings: { iso: null, shutterSpeed: null, aperture: null },
        downloadDir: '',
        platform: '',
        ...overrides,
    } as CameraState
}

/** The opening tag of the button with this accessible name. */
function button(html: string, label: string): string {
    const tag = html.match(new RegExp(`<button[^>]*aria-label="${label}"[^>]*>`))?.[0]
    expect(tag, `button "${label}"`).toBeDefined()
    return tag!
}

const isDisabled = (tag: string): boolean => /\sdisabled(?:=|\s|>)/.test(tag)

const noop = vi.fn()

function lens(cameraState: CameraState): string {
    return renderToStaticMarkup(
        createElement(LensPanel, { cameraState, locked: false, onZoomStart: noop, onZoomStop: noop, onZoomTo: noop, onChange: noop })
    )
}

function focus(cameraState: CameraState): string {
    return renderToStaticMarkup(
        createElement(FocusPanel, { cameraState, locked: false, onChange: noop, onNudgeFocus: noop, onResetFocusPoint: noop })
    )
}

function toolbar(cameraState: CameraState, shortcuts: ShortcutStatus | null = null, busy = false): string {
    return renderToStaticMarkup(
        createElement(LiveViewPanel, {
            header: null,
            cameraState,
            toolbar: toolbarState(cameraState, { busy, readingCard: false, previewOpen: false }),
            shortcuts,
            visionOverlays: false,
            busy,
            capturing: false,
            readingCard: false,
            locked: false,
            onRetryLiveView: noop,
            onFocus: noop,
            onFocusAt: null,
            previewAssists: DEFAULT_PREVIEW_ASSISTS,
            onCapture: noop,
            onStartRecording: noop,
            onStopRecording: noop,
            voiceOpen: false,
            voiceListening: false,
            onToggleVoice: noop,
            preview: { live: true, quality: null, disabled: false, onQualityChange: noop },
        })
    )
}

describe('action buttons the camera cannot run now', () => {
    it('switches the zoom buttons off and says why, where the pointer can reach it', () => {
        const reason = 'Power zoom needs a power-zoom lens'
        const html = lens(state({ lens: { name: 'RF 50mm', focalLengthMillimetres: 50, zoom: { supported: false, reason } } }))
        for (const label of ['Zoom out \\(hold\\)', 'Zoom in \\(hold\\)']) {
            expect(isDisabled(button(html, label))).toBe(true)
            expect(button(html, label)).toContain(`title="${reason}"`)
        }
        // A disabled button takes no pointer events: the reason is on the element around the pair.
        expect(html).toContain(`data-tip="${reason}"`)
    })

    it('leaves the zoom buttons on when the camera can zoom, and off until it has said so', () => {
        expect(isDisabled(button(lens(state({})), 'Zoom in \\(hold\\)'))).toBe(false)
        expect(isDisabled(button(lens(state({ lens: null })), 'Zoom in \\(hold\\)'))).toBe(true)
    })

    it('offers a focal length to zoom to only where the camera can go to one', () => {
        expect(lens(state({}))).toContain('Zoom to a focal length in millimetres')
        const without = { ...available, zoomTo: { supported: false, reason: 'No power zoom' } }
        expect(lens(state({ actions: without }))).not.toContain('Zoom to a focal length in millimetres')
    })

    it('switches autofocus, the shutter and record off with the camera’s reason', () => {
        const actions: CameraActions = {
            ...available,
            autofocus: { supported: false, reason: 'The lens is set to manual focus' },
            takePhoto: { supported: false, reason: 'Put the lever at Photo' },
            startRecording: { supported: false, reason: 'No card in the camera' },
        }
        const html = toolbar(state({ actions }))
        for (const [label, reason] of [
            ['Autofocus', 'The lens is set to manual focus'],
            ['Take photo', 'Put the lever at Photo'],
            ['Record video', 'No card in the camera'],
        ]) {
            expect(isDisabled(button(html, label))).toBe(true)
            // A disabled button takes no pointer events: the element around it says its name, its keys and why.
            expect(html).toMatch(new RegExp(`<span[^>]*data-tip="${label} [^"]*${reason}"`))
        }
        const ready = toolbar(state({}))
        for (const label of ['Autofocus', 'Take photo', 'Record video']) expect(isDisabled(button(ready, label))).toBe(false)
        // Before the camera has said anything, the shutter is not held back.
        expect(isDisabled(button(toolbar(state({ actions: null })), 'Take photo'))).toBe(false)
    })

    it('names each toolbar button on hover with the keys that press it: the window’s, the Camera menu’s, and a claimed system-wide one', () => {
        const unclaimed = { accelerator: null, problem: null }
        const shortcuts: ShortcutStatus = {
            voice: { accelerator: 'Control+Alt+Command+V', problem: null },
            takePhoto: { accelerator: 'F13', problem: 'F13 is in use by macOS or another app' },
            record: unclaimed,
            autofocus: unclaimed,
        }
        const html = toolbar(state({}), shortcuts)
        expect(button(html, 'Voice')).toContain('data-tip="Voice ⌘ L ⌃ ⌥ ⌘ V from any app"')
        expect(button(html, 'Autofocus')).toContain('data-tip="Autofocus F ⇧ ⌘ A"')
        expect(button(html, 'Record video')).toContain('data-tip="Record video ⇧ ⌘ R"')
        // A combination the system would not give up presses nothing, so the tip does not offer it.
        expect(button(html, 'Take photo')).toContain('data-tip="Take photo Return ⌘ ↩"')
        // Before the main process has answered, the window's and the menu's keys are still shown.
        expect(button(toolbar(state({})), 'Voice')).toContain('data-tip="Voice ⌘ L"')
    })

    it('switches the camera’s buttons off while the camera is busy or gone, as their keys are, and leaves Voice on', () => {
        const busy = toolbar(state({}), null, true)
        for (const label of ['Autofocus', 'Take photo', 'Record video']) {
            expect(isDisabled(button(busy, label))).toBe(true)
            expect(busy).toMatch(new RegExp(`<span[^>]*data-tip="${label} [^"]*The camera is busy\\."`))
        }
        expect(isDisabled(button(busy, 'Voice'))).toBe(false)
        const gone = toolbar(state({ connected: false }))
        expect(isDisabled(button(gone, 'Take photo'))).toBe(true)
        expect(gone).toContain('No camera is connected.')
    })

    it('switches the manual-focus steps off with the camera’s reason', () => {
        const reason = 'Set the focus mode to MF or DMF'
        const html = focus(state({ actions: { ...available, nudgeFocus: { supported: false, reason } } }))
        expect(isDisabled(button(html, 'Focus nearer, small step'))).toBe(true)
        expect(html).toContain(`data-tip="${reason}"`)
        expect(isDisabled(button(focus(state({})), 'Focus farther, large step'))).toBe(false)
    })
})

describe('the preview quality switch', () => {
    const quality = (value: string | null, options: string[], enabled = true): CameraControl => ({ value, options, enabled })

    it('goes round the qualities the camera offers, in the camera’s order, and never to one it does not', async () => {
        const { nextPreviewQuality } = await vi.importActual<typeof import('@renderer/components/PreviewQuality')>(
            '@renderer/components/PreviewQuality'
        )
        expect(nextPreviewQuality(quality('High', ['Low', 'High']))).toBe('Low')
        expect(nextPreviewQuality(quality('Low', ['Low', 'High']))).toBe('High')
        expect(nextPreviewQuality(quality('Low', ['Low', 'Medium', 'High']))).toBe('Medium')
        expect(nextPreviewQuality(quality('Medium', ['Low', 'Medium', 'High']))).toBe('High')
        expect(nextPreviewQuality(quality('High', ['Low', 'Medium', 'High']))).toBe('Low')
        // A body with Medium and High only is never asked for Low.
        expect(nextPreviewQuality(quality('High', ['Medium', 'High']))).toBe('Medium')
        // A value the list leaves out still has somewhere to go.
        expect(nextPreviewQuality(quality('High', ['Low']))).toBe('Low')
        // Nothing to switch to: no options, the current one only, or a control the camera has switched off.
        expect(nextPreviewQuality(quality('High', []))).toBeNull()
        expect(nextPreviewQuality(quality('High', ['High']))).toBeNull()
        expect(nextPreviewQuality(quality('High', ['Low', 'High'], false))).toBeNull()
    })

    it('asks for the camera’s next quality on a click, is off with one quality, and is absent with none', async () => {
        const { PreviewQuality } = await vi.importActual<typeof import('@renderer/components/PreviewQuality')>(
            '@renderer/components/PreviewQuality'
        )
        const asked: string[] = []
        const element = (control: CameraControl | null) =>
            PreviewQuality({ live: false, quality: control, disabled: false, onQualityChange: value => asked.push(value), className: '' })
        const html = (control: CameraControl | null): string => renderToStaticMarkup(element(control) ?? createElement(Fragment))

        const three = html(quality('Medium', ['Low', 'Medium', 'High']))
        expect(isDisabled(button(three, 'Preview quality: MQ. Switch to HQ'))).toBe(false)
        expect(three).toContain('This camera offers LQ, MQ, HQ')
        // The click handler is the button's own: the HoverTip's trigger.
        const trigger = element(quality('Medium', ['Low', 'Medium', 'High']))!.props as { render: ReactElement<{ onClick(): void }> }
        trigger.render.props.onClick()
        expect(asked).toEqual(['High'])

        const one = html(quality('High', ['High']))
        expect(isDisabled(button(one, 'Preview quality: HQ'))).toBe(true)
        expect(one).toContain('This camera sends it at one quality.')
        expect(html(quality('High', []))).toContain('This camera sends it at one quality.')
        expect(html(quality(null, ['Low', 'High']))).toBe('')
        expect(html(null)).toBe('')
    })
})

describe('settings rows', () => {
    const choice = (value: string, options: string[], enabled = true): CameraControl => ({ value, options, enabled })
    const trigger = (html: string, label: string): string => button(html, label)

    it('lists the settings a Canon-like body reports under their sections', () => {
        const cameraState = state({
            controls: controls({
                pictureStyle: choice('Standard', ['Standard', 'Portrait']),
                continuousAutofocus: choice('On', ['Off', 'On']),
                imageStabilization: choice('On', ['Off', 'On']),
                driveMode: choice('Single', ['Single', 'Continuous']),
                shutterType: choice('Mechanical', ['Mechanical', 'Electronic']),
                rawCompression: choice('Compressed', ['Uncompressed', 'Compressed']),
                audioLevel: choice('32', [], false),
            }),
        })
        const colour = renderToStaticMarkup(createElement(ColorPanel, { cameraState, locked: false, onChange: noop }))
        expect(trigger(colour, 'Look')).toBeDefined()
        expect(colour).not.toContain('Picture profile')
        expect(focus(cameraState)).toContain('Continuous AF')
        expect(trigger(lens(cameraState), 'Stabilisation')).toBeDefined()
        const recording = renderToStaticMarkup(createElement(RecordingPanel, { cameraState, locked: false, onChange: noop }))
        for (const label of ['Drive mode', 'Shutter type', 'RAW compression']) expect(isDisabled(trigger(recording, label))).toBe(false)
        // Canon's audio level reads back only: shown with its value, and shut.
        expect(isDisabled(trigger(recording, 'Audio level'))).toBe(true)
        expect(recording).not.toContain('Flash')
    })

    it('leaves a section out when the camera reports none of its settings', () => {
        const cameraState = state({ controls: controls({ flashMode: choice('Auto', ['Auto', 'Off']) }) })
        expect(renderToStaticMarkup(createElement(ColorPanel, { cameraState, locked: false, onChange: noop }))).toBe('')
        const recording = renderToStaticMarkup(createElement(RecordingPanel, { cameraState, locked: false, onChange: noop }))
        expect(recording).toContain('Flash')
        expect(recording).not.toContain('>Video<')
    })

    it('shows an exposure dial’s value and keeps it shut when the camera advertises no values', () => {
        const cameraState = state({
            settings: { iso: 'ISO 400', shutterSpeed: '1/250', aperture: 'f/4' },
            controls: controls({ iso: choice('ISO 400', ['ISO 100', 'ISO 400']), aperture: choice('f/4', []) }),
        })
        const html = renderToStaticMarkup(createElement(SettingsPanel, { cameraState, locked: false, onChangeControl: noop }))
        expect(isDisabled(trigger(html, 'ISO'))).toBe(false)
        expect(isDisabled(trigger(html, 'Aperture'))).toBe(true)
        expect(html).toContain('ƒ/4')
        // Not reported at all: still listed, with its value, and shut.
        expect(isDisabled(trigger(html, 'Shutter'))).toBe(true)
        expect(html).toContain('1/250')
    })
})
