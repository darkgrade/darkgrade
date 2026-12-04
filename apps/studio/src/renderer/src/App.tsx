import { toast, Toaster, TooltipProvider } from '@kevinschaich/components'
import { AppearanceTuner } from '@renderer/components/AppearanceTuner'
import { CameraPill } from '@renderer/components/CameraPill'
import { ConnectionNotice } from '@renderer/components/ConnectionNotice'
import { ColorPanel } from '@renderer/components/ColorPanel'
import { EventLog } from '@renderer/components/EventLog'
import { FilesPanel } from '@renderer/components/FilesPanel'
import { FocusPanel } from '@renderer/components/FocusPanel'
import { LensPanel } from '@renderer/components/LensPanel'
import { LiveViewPanel } from '@renderer/components/LiveViewPanel'
import { PerfCard } from '@renderer/components/PerfMonitor'
import { PreviewDialog, type PreviewState } from '@renderer/components/PreviewDialog'
import { RecordingPanel } from '@renderer/components/RecordingPanel'
import { Resizer } from '@renderer/components/Resizer'
import { chooseScope, scopeChoice, ScopesPanel } from '@renderer/components/ScopesPanel'
import { SettingsPanel } from '@renderer/components/SettingsPanel'
import { useShortcutStatus } from '@renderer/components/ShortcutKeys'
import { VoicePanel } from '@renderer/components/VoicePanel'
import { DEFAULT_PREVIEW_ASSISTS, type PreviewAssistSettings } from '@renderer/gpu/assists'
import { publishOsdFrame } from '@renderer/gpu/device'
import { appendLog, downloadProgress } from '@renderer/lib/activity-store'
import { downloadFiles } from '@renderer/lib/card-downloads'
import { publishFocusFrames, publishLiveFrame } from '@renderer/lib/live-frame-store'
import { useResizable } from '@renderer/lib/use-resizable'
import { overlaysEnabled, useVisionOverlayLoops } from '@renderer/lib/vision-overlays'
import { FOCUS_NOT_ACQUIRED, type CameraState, type FileEntry, type LogEntry } from '@shared/ipc'
import {
    pressToolbarButton,
    shortcutAction,
    toolbarState,
    windowKeyAction,
    type ShortcutActionId,
} from '@shared/shortcuts'
import { useLiveTranscription } from '@voice/use-live-transcription'
import { Unplug } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'

/** The camera controls sidebar: 320px to start, dragged between these, never more than 45% of the window. */
const SIDEBAR_WIDTH = 320
const SIDEBAR_MIN = 260
const sidebarMax = (): number => Math.min(560, window.innerWidth * 0.45)
const VOICE_RELEASE_DELAY_MS = 60_000

const INITIAL_STATE: CameraState = {
    connected: false,
    phase: 'idle',
    vendor: null,
    model: null,
    serial: null,
    cameras: [],
    notice: null,
    battery: null,
    card: null,
    lens: null,
    clock: null,
    controls: null,
    osdOverlay: null,
    clickToFocus: false,
    actions: null,
    liveView: false,
    recording: false,
    recordingState: 'idle',
    settings: { iso: null, shutterSpeed: null, aperture: null },
    downloadDir: '',
    platform: '',
}

/**
 * A zoom press is held, so it never takes the window's busy state; a press or release the camera refuses
 * still says so (the main process has already put it in the Activity log).
 */
const reportZoom =
    (title: string) =>
    (result: { ok: true } | { ok: false; error: string }): void => {
        if (!result.ok) toast.add({ title, description: result.error, type: 'error' })
    }

