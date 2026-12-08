interface Principle {
    index: string
    title: string
    body: string
    /** A line of its own under the body, all of it a link. */
    link?: { label: string; href: string }
}

interface PrincipleStepsProps {
    principles: readonly Principle[]
    /** Which one is open. */
    active: number
    /** Asks the page to make another the open one. */
    onChoose: (index: number) => void
    /** Smaller titles and a wider body, for a longer list whose links stay on this site. */
    compact?: boolean
}

/**
 * The principles as numbered steps, laid out as a manual lays out an operation: ruled rows of
 * titles, with only the active one lit and opened to its body.
 */
export function PrincipleSteps({ principles, active, onChoose, compact }: PrincipleStepsProps) {
    return (
        // Held over the picture on a phone on its side there is room for the open one alone: all of them share one
        // place there, stacked in a single cell, and fade from one to the next as the scroll steps through them.
        <ol className={compact ? '' : 'short:grid'}>
            {principles.map((principle, index) => {
                const isActive = index === active
                return (
                    <li
                        key={principle.index}
                        className={`border-t border-hair last:border-b ${compact ? '' : `short:col-start-1 short:row-start-1 short:border-b-0 short:transition-[opacity,translate] short:duration-500 short:ease-[cubic-bezier(.19,1,.22,1)] ${isActive ? 'short:opacity-100' : 'short:pointer-events-none short:translate-y-2 short:opacity-0'}`}`}
                    >
                        <button
                            type="button"
                            onClick={() => onChoose(index)}
                            aria-current={isActive ? 'step' : undefined}
                            className="flex w-full cursor-pointer items-baseline gap-5 py-[clamp(9px,1.7vh,17px)] text-left"
                        >
                            <span
                                className={`w-[34px] shrink-0 font-mono text-[12px] tracking-[.1em] transition-colors duration-300 ${isActive ? 'text-gold' : 'text-ink-52'}`}
                            >
                                {principle.index}
                            </span>{' '}
                            <span
                                className={`font-serif ${compact ? 'text-[clamp(1.0625rem,min(1.7vw,2.9vh),1.5rem)] leading-[1.15]' : 'text-[clamp(1.375rem,min(2.4vw,3.8vh),2.25rem)] leading-none'} heading-weight tracking-[-.04em] transition-colors duration-300 ${isActive ? 'text-ink' : 'text-ink/40'}`}
                            >
                                {principle.title}
                            </span>
                        </button>
                        <div
                            className={`grid transition-[grid-template-rows,opacity] duration-500 ease-[cubic-bezier(.19,1,.22,1)] ${isActive ? 'grid-rows-[1fr] opacity-100' : `grid-rows-[0fr] opacity-0 ${compact ? '' : 'short:grid-rows-[1fr] short:opacity-100'}`}`}
                        >
                            <div className="overflow-hidden">
                                <p
                                    className={`${compact ? 'max-w-[62ch]' : 'max-w-[42ch]'} pb-[clamp(12px,2.2vh,22px)] pl-[54px] text-[15px] leading-[1.6] text-ink-66 narrow:pl-0 ${compact ? '' : 'short:text-[13px] short:leading-[1.45]'}`}
                                >
                                    {principle.body}{' '}
                                    {principle.link && (
                                        <a
                                            href={principle.link.href}
                                            {...(compact ? {} : { target: '_blank', rel: 'noopener' })}
                                            tabIndex={isActive ? undefined : -1}
                                            className="mt-[8px] block text-ink underline decoration-ink/30 underline-offset-[5px] transition-colors duration-300 hover:text-gold hover:decoration-gold"
                                        >
                                            {principle.link.label}
                                        </a>
                                    )}
                                </p>
                            </div>
                        </div>
                    </li>
                )
            })}
        </ol>
    )
}
