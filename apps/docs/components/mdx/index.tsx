import { Icon } from '@/components/icon'
import { IntentLink } from '@/components/intent-link'
import { BASE_PATH, redirected } from '@/lib/config'
import { slugger } from '@/lib/content'
import {
    ArrowUpRight,
    ChevronRight,
    CircleAlert,
    CircleCheck,
    Info,
    Lightbulb,
    OctagonAlert,
    TriangleAlert,
} from 'lucide-react'
import {
    cache,
    Children,
    cloneElement,
    isValidElement,
    type ComponentProps,
    type ReactElement,
    type ReactNode,
} from 'react'
import { AgentSetup } from './agent-setup'
import {
    Button,
    Feature,
    Flow,
    FlowStep,
    Hero,
    Persona,
    Personas,
    Product,
    Products,
    Section,
    Spec,
    SpecItem,
} from './brand'
import { CameraFilter, CameraSeries } from './cameras'
import { CodeBlock } from './code-block'
import { Mermaid } from './mermaid'
import { No, Partly, SupportKey, SupportMatrix, Yes } from './support'
import { CodeGroup, Tab, Tabs } from './tabs'

const local = (href: string) => href.startsWith('/') && !href.startsWith('//')
const route = (href: string) => redirected(href.replace(/^\/docs(?=\/|$|#)/, '') || '/')

export function A({ href = '', children, ...props }: ComponentProps<'a'>) {
    if (local(href))
        return (
            <IntentLink href={route(href)} {...props}>
                {children}
            </IntentLink>
        )
    if (href.startsWith('#'))
        return (
            <a href={href} {...props}>
                {children}
            </a>
        )
    return (
        <a href={href} target="_blank" rel="noreferrer" {...props}>
            {children}
        </a>
    )
}

const src = (s?: string) => (s && local(s) && !s.startsWith(BASE_PATH + '/') ? BASE_PATH + s : s)

function Img(props: ComponentProps<'img'>) {
    return <img {...props} src={src(typeof props.src === 'string' ? props.src : undefined)} alt={props.alt ?? ''} />
}

function Table(props: ComponentProps<'table'>) {
    return (
        <div className="typeset-scroll">
            <table {...props} />
        </div>
    )
}

/** A short name in a sentence (`--scope user`, `get-info`) stays on one line: a break after its hyphen reads as two things. */
function wholeCode(node: ReactNode): ReactNode {
    return Children.map(node, child => {
        if (!isValidElement(child)) return child
        const el = child as ReactElement<{ children?: ReactNode; 'data-whole'?: boolean }>
        if (el.type === 'code')
            return typeof el.props.children === 'string' && el.props.children.length <= 24
                ? cloneElement(el, { 'data-whole': true })
                : el
        return typeof el.type === 'string' && el.props.children
            ? cloneElement(el, { children: wholeCode(el.props.children) })
            : el
    })
}

function P({ children, ...props }: ComponentProps<'p'>) {
    return <p {...props}>{wholeCode(children)}</p>
}

function Li({ children, ...props }: ComponentProps<'li'>) {
    return <li {...props}>{wholeCode(children)}</li>
}

const textOf = (node: ReactNode): string =>
    typeof node === 'string' || typeof node === 'number'
        ? String(node)
        : Array.isArray(node)
          ? node.map(textOf).join('')
          : isValidElement(node)
            ? textOf((node.props as { children?: ReactNode }).children)
            : ''

/**
 * A cell that opens with a long name (camera_get_live_view_frame) says so, and a phone gives its column room for
 * most of the name before it breaks (globals.css). Nothing is put inside the name: it is one word in the HTML.
 */
function Td({ children, ...props }: ComponentProps<'td'>) {
    const first = Children.toArray(children).find(child => typeof child !== 'string' || child.trim())
    const code =
        isValidElement(first) &&
        (first.type === 'code' ||
            Children.toArray((first.props as { children?: ReactNode }).children).some(
                child => isValidElement(child) && child.type === 'code'
            ))
    return (
        <td {...props} data-long-name={(code && textOf(first).length >= 16) || undefined}>
            {children}
        </td>
    )
}

/**
 * A header cell with nothing in it (the corner of a comparison, the head of a two-column list of facts) heads
 * nothing: it is a plain cell, so a screen reader is not told of a header with no name.
 */
function Th({ children, ...props }: ComponentProps<'th'>) {
    const empty = Children.toArray(children).every(child => typeof child === 'string' && !child.trim())
    return empty ? <td {...(props as ComponentProps<'td'>)} /> : <th {...props}>{children}</th>
}

// Callouts in the site's palette: a hairline box with a gold mark for notes and tips; amber and red keep their warnings.
const CALLOUT = {
    Note: {
        Icon: CircleAlert,
        box: 'border-hair bg-gray-950/[0.02] dark:bg-white/[0.03]',
        icon: 'text-primary dark:text-primary-light',
    },
    Info: {
        Icon: Info,
        box: 'border-hair bg-gray-950/[0.02] dark:bg-white/[0.03]',
        icon: 'text-primary dark:text-primary-light',
    },
    Tip: {
        Icon: Lightbulb,
        box: 'border-hair bg-gray-950/[0.02] dark:bg-white/[0.03]',
        icon: 'text-primary dark:text-primary-light',
    },
    Warning: {
        Icon: TriangleAlert,
        box: 'border-amber-500/20 bg-amber-50/50 dark:border-amber-500/30 dark:bg-amber-500/10',
        icon: 'text-amber-500 dark:text-amber-400',
    },
    Check: {
        Icon: CircleCheck,
        box: 'border-hair bg-gray-950/[0.02] dark:bg-white/[0.03]',
        icon: 'text-primary dark:text-primary-light',
    },
    Danger: {
        Icon: OctagonAlert,
        box: 'border-red-500/20 bg-red-50/50 dark:border-red-500/30 dark:bg-red-500/10',
        icon: 'text-red-500 dark:text-red-400',
    },
} as const

function callout(kind: keyof typeof CALLOUT) {
    const style = CALLOUT[kind]
    function Callout({ children, icon, color }: { children?: ReactNode; icon?: string; color?: string }) {
        return (
            <div
                data-callout-type={kind.toLowerCase()}
                className={`callout flex gap-3 overflow-hidden rounded-2xl border px-5 py-4 ${color ? '' : style.box}`}
                style={color ? { borderColor: `${color}33`, background: `${color}0d` } : undefined}
            >
                <div className={`mt-1 shrink-0 ${style.icon}`} style={color ? { color } : undefined}>
                    {icon ? <Icon icon={icon} size={16} /> : <style.Icon className="size-4" strokeWidth={2} />}
                </div>
                <div className="mdx-body callout-content min-w-0 flex-1 text-sm leading-[1.5] text-gray-700 dark:text-gray-300">
                    {children}
                </div>
            </div>
        )
    }
    Callout.displayName = kind
    return Callout
}

interface CardProps {
    title?: string
    icon?: string
    href?: string
    horizontal?: boolean
    img?: string
    cta?: string
    arrow?: boolean
    color?: string
    children?: ReactNode
}

export function Card({ title, icon, href, horizontal, img, cta, arrow, color, children }: CardProps) {
    const external = !!href && !local(href)
    const iconNode = icon && (
        <div
            className="shrink-0 text-primary dark:text-primary-light"
            data-component-part="card-icon"
            style={color ? { color } : undefined}
        >
            <Icon icon={icon} size={24} />
        </div>
    )
    const body = (
        <>
            {img && <img src={src(img)} alt="" className="w-full object-cover" data-component-part="card-image" />}
            <div className={`relative px-5 py-4 sm:px-6 sm:py-5 ${horizontal ? 'flex items-center gap-x-4' : ''}`}>
                {!horizontal && iconNode && <div className="mb-3 h-6 sm:mb-4">{iconNode}</div>}
                {horizontal && iconNode}
                <div className="min-w-0 flex-1">
                    {title && (
                        <div
                            data-component-part="card-title"
                            className="text-base font-semibold tracking-[-0.015em] text-gray-900 dark:text-gray-100"
                        >
                            {title}
                        </div>
                    )}
                    {children && (
                        <div
                            data-component-part="card-content"
                            className={`mdx-body card-content ${horizontal ? '' : 'mt-1'} text-base leading-6 font-normal text-gray-600 dark:text-gray-400`}
                        >
                            {children}
                        </div>
                    )}
                    {cta && (
                        <div className="mt-4 flex items-center gap-1 text-sm font-medium text-gray-700 dark:text-gray-300">
                            {cta} <ChevronRight className="size-4" />
                        </div>
                    )}
                </div>
                {href && (arrow ?? external) && (
                    <ArrowUpRight className="absolute top-5 right-5 size-4 text-gray-400 group-hover:text-gray-900 dark:text-gray-500 dark:group-hover:text-primary-light" />
                )}
            </div>
        </>
    )
    const cls =
        'card group relative block w-full overflow-hidden rounded-2xl border border-hair bg-background-light font-normal dark:bg-[rgb(16_16_18/0.82)]'
    if (!href)
        return (
            <div data-component-part="card" className={cls}>
                {body}
            </div>
        )
    const linked = `${cls} cursor-pointer transition-[border-color,box-shadow] hover:!border-gray-400 dark:hover:!border-primary-light/60 dark:hover:shadow-[0_0_32px_-8px_rgb(245_205_138/0.35)]`
    return local(href) ? (
        <IntentLink data-component-part="card" href={route(href)} className={linked}>
            {body}
        </IntentLink>
    ) : (
        <a data-component-part="card" href={href} target="_blank" rel="noreferrer" className={linked}>
            {body}
        </a>
    )
}

const COLS: Record<number, string> = {
    1: 'sm:grid-cols-1',
    2: 'sm:grid-cols-2',
    3: 'sm:grid-cols-3',
    4: 'sm:grid-cols-4',
}
export function CardGroup({ cols = 2, children }: { cols?: number; children?: ReactNode }) {
    return <div className={`card-group grid gap-x-4 ${COLS[cols] ?? COLS[2]}`}>{children}</div>
}

/*
 * Steps are a numbered list in the HTML (<ol>, a <li> each), and a step's title is a heading with an address of its
 * own, so "step 3" can be linked to and a reader of the HTML sees the outline the markdown export has. The address
 * is the slug of the heading that export writes ("3. Add Darkgrade to your AI app" is #3-add-darkgrade-to-your-ai-app);
 * a second step of the same number and title on a page gets -2, as headings do. One count a page: React keeps it
 * for the length of one render on the server.
 */
const stepSlug = cache(() => slugger())

const STEP_HEADINGS = ['h2', 'h3', 'h4', 'h5', 'h6'] as const
type StepHeading = (typeof STEP_HEADINGS)[number]

/**
 * `titleSize` names the heading a step's title is (h2 to h6). Left out, it is h4, the level the markdown export
 * gives a step under a section (h2) or a part of one (h3). The title looks the same at every level.
 */
export function Steps({ children, titleSize }: { children?: ReactNode; titleSize?: string }) {
    const steps = Children.toArray(children).filter(isValidElement) as ReactElement<StepProps>[]
    const heading = STEP_HEADINGS.find(h => h === titleSize) ?? 'h4'
    const slug = stepSlug()
    return (
        <ol className="steps mt-5 mb-8 ml-3.5 list-none pl-0">
            {steps.map((step, i) => {
                const stepNumber = step.props.stepNumber ?? i + 1
                const { title } = step.props
                return cloneElement(step, {
                    stepNumber,
                    last: i === steps.length - 1,
                    heading,
                    id: step.props.id ?? (title ? slug(`${stepNumber}. ${title}`) : undefined),
                })
            })}
        </ol>
    )
}

interface StepProps {
    title?: string
    icon?: string
    stepNumber?: number
    last?: boolean
    id?: string
    heading?: StepHeading
    children?: ReactNode
}

export function Step({ title, icon, stepNumber, last, id, heading: Heading = 'h4', children }: StepProps) {
    return (
        <li className="step relative mt-0 flex items-start pb-5 pl-0">
            {!last && <div className="step-line absolute top-9 bottom-0 w-px bg-gray-200/70 dark:bg-white/10" />}
            <div className="step-number absolute -ml-3.5 flex size-7 shrink-0 items-center justify-center rounded-full bg-gray-50 text-xs font-semibold text-gray-900 dark:bg-white/10 dark:text-gray-50">
                {icon ? <Icon icon={icon} size={14} /> : <span className="step-index">{stepNumber}</span>}
            </div>
            <div className="w-full overflow-hidden pr-px pl-8">
                {title && (
                    <Heading
                        id={id}
                        className="step-title mt-0.5 text-[1em] leading-[inherit] font-semibold tracking-normal text-gray-900 dark:text-gray-200"
                    >
                        {title}
                    </Heading>
                )}
                <div className="mdx-body mt-2">{children}</div>
            </div>
        </li>
    )
}

export function Accordion({
    title,
    description,
    icon,
    defaultOpen,
    children,
}: {
    title: string
    description?: string
    icon?: string
    defaultOpen?: boolean
    children?: ReactNode
}) {
    return (
        <details
            className="accordion group/acc overflow-hidden rounded-2xl border border-hair bg-background-light dark:bg-background-dark"
            open={defaultOpen}
        >
            <summary className="flex cursor-pointer list-none items-center gap-2 px-5 py-4 text-gray-900 hover:bg-gray-100/50 dark:text-gray-200 dark:hover:bg-white/5 [&::-webkit-details-marker]:hidden">
                <ChevronRight className="size-3.5 shrink-0 text-gray-700 transition-transform group-open/acc:rotate-90 dark:text-gray-400" />
                {icon && <Icon icon={icon} size={16} />}
                <div className="min-w-0">
                    <p className="m-0 font-medium">{title}</p>
                    {description && <p className="m-0 text-sm text-gray-500 dark:text-gray-400">{description}</p>}
                </div>
            </summary>
            <div className="mdx-body border-t border-hair px-5 py-4">{children}</div>
        </details>
    )
}

export function AccordionGroup({ children }: { children?: ReactNode }) {
    return (
        <div className="accordion-group overflow-hidden rounded-2xl border border-hair [&_.accordion]:my-0 [&_.accordion]:rounded-none [&_.accordion]:border-0 [&_.accordion+.accordion]:border-t">
            {children}
        </div>
    )
}

export function Expandable({
    title = 'properties',
    defaultOpen,
    children,
}: {
    title?: string
    defaultOpen?: boolean
    children?: ReactNode
}) {
    return (
        <details className="group/exp mt-4 rounded-xl border border-hair" open={defaultOpen}>
            <summary className="flex cursor-pointer list-none items-center gap-1.5 px-4 py-2.5 text-sm text-gray-600 dark:text-gray-400 [&::-webkit-details-marker]:hidden">
                <ChevronRight className="size-3.5 transition-transform group-open/exp:rotate-90" />
                <span className="group-open/exp:hidden">Show {title}</span>
                <span className="hidden group-open/exp:inline">Hide {title}</span>
            </summary>
            <div className="mdx-body border-t border-hair px-4">{children}</div>
        </details>
    )
}

interface FieldProps {
    name?: string
    path?: string
    query?: string
    body?: string
    header?: string
    type?: string
    required?: boolean
    default?: unknown
    deprecated?: boolean
    children?: ReactNode
}

function Field(props: FieldProps) {
    const name = props.name ?? props.path ?? props.query ?? props.body ?? props.header
    return (
        <div className="field border-b border-hair py-6 first:pt-2 last:border-b-0">
            <div className="flex flex-wrap items-center gap-2 font-mono text-sm">
                <span className="font-semibold text-primary dark:text-primary-light">{name}</span>
                {props.type && (
                    <span className="max-w-full rounded-md bg-gray-100/50 px-2 py-0.5 text-xs font-medium [overflow-wrap:anywhere] text-gray-600 dark:bg-white/5 dark:text-gray-200">
                        {props.type}
                    </span>
                )}
                {props.default !== undefined && (
                    <span className="max-w-full rounded-md bg-gray-100/50 px-2 py-0.5 text-xs font-medium [overflow-wrap:anywhere] text-gray-600 dark:bg-white/5 dark:text-gray-200">
                        default: {String(props.default)}
                    </span>
                )}
                {props.required && (
                    <span className="rounded-md bg-red-100/50 px-2 py-0.5 text-xs font-medium text-red-700 dark:bg-red-400/10 dark:text-red-300">
                        required
                    </span>
                )}
                {props.deprecated && (
                    <span className="rounded-md bg-amber-100/50 px-2 py-0.5 text-xs font-medium text-amber-800 dark:bg-amber-400/10 dark:text-amber-300">
                        deprecated
                    </span>
                )}
            </div>
            {props.children && <div className="mdx-body mt-4 text-sm">{props.children}</div>}
        </div>
    )
}

export function Frame({ caption, hint, children }: { caption?: string; hint?: string; children?: ReactNode }) {
    return (
        <figure className="frame">
            {hint && <p className="mb-2 text-sm text-gray-600 dark:text-gray-400">{hint}</p>}
            <div className="relative overflow-hidden rounded-2xl border border-hair bg-gray-50 p-2 dark:bg-white/5 [&_img]:mx-auto [&_img]:mt-0 [&_img]:rounded-lg [&_video]:mt-0 [&_video]:rounded-lg">
                {children}
            </div>
            {caption && (
                <figcaption className="mt-3 text-center text-sm text-gray-600 dark:text-gray-400">{caption}</figcaption>
            )}
        </figure>
    )
}

export function Badge({ children, color }: { children?: ReactNode; color?: string }) {
    return (
        <span
            className="inline-flex items-center rounded-md bg-gray-100 px-1.5 py-0.5 text-xs font-medium text-gray-700 dark:bg-white/10 dark:text-gray-200"
            style={color ? { color, background: `${color}1a` } : undefined}
        >
            {children}
        </span>
    )
}

export function Tooltip({ tip, children }: { tip: string; children?: ReactNode }) {
    return (
        <span title={tip} className="cursor-help underline decoration-dotted underline-offset-4">
            {children}
        </span>
    )
}

export function Update({
    label,
    description,
    tags,
    children,
}: {
    label: string
    description?: string
    tags?: string[]
    children?: ReactNode
}) {
    return (
        <div className="update relative flex w-full flex-col items-start gap-2 py-8 lg:flex-row lg:gap-6">
            <div className="flex w-[160px] shrink-0 flex-col gap-2 lg:sticky lg:top-6">
                <span className="w-fit rounded-lg bg-primary/10 px-2 py-1 text-sm font-medium text-primary dark:text-primary-light">
                    {label}
                </span>
                {description && <span className="text-sm text-gray-500 dark:text-gray-400">{description}</span>}
                {tags && (
                    <div className="flex flex-wrap gap-1">
                        {tags.map(t => (
                            <Badge key={t}>{t}</Badge>
                        ))}
                    </div>
                )}
            </div>
            <div className="mdx-body min-w-0 flex-1">{children}</div>
        </div>
    )
}

function InlineIcon({ icon, size = 16, color }: { icon: string; size?: number; color?: string }) {
    return (
        <span className="inline-flex align-[-0.125em]" style={color ? { color } : undefined}>
            <Icon icon={icon} size={size} />
        </span>
    )
}

const Passthrough = ({ children }: { children?: ReactNode }) => <>{children}</>

export const mdxComponents = {
    a: A,
    img: Img,
    table: Table,
    td: Td,
    th: Th,
    p: P,
    li: Li,
    pre: CodeBlock,
    Note: callout('Note'),
    Info: callout('Info'),
    Tip: callout('Tip'),
    Warning: callout('Warning'),
    Check: callout('Check'),
    Danger: callout('Danger'),
    Callout: callout('Note'),
    Card,
    CardGroup,
    Columns: CardGroup,
    Steps,
    Step,
    Tabs,
    Tab,
    CodeGroup,
    RequestExample: CodeGroup,
    ResponseExample: CodeGroup,
    Accordion,
    AccordionGroup,
    Expandable,
    ParamField: Field,
    ResponseField: Field,
    Frame,
    Badge,
    Tooltip,
    Update,
    Icon: InlineIcon,
    Mermaid,
    AgentSetup,
    CameraFilter,
    CameraSeries,
    Yes,
    Partly,
    No,
    SupportKey,
    SupportMatrix,
    Button,
    Hero,
    Persona,
    Personas,
    Spec,
    SpecItem,
    Section,
    Products,
    Product,
    Feature,
    Flow,
    FlowStep,
    Panel: Passthrough,
    Snippet: Passthrough,
}