export function App(): React.JSX.Element {
    const api = window.studio
    const sidebar = useResizable('studio.sidebar-width', SIDEBAR_WIDTH, SIDEBAR_MIN, sidebarMax, 'right')

    const [cameraState, setCameraState] = useState<CameraState>(INITIAL_STATE)
    const [files, setFiles] = useState<FileEntry[] | null>(null)
    const [filesUpdating, setFilesUpdating] = useState(false)
    // Why the last card read failed; the Card section shows it with Retry until the next read starts.
    const [filesError, setFilesError] = useState<string | null>(null)
    // Only whether a download runs: its progress re-renders the Card panel alone.
    const downloading = downloadProgress.useSelect(progress => progress !== null)
    const [previewEntry, setPreviewEntry] = useState<FileEntry | null>(null)
    // A slow card read can finish after its preview closed or another opened: only the open one may show.
    const previewEntryRef = useRef<FileEntry | null>(null)
    previewEntryRef.current = previewEntry
    const [previewState, setPreviewState] = useState<PreviewState>({ status: 'loading' })
    const [previewAssists, setPreviewAssists] = useState<PreviewAssistSettings>(DEFAULT_PREVIEW_ASSISTS)
    const [busy, setBusy] = useState(false)
    const [capturing, setCapturing] = useState(false)
    const [logExpanded, setLogExpanded] = useState(false)
    // The Activity log is a developer tool, shown only with Developer Mode on in the app menu.
    const [developerMode, setDeveloperMode] = useState(false)
    useEffect(() => {
        const apply = (current: { developerMode: boolean }): void => setDeveloperMode(current.developerMode)
        void api.getPreferences().then(result => result.ok && apply(result.data))
        return api.onPreferences(apply)
    }, [])
    // The overlays are Developer Mode's alone: leaving it switches them off, so they don't return unasked.
    useEffect(() => {
        if (!developerMode) overlaysEnabled.set({ 'depth-pro-2': false, sam3: false })
    }, [developerMode])

    const zoomingRef = useRef(false)

    // A held zoom must stop if the window loses focus mid-press.
    useEffect(() => {
        const stopZoom = (): void => {
            if (!zoomingRef.current) return
            zoomingRef.current = false
            void api.zoomStop().then(reportZoom("The zoom didn't stop"))
        }
        window.addEventListener('blur', stopZoom)
        return () => window.removeEventListener('blur', stopZoom)
    }, [api])

    const log = useCallback(
        (source: LogEntry['source'], message: string, level: LogEntry['level'] = 'info') => {
            appendLog({ timestampMs: Date.now(), source, level, message })
        },
        [appendLog]
    )

    // ------------------------------------------------------- main-process events

    useEffect(() => {
        const unsubscribeState = api.onState(setCameraState)
        const unsubscribeLog = api.onLog(appendLog)
        const unsubscribeCapture = api.onCapture(result => {
            toast.add({
                title: 'Photo saved',
                description: result.filename,
                actionProps: { children: 'Show in Finder', onClick: () => void api.revealPath(result.savedPath) },
            })
        })
        const unsubscribeFiles = api.onFiles(update => {
            setFilesUpdating(update.updating)
            setFilesError(update.error ?? null)
            if (update.files) setFiles(update.files)
        })
        // Frames go straight to their store (and the GPU); they never re-render the app.
        const unsubscribeFrame = api.onLiveViewFrame(publishLiveFrame)
        const unsubscribeFocusFrames = api.onFocusFrames(publishFocusFrames)
        // The camera's own display goes straight to the GPU; it never re-renders the app.
        const unsubscribeOsd = api.onOsdFrame(png => void publishOsdFrame(png))
        const unsubscribeProgress = api.onFilesProgress(progress => {
            downloadProgress.set(progress.total > 0 && progress.completed < progress.total ? progress : null)
        })
        return () => {
            unsubscribeState()
            unsubscribeLog()
            unsubscribeCapture()
            unsubscribeFrame()
            unsubscribeProgress()
            unsubscribeFocusFrames()
            unsubscribeOsd()
            unsubscribeFiles()
        }
    }, [api, appendLog])

    // Initial state + auto-connect attempt on launch (non-fatal if no camera).
    // Guarded so React StrictMode's double-mounted effect can't race two connects.
    const autoConnectStartedRef = useRef(false)
    useEffect(() => {
        if (autoConnectStartedRef.current) return
        autoConnectStartedRef.current = true
        void (async () => {
            const state = await api.getState()
            if (state.ok) setCameraState(state.data)
            const connected = await api.connect()
            // A reloaded window missed the list the main process already sent; ask for it.
            if (connected.ok && connected.data.connected) void api.listFiles()
            if (!connected.ok) {
                log('system', `Auto-connect: ${connected.error} — plug in a camera and it will connect automatically`)
            }
        })()
    }, [api, log])

    // ----------------------------------------------------------------- actions

    const run = useCallback(
        async <T,>(
            operation: () => Promise<{ ok: true; data: T } | { ok: false; error: string }>
        ): Promise<T | null> => {
            setBusy(true)
            try {
                const result = await operation()
                if (!result.ok) {
                    log('system', result.error, 'error')
                    toast.add({ title: "The camera didn't respond", description: result.error, type: 'error' })
                    return null
                }
                return result.data
            } finally {
                setBusy(false)
            }
        },
        [log]
    )

    // Connecting says what went wrong, and what to do, in the notice under the camera pill: no second notice here.
    const connectCamera = useCallback(
        async (request: () => Promise<{ ok: true } | { ok: false; error: string }>): Promise<void> => {
            setBusy(true)
            try {
                const result = await request()
                if (!result.ok) log('system', result.error, 'error')
            } finally {
                setBusy(false)
            }
        },
        [log]
    )
    const dismissNotice = useCallback((id: number) => void api.dismissNotice(id), [api])

    const openPreview = useCallback(
        async (entry: FileEntry) => {
            previewEntryRef.current = entry
            setPreviewEntry(entry)
            setPreviewState({ status: 'loading' })
            const result = await api.previewFile(entry)
            if (previewEntryRef.current !== entry) return
            setPreviewState(
                result.ok ? { status: 'ready', preview: result.data } : { status: 'failed', message: result.error }
            )
        },
        [api]
    )

    const capture = useCallback(async () => {
        setCapturing(true)
        try {
            await run(() => api.capture())
        } finally {
            setCapturing(false)
        }
    }, [api, run])

    const focus = useCallback(() => void run(() => api.focus()), [api, run])
    const startRecording = useCallback(() => void run(() => api.recordStart()), [api, run])
    const stopRecording = useCallback(() => void run(() => api.recordStop()), [api, run])

    useEffect(() => {
        if (cameraState.connected) return
        setFiles(null)
        // A read or download cut off by the unplug never reports its end: nothing may stay busy.
        setFilesUpdating(false)
        setFilesError(null)
        downloadProgress.set(null)
        setPreviewEntry(null)
    }, [cameraState.connected])

    // The picture the scopes and overlays read: the camera's live view.
    const pictureLive = cameraState.connected && cameraState.liveView
    useVisionOverlayLoops(developerMode && pictureLive)
    const scopesPanel = (
        <ScopesPanel
            active={pictureLive}
            inactiveMessage={
                cameraState.connected ? 'Scopes appear while live view runs.' : 'Connect a camera to see its scopes.'
            }
            developerMode={developerMode}
            assists={previewAssists}
            onAssistsChange={setPreviewAssists}
        />
    )

    const previewLoading = previewEntry !== null && previewState.status === 'loading'
    const cardBusy = filesUpdating || downloading || previewLoading

    // ------------------------------------------------------------- studio view

    // Tools (the assistant, MCP clients) can switch the scope and the preview assists.
    const scope = scopeChoice.use()
    useEffect(
        () =>
            api.onViewChange(change => {
                if (change.scope) chooseScope(change.scope)
                const assists = { ...change }
                delete assists.scope
                if (Object.keys(assists).length) setPreviewAssists(previous => ({ ...previous, ...assists }))
            }),
        [api]
    )
    useEffect(() => {
        void api.reportViewState({ scope, ...previewAssists })
    }, [api, scope, previewAssists])

    // ------------------------------------------------------------------- voice

    const voice = useLiveTranscription()
    const [voiceExpanded, setVoiceExpanded] = useState(false)
    const voiceIdle = !voiceExpanded && voice.listening === 'off'
    // The speech engine holds several GB; give it back a while after voice is put away.
    useEffect(() => {
        if (!voiceIdle) return
        const timer = setTimeout(() => {
            void api.voiceRelease()
            void api.assistantRelease()
        }, VOICE_RELEASE_DELAY_MS)
        return () => clearTimeout(timer)
    }, [api, voiceIdle])
    const toggleVoice = useCallback(() => setVoiceExpanded(previous => !previous), [])

    // --------------------------------------------------------------- shortcuts

    // What the toolbar's buttons go by: the buttons, their keys and their shortcuts all read this one state.
    const toolbar = toolbarState(cameraState, { busy, readingCard: cardBusy, previewOpen: previewEntry !== null })
    const toolbarRef = useRef(toolbar)
    toolbarRef.current = toolbar
    const shortcutStatus = useShortcutStatus()

    // A key, a system-wide shortcut or a Camera menu item presses its toolbar button: the button's own handler, and
    // not at all while the button is disabled, which (with no pointer on the button to show it) is said in a notice.
    const pressButton = useCallback(
        (action: ShortcutActionId) => {
            const refusal = pressToolbarButton(action, toolbarRef.current, {
                toggleVoice,
                takePhoto: () => void capture(),
                autofocus: focus,
                startRecording,
                stopRecording,
            })
            if (!refusal) return
            log('system', `${shortcutAction(action).label}: ${refusal}`)
            toast.add({ title: shortcutAction(action).refused, description: refusal })
        },
        [capture, focus, startRecording, stopRecording, toggleVoice, log]
    )
    useEffect(() => api.onShortcutAction(pressButton), [api, pressButton])

    // Return takes a photo and F focuses, like a tethering app; ignored while typing.
    useEffect(() => {
        const onKeyDown = (event: KeyboardEvent): void => {
            const target = event.target as HTMLElement | null
            const typing = target?.closest('input, textarea, select, [contenteditable="true"]')
            if (typing || event.repeat || event.metaKey || event.ctrlKey || event.altKey) return
            const action = windowKeyAction(event.key)
            if (!action) return
            // Return on a button presses that button, as everywhere.
            if (event.key === 'Enter' && target?.tagName === 'BUTTON') return
            if (event.key === 'Enter') event.preventDefault()
            pressButton(action)
        }
        window.addEventListener('keydown', onKeyDown)
        return () => window.removeEventListener('keydown', onKeyDown)
    }, [pressButton])

    // The Voice shortcut, pressed from another app before voice can listen: Studio has come forward to its setup step.
    useEffect(
        () =>
            api.onVoiceSetupNeeded(reason => {
                setVoiceExpanded(true)
                log('system', `Voice: ${reason}`)
                toast.add({ title: 'Studio came forward to set up voice', description: reason })
            }),
        [api, log]
    )

    // --------------------------------------------------------------------- UI

    return (
        <TooltipProvider delay={400}>
            <Toaster>
                {/* The window is macOS's own material (vibrancy) with a tint over it; the inspector sits on it full height at
                    the left, and the rest is one dark card 6px from the window's top, right and bottom edges. The picture sits
                    6px inside the card, its corners concentric with the card's (14px - 6px = 8px), with the camera pill
                    and toolbar floating over it. */}
                <div className="relative flex h-full">
                    <aside
                        className="relative flex shrink-0 flex-col"
                        style={{ width: sidebar.size }}
                        aria-label="Camera controls"
                    >
                        <Resizer
                            edge="right"
                            label="Resize the camera controls"
                            size={sidebar.size}
                            min={SIDEBAR_MIN}
                            max={sidebarMax()}
                            dragging={sidebar.dragging}
                            onPointerDown={sidebar.startDrag}
                            onKeyDown={sidebar.onKeyDown}
                        />
                        {/* The traffic lights sit here, on a strip that drags the window. */}
                        <div className="titlebar-drag h-11 shrink-0" />
                        {/* The controls scroll and fade at an edge they run past. */}
                        <div className="flex min-h-0 flex-1 scroll-fade-y flex-col overflow-y-auto">
                            {developerMode && <AppearanceTuner />}
                            {/* With no camera there is nothing to set: one line for the whole sidebar, not one per section. */}
                            {!cameraState.connected ? (
                                <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 pb-16 text-center">
                                    <Unplug className="size-5 text-foreground/30" aria-hidden />
                                    <p className="text-muted-foreground">Connect a camera to see its settings.</p>
                                </div>
                            ) : (
                                <>
                                    {scopesPanel}
                                    <SettingsPanel
                                        cameraState={cameraState}
                                        locked={cardBusy}
                                        onChangeControl={(name, value) => void run(() => api.setControl(name, value))}
                                    />
                                    <ColorPanel
                                        cameraState={cameraState}
                                        locked={cardBusy}
                                        onChange={(name, value) => void run(() => api.setControl(name, value))}
                                    />
                                    <FocusPanel
                                        cameraState={cameraState}
                                        locked={cardBusy}
                                        onChange={(name, value) => void run(() => api.setControl(name, value))}
                                        onNudgeFocus={(direction, size) =>
                                            void run(() => api.nudgeFocus(direction, size)).then(nudge => {
                                                if (nudge?.atLimit)
                                                    toast.add({
                                                        title: `Focus is at its ${direction === 'near' ? 'nearest' : 'farthest'}`,
                                                        description: 'The lens won’t move further that way.',
                                                    })
                                            })
                                        }
                                        onResetFocusPoint={() => void run(() => api.resetFocusPoint())}
                                    />
                                    <LensPanel
                                        cameraState={cameraState}
                                        locked={cardBusy}
                                        onZoomStart={direction => {
                                            zoomingRef.current = true
                                            void api.zoomStart(direction).then(reportZoom("The camera didn't zoom"))
                                        }}
                                        onZoomStop={() => {
                                            if (!zoomingRef.current) return
                                            zoomingRef.current = false
                                            void api.zoomStop().then(reportZoom("The zoom didn't stop"))
                                        }}
                                        onZoomTo={focalLength => void run(() => api.zoomTo(focalLength))}
                                        onChange={(name, value) => void run(() => api.setControl(name, value))}
                                    />
                                    <RecordingPanel
                                        cameraState={cameraState}
                                        locked={cardBusy}
                                        onChange={(name, value) => void run(() => api.setControl(name, value))}
                                    />
                                    <FilesPanel
                                        cameraState={cameraState}
                                        files={files}
                                        updating={filesUpdating}
                                        previewing={previewEntry}
                                        onPreview={entry => void openPreview(entry)}
                                        error={filesError}
                                        onDownload={entries => void downloadFiles(entries)}
                                        onRetryRead={() => void api.listFiles()}
                                        onChooseDir={() => void run(() => api.chooseDownloadDir())}
                                        onRevealDir={() => void api.revealPath(cameraState.downloadDir)}
                                    />
                                </>
                            )}
                        </div>
                        {developerMode && <PerfCard />}
                    </aside>
                    <main className="my-1.5 mr-1.5 flex min-w-0 flex-1 flex-col overflow-hidden rounded-[14px] bg-(--card-surface)">
                        <LiveViewPanel
                            header={
                                <div className="pointer-events-none! flex flex-col items-center gap-2 *:pointer-events-auto">
                                    <CameraPill
                                        cameraState={cameraState}
                                        busy={busy}
                                        onConnect={() => void connectCamera(() => api.connect({ asked: true }))}
                                        onDisconnect={() => void run(() => api.disconnect())}
                                        onSelectCamera={id => void connectCamera(() => api.selectCamera(id))}
                                        onOsdOverlayChange={enabled => void run(() => api.setOsdOverlay(enabled))}
                                    />
                                    <ConnectionNotice
                                        notice={cameraState.notice}
                                        canRetry={!cameraState.connected && cameraState.phase === 'idle' && !busy}
                                        onRetry={() => void connectCamera(() => api.connect({ asked: true }))}
                                        onDismiss={dismissNotice}
                                    />
                                </div>
                            }
                            cameraState={cameraState}
                            visionOverlays={developerMode}
                            previewAssists={previewAssists}
                            busy={busy}
                            capturing={capturing}
                            locked={cardBusy}
                            readingCard={cardBusy}
                            onRetryLiveView={() => void run(() => api.liveViewStart())}
                            onFocus={focus}
                            onFocusAt={
                                cameraState.clickToFocus
                                    ? async (x, y) => {
                                          const result = await run(() => api.focusAt(x, y))
                                          return result !== null && result !== FOCUS_NOT_ACQUIRED
                                      }
                                    : null
                            }
                            onCapture={() => void capture()}
                            onStartRecording={startRecording}
                            onStopRecording={stopRecording}
                            voiceOpen={voiceExpanded}
                            voiceListening={voice.listening === 'listening'}
                            onToggleVoice={toggleVoice}
                            toolbar={toolbar}
                            shortcuts={shortcutStatus}
                            preview={{
                                live: cameraState.liveView,
                                quality: cameraState.controls?.liveViewQuality ?? null,
                                disabled: busy,
                                onQualityChange: value => void run(() => api.setControl('liveViewQuality', value)),
                            }}
                        />
                        <VoicePanel voice={voice} expanded={voiceExpanded} />
                        {developerMode && (
                            <EventLog expanded={logExpanded} onToggle={() => setLogExpanded(previous => !previous)} />
                        )}
                    </main>
                </div>
                <PreviewDialog
                    entry={previewEntry}
                    state={previewState}
                    onDownload={entry => void downloadFiles([entry])}
                    onRetry={entry => void openPreview(entry)}
                    onClose={() => {
                        setPreviewEntry(null)
                        void api.cancelPreview()
                    }}
                />
            </Toaster>
        </TooltipProvider>
    )
}
