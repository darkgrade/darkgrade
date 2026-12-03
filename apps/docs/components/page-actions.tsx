'use client'

import { BASE_PATH, ORIGIN } from '@/lib/config-client'
import { MARKS } from '@/lib/marks'
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from '@kevinschaich/components/ui/dropdown-menu'
import { ArrowUpRight, Check, ChevronDown, Clipboard } from 'lucide-react'
import { useState, type ReactNode } from 'react'

const Mark = ({ name }: { name: string }) => (
    <span className="flex" dangerouslySetInnerHTML={{ __html: MARKS[name] ?? '' }} />
)

interface Option {
    id: string
    title: string
    description: string
    icon: ReactNode
    external?: boolean
    run: () => void | Promise<void>
}

const prompt = (url: string) => encodeURIComponent(`Read from ${url} so I can ask questions about it.`)

export function PageActions({
    href,
    name,
    options,
    ids = true,
}: {
    href: string
    name: string
    options: string[]
    ids?: boolean
}) {
    const [copied, setCopied] = useState<'idle' | 'copied' | 'failed'>('idle')
    const md = `${ORIGIN}${href}.md`
    const mcp = `${ORIGIN}/mcp`
    const flash = (state: 'copied' | 'failed') => {
        setCopied(state)
        setTimeout(() => setCopied('idle'), 2000)
    }
    const copyPage = async () => {
        try {
            const text = await fetch(`${BASE_PATH}${href}.md`).then(r => {
                if (!r.ok) throw new Error(String(r.status))
                return r.text()
            })
            await navigator.clipboard.writeText(text)
            flash('copied')
        } catch {
            flash('failed')
        }
    }
    const open = (url: string) => {
        window.open(url, '_blank', 'noopener,noreferrer')
    }

    const all: Record<string, Option> = {
        copy: {
            id: 'copy',
            title: 'Copy page',
            description: 'Copy page as Markdown for LLMs',
            icon: <Clipboard className="size-4" />,
            run: copyPage,
        },
        view: {
            id: 'view',
            title: 'View as Markdown',
            description: 'View this page as plain text',
            icon: <Mark name="markdown" />,
            external: true,
            run: () => open(`${BASE_PATH}${href}.md`),
        },
        claude: {
            id: 'claude',
            title: 'Open in Claude',
            description: 'Ask questions about this page',
            icon: <Mark name="claude" />,
            external: true,
            run: () => open(`https://claude.ai/new?q=${prompt(md)}`),
        },
        chatgpt: {
            id: 'chatgpt',
            title: 'Open in ChatGPT',
            description: 'Ask questions about this page',
            icon: <Mark name="chatgpt" />,
            external: true,
            run: () => open(`https://chatgpt.com/?hints=search&q=${prompt(`${ORIGIN}${href}`)}`),
        },
        perplexity: {
            id: 'perplexity',
            title: 'Open in Perplexity',
            description: 'Ask questions about this page',
            icon: <Mark name="perplexity" />,
            external: true,
            run: () => open(`https://www.perplexity.ai/search/new?q=${prompt(md)}`),
        },
        mcp: {
            id: 'mcp',
            title: 'Copy MCP Server',
            description: 'Copy MCP Server URL to clipboard',
            icon: <Mark name="mcp" />,
            run: async () => {
                await navigator.clipboard.writeText(mcp)
                flash('copied')
            },
        },
        cursor: {
            id: 'cursor',
            title: 'Connect to Cursor',
            description: 'Install MCP Server on Cursor',
            icon: <Mark name="cursor" />,
            external: true,
            run: () => {
                location.href = `cursor://anysphere.cursor-deeplink/mcp/install?name=${encodeURIComponent(name)}&config=${btoa(JSON.stringify({ url: mcp }))}`
            },
        },
        vscode: {
            id: 'vscode',
            title: 'Connect to VS Code',
            description: 'Install MCP Server on VS Code',
            icon: <Mark name="vscode" />,
            external: true,
            run: () => {
                location.href = `vscode:mcp/install?${encodeURIComponent(JSON.stringify({ name, type: 'http', url: mcp }))}`
            },
        },
    }
    const chosen = options.map(o => all[o]).filter(Boolean)
    if (!chosen.length) return null

    return (
        <div id={ids ? 'page-context-menu' : undefined} className="flex shrink-0 items-stretch">
            <button
                id={ids ? 'page-context-menu-button' : undefined}
                onClick={() => void copyPage()}
                className="flex h-[34px] items-center gap-2 rounded-l-xl border border-gray-200 bg-background-light px-3 py-1.5 text-sm leading-4 text-gray-700 hover:bg-gray-600/5 dark:border-white/[0.07] dark:bg-background-dark dark:text-gray-300 dark:hover:bg-white/5"
            >
                {copied === 'copied' ? <Check className="size-4" /> : <Clipboard className="size-4" />}
                <span>{copied === 'copied' ? 'Copied' : copied === 'failed' ? 'Copy failed' : 'Copy page'}</span>
            </button>
            <DropdownMenu>
                <DropdownMenuTrigger
                    render={
                        <button
                            aria-label="More actions"
                            className="group flex h-[34px] items-center rounded-r-xl border border-l-0 border-gray-200 bg-background-light px-2.5 text-gray-500 hover:bg-gray-600/5 aria-expanded:bg-gray-600/5 dark:border-white/[0.07] dark:bg-background-dark dark:text-gray-400 dark:hover:bg-white/5"
                        />
                    }
                >
                    <ChevronDown className="size-4 transition-transform group-aria-expanded:rotate-180" />
                </DropdownMenuTrigger>
                <DropdownMenuContent
                    align="end"
                    sideOffset={6}
                    className="w-[340px] max-w-[calc(100vw-2rem)] rounded-2xl p-1"
                >
                    {chosen.map(o => (
                        <DropdownMenuItem
                            key={o.id}
                            onClick={() => void o.run()}
                            className="flex cursor-pointer items-center gap-3 rounded-xl px-2 py-2"
                        >
                            <span className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-gray-200 text-gray-700 dark:border-white/[0.07] dark:text-gray-300">
                                {o.icon}
                            </span>
                            <span className="min-w-0">
                                <span className="flex items-center gap-1 text-sm font-medium text-gray-800 dark:text-gray-200">
                                    {o.title}
                                    {o.external && <ArrowUpRight className="size-3.5 text-gray-500" />}
                                </span>
                                <span className="block text-xs text-gray-600 dark:text-gray-400">{o.description}</span>
                            </span>
                        </DropdownMenuItem>
                    ))}
                </DropdownMenuContent>
            </DropdownMenu>
        </div>
    )
}
