'use client'

import { AGENT_PROMPTS, pagePrompt, type AgentProduct } from '@/lib/agent-prompts'
import { MARKS } from '@/lib/marks'
import { Check, Clipboard, Sparkles } from 'lucide-react'
import { useState } from 'react'

/**
 * "Have your agent set it up": opens Claude or ChatGPT with a prompt that loads the docs and walks the person
 * through setup, or copies that prompt for a coding agent. One per product, and one for the whole of Darkgrade.
 */
export function AgentSetup({ product = 'darkgrade' }: { product?: AgentProduct }) {
    const { title, blurb, prompt } = AGENT_PROMPTS[product]
    const [copied, setCopied] = useState(false)
    const copy = async () => {
        await navigator.clipboard.writeText(prompt)
        setCopied(true)
        setTimeout(() => setCopied(false), 1500)
    }
    const encoded = encodeURIComponent(prompt)
    const button =
        'inline-flex h-10 items-center gap-2 rounded-full px-4 text-sm font-medium no-underline transition-colors'
    const quiet = `${button} border border-hair-strong text-gray-900 hover:border-gray-400 dark:text-gray-100 dark:hover:border-primary-light/50`
    return (
        <aside
            data-agent-setup={product}
            aria-label={title}
            className="agent-setup not-typeset relative my-8 overflow-hidden rounded-2xl border border-hair-strong bg-background-light p-6 dark:border-primary-light/30 dark:bg-[rgb(16_16_18/0.82)] dark:shadow-[0_0_60px_-28px_rgb(245_205_138/0.5)]"
        >
            <div className="flex items-start gap-4">
                <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-full border border-hair text-primary dark:text-primary-light">
                    <Sparkles className="size-[18px]" />
                </span>
                <div className="min-w-0 flex-1">
                    <div className="text-[17px] font-semibold tracking-[-0.02em] text-gray-900 dark:text-gray-100">
                        {title}
                    </div>
                    <p className="mt-1 text-[15px] leading-6 text-gray-600 dark:text-gray-400">{blurb}</p>
                    <div className="mt-4 flex flex-wrap gap-2.5">
                        <a
                            href={`https://claude.ai/new?q=${encoded}`}
                            target="_blank"
                            rel="noreferrer"
                            className={`${button} bg-gray-900 text-white hover:bg-gray-700 dark:bg-[#eae6dc] dark:text-[#0b0b0c] dark:hover:bg-white`}
                        >
                            <span
                                className="flex size-4 items-center"
                                dangerouslySetInnerHTML={{ __html: MARKS.claude ?? '' }}
                            />
                            Set up with Claude
                        </a>
                        <a
                            href={`https://chatgpt.com/?hints=search&q=${encodeURIComponent(pagePrompt(prompt))}`}
                            target="_blank"
                            rel="noreferrer"
                            className={quiet}
                        >
                            <span
                                className="flex size-4 items-center"
                                dangerouslySetInnerHTML={{ __html: MARKS.chatgpt ?? '' }}
                            />
                            ChatGPT
                        </a>
                        <button type="button" onClick={() => void copy()} className={quiet}>
                            {copied ? <Check className="size-4" /> : <Clipboard className="size-4" />}
                            {copied ? 'Copied' : 'Copy prompt'}
                        </button>
                    </div>
                </div>
            </div>
        </aside>
    )
}
