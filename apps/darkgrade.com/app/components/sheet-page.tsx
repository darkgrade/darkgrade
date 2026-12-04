import { Fragment } from 'react'

import { CAMERAS, DOCS_HOME, PRODUCTS, productFact, type ProductId } from '@/app/components/about/facts'
import { HomeFooter, HomeHeader } from '@/app/components/home/home-chrome'
import { JsonLd, SOFTWARE, webPageGraph } from '@/app/components/jsonld'
import { BTN_GHOST, BTN_SOLID, LINKS } from '@/app/components/site-links'

/** The small capitals of a slate: the line at the top of a sheet, and the head of each of its sections. */
export const SLATE = 'font-mono text-[11px] leading-[22px] tracking-[.18em] uppercase'
export const HEADING = 'font-serif heading-weight tracking-[-.045em]'

interface SheetPageProps {
    /** What the page is, in a word, and in a few more, for the slate at its top. */
    name: string
    title: string
    /** The page's number in the site's set of drawings. */
    document: string
    children: React.ReactNode
}

/**
 * A page of words set as a sheet of the site's drawings: the header, a slate line naming the
 * sheet, its sections, and the footer. It is in the home page's type and hairlines, with no
 * picture of its own. The About and Careers pages are made of it.
 */
export function SheetPage({ name, title, document, children }: SheetPageProps) {
    return (
        <div className="relative min-h-dvh bg-bg text-ink">
            <HomeHeader overScrollingWords />
            <main className="shell pt-[76px] max-[900px]:pt-[38px]">
                <div className={`flex items-center justify-between gap-4 border-t border-hair pt-[10px] ${SLATE}`}>
                    {/* The spaces between the spans are for a reader of the markup alone, who sees no gap: a flex row draws none of them. */}
                    <span className="flex items-center gap-4">
                        <span className="text-gold">{name}</span>{' '}
                        <span className="text-ink-66 max-[700px]:hidden">{title}</span>
                    </span>{' '}
                    <span className="text-ink-52">{document}</span>
                </div>
                {children}
            </main>
            <HomeFooter className="panel" />
        </div>
    )
}

interface SheetHeadlineProps {
    /** The headline's two lines; `lit` is the end of the second, set in the lamp's gold. A plain title gives only `first`. */
    first: string
    second?: string
    lit?: string
    lede: string
}

/** The head of a sheet: a headline on two lines with its last words lit, and a paragraph beside it. */
export function SheetHeadline({ first, second, lit, lede }: SheetHeadlineProps) {
    // A one-line title is shorter than its paragraph, so the two stack; a two-line headline stands beside it.
    const stacked = !second && !lit
    return (
        <section
            className={`grid pt-[clamp(64px,13vh,150px)] max-[900px]:grid-cols-1 ${
                stacked
                    ? 'grid-cols-1 gap-y-[clamp(20px,3.2vh,32px)]'
                    : 'grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)] items-end gap-x-[clamp(32px,6vw,110px)] gap-y-8'
            }`}
        >
            <h1
                className={`${HEADING} ml-[-.04em] text-[clamp(2.25rem,5.5vw,6.25rem)] leading-[.96] tracking-[-.05em] whitespace-nowrap`}
            >
                <span className="block">{first}</span>
                {/* a space between the two lines, so the headline read without its styles is still words apart */}
                {(second || lit) && ' '}
                {(second || lit) && (
                    <span className="block">
                        {second} <span className="glow-hot italic">{lit}</span>
                    </span>
                )}
            </h1>
            <p
                className={`text-[clamp(1rem,1.15vw,1.1875rem)] leading-[1.6] text-ink-66 ${
                    stacked ? 'max-w-[64ch]' : 'max-w-[46ch] pb-[.6em]'
                }`}
            >
                {lede}
            </p>
        </section>
    )
}

/** One cell of a fact strip. With `href` its value is a link: to another site, or an address to write to. */
export interface Fact {
    name: string
    value: string
    href?: string
}

/** Four facts in a row of ruled cells, as the title block of the home page has them. */
export function FactStrip({ facts }: { facts: readonly Fact[] }) {
    return (
        <dl className="mt-[clamp(48px,9vh,96px)] grid grid-cols-4 border border-hair font-mono text-[11px] leading-[1.5] tracking-[.18em] uppercase max-[900px]:grid-cols-2">
            {facts.map(fact => (
                <div
                    key={fact.name}
                    className="flex flex-col gap-[6px] border-l border-hair px-[18px] py-[13px] first:border-l-0 max-[900px]:[&:nth-child(3)]:border-l-0 max-[900px]:[&:nth-child(n+3)]:border-t"
                >
                    <dt className="text-ink-52">{fact.name}</dt>
                    <dd className="text-ink">
                        {fact.href ? (
                            <a
                                href={fact.href}
                                {...(fact.href.startsWith('http') ? { target: '_blank', rel: 'noopener' } : {})}
                                className="underline decoration-ink/30 underline-offset-[5px] transition-colors duration-300 hover:text-gold hover:decoration-gold"
                            >
                                {fact.value}
                            </a>
                        ) : (
                            fact.value
                        )}
                    </dd>
                </div>
            ))}
        </dl>
    )
}

