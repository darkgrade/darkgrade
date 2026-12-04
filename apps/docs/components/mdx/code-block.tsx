'use client'

import { useUI } from '@/components/state'
import { Button } from '@kevinschaich/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@kevinschaich/components/ui/tooltip'
import { Check, Clipboard, Sparkles } from 'lucide-react'
import {
    Children,
    cloneElement,
    isValidElement,
    useRef,
    useState,
    type ComponentProps,
    type ReactElement,
    type ReactNode,
} from 'react'

/** Mintlify's fence meta: the first bare word is the title; `{1,3-4}`, `key=value` and flags are not. */
export function metaTitle(meta?: string) {
    if (!meta) return undefined
    const words = meta.replace(/\{[^}]*\}/g, ' ').match(/"[^"]*"|\S+/g) ?? []
    const title = words
        .filter(w => !w.includes('=') && !['lines', 'wrap', 'expandable', 'twoslash'].includes(w))
        .join(' ')
    return title.replace(/^"|"$/g, '') || undefined
}

const textOf = (node: ReactNode): string =>
    typeof node === 'string' || typeof node === 'number'
        ? String(node)
        : Array.isArray(node)
          ? node.map(textOf).join('')
          : isValidElement(node)
            ? textOf((node.props as { children?: ReactNode }).children)
            : ''

const CALL = /^\s*→ /
/**
 * A text fence holds either words (what to click, say or ask) or a terminal's output. Words are set as prose;
 * output keeps its columns: anything aligned with runs of spaces, or with a prompt or mark at the start of a line.
 */
export function isProse(text: string) {
    const lines = text.split('\n').filter(l => l.trim())
    if (lines.some(l => /\S {2,}\S/.test(l) || /^\s*([$><✓✗#]|error:)/.test(l))) return false
    return lines.some(l => !CALL.test(l) && l.trim().split(/\s+/).length >= 4)
}

/**
 * Prose reflows: a line the author wrapped by hand (long, and not ending a sentence) runs on into the next, so a
 * phone does not wrap it twice. A line that is a tool call (→ camera_take_photo {}) stays code on its own line.
 */
function setProse(children: ReactNode): ReactNode {
    return Children.map(children, child => {
        if (!isValidElement(child)) return child
        const el = child as ReactElement<{ className?: string; children?: ReactNode }>
        if (el.type !== 'code') return el
        const parts = Children.toArray(el.props.children)
        const lines = parts.map(part => textOf(part))
        const wrapped = (i: number) =>
            lines[i] === '\n' &&
            lines[i - 1]?.length >= 55 &&
            !/[.!?:;”"…]$/.test(lines[i - 1]) &&
            !!lines[i + 1]?.trim() &&
            !/^(\s|→)/.test(lines[i + 1]) &&
            !CALL.test(lines[i - 1])
        return cloneElement(el, {
            children: parts.map((part, i) =>
                wrapped(i)
                    ? ' '
                    : isValidElement(part) && CALL.test(lines[i])
                      ? cloneElement(part as ReactElement<{ className?: string }>, {
                            className: `${(part.props as { className?: string }).className ?? ''} call`,
                        })
                      : part
            ),
        })
    })
}

type PreProps = ComponentProps<'pre'> & { 'data-language'?: string; 'data-meta'?: string; inGroup?: boolean }

export function CodeBlock({ inGroup, ...props }: PreProps) {
    const ref = useRef<HTMLPreElement>(null)
    const [copied, setCopied] = useState(false)
    const { ask } = useUI()
    const language = props['data-language']
    const title = inGroup ? undefined : metaTitle(props['data-meta'])
    const prose = language === 'text' && isProse(textOf(props.children))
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
                data-prose={prose || undefined}
                className={`${props.className ?? ''} overflow-x-auto px-4 py-3.5 font-mono text-sm leading-6`}
            >
                {prose ? setProse(props.children) : props.children}
            </pre>
        </div>
    )
}
