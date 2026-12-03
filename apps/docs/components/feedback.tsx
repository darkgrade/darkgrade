'use client'

import { ORIGIN } from '@/lib/config-client'
import { CircleAlert } from 'lucide-react'

interface Props {
    repo: string
    title: string
    href: string
    source: string
    /** Set for pages written by generate-docs.ts from Slate's definitions, where the fix belongs in the source. */
    generated?: string
}

/** Opens a GitHub issue with the page, its source and whatever the reader had selected already filled in. */
export function RaiseIssue({ repo, title, href, source, generated }: Props) {
    const open = () => {
        const selected = window.getSelection()?.toString().trim()
        const lines = [
            `**Page:** [${title}](${ORIGIN}${href})`,
            `**Source:** \`${source}\``,
            generated &&
                `**Generated from:** \`${generated}\` (edit the definition, then \`bun run --cwd apps/docs generate\`)`,
            location.hash && `**Section:** \`${location.hash}\``,
            selected &&
                `\n**About this text:**\n\n${selected
                    .split('\n')
                    .map(l => `> ${l}`)
                    .join('\n')}`,
            '\n**What is wrong or missing?**\n\n',
        ].filter(Boolean)
        const url = new URL(`${repo.replace(/\/$/, '')}/issues/new`)
        url.searchParams.set('title', `Docs: ${title}`)
        url.searchParams.set('body', lines.join('\n'))
        url.searchParams.set('labels', 'documentation')
        window.open(url, '_blank', 'noopener,noreferrer')
    }
    return (
        <div className="flex items-center pt-2">
            <button
                id="raise-issue"
                onClick={open}
                className="flex items-center gap-2 rounded-xl border border-gray-200/70 bg-white/50 px-3.5 py-2 text-sm text-gray-600 hover:border-gray-500 hover:text-gray-900 dark:border-white/10 dark:bg-white/[0.02] dark:text-gray-400 dark:hover:border-gray-500 dark:hover:text-gray-200"
            >
                <CircleAlert className="size-4" />
                Raise issue
            </button>
        </div>
    )
}
