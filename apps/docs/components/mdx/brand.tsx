import { Icon } from '@/components/icon'
import { IntentLink } from '@/components/intent-link'
import { BASE_PATH } from '@/lib/config-client'
import { ArrowRight } from 'lucide-react'
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react'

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
    if (href.startsWith('#'))
        return (
            <a href={href} className={className}>
                {body}
            </a>
        )
    return local(href) ? (
        <IntentLink href={href} className={className}>
            {body}
        </IntentLink>
    ) : (
        <a href={href} className={className} target="_blank" rel="noreferrer">
            {body}
        </a>
    )
}

/** The poster at the top of a page: always the site's obsidian and dust, in either theme, one word lit. */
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
        <section className="hero not-typeset relative isolate my-8 overflow-hidden rounded-2xl bg-[#0a0a0b] px-7 py-12 text-[#eae6dc] ring-1 ring-black/5 sm:px-10 sm:py-14 dark:ring-white/10">
            {/* A real image, not a CSS background: the browser finds it in the HTML and fetches it first. */}
            <picture>
                <source srcSet={`${BASE_PATH}/assets/backdrop.avif`} type="image/avif" />
                <source srcSet={`${BASE_PATH}/assets/backdrop.webp`} type="image/webp" />
                <img
                    src={`${BASE_PATH}/assets/backdrop.jpg`}
                    alt=""
                    width={1200}
                    height={630}
                    fetchPriority="high"
                    decoding="async"
                    className="absolute inset-0 -z-10 size-full max-w-none object-cover opacity-90"
                />
            </picture>
            <div
                aria-hidden
                className="absolute inset-0 -z-10 bg-[radial-gradient(120%_90%_at_15%_45%,transparent,rgb(10_10_11/0.8))]"
            />
            {eyebrow && <div className="label mb-6 text-[rgb(234_230_220/0.52)]">{eyebrow}</div>}
            <p className="text-[clamp(2.5rem,6vw,4.25rem)] leading-[0.95] font-semibold tracking-[-0.05em]">
                {title}
                {accent && (
                    <>
                        <br />
                        <em className="glow-hot pr-2 italic [--gI:1.1]">{accent}</em>
                    </>
                )}
            </p>
            {children && (
                <div className="mt-6 max-w-[30rem] text-[16px] leading-7 text-[rgb(234_230_220/0.7)] [&_strong]:font-medium [&_strong]:text-[#eae6dc]">
                    {children}
                </div>
            )}
            {(primary || secondary) && (
                <div className="mt-8 flex flex-wrap gap-3">
                    {primary && primaryHref && (
                        <Pill href={primaryHref} primary>
                            {primary}
                        </Pill>
                    )}
                    {secondary && secondaryHref && <Pill href={secondaryHref}>{secondary}</Pill>}
                </div>
            )}
        </section>
    )
}

/** The spec strip from the site's hero: ruled cells of label and value, held in corner brackets. */
export function Spec({ children }: { children?: ReactNode }) {
    return (
        <div className="spec not-typeset relative my-8 p-2">
            {[
                'top-0 left-0 border-t border-l',
                'top-0 right-0 border-t border-r',
                'bottom-0 left-0 border-b border-l',
                'bottom-0 right-0 border-b border-r',
            ].map(c => (
                <span key={c} aria-hidden className={`absolute size-3 border-gray-400 dark:border-gray-500 ${c}`} />
            ))}
            <div className="grid grid-cols-2 border border-hair">{children}</div>
        </div>
    )
}

export function SpecItem({ label, gold, children }: { label: string; gold?: boolean; children?: ReactNode }) {
    return (
        <div className="border-hair px-4 py-3.5 [&:not(:last-child)]:border-r [&:nth-child(2n)]:border-r-0 [&:nth-child(-n+2)]:border-b">
            <div className="label-meta text-gray-500">{label}</div>
            <div
                className={`label-meta mt-1.5 ${gold ? 'text-primary dark:glow-sm' : 'text-gray-900 dark:text-gray-200'}`}
            >
                {children}
            </div>
        </div>
    )
}

/** A front-page section: a numbered micro-label, a heading set large, and what it holds. */
export function Section({
    index,
    label,
    title,
    children,
}: {
    index?: string
    label?: string
    title: string
    children?: ReactNode
}) {
    return (
        <section className="front-section mx-6 my-24 sm:mx-12 lg:mx-16">
            <div className="mx-auto max-w-[1040px]">
                {(index || label) && (
                    <div className="label mb-5 text-gray-500">
                        {index && <span className="mr-3 text-primary dark:glow-sm">{index}</span>}
                        {label}
                    </div>
                )}
                <h2 className="not-typeset max-w-[44rem] text-[clamp(2rem,4vw,3rem)] leading-[1.05] font-semibold tracking-[-0.045em] text-gray-900 dark:text-gray-200">
                    {title}
                </h2>
                <div className="typeset mdx-body mt-8">{children}</div>
            </div>
        </section>
    )
}

export function Products({ children }: { children?: ReactNode }) {
    return <div className="products not-typeset my-6 grid gap-5">{children}</div>
}

