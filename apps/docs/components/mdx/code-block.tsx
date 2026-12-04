'use client'

import { useUI } from '@/components/state'
import { Button } from '@kevinschaich/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@kevinschaich/components/ui/tooltip'
import { Check, Clipboard, Sparkles } from 'lucide-react'
import { useRef, useState, type ComponentProps } from 'react'

/** Mintlify's fence meta: the first bare word is the title; `{1,3-4}`, `key=value` and flags are not. */
export function metaTitle(meta?: string) {
    if (!meta) return undefined
    const words = meta.replace(/\{[^}]*\}/g, ' ').match(/"[^"]*"|\S+/g) ?? []
    const title = words
        .filter(w => !w.includes('=') && !['lines', 'wrap', 'expandable', 'twoslash'].includes(w))
        .join(' ')
    return title.replace(/^"|"$/g, '') || undefined
}

type PreProps = ComponentProps<'pre'> & { 'data-language'?: string; 'data-meta'?: string; inGroup?: boolean }

export function CodeBlock({ inGroup, ...props }: PreProps) {
    const ref = useRef<HTMLPreElement>(null)
    const [copied, setCopied] = useState(false)
    const { ask } = useUI()
    const language = props['data-language']
    const title = inGroup ? undefined : metaTitle(props['data-meta'])
    const text = () => ref.current?.innerText.replace(/\n$/, '') ?? ''
    const copy = async () => {
        await navigator.clipboard.writeText(text())
        setCopied(true)
        setTimeout(() => setCopied(false), 1500)
    }
    const explain = () =>
        ask(`Explain this code:\n\n\`\`\`${language && language !== 'text' ? language : ''}\n${text()}\n\`\`\``)
    return (
        <div
            data-slot="code-block"
            className={`code-block group relative min-w-0 ${inGroup ? '' : 'mt-5 mb-8 rounded-2xl border border-hair'}`}
        >
            {title && (
                <div className="flex h-11 items-center border-b border-hair px-4 text-sm font-medium text-gray-700 dark:text-gray-300">
                    {title}
                </div>
            )}
            <div
                // Shown on hover or focus where there is a pointer, so code keeps the block's full width; always on touch.
                className={`absolute right-0 z-10 flex items-center gap-0.5 bg-[linear-gradient(to_right,transparent,var(--surface)_20px)] pr-3 pl-6 transition-opacity [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:focus-within:opacity-100 ${title ? 'top-2' : 'top-2.5'}`}
            >
                <Tooltip>
                    <TooltipTrigger
                        render={
                            <Button
                                variant="ghost"
                                size="icon-xs"
                                aria-label="Copy the contents from the code block"
                                onClick={() => void copy()}
                                className="text-gray-400 hover:text-gray-600 dark:text-gray-500 dark:hover:text-gray-300"
                            />
                        }
                    >
                        {copied ? <Check className="size-4" /> : <Clipboard className="size-4" />}
                    </TooltipTrigger>
                    <TooltipContent>{copied ? 'Copied!' : 'Copy'}</TooltipContent>
                </Tooltip>
                <Tooltip>
                    <TooltipTrigger
                        render={
                            <Button
                                variant="ghost"
                                size="icon-xs"
                                aria-label="Ask AI about this code"
                                onClick={explain}
                                className="text-gray-400 hover:text-gray-600 dark:text-gray-500 dark:hover:text-gray-300"
                            />
                        }
                    >
                        <Sparkles className="size-4" />
                    </TooltipTrigger>
                    <TooltipContent>Ask AI</TooltipContent>
                </Tooltip>
            </div>
            <pre
                ref={ref}
                {...props}
                className={`${props.className ?? ''} overflow-x-auto px-4 py-3.5 font-mono text-sm leading-6`}
            >
                {props.children}
            </pre>
        </div>
    )
}