/** A section of a sheet under its own slate line: what it is in gold, and a few words more. */
export function SheetSection({ name, title, children }: { name: string; title?: string; children: React.ReactNode }) {
    return (
        <section className="pt-[clamp(72px,14vh,160px)]">
            <h2 className={`${SLATE} border-t border-hair pt-[10px] text-ink-66`}>
                {/* A real space between the two, so the heading read without its styles is "Team Who makes it"; the margin makes the gap up to what it was. */}
                <span className="mr-[7px] text-gold">{name}</span> {title}
            </h2>
            {children}
        </section>
    )
}

/** The foot of a sheet: a line and a sentence on the left, and what to do about them on the right. */
export function SheetClosing({ line, detail, children }: { line: string; detail: string; children: React.ReactNode }) {
    return (
        <section className="flex flex-wrap items-end justify-between gap-8 py-[clamp(72px,14vh,160px)]">
            <div>
                <h2 className={`${HEADING} text-[clamp(1.75rem,3.4vw,3.25rem)] leading-[1.04]`}>{line}</h2>
                <p className="mt-[14px] max-w-[48ch] text-body leading-[1.6] text-ink-66">{detail}</p>
            </div>
            <div className="flex flex-wrap gap-[14px]">{children}</div>
        </section>
    )
}

const TEXT_LINK =
    'underline decoration-ink/30 underline-offset-[5px] transition-colors duration-300 hover:text-gold hover:decoration-gold'

/** One ruled row of a sheet: a name, a sentence about it and, with `href`, the name as a link. */
export interface SheetRow {
    name: string
    detail: string
    href?: string
}

/** Rows of name and sentence between hairlines: what a product does, where its docs are, what else there is. */
export function SheetRows({ rows }: { rows: readonly SheetRow[] }) {
    return (
        <dl className="mt-[clamp(20px,3vh,32px)] border-b border-hair">
            {rows.map(row => (
                <div
                    key={row.name}
                    className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-x-[clamp(24px,5vw,90px)] gap-y-1 border-t border-hair py-[13px] text-body leading-[1.6] max-[700px]:grid-cols-1"
                >
                    <dt className="text-ink">
                        {row.href ? (
                            <a
                                href={row.href}
                                {...(row.href.startsWith('http') ? { target: '_blank', rel: 'noopener' } : {})}
                                className={TEXT_LINK}
                            >
                                {row.name}
                            </a>
                        ) : (
                            row.name
                        )}
                    </dt>{' '}
                    <dd className="text-ink-66">{row.detail}</dd>
                </div>
            ))}
        </dl>
    )
}

/** Something to type or paste, set in the mono face in a ruled box that scrolls sideways before it wraps. */
export function SheetCode({ code }: { code: string }) {
    return (
        <pre className="mt-[14px] overflow-x-auto rounded-[10px] border border-hair bg-bg-2 px-[18px] py-[14px] font-mono text-[13px] leading-[1.7] text-ink">
            <code>{code}</code>
        </pre>
    )
}

/** One step of getting started, or one of several ways to: a sentence, what to type, and where the docs go on. */
export interface SheetStep {
    name?: string
    text: string
    code?: string
    link?: { label: string; href: string }
}

/** Each brand's count as the facts write it ('30 Sony'), with that brand's page of the docs. */
const BRAND_COUNTS = CAMERAS.byBrand.split(', ').map(count => ({
    count,
    href: `/docs/cameras/${count.split(' ')[1].toLowerCase()}`,
}))

/** The words of one product's page. Every sentence is checked against the product's docs. */
export interface ProductSheetWords {
    id: ProductId
    document: string
    /** The page's <title> and its description, repeated in its structured data. */
    title: string
    description: string
    /** What the product is, in the sentence under its name. */
    definition: string
    facts: readonly Fact[]
    does: readonly SheetRow[]
    /** One sentence naming what a reader may use today, and the docs page that sets the two side by side. */
    compared?: { text: string; link: { label: string; href: string } }
    start: { name: string; title: string; steps: readonly SheetStep[]; note?: string }
    /** A few more sentences under their own slate line. */
    notes?: { name: string; title: string; lines: readonly string[] }
    docs: readonly SheetRow[]
    closing: { line: string; detail: string; action: { label: string; href: string } }
}

/**
 * One product's page: its full name, what it is in a sentence, who it is for and where it runs, what it
 * does today, the first thing to do, which cameras it works with, where its docs go deeper, and the other
 * three products. The four product pages are this sheet with their own words.
 */