/** A product's feature, marked as here today or next. */
export function Feature({ next, children }: { next?: boolean; children?: ReactNode }) {
    return (
        <li
            className={`flex items-baseline justify-between gap-5 border-t border-hair py-2.5 text-[15px] ${next ? 'text-gray-500' : 'text-gray-900 dark:text-gray-200'}`}
        >
            <span>{children}</span>
            <span className={`label-meta shrink-0 ${next ? 'text-gray-500' : 'text-primary dark:glow-sm'}`}>
                {next ? 'Next' : 'Today'}
            </span>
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
                lit
                    ? 'border-hair-strong dark:border-primary-light/30 dark:shadow-[0_0_60px_-24px_rgb(245_205_138/0.45)]'
                    : 'border-hair'
            } hover:border-gray-400 dark:hover:border-primary-light/50`}
        >
            <div className="flex min-w-0 flex-col">
                <div className="label-meta text-gray-500">{kind}</div>
                <h3 className="mt-3 text-[32px] leading-none font-semibold tracking-[-0.04em] text-gray-900 dark:text-gray-200">
                    {name}
                </h3>
                <p
                    className={`mt-3 text-[18px] leading-snug font-medium tracking-[-0.02em] ${lit ? 'text-primary dark:glow-sm' : 'text-gray-700 dark:text-gray-300'}`}
                >
                    {tagline}
                </p>
                <div className="typeset mdx-body mt-3 flex-1 text-[15px] leading-6 text-gray-600 dark:text-gray-400 [&>.code-block]:mt-5 [&>.code-block]:mb-0">
                    {rest}
                </div>
            </div>
            {features.length > 0 && <ul className="mt-6 border-b border-hair">{features}</ul>}
            <IntentLink
                href={href}
                className="mt-6 inline-flex items-center gap-2 text-sm font-medium text-gray-900 no-underline dark:text-gray-200 dark:hover:text-primary-light"
            >
                {cta ?? `Read the ${name} docs`}
                <ArrowRight className="size-4 transition-transform group-hover:translate-x-0.5" />
            </IntentLink>
        </article>
    )
}

/** How the pieces connect, left to right: each step a label over a line of what it is. */
export function Flow({ children }: { children?: ReactNode }) {
    const steps = Children.toArray(children)
    return (
        <ol className="flow not-typeset my-6 grid gap-px overflow-hidden rounded-2xl border border-hair bg-[var(--hair)] sm:grid-cols-2">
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
            <div className="mt-3 text-[17px] font-semibold tracking-[-0.02em] text-gray-900 dark:text-gray-200">
                {title}
            </div>
            <div className="mt-1.5 text-sm leading-6 text-gray-600 dark:text-gray-400">{children}</div>
        </>
    )
}

/** One archetype and the product made for it: who, which product, why, and where to start. */
export function Persona({
    who,
    product,
    icon,
    href,
    cta,
    children,
}: {
    who: string
    product: string
    icon?: string
    href: string
    cta?: string
    children?: ReactNode
}) {
    return (
        <IntentLink
            href={href}
            className="persona not-typeset group flex flex-col rounded-2xl border border-hair bg-background-light p-6 no-underline transition-[border-color,box-shadow] hover:border-gray-400 dark:bg-[rgb(16_16_18/0.82)] dark:hover:border-primary-light/50 dark:hover:shadow-[0_0_40px_-12px_rgb(245_205_138/0.35)]"
        >
            <div className="flex items-center justify-between">
                <span className="label-meta text-gray-500">For {who}</span>
                {icon && <Icon icon={icon} size={18} className="text-primary dark:text-primary-light" />}
            </div>
            <div className="mt-4 text-[28px] leading-none font-semibold tracking-[-0.04em] text-gray-900 dark:text-gray-100">
                {product}
            </div>
            <div className="mt-3 flex-1 text-[15px] leading-6 text-gray-600 dark:text-gray-400">{children}</div>
            <div className="mt-5 inline-flex items-center gap-2 text-sm font-medium text-gray-900 dark:text-gray-200">
                {cta ?? `${product} quickstart`}
                <ArrowRight className="size-4 transition-transform group-hover:translate-x-0.5" />
            </div>
        </IntentLink>
    )
}

export function Personas({ children }: { children?: ReactNode }) {
    return <div className="personas not-typeset my-6 grid gap-4 sm:grid-cols-2">{children}</div>
}

/**
 * A call to action in the flow: a download, an install, an "add to" link. `note` sits beside it in small type
 * ("macOS 14 or later · Apple silicon").
 */
export function Button({
    href,
    icon,
    secondary,
    note,
    children,
}: {
    href: string
    icon?: string
    secondary?: boolean
    note?: string
    children?: ReactNode
}) {
    const cls = secondary
        ? 'border border-hair-strong bg-background-light text-gray-900 hover:border-gray-400 dark:bg-white/5 dark:text-gray-100 dark:hover:border-primary-light/50'
        : 'bg-gray-900 text-white hover:bg-gray-700 dark:bg-[#eae6dc] dark:text-[#0b0b0c] dark:hover:bg-white'
    const className = `inline-flex h-11 items-center gap-2.5 rounded-full px-5 text-[15px] font-medium no-underline transition-colors ${cls}`
    const body = (
        <>
            {icon && <Icon icon={icon} size={17} />}
            {children}
        </>
    )
    return (
        <span className="cta not-typeset my-5 inline-flex flex-wrap items-center gap-x-4 gap-y-2 align-middle [.cta+&]:ml-3">
            {local(href) ? (
                <IntentLink href={href} className={className}>
                    {body}
                </IntentLink>
            ) : (
                <a
                    href={href}
                    className={className}
                    target={href.startsWith('#') ? undefined : '_blank'}
                    rel="noreferrer"
                >
                    {body}
                </a>
            )}
            {note && <span className="text-[13px] text-gray-500 dark:text-gray-400">{note}</span>}
        </span>
    )
}
