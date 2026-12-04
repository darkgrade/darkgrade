import { ArrowRight } from 'lucide-react'
import Link from 'next/link'
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react'
import { BASE_PATH } from '@/lib/config-client'

// darkgrade.com's own pieces, for the docs' front pages: the hero over the dust with one word lit, the spec strip in its
// corner brackets, and the product sheets with their Today / Next rows (apps/darkgrade.com/app/components/products.tsx).

const local = (href: string) => href.startsWith('/') && !href.startsWith('//')

/** A pill button, as the site's hero has them: bone and filled, or a hairline outline. */
function Pill({ href, primary, children }: { href: string; primary?: boolean; children: ReactNode }) {
    const cls = primary
        ? 'bg-[#eae6dc] text-[#0b0b0c] hover:bg-white'
        : 'border border-[rgb(234_230_220/0.22)] text-[#eae6dc] hover:border-[rgb(234_230_220/0.5)]'
    const body = (
        <>
            {children}
            <ArrowRight className="size-4" />
        </>
    )
    const className = `not-typeset inline-flex h-12 items-center gap-2.5 rounded-full px-6 text-[15px] font-medium no-underline transition-colors ${cls}`
    return local(href) ? (
        <Link href={href} className={className}>
            {body}
        </Link>
    ) : (
        <a href={href} className={className} target="_blank" rel="noreferrer">
            {body}
        </a>
    )
}

/** The poster at the top of a front page: always the site's obsidian and dust, in either theme. */
export function Hero({
    eyebrow,
    title,
    accent,
    primary,
    primaryHref,
    secondary,
    secondaryHref,
    children,
}: {
    eyebrow?: string
    title: string
    accent?: string
    primary?: string
    primaryHref?: string
    secondary?: string
    secondaryHref?: string
    children?: ReactNode
}) {
    return (
        <section className="hero not-typeset relative isolate overflow-hidden bg-[#0a0a0b] px-6 pt-24 pb-20 text-[#eae6dc] sm:px-12 lg:px-16 lg:pt-32 lg:pb-24">
            <div
                aria-hidden
                className="absolute inset-0 -z-10 bg-cover bg-center opacity-90"
                style={{ backgroundImage: `url(${BASE_PATH}/assets/backdrop.jpg)` }}
            />
            <div aria-hidden className="absolute inset-0 -z-10 bg-[radial-gradient(120%_80%_at_20%_40%,transparent,rgb(10_10_11/0.75))]" />
            <div aria-hidden className="absolute inset-x-0 bottom-0 -z-10 h-40 bg-gradient-to-b from-transparent to-[#0a0a0b] dark:to-[var(--surface)]" />
            <div className="mx-auto max-w-[1040px]">
                {eyebrow && <div className="label mb-8 text-[rgb(234_230_220/0.52)]"><span className="mr-3 text-[#f5cd8a]">Docs</span>{eyebrow}</div>}
                <h1 className="text-[clamp(3rem,8vw,6.5rem)] leading-[0.95] font-semibold tracking-[-0.05em]">
                    {title}
                    {accent && (
                        <>
                            <br />
                            <em className="glow-hot pr-2 italic [--gI:1.1]">{accent}</em>
                        </>
                    )}
                </h1>
                {children && <div className="mt-8 max-w-[34rem] text-[17px] leading-7 text-[rgb(234_230_220/0.66)] [&_strong]:font-medium [&_strong]:text-[#eae6dc]">{children}</div>}
                {(primary || secondary) && (
                    <div className="mt-10 flex flex-wrap gap-3">
                        {primary && primaryHref && (
                            <Pill href={primaryHref} primary>
                                {primary}
                            </Pill>
                        )}
                        {secondary && secondaryHref && <Pill href={secondaryHref}>{secondary}</Pill>}
                    </div>
                )}
            </div>
        </section>
    )
}

/** The spec strip from the site's hero: ruled cells of label and value, held in corner brackets. */
export function Spec({ children }: { children?: ReactNode }) {
    return (
        <div className="spec not-typeset mx-6 my-12 sm:mx-12 lg:mx-16">
            <div className="relative mx-auto max-w-[1040px] p-2">
                {['top-0 left-0 border-t border-l', 'top-0 right-0 border-t border-r', 'bottom-0 left-0 border-b border-l', 'bottom-0 right-0 border-b border-r'].map(c => (
                    <span key={c} aria-hidden className={`absolute size-3 border-gray-400 dark:border-gray-500 ${c}`} />
                ))}
                <div className="grid grid-cols-2 border border-hair sm:grid-cols-4">{children}</div>
            </div>
        </div>
    )
}

export function SpecItem({ label, gold, children }: { label: string; gold?: boolean; children?: ReactNode }) {
    return (
        <div className="border-hair px-5 py-4 [&:not(:last-child)]:border-r max-sm:[&:nth-child(2)]:border-r-0 max-sm:[&:nth-child(-n+2)]:border-b">
            <div className="label-meta text-gray-500">{label}</div>
            <div className={`label-meta mt-1.5 ${gold ? 'text-primary dark:glow-sm' : 'text-gray-900 dark:text-gray-200'}`}>{children}</div>
        </div>
    )
}

