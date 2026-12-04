import { CameraChooser, CameraPill } from '@renderer/components/CameraPill'
import { ConnectionNotice } from '@renderer/components/ConnectionNotice'
import type { AttachedCamera, CameraState, ConnectionNotice as Notice } from '@shared/ipc'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

const camera = (serial: string | null, connected: boolean, selectable = true): AttachedCamera => ({
    id: `054c:0da7${serial ? `:${serial}` : ''}`,
    name: 'Sony Alpha-A7 IV (ILCE-7M4)',
    serial,
    connected,
    selectable,
})

const connectedState: CameraState = {
    connected: true,
    phase: 'connected',
    vendor: 'Sony',
    model: 'Sony Alpha-A7 IV (ILCE-7M4)',
    serial: '0000B2',
    cameras: [camera('0000A1', false), camera('0000B2', true)],
    notice: null,
    battery: null,
    card: null,
    lens: null,
    clock: null,
    controls: null,
    osdOverlay: null,
    clickToFocus: false,
    actions: null,
    liveView: true,
    recording: false,
    recordingState: 'idle',
    settings: { iso: null, shutterSpeed: null, aperture: null },
    downloadDir: '',
    platform: '',
}

const pill = (cameraState: CameraState): string =>
    renderToStaticMarkup(
        createElement(CameraPill, {
            cameraState,
            busy: false,
            onConnect: vi.fn(),
            onDisconnect: vi.fn(),
            onSelectCamera: vi.fn(),
            onOsdOverlayChange: vi.fn(),
        })
    )

describe('the camera pill', () => {
    it('names one camera as it always has, and tells two alike apart by serial', () => {
        const alone = pill({ ...connectedState, cameras: [camera('0000B2', true)] })
        expect(alone).toContain('>Sony Alpha-A7 IV (ILCE-7M4)<')
        expect(alone).not.toContain('attached')
        const two = pill(connectedState)
        expect(two).toContain('>Sony Alpha-A7 IV (ILCE-7M4) · B2<')
        expect(two).toContain('2 attached')
        expect(pill({ ...connectedState, connected: false, phase: 'idle' })).toContain('>2 cameras attached<')
    })

    it('pulses red only for a recording the camera confirms', () => {
        expect(pill({ ...connectedState, recording: true, recordingState: 'recording' })).toContain('bg-rec animate-pulse')
        const unconfirmed = pill({ ...connectedState, recording: true, recordingState: 'unknown' })
        expect(unconfirmed).not.toContain('bg-rec')
        expect(unconfirmed).toContain('bg-gold')
    })

    it('lists every attached camera to choose from, and none where there is only one', () => {
        const chooser = (cameras: AttachedCamera[]): string =>
            renderToStaticMarkup(createElement(CameraChooser, { cameras, disabled: false, onSelect: vi.fn() }))
        expect(chooser([camera('0000B2', true)])).toBe('')
        const two = chooser(connectedState.cameras)
        expect(two).toContain('Serial A1')
        expect(two).toContain('Serial B2 · In use')
        expect(two.match(/aria-checked="true"/g)).toHaveLength(1)
        // Two bodies with no serial number cannot be chosen between, and the list says why.
        const alike = chooser([camera(null, false, false), camera(null, false, false)])
        expect(alike.match(/\sdisabled=""/g)).toHaveLength(2)
        expect(alike).toContain('No serial number: unplug one to choose')
    })
})

describe('the connection notice', () => {
    const notice = (overrides: Partial<Notice> = {}, canRetry = true): string =>
        renderToStaticMarkup(
            createElement(ConnectionNotice, {
                notice: { id: 1, tone: 'error', title: 'Another app is using the camera', steps: ['Quit it.', 'Then replug.'], ...overrides },
                canRetry,
                onRetry: vi.fn(),
                onDismiss: vi.fn(),
            })
        )

    it('says what happened and what to do, can be dismissed, and offers Try again for a failure', () => {
        const html = notice()
        expect(html).toContain('role="alert"')
        for (const words of ['Another app is using the camera', 'Quit it.', 'Then replug.', 'aria-label="Dismiss"', 'Try again'])
            expect(html).toContain(words)
    })

    it('offers no retry while Studio is already trying, or when nothing failed', () => {
        expect(notice({}, false)).not.toContain('Try again')
        const recovering = notice({ tone: 'progress', title: 'Reconnecting to the camera…' })
        expect(recovering).toContain('role="status"')
        expect(recovering).not.toContain('Try again')
        expect(recovering).toContain('aria-label="Dismiss"')
    })

    it('is absent when there is nothing to say', () => {
        expect(renderToStaticMarkup(createElement(ConnectionNotice, { notice: null, canRetry: true, onRetry: vi.fn(), onDismiss: vi.fn() }))).toBe('')
    })
})