export function ProductSheet({ words }: { words: ProductSheetWords }) {
    const product = productFact(words.id)
    const softwareId = `https://darkgrade.com/#${product.id}`
    const numbered = words.start.steps.length > 1 && !words.start.steps.some(step => step.name)
    return (
        <SheetPage name={product.short} title={product.audience} document={words.document}>
            <JsonLd
                data={webPageGraph({
                    path: product.href,
                    name: words.title,
                    crumb: product.short,
                    description: words.description,
                    mainEntity: softwareId,
                    extra: SOFTWARE.filter(node => node['@id'] === softwareId),
                })}
            />
            <SheetHeadline first={product.name} lede={words.definition} />
            <FactStrip facts={words.facts} />

            <SheetSection name="Today" title={`What ${product.short === 'CLI' ? 'the CLI' : product.short} does`}>
                <SheetRows rows={words.does} />
                {words.compared ? (
                    <p className="mt-[clamp(22px,3.4vh,34px)] max-w-[78ch] text-body leading-[1.6] text-ink-66">
                        {words.compared.text}{' '}
                        <a href={words.compared.link.href} className={`text-ink ${TEXT_LINK}`}>
                            {words.compared.link.label}
                        </a>
                    </p>
                ) : null}
            </SheetSection>

            <SheetSection name={words.start.name} title={words.start.title}>
                <ol className="mt-[clamp(20px,3vh,32px)] grid max-w-[78ch] grid-cols-[minmax(0,1fr)] gap-y-[clamp(22px,3.4vh,34px)]">
                    {words.start.steps.map((step, index) => (
                        <li key={step.text}>
                            {step.name ? (
                                <h3
                                    className={`${HEADING} mb-[8px] text-[clamp(1.25rem,1.8vw,1.625rem)] leading-[1.15]`}
                                >
                                    {step.name}
                                </h3>
                            ) : null}
                            <p className="text-body leading-[1.6] text-ink-66">
                                {numbered ? (
                                    <span className="mr-3 font-mono text-[11px] tracking-[.18em] text-gold">
                                        {String(index + 1).padStart(2, '0')}
                                    </span>
                                ) : null}
                                {step.text}
                                {step.link ? (
                                    <>
                                        {' '}
                                        <a href={step.link.href} className={`text-ink ${TEXT_LINK}`}>
                                            {step.link.label}
                                        </a>
                                    </>
                                ) : null}
                            </p>
                            {step.code ? <SheetCode code={step.code} /> : null}
                        </li>
                    ))}
                </ol>
                {words.start.note ? (
                    <p className="mt-[clamp(22px,3.4vh,34px)] max-w-[78ch] text-body leading-[1.6] text-ink-66">
                        {words.start.note}
                    </p>
                ) : null}
            </SheetSection>

            {words.notes ? (
                <SheetSection name={words.notes.name} title={words.notes.title}>
                    <div className="mt-[clamp(20px,3vh,32px)] grid max-w-[78ch] gap-y-[14px]">
                        {words.notes.lines.map(line => (
                            <p key={line} className="text-body leading-[1.6] text-ink-66">
                                {line}
                            </p>
                        ))}
                    </div>
                </SheetSection>
            ) : null}

            <SheetSection name="Cameras" title="What it works with">
                <p className="mt-[clamp(20px,3vh,32px)] max-w-[78ch] text-body leading-[1.6] text-ink-66">
                    Darkgrade works with {CAMERAS.count} {CAMERAS.brands} cameras (
                    {BRAND_COUNTS.map((brand, index) => (
                        <Fragment key={brand.href}>
                            {index ? ', ' : null}
                            <a href={brand.href} className={`text-ink ${TEXT_LINK}`}>
                                {brand.count}
                            </a>
                        </Fragment>
                    ))}
                    ), the same in Studio, MCP, the CLI and Slate.{' '}
                    <a href={CAMERAS.href} className={`text-ink ${TEXT_LINK}`}>
                        Find your camera in the list
                    </a>
                </p>
            </SheetSection>

            <SheetSection name="Docs" title={`Go deeper into ${product.short === 'CLI' ? 'the CLI' : product.short}`}>
                <SheetRows rows={words.docs} />
            </SheetSection>

            <SheetSection name="Also" title="The other three products">
                <SheetRows
                    rows={[
                        ...PRODUCTS.filter(other => other.id !== product.id).map(other => ({
                            name: other.name,
                            detail: `${other.audience}. ${other.line}`,
                            href: other.href,
                        })),
                        {
                            name: 'Darkgrade documentation',
                            detail: 'Where all four start, with one photo taken four ways.',
                            href: DOCS_HOME,
                        },
                    ]}
                />
            </SheetSection>

            <SheetClosing line={words.closing.line} detail={words.closing.detail}>
                <a className={BTN_SOLID} href={words.closing.action.href}>
                    {words.closing.action.label}
                </a>
                <a className={BTN_GHOST} href={LINKS.discord} target="_blank" rel="noopener">
                    Join the Discord
                </a>
            </SheetClosing>
        </SheetPage>
    )
}
