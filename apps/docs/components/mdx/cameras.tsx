'use client'

import { Search } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

/*
 * The camera list on the compatibility page: every model as a chip, grouped by series under each brand, with one
 * box that narrows the whole list as you type. Every chip is in the page's HTML; the box only hides what does
 * not match.
 */

const normal = (text: string) =>
    text
        .toLowerCase()
        .replace(/α/g, 'a')
        .replace(/[^a-z0-9]+/g, '')

/** "Find your camera": filters every camera chip on the page and says how many match. */
export function CameraFilter() {
    const [query, setQuery] = useState('')
    // The list is the page's own chips, counted once they are there: no number to keep in step with it.
    const [total, setTotal] = useState<number>()
    const [shown, setShown] = useState(0)
    const box = useRef<HTMLDivElement>(null)
    useEffect(() => {
        const scope = box.current?.closest('#content') ?? document
        const wanted = normal(query)
        let count = 0
        for (const chip of scope.querySelectorAll<HTMLElement>('[data-camera]')) {
            const match = !wanted || normal(chip.dataset.camera ?? '').includes(wanted)
            chip.hidden = !match
            if (match) count++
        }
        for (const row of scope.querySelectorAll<HTMLElement>('[data-camera-series]'))
            row.hidden = !row.querySelector('[data-camera]:not([hidden])')
        setShown(count)
        if (!wanted) setTotal(count)
    }, [query])
    return (
        <div ref={box} className="camera-filter not-typeset my-6">
            <label className="flex h-12 items-center gap-3 rounded-2xl border border-hair-strong px-4 focus-within:border-gray-400 dark:focus-within:border-primary-light/50">
                <Search className="size-[18px] shrink-0 text-gray-500" />
                <input
                    type="search"
                    value={query}
                    onChange={event => setQuery(event.target.value)}
                    placeholder="Find your camera: a7 IV, R5, Z8…"
                    aria-label="Find your camera"
                    className="min-w-0 flex-1 bg-transparent text-[15px] text-gray-900 outline-none placeholder:text-gray-500 dark:text-gray-100"
                />
                <span className="label-meta shrink-0 text-gray-500" aria-live="polite">
                    {total === undefined ? '' : query ? `${shown} of ${total}` : `${total} cameras`}
                </span>
            </label>
            {query && shown === 0 && (
                <p className="mt-3 text-sm text-gray-600 dark:text-gray-400">
                    Not in the list. A Sony, Canon or Nikon that isn&apos;t here still gets its brand&apos;s driver, and
                    other brands get the basics: see below.
                </p>
            )}
        </div>
    )
}

/** A brand's cameras, a chip each: the name people use, then the maker's model number. `models` separates them with " | ". */
export function CameraSeries({ name, models }: { name?: string; models: string }) {
    const list = models
        .split('|')
        .map(model => model.trim())
        .filter(Boolean)
    return (
        <div
            data-camera-series={name ?? ''}
            className={`camera-series not-typeset mt-3 mb-8 ${name ? 'grid gap-x-6 gap-y-2 sm:grid-cols-[9.5rem_minmax(0,1fr)]' : ''}`}
        >
            {name && <div className="pt-1 text-sm font-medium text-gray-500">{name}</div>}
            <ul className="flex flex-wrap gap-1.5">
                {list.map(model => {
                    const [, title, code] = /^(.*?)(?:\s*\(([^)]*)\))?$/.exec(model) ?? [model, model]
                    return (
                        <li
                            key={model}
                            data-camera={model}
                            className="rounded-lg border border-hair bg-gray-950/[0.02] px-2.5 py-1 text-sm text-gray-900 dark:bg-white/[0.03] dark:text-gray-100"
                        >
                            {title}
                            {code && <span className="ml-1.5 text-xs text-gray-500">{code}</span>}
                        </li>
                    )
                })}
            </ul>
        </div>
    )
}
