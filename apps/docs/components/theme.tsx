'use client'

import { Monitor, Moon, Sun } from 'lucide-react'
import { useEffect, useState } from 'react'

type Choice = 'system' | 'light' | 'dark'
const KEY = 'docs-theme'

/** Runs before paint, so a dark reader never sees a white flash. */
export const THEME_SCRIPT = `(function(){try{var c=localStorage.getItem('${KEY}')||'system';var d=c==='dark'||(c==='system'&&matchMedia('(prefers-color-scheme: dark)').matches);document.documentElement.classList.toggle('dark',d)}catch(e){}})()`

function apply(choice: Choice) {
    const dark = choice === 'dark' || (choice === 'system' && matchMedia('(prefers-color-scheme: dark)').matches)
    document.documentElement.classList.toggle('dark', dark)
}

const CHOICES: { value: Choice; label: string; Icon: typeof Sun }[] = [
    { value: 'system', label: 'Switch to system theme', Icon: Monitor },
    { value: 'light', label: 'Switch to light theme', Icon: Sun },
    { value: 'dark', label: 'Switch to dark theme', Icon: Moon },
]

export function ThemeToggle() {
    const [choice, setChoice] = useState<Choice>('system')
    useEffect(() => setChoice((localStorage.getItem(KEY) as Choice) || 'system'), [])
    useEffect(() => {
        if (choice !== 'system') return
        const media = matchMedia('(prefers-color-scheme: dark)')
        const onChange = () => apply('system')
        media.addEventListener('change', onChange)
        return () => media.removeEventListener('change', onChange)
    }, [choice])
    const pick = (c: Choice) => {
        localStorage.setItem(KEY, c)
        setChoice(c)
        apply(c)
    }
    return (
        <div
            role="radiogroup"
            aria-label="Theme"
            className="flex items-center gap-0.5 rounded-full border border-gray-950/5 p-0.5 dark:border-white/10"
        >
            {CHOICES.map(({ value, label, Icon }) => (
                <button
                    key={value}
                    role="radio"
                    aria-checked={choice === value}
                    aria-label={label}
                    title={label}
                    onClick={() => pick(value)}
                    className="flex size-5 items-center justify-center rounded-full text-gray-400 hover:text-gray-600 aria-checked:bg-gray-950/5 aria-checked:text-gray-700 dark:text-gray-500 dark:hover:text-gray-300 dark:aria-checked:bg-white/10 dark:aria-checked:text-gray-200"
                >
                    <Icon className="size-3" />
                </button>
            ))}
        </div>
    )
}