/** A front-page section: a numbered micro-label, a heading set large, and what it holds. */
export function Section({ index, label, title, children }: { index?: string; label?: string; title: string; children?: ReactNode }) {
    return (
        <section className="front-section mx-6 my-24 sm:mx-12 lg:mx-16">
            <div className="mx-auto max-w-[1040px]">
                {(index || label) && (
                    <div className="label mb-5 text-gray-500">
                        {index && <span className="mr-3 text-primary dark:glow-sm">{index}</span>}
                        {label}
                    </div>
                )}
                <h2 className="not-typeset max-w-[44rem] text-[clamp(2rem,4vw,3rem)] leading-[1.05] font-semibold tracking-[-0.045em] text-gray-900 dark:text-gray-200">{title}</h2>
                <div className="typeset mdx-body mt-8">{children}</div>
            </div>
        </section>
    )
}

export function Products({ children }: { children?: ReactNode }) {
    return <div className="products not-typeset grid gap-5 md:grid-cols-2">{children}</div>
}

/** A product's feature, marked as here today or next. */
export function Feature({ next, children }: { next?: boolean; children?: ReactNode }) {
    return (
        <li className={`flex items-baseline justify-between gap-5 border-t border-hair py-2.5 text-[15px] ${next ? 'text-gray-500' : 'text-gray-900 dark:text-gray-200'}`}>
            <span>{children}</span>
            <span className={`label-meta shrink-0 ${next ? 'text-gray-500' : 'text-primary dark:glow-sm'}`}>{next ? 'Next' : 'Today'}</span>
        </li>
    )
}

/** One product as a sheet: its kind, name and line, what it does, what it has, a first command, and where to read on. */
export function Product({
    name,
    kind,
    tagline,
    href,
    cta,
    lit,
    children,
}: {
    name: string
    kind: string
    tagline: string
    href: string
    cta?: string
    lit?: boolean
    children?: ReactNode
}) {
    const parts = Children.toArray(children)
    const features = parts.filter(c => isValidElement(c) && (c as ReactElement).type === Feature)
    const rest = parts.filter(c => !features.includes(c))
    return (
        <article
            className={`product group relative flex flex-col overflow-hidden rounded-2xl border bg-background-light p-7 transition-[border-color,box-shadow] dark:bg-[rgb(16_16_18/0.82)] ${
                lit ? 'border-primary/40 dark:border-primary-light/30 dark:shadow-[0_0_60px_-24px_rgb(245_205_138/0.45)]' : 'border-hair'
            } hover:border-primary/60 dark:hover:border-primary-light/50`}
        >
            <div className="label-meta text-gray-500">{kind}</div>
            <h3 className="mt-3 text-[34px] leading-none font-semibold tracking-[-0.04em] text-gray-900 dark:text-gray-200">{name}</h3>
            <p className={`mt-3 text-[19px] leading-snug font-medium tracking-[-0.02em] ${lit ? 'text-primary dark:glow-sm' : 'text-gray-700 dark:text-gray-300'}`}>{tagline}</p>
            {/* Prose first, then (aligned across the row by the spacer) what it has, then its first command. */}
            <div className="typeset mdx-body mt-4 flex flex-1 flex-col text-[15px] leading-6 text-gray-600 dark:text-gray-400 [&>.code-block]:order-3 [&>.code-block]:mt-6 [&>.code-block]:mb-0 md:[&>.code-block_pre]:pr-20">
                {rest}
                <div aria-hidden className="order-1 flex-1" />
                {features.length > 0 && <ul className="not-typeset order-2 mt-5 border-b border-hair">{features}</ul>}
            </div>
            <Link href={href} className="mt-6 inline-flex items-center gap-2 text-sm font-medium text-gray-900 no-underline hover:text-primary dark:text-gray-200 dark:hover:text-primary-light">
                {cta ?? `Read the ${name} docs`}
                <ArrowRight className="size-4 transition-transform group-hover:translate-x-0.5" />
            </Link>
        </article>
    )
}

/** How the pieces connect, left to right: each step a label over a line of what it is. */
export function Flow({ children }: { children?: ReactNode }) {
    const steps = Children.toArray(children)
    return (
        <ol className="flow not-typeset grid gap-px overflow-hidden rounded-2xl border border-hair bg-[var(--hair)] md:grid-flow-col md:auto-cols-fr">
            {steps.map((step, i) => (
                <li key={i} className="relative bg-background-light p-5 dark:bg-[#101012]">
                    <div className="label-meta text-primary dark:glow-sm">{String(i + 1).padStart(2, '0')}</div>
                    {step}
                </li>
            ))}
        </ol>
    )
}

export function FlowStep({ title, children }: { title: string; children?: ReactNode }) {
    return (
        <>
            <div className="mt-3 text-[17px] font-semibold tracking-[-0.02em] text-gray-900 dark:text-gray-200">{title}</div>
            <div className="mt-1.5 text-sm leading-6 text-gray-600 dark:text-gray-400">{children}</div>
        </>
    )
}
