import { Button, Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@kevinschaich/components'
import { formatDownloadSize } from '@shared/format'
import { HoverTip } from '@renderer/components/HoverTip'
import { LiveTranscript } from '@renderer/components/LiveTranscript'
import { Resizer } from '@renderer/components/Resizer'
import { ShortcutKeys, useShortcutStatus } from '@renderer/components/ShortcutKeys'
import { VoiceRibbons } from '@renderer/components/VoiceRibbons'
import {
    AssistantSetupNotice,
    ModelLicenseNotice,
    VoiceSetupProgress,
} from '@renderer/components/VoiceSetupProgress'
import { useResizable } from '@renderer/lib/use-resizable'
import type { VoiceEngineStatus } from '@shared/ipc'
import { MICROPHONE_SETTINGS_URL } from '@shared/microphone-errors'
import { summarizeSetup, type SetupSummary } from '@shared/setup-progress'
import { SPEECH_MODELS, type SpeechModelId } from '@shared/speech-models'
import { panelSwitchAction } from '@voice/panel-switch'
import { transcriptParagraphs } from '@voice/transcript-store'
import type { LiveTranscription } from '@voice/use-live-transcription'
import { AudioLines, Download, Mic, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

interface VoicePanelProps {
    voice: LiveTranscription
    expanded: boolean
}

const IDLE_VOICE_ENGINE: VoiceEngineStatus = {
    phase: 'idle',
    receivedBytes: 0,
    totalBytes: 0,
    port: null,
    message: null,
    setupStep: null,
    speechModelBytes: 0,
}

/** The voice panel's menu buttons, as the inspector's: 24px, a faint fill, no outline. */
const VOICE_TRIGGER_CLASS =
    'h-6! min-w-0 gap-1.5 rounded-md border-0 bg-foreground/5 px-2 text-[13px] shadow-none hover:bg-foreground/9 dark:bg-foreground/5 dark:hover:bg-foreground/9'

/** The strands rest just above the panel's control row along its bottom; their glow spills softly below it. */
const VOICE_GLOW_REST_INSET = 44

/** How far the glow fades out before the card's right edge, in CSS px (the ribbons shader does the fade). */
const VOICE_GLOW_RIGHT_FADE = 192

/**
 * The voice card's glow: VoiceRibbons behind the card's contents, running on down to the window's bottom edge. The
 * strands rest just inside the card's bottom edge and their glow spills softly out past it.
 */
function VoiceGlow({ active, stream }: { active: boolean; stream: MediaStream | null }): React.JSX.Element {
    const ref = useRef<HTMLDivElement>(null)
    // The distance from the panel's bottom to the window's: the status bar's height, more while its log is open.
    const [below, setBelow] = useState(0)
    useEffect(() => {
        const panel = ref.current?.parentElement
        if (!panel) return
        const measure = (): void => {
            setBelow(Math.max(0, Math.round(window.innerHeight - panel.getBoundingClientRect().bottom)))
        }
        measure()
        const observer = new ResizeObserver(measure)
        observer.observe(panel)
        observer.observe(document.documentElement)
        return () => observer.disconnect()
    }, [])
    return (
        <div ref={ref} className="pointer-events-none absolute inset-x-0 top-0" style={{ bottom: -below }} aria-hidden>
            <VoiceRibbons
                stream={stream}
                active={active}
                restOffset={below + VOICE_GLOW_REST_INSET}
                rightFade={VOICE_GLOW_RIGHT_FADE}
                style={{ position: 'absolute', inset: 0 }}
            />
        </div>
    )
}

function MicrophonePicker({ voice }: { voice: LiveTranscription }): React.JSX.Element {
    const items = [
        { value: 'default', label: 'System default' },
        ...voice.microphones
            .filter(microphone => microphone.deviceId !== 'default')
            .map(microphone => ({ value: microphone.deviceId, label: microphone.label })),
    ]
    return (
        <Select
            items={items}
            value={voice.microphoneId}
            onValueChange={value => void voice.chooseMicrophone(String(value))}
        >
            <SelectTrigger size="sm" aria-label="Microphone" className={`${VOICE_TRIGGER_CLASS} max-w-56`}>
                <Mic className="text-muted-foreground" />
                <SelectValue className="truncate" />
            </SelectTrigger>
            <SelectContent>
                {items.map(item => (
                    <SelectItem key={item.value} value={item.value}>
                        {item.label}
                    </SelectItem>
                ))}
            </SelectContent>
        </Select>
    )
}

function SpeechModelPicker({ voice }: { voice: LiveTranscription }): React.JSX.Element {
    const items = SPEECH_MODELS.map(model => ({ value: model.id, label: model.name }))
    const busy = voice.listening === 'preparing' || voice.listening === 'stopping'
    return (
        <Select
            items={items}
            value={voice.speechModelId}
            disabled={busy}
            onValueChange={value => void voice.chooseSpeechModel(value as SpeechModelId)}
        >
            <SelectTrigger size="sm" aria-label="Speech model" className={VOICE_TRIGGER_CLASS}>
                <AudioLines className="text-muted-foreground" />
                <SelectValue className="truncate" />
            </SelectTrigger>
            <SelectContent>
                {SPEECH_MODELS.map(model => (
                    <SelectItem key={model.id} value={model.id}>
                        <span className="flex flex-col">
                            <span>{model.name}</span>
                            <span className="text-xs text-muted-foreground">{model.description}</span>
                        </span>
                    </SelectItem>
                ))}
            </SelectContent>
        </Select>
    )
}

function EngineMessage({
    voice,
    summary,
}: {
    voice: LiveTranscription
    summary: SetupSummary
}): React.JSX.Element | null {
    const engine = voice.engine
    if (voice.error) {
        return (
            <div className="flex max-w-xl flex-col items-center gap-3 text-center">
                <p className="text-sm text-pretty text-destructive">{voice.error}</p>
                {voice.microphoneBlocked ? (
                    <Button
                        size="sm"
                        variant="secondary"
                        className="bg-foreground/8 hover:bg-foreground/12"
                        onClick={() => window.open(MICROPHONE_SETTINGS_URL)}
                    >
                        Open Microphone Settings
                    </Button>
                ) : (
                    <Button
                        size="sm"
                        variant="secondary"
                        className="bg-foreground/8 hover:bg-foreground/12"
                        onClick={() => void voice.start()}
                    >
                        Try again
                    </Button>
                )}
            </div>
        )
    }
    // The setup view is for the one-time download only; an engine that's set up just starts, in the transcript.
    const settingUp = engine?.phase === 'downloading'
    if (settingUp) {
        // The licence was agreed to with Set up voice; the progress alone fits the panel at its smallest.
        return <VoiceSetupProgress summary={summary} />
    }
    if (engine?.phase === 'not-downloaded') {
        return (
            <div className="flex flex-col items-center gap-5 text-center">
                <div className="flex flex-col items-center gap-2.5">
                    <p className="text-sm text-pretty">
                        Voice runs on this Mac. It needs a one-time download of about{' '}
                        {formatDownloadSize(summary.totalBytes)}.
                    </p>
                    <ModelLicenseNotice speechModelId={voice.speechModelId} />
                </div>
                <Button size="sm" onClick={() => void voice.start()}>
                    <Download /> Set up voice
                </Button>
            </div>
        )
    }
    return <p className="text-sm text-muted-foreground">Starting the microphone…</p>
}

/** The voice panel's height: 300px to start, dragged by its top edge between these, at most 65% of the window. */
const VOICE_PANEL_HEIGHT = 300
const VOICE_PANEL_MIN = 160
const voicePanelMax = (): number => window.innerHeight * 0.65

/** Live transcription, opened from the toolbar's microphone; grows up seamlessly beneath the picture in the main card. */
export function VoicePanel({ voice, expanded }: VoicePanelProps): React.JSX.Element {
    const height = useResizable('studio.voice-panel-height', VOICE_PANEL_HEIGHT, VOICE_PANEL_MIN, voicePanelMax, 'top')
    const listening = voice.listening === 'listening'
    const paragraphs = transcriptParagraphs.use()
    // The system-wide Voice shortcut, shown only while it is really claimed.
    const voiceShortcut = useShortcutStatus()?.voice
    const voiceKeys = voiceShortcut && !voiceShortcut.problem ? voiceShortcut.accelerator : null
    const hasText = paragraphs.some(paragraph => paragraph.trim())
    const summary = summarizeSetup(voice.engine ?? IDLE_VOICE_ENGINE, voice.assistant)
    // Starting an engine that's already downloaded: shown as the transcript getting ready, not as setup.
    const warming =
        voice.engine?.phase !== 'downloading' &&
        voice.engine?.phase !== 'not-downloaded' &&
        (voice.listening === 'preparing' || voice.engine?.phase === 'starting')

    // The panel is the switch: open listens, closed stops (panelSwitchAction says when).
    const startedThisOpening = useRef(false)
    useEffect(() => {
        if (!expanded) startedThisOpening.current = false
        const action = panelSwitchAction({
            open: expanded,
            listening: voice.listening,
            enginePhase: voice.engine?.phase,
            startedThisOpening: startedThisOpening.current,
        })
        if (action === 'start') {
            startedThisOpening.current = true
            void voice.start()
        }
        if (action === 'stop') void voice.stop()
    }, [expanded, voice])
    return (
        <section
            id="voice-panel"
            className="voice-panel relative shrink-0"
            style={{ ['--voice-height' as string]: `${height.size}px` }}
            data-expanded={expanded}
            data-dragging={height.dragging || undefined}
            aria-label="Voice"
            inert={!expanded}
        >
            {expanded && (
                <Resizer
                    edge="top"
                    label="Resize the voice panel"
                    size={height.size}
                    min={VOICE_PANEL_MIN}
                    max={voicePanelMax()}
                    dragging={height.dragging}
                    onPointerDown={height.startDrag}
                    onKeyDown={height.onKeyDown}
                />
            )}
            <VoiceGlow active={listening && expanded} stream={voice.stream} />
            {/* Clips the panel's contents to its height as it opens; the glow behind them runs on past its bottom. */}
            <div className="absolute inset-0 flex flex-col overflow-hidden">
                {/* Positioned, so the panel's contents paint above the glow behind them. */}
                <div className="relative flex min-h-0 flex-1 flex-col">
                    {hasText || listening || warming ? (
                        <LiveTranscript paragraphs={paragraphs} listening={listening} preparing={warming} />
                    ) : (
                        <div className="flex min-h-0 flex-1 items-center justify-center px-6 pb-4">
                            <EngineMessage voice={voice} summary={summary} />
                        </div>
                    )}
                    {hasText && voice.error && (
                        <p className="flex shrink-0 items-center gap-2 px-5 pb-2 text-xs text-destructive">
                            {voice.error}
                            {!listening && !voice.microphoneBlocked && (
                                <button
                                    type="button"
                                    className="text-foreground underline-offset-2 hover:underline"
                                    onClick={() => void voice.start()}
                                >
                                    Try again
                                </button>
                            )}
                        </p>
                    )}
                    {listening && <AssistantSetupNotice summary={summary} />}
                </div>
                {/* The panel's own controls sit along its bottom, out of the way of the words. */}
                <footer className="@container relative flex h-10 shrink-0 items-center justify-end gap-2 px-3">
                    {/* Shown where the panel is wide enough for it beside the menus. */}
                    {voiceKeys && (
                        <span className="mr-auto hidden items-center gap-1.5 pl-2 text-xs whitespace-nowrap text-muted-foreground @xl:flex">
                            <ShortcutKeys accelerator={voiceKeys} /> starts and stops Voice from any app
                        </span>
                    )}
                    <SpeechModelPicker voice={voice} />
                    <MicrophonePicker voice={voice} />
                    <HoverTip
                        tip="Clear transcript"
                        render={
                            <Button
                                size="icon-sm"
                                variant="ghost"
                                className="quiet-control"
                                aria-label="Clear transcript"
                                disabled={!hasText}
                                onClick={voice.clear}
                            />
                        }
                    >
                        <Trash2 />
                    </HoverTip>
                </footer>
            </div>
        </section>
    )
}
