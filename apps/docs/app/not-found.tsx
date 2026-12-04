import { hrefOf, navPages } from '@/lib/config'
import type { Metadata } from 'next'
import Link from 'next/link'

// The same words as darkgrade.com's own 404, with whose docs these are.
export const metadata: Metadata = { title: { absolute: 'Page not found · Darkgrade Docs' } }

export default function NotFound() {
    return (
        <div className="mx-auto flex max-w-[692px] flex-col items-start gap-4 py-24">
            <span className="text-sm font-semibold text-primary dark:text-primary-light">404</span>
            <h1 className="text-[36px] leading-10 font-semibold tracking-[-0.025em] text-gray-900 dark:text-gray-200">
                Page not found
            </h1>
            <p className="text-lg text-gray-700 dark:text-gray-400">
                We couldn&apos;t find the page you were looking for. Search with ⌘K, or start from the beginning.
            </p>
            <Link
                href={hrefOf(navPages[0]?.path ?? '')}
                className="mt-2 font-semibold text-gray-900 underline decoration-primary underline-offset-4 dark:text-gray-200"
            >
                Go to the docs
            </Link>
        </div>
    )
}
