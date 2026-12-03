'use client'

import { PANEL_WIDTH_MAX } from '@/components/frame'
import { PANEL_WIDTH, useUI } from '@/components/state'
import { BASE_PATH, ORIGIN } from '@/lib/config-client'
import { useChat } from '@ai-sdk/react'
import { Conversation, ConversationContent, ConversationScrollButton } from '@kevinschaich/components/ai/chat'
import { Message, MessageContent } from '@kevinschaich/components/ai/message'
import { PromptInput, PromptInputSubmit, PromptInputTextarea } from '@kevinschaich/components/ai/prompt-input'
import { Tooltip, TooltipContent, TooltipTrigger } from '@kevinschaich/components/ui/tooltip'
import { code } from '@streamdown/code'
import { DefaultChatTransport, type UIMessage } from 'ai'
import {
    Check,
    Copy,
    LoaderCircle,
    Maximize2,
    Minimize2,
    RefreshCw,
    Search,
    Sparkles,
    ThumbsDown,
    ThumbsUp,
    Trash2,
    X,
} from 'lucide-react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import posthog from 'posthog-js'
import { useEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import { Streamdown } from 'streamdown'

const STORE = 'docs-assistant-messages'
type Part = UIMessage['parts'][number] & {
    state?: string
    input?: Record<string, unknown>
    output?: ToolOutput
    errorText?: string
    toolCallId?: string
}
interface ToolOutput {
    text?: string
    sources?: { title: string; href: string }[]
}

const isTool = (p: Part) => p.type.startsWith('tool-')
const toolName = (p: Part) => p.type.slice(5)
const running = (p: Part) => p.state === 'input-streaming' || p.state === 'input-available'

/** A run of the filesystem tool as one line: "Searched for 2 patterns, read a page and ran 1 command". */
function fsLine(steps: Part[]) {
    let patterns = 0
    let reads = 0
    let commands = 0
    for (const s of steps) {
        const cmd = String(s.input?.command ?? '').trim()
        const verb = cmd.split(/\s+/)[0]
        if (['rg', 'grep'].includes(verb)) patterns++
        else if (['cat', 'head', 'tail'].includes(verb)) reads++
        else commands++
    }
    const n = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`
    const bits = [
        patterns && `searched for ${n(patterns, 'pattern', 'patterns')}`,
        reads && `read ${n(reads, 'page', 'pages')}`,
        commands && `ran ${n(commands, 'command', 'commands')}`,
    ].filter(Boolean) as string[]
    const text =
        bits.length > 1 ? `${bits.slice(0, -1).join(', ')} and ${bits.at(-1)}` : (bits[0] ?? 'looked through the docs')
    return text[0].toUpperCase() + text.slice(1)
}

function StepLine({ children, working }: { children: ReactNode; working: boolean }) {
    return (
        <div className="flex items-center gap-2 text-sm text-gray-500 dark:text-gray-400">
            {working ? <LoaderCircle className="size-3.5 animate-spin" /> : <Search className="size-3.5" />}
            <span className={working ? 'animate-pulse' : ''}>{children}</span>
        </div>
    )
}

function Steps({ parts }: { parts: Part[] }) {
    // Consecutive filesystem calls fold into one line; each search is its own.
    const groups: Part[][] = []
    for (const p of parts) {
        const last = groups.at(-1)
        if (last && toolName(p) !== 'search' && toolName(last[0]) !== 'search') last.push(p)
        else groups.push([p])
    }
    return (
        <div className="space-y-2">
            {groups.map((g, i) => {
                const working = g.some(running)
                if (toolName(g[0]) === 'search')
                    return (
                        <StepLine key={i} working={working}>
                            {working ? 'Searching' : 'Found results for'} {String(g[0].input?.query ?? '')}
                        </StepLine>
                    )
                return (
                    <StepLine key={i} working={working}>
                        {working ? 'Reading the docs' : fsLine(g)}
                    </StepLine>
                )
            })}
        </div>
    )
}

const PLUGINS = { code }

/** A link in an answer: a docs page opens in place, anything else in a new tab. */
function DocLink({ href: raw, children }: ComponentProps<'a'>) {
    const href = typeof raw === 'string' ? raw : ''
    const local = href.startsWith(ORIGIN)
        ? href.slice(ORIGIN.length) || '/'
        : href.startsWith(`${BASE_PATH}/`)
          ? href.slice(BASE_PATH.length)
          : null
    return local ? (
        <Link href={local.replace(/\.mdx?$/, '')}>{children}</Link>
    ) : (
        <a href={href} target="_blank" rel="noreferrer">
            {children}
        </a>
    )
}
const COMPONENTS = { a: DocLink } as ComponentProps<typeof Streamdown>['components']

function Markdown({ text, streaming }: { text: string; streaming: boolean }) {
    return (
        <Streamdown
            className="typeset prose-docs text-sm [&_pre]:text-[13px]"
            mode={streaming ? 'streaming' : 'static'}
            isAnimating={streaming}
            plugins={PLUGINS}
            shikiTheme={['github-light', 'dark-plus']}
            controls={{ code: { copy: true, download: false }, table: false, mermaid: false }}
            linkSafety={{ enabled: false }}
            lineNumbers={false}
            codeBlockMaxHeight="none"
            components={COMPONENTS}
        >
            {text}
        </Streamdown>
    )
}

function sourcesOf(parts: Part[]) {
    const seen = new Map<string, string>()
    for (const p of parts) for (const s of p.output?.sources ?? []) if (!seen.has(s.href)) seen.set(s.href, s.title)
    return [...seen].slice(0, 5)
}

function Actions({ message, onRegenerate }: { message: UIMessage; onRegenerate?: () => void }) {
    const [copied, setCopied] = useState(false)
    const [vote, setVote] = useState<boolean | null>(null)
    const text = message.parts.map(p => (p.type === 'text' ? p.text : '')).join('')
    const rate = (helpful: boolean) => {
        setVote(helpful)
        posthog.capture('docs_assistant_feedback', { helpful, message: message.id })
    }
    const btn =
        'flex size-7 items-center justify-center rounded-lg text-gray-500 hover:bg-gray-950/5 hover:text-gray-700 dark:text-gray-400 dark:hover:bg-white/5 dark:hover:text-gray-200'
    return (
        <div className="flex items-center gap-1">
            <button className={btn} aria-label="Helpful" onClick={() => rate(true)}>
                <ThumbsUp
                    className={`size-4 ${vote === true ? 'fill-current text-primary dark:text-primary-light' : ''}`}
                />
            </button>
            <button className={btn} aria-label="Not helpful" onClick={() => rate(false)}>
                <ThumbsDown
                    className={`size-4 ${vote === false ? 'fill-current text-primary dark:text-primary-light' : ''}`}
                />
            </button>
            <button
                className={btn}
                aria-label="Copy"
                onClick={() => {
                    void navigator.clipboard.writeText(text)
                    setCopied(true)
                    setTimeout(() => setCopied(false), 1500)
                }}
            >
                {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
            </button>
            {onRegenerate && (
                <button className={btn} aria-label="Regenerate" onClick={onRegenerate}>
                    <RefreshCw className="size-4" />
                </button>
            )}
        </div>
    )
}

function Header({ onClear, empty }: { onClear: () => void; empty: boolean }) {
    const { maximized, setMaximized, setAssistantOpen } = useUI()
    const btn =
        'flex size-8 items-center justify-center rounded-lg text-gray-500 hover:bg-gray-950/5 hover:text-gray-800 dark:text-gray-400 dark:hover:bg-white/5 dark:hover:text-gray-200'
    return (
        <div className="flex h-14 shrink-0 items-center justify-between px-4">
            <div className="flex items-center gap-2 font-medium text-gray-900 dark:text-gray-100">
                <Sparkles className="size-5 text-primary dark:text-primary-light" />
                Assistant
            </div>
            <div className="flex items-center gap-0.5">
                <Tooltip>
                    <TooltipTrigger
                        render={
                            <button
                                className={`${btn} hidden lg:flex`}
                                aria-label={maximized ? 'Minimize assistant panel' : 'Maximize assistant panel'}
                                onClick={() => setMaximized(!maximized)}
                            />
                        }
                    >
                        {maximized ? <Minimize2 className="size-4" /> : <Maximize2 className="size-4" />}
                    </TooltipTrigger>
                    <TooltipContent>{maximized ? 'Minimize' : 'Maximize'}</TooltipContent>
                </Tooltip>
                {!empty && (
                    <Tooltip>
                        <TooltipTrigger render={<button className={btn} aria-label="Clear chat" onClick={onClear} />}>
                            <Trash2 className="size-4" />
                        </TooltipTrigger>
                        <TooltipContent>Clear chat</TooltipContent>
                    </Tooltip>
                )}
                <button className={btn} aria-label="Close assistant panel" onClick={() => setAssistantOpen(false)}>
                    <X className="size-4" />
                </button>
            </div>
        </div>
    )
}

export function Assistant() {
    const { assistantOpen, maximized, panelWidth, setPanelWidth, takePending, pending } = useUI()
    const [dragging, setDragging] = useState(false)
    const pathname = usePathname()
    const where = useRef(pathname)
    where.current = pathname
    const transport = useMemo(
        () =>
            new DefaultChatTransport({
                api: `${BASE_PATH}/api/assistant`,
                // Only the words go up: the server rebuilds the conversation from them and searches again as needed.
                prepareSendMessagesRequest: ({ messages }) => ({
                    body: {
                        path: where.current,
                        messages: messages.slice(-12).map(m => ({
                            role: m.role,
                            parts: m.parts.flatMap(p => (p.type === 'text' ? [{ type: 'text', text: p.text }] : [])),
                        })),
                    },
                }),
            }),
        []
    )
    const { messages, sendMessage, status, setMessages, regenerate, stop, error } = useChat({
        id: 'docs-assistant',
        transport,
    })
    const [text, setText] = useState('')
    const loaded = useRef(false)

    useEffect(() => {
        try {
            const saved = JSON.parse(localStorage.getItem(STORE) ?? '[]') as UIMessage[]
            if (saved.length) setMessages(saved)
        } catch {}
        loaded.current = true
    }, [setMessages])
    useEffect(() => {
        if (loaded.current && status !== 'streaming') localStorage.setItem(STORE, JSON.stringify(messages.slice(-40)))
    }, [messages, status])

    useEffect(() => {
        if (!assistantOpen || !pending) return
        const q = takePending()
        if (q) void sendMessage({ text: q })
    }, [assistantOpen, pending, takePending, sendMessage])

    // The messages' scrollbar takes room on some systems: the question box keeps the same right edge as the messages.
    const [gutter, setGutter] = useState(0)
    useEffect(() => {
        const viewport = document.getElementById('chat-content')?.parentElement
        if (!viewport) return
        const measure = () => setGutter(viewport.offsetWidth - viewport.clientWidth)
        measure()
        const watch = new ResizeObserver(measure)
        watch.observe(viewport)
        const content = document.getElementById('chat-content')
        if (content) watch.observe(content)
        return () => watch.disconnect()
    }, [assistantOpen])

    useEffect(() => {
        if (!assistantOpen) return
        const t = setTimeout(() => document.getElementById('chat-assistant-textarea')?.focus(), 50)
        return () => clearTimeout(t)
    }, [assistantOpen])

    const busy = status === 'streaming' || status === 'submitted'
    const clear = () => {
        void stop()
        setMessages([])
        localStorage.removeItem(STORE)
    }

    return (
        <aside
            id="chat-assistant-sheet"
            aria-label="Assistant"
            aria-hidden={!assistantOpen}
            className={`fixed inset-0 z-40 flex flex-col bg-background-light ${dragging ? 'select-none' : 'transition-transform duration-200'} lg:inset-auto lg:top-2 lg:right-2 lg:bottom-2 lg:rounded-2xl lg:border lg:border-gray-950/10 dark:bg-background-dark lg:dark:border-white/10 ${
                assistantOpen ? 'translate-x-0' : 'pointer-events-none invisible translate-x-[calc(100%+16px)]'
            }`}
            style={{ ['--panel-w' as string]: maximized ? PANEL_WIDTH_MAX : `${panelWidth}px` }}
        >
            <style>{`@media (min-width:1024px){#chat-assistant-sheet{width:var(--panel-w)}}`}</style>
            {/* Drag the left edge to resize; arrows nudge it, a double-click puts it back. Beside the page only. */}
            <div
                role="separator"
                aria-orientation="vertical"
                aria-label="Resize assistant panel"
                aria-valuenow={panelWidth}
                tabIndex={0}
                onPointerDown={e => {
                    e.currentTarget.setPointerCapture(e.pointerId)
                    setDragging(true)
                }}
                onPointerMove={e => dragging && setPanelWidth(window.innerWidth - e.clientX - 8)}
                onPointerUp={e => {
                    e.currentTarget.releasePointerCapture(e.pointerId)
                    setDragging(false)
                }}
                onDoubleClick={() => setPanelWidth(PANEL_WIDTH)}
                onKeyDown={e => {
                    if (e.key === 'ArrowLeft') setPanelWidth(panelWidth + 24)
                    if (e.key === 'ArrowRight') setPanelWidth(panelWidth - 24)
                }}
                className="group/resize absolute inset-y-0 -left-2 z-10 hidden w-4 cursor-col-resize touch-none outline-none lg:block"
            >
                <span
                    className={`absolute inset-y-6 left-1/2 w-0.5 -translate-x-1/2 rounded-full bg-primary transition-opacity group-hover/resize:opacity-60 group-focus-visible/resize:opacity-100 dark:bg-primary-light ${dragging ? 'opacity-100' : 'opacity-0'}`}
                />
            </div>
            <Header onClear={clear} empty={!messages.length} />
            <Conversation className="min-h-0 flex-1">
                <ConversationContent id="chat-content" className="gap-6 px-4 pt-2 pb-6">
                    <p className="mx-auto max-w-[260px] text-center text-xs text-gray-500 dark:text-gray-400">
                        Responses are generated using AI and may contain mistakes.
                    </p>
                    {messages.map((m, i) => {
                        const parts = m.parts as Part[]
                        const last = i === messages.length - 1
                        if (m.role === 'user')
                            return (
                                <Message key={m.id} from="user">
                                    <MessageContent className="max-w-[85%] text-sm">
                                        <Markdown
                                            text={parts.map(p => (p.type === 'text' ? p.text : '')).join('')}
                                            streaming={false}
                                        />
                                    </MessageContent>
                                </Message>
                            )
                        const tools = parts.filter(isTool)
                        const answer = parts
                            .filter(p => p.type === 'text')
                            .map(p => (p as { text: string }).text.trim())
                            .filter(Boolean)
                            .join('\n\n')
                        const streaming = last && busy
                        const sources = sourcesOf(tools)
                        return (
                            <Message key={m.id} from="assistant">
                                <MessageContent className="w-full gap-4">
                                    {tools.length > 0 && <Steps parts={tools} />}
                                    {answer && <Markdown text={answer} streaming={streaming} />}
                                    {!streaming && answer && sources.length > 0 && (
                                        <div className="flex flex-col gap-2 text-sm">
                                            {sources.map(([href, title]) => (
                                                <Link
                                                    key={href}
                                                    href={href}
                                                    className="w-fit font-medium text-primary hover:underline dark:text-primary-light"
                                                >
                                                    {title}
                                                </Link>
                                            ))}
                                        </div>
                                    )}
                                    {!streaming && answer && (
                                        <Actions
                                            message={m}
                                            onRegenerate={last ? () => void regenerate() : undefined}
                                        />
                                    )}
                                </MessageContent>
                            </Message>
                        )
                    })}
                    {status === 'submitted' && <StepLine working>Thinking</StepLine>}
                    {error && (
                        <p className="text-sm text-red-600 dark:text-red-400">
                            The assistant couldn’t answer just now. Try again in a moment.
                        </p>
                    )}
                </ConversationContent>
                <ConversationScrollButton />
            </Conversation>
            <div className="shrink-0 p-4 pt-0" style={{ paddingRight: 16 + gutter }}>
                <PromptInput
                    onSubmit={({ text: t }) => {
                        if (busy) return void stop()
                        if (t.trim()) {
                            void sendMessage({ text: t.trim() })
                            setText('')
                        }
                    }}
                    inputGroupClassName="relative rounded-2xl border-gray-950/20 bg-transparent shadow-none focus-within:border-primary has-[[data-slot=input-group-control]:focus-visible]:border-primary has-[[data-slot=input-group-control]:focus-visible]:ring-0 dark:border-white/20 dark:bg-transparent dark:focus-within:border-primary-light dark:has-[[data-slot=input-group-control]:focus-visible]:border-primary-light"
                >
                    <PromptInputTextarea
                        id="chat-assistant-textarea"
                        value={text}
                        onChange={e => setText(e.target.value)}
                        placeholder="Ask a question"
                        aria-label="Ask a question"
                        className="max-h-40 min-h-[76px] py-2.5 pr-12 pl-3.5 text-sm"
                    />
                    <PromptInputSubmit
                        status={busy ? 'streaming' : undefined}
                        disabled={!busy && !text.trim()}
                        className="absolute right-2.5 bottom-2.5 size-7 rounded-full bg-primary text-white hover:bg-primary/90 disabled:bg-primary/30 dark:bg-primary-light dark:text-gray-950"
                    />
                </PromptInput>
            </div>
        </aside>
    )
}
