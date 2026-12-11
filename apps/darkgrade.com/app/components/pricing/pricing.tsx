import { type Cell, type Plan, COMPARE, NEXT, PLANS, PRICING } from '@/app/components/pricing/plans'
import {
    FactStrip,
    HEADING,
    SLATE,
    SheetClosing,
    SheetHeadline,
    SheetPage,
    SheetRows,
    SheetSection,
} from '@/app/components/sheet-page'
import { BTN_GHOST, BTN_SOLID, DOCS, LINKS } from '@/app/components/site-links'

const DOCUMENT_NUMBER = 'DG-PR-001'
/** The small mono capitals that mark a row, as the product sections mark a feature Today or Next. */
const MARK = 'font-mono text-[10.5px] tracking-[.08em] uppercase'

/** The first column of the comparison stays where it is while the plans scroll under it on a phone. */
const STAYS = 'sticky left-0 bg-bg'

/** One plan: who it is for, its name, its price, the one thing to know about the price, and what is in it as ruled rows. */
function PlanCard({ plan, index }: { plan: Plan; index: number }) {
    return (
        // The parts of a card share the rows of the grid the cards stand in, so prices and lists line up across the four.
        <article className="row-span-5 grid grid-rows-subgrid gap-y-0">
            <p className={`flex items-baseline gap-4 ${SLATE}`}>
                <span className="text-ink-52">/{String(index + 1).padStart(2, '0')}</span>{' '}
                <span className="text-gold">{plan.audience}</span>
            </p>
            <div className="mt-[10px]">
                <h3 className={`${HEADING} text-[clamp(1.875rem,3vw,2.75rem)] leading-[1.04]`}>{plan.name}</h3>
                <p className="mt-[clamp(10px,1.6vh,14px)] text-body leading-[1.6] text-ink-66">{plan.line}</p>
            </div>
            <p className="mt-[clamp(22px,3.4vh,34px)] flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <span
                    className={`${HEADING} text-[clamp(2.25rem,3.6vw,3.25rem)] leading-none ${plan.lit ? 'glow-hot' : ''}`}
                >
                    {plan.price}
                </span>{' '}
                <span className={`${MARK} text-ink-52`}>{plan.per}</span>
            </p>
            <p className="mt-[12px] text-body-sm leading-[1.6] text-ink-66">{plan.note}</p>
            <ul className="mt-[clamp(20px,3vh,30px)] self-start border-b border-hair text-body-sm leading-[1.5]">
                {plan.adds && <li className={`border-t border-hair py-[11px] ${MARK} text-ink-52`}>{plan.adds}</li>}
                {plan.features.map(feature => (
                    <li
                        key={feature.text}
                        className={`flex items-baseline justify-between gap-4 border-t border-hair py-[10px] ${feature.next ? 'text-ink-62' : 'text-ink'}`}
                    >
                        <span>{feature.text}</span>{' '}
                        {feature.next && <span className={`shrink-0 ${MARK} text-ink-52`}>Next</span>}
                    </li>
                ))}
            </ul>
        </article>
    )
}

/** One cell of the comparison: a lit dot for what a plan has, a dash for what it has not, or a few words. */
function CompareCell({ cell }: { cell: Cell }) {
    if (cell === true)
        return (
            <>
                <i aria-hidden="true" className="inline-block size-[6px] rounded-full bg-gold align-middle" />
                <span className="sr-only">Included</span>
            </>
        )
    if (cell === false)
        return (
            <>
                <span aria-hidden="true" className="text-ink-52">
                    –
                </span>
                <span className="sr-only">Not included</span>
            </>
        )
    // What is coming is marked as the plans mark it; anything else is a few plain words.
    if (cell === NEXT) return <span className={`${MARK} text-ink-52`}>{cell}</span>
    return <span className="text-ink-66">{cell}</span>
}

/** The plans side by side, row by row: a table. On a phone it scrolls sideways under its first column, which stays, so a row keeps its name. */
function Compare() {
    return (
        <div className="relative mt-[clamp(20px,3vh,32px)] overflow-x-auto">
            <table className="w-full min-w-[760px] table-fixed max-[700px]:min-w-[620px] border-collapse text-left text-body-sm leading-[1.5]">
                <thead>
                    <tr className={`${MARK} text-ink-52`}>
                        <th scope="col" className={`w-[34%] py-[11px] font-normal max-[700px]:w-[150px] ${STAYS}`}>
                            <span className="sr-only">Feature</span>
                        </th>
                        {PLANS.map(plan => (
                            <th
                                key={plan.name}
                                scope="col"
                                className={`py-[11px] pl-5 font-normal ${plan.lit ? 'text-gold' : ''}`}
                            >
                                {plan.name}
                            </th>
                        ))}
                    </tr>
                </thead>
                {COMPARE.map(group => (
                    <tbody key={group.name}>
                        <tr>
                            <th
                                scope="colgroup"
                                colSpan={PLANS.length + 1}
                                className={`border-t border-hair pt-[26px] pb-[11px] font-normal ${MARK} text-gold`}
                            >
                                <span className="sticky left-0">{group.name}</span>
                            </th>
                        </tr>
                        {group.rows.map(([name, ...cells]) => (
                            <tr key={name} className="border-t border-hair">
                                <th scope="row" className={`py-[11px] pr-5 font-normal text-ink ${STAYS}`}>
                                    {name}
                                </th>
                                {cells.map((cell, index) => (
                                    <td key={PLANS[index].name} className="py-[11px] pl-5">
                                        <CompareCell cell={cell} />
                                    </td>
                                ))}
                            </tr>
                        ))}
                    </tbody>
                ))}
            </table>
        </div>
    )
}

/**
 * The Pricing page: what Studio costs in a line, the four plans, what is in each, what is never
 * charged for, and the questions people ask before they buy.
 */
export function Pricing() {
    return (
        <SheetPage name="Pricing" title="What Studio costs" document={DOCUMENT_NUMBER}>
            <SheetHeadline {...PRICING.headline} lede={PRICING.lede} />
            <FactStrip facts={PRICING.facts} />

            <SheetSection name="Plans" title="Four ways to use it">
                <div className="grid grid-cols-4 gap-x-[clamp(28px,3.4vw,56px)] gap-y-[72px] pt-[clamp(36px,6vh,64px)] max-[1100px]:grid-cols-2 max-[700px]:grid-cols-1">
                    {PLANS.map((plan, index) => (
                        <PlanCard key={plan.name} plan={plan} index={index} />
                    ))}
                </div>
                <p className="mt-[clamp(28px,4.4vh,44px)] max-w-[64ch] text-body leading-[1.6] text-ink-66">
                    {PRICING.alpha}
                </p>
            </SheetSection>

            <SheetSection name="Compare" title="What is in each plan">
                <Compare />
            </SheetSection>

            <SheetSection name="On every plan" title="What we never charge for">
                <SheetRows rows={PRICING.never} />
            </SheetSection>

            <SheetSection name="Questions" title="Before you ask">
                <SheetRows rows={PRICING.questions} />
            </SheetSection>

            <SheetClosing line={PRICING.closing.line} detail={PRICING.closing.detail}>
                <a className={BTN_SOLID} href={LINKS.discord} target="_blank" rel="noopener">
                    Join the alpha waitlist
                </a>
                <a className={BTN_GHOST} href={DOCS.studio}>
                    Read the Studio docs
                </a>
            </SheetClosing>
        </SheetPage>
    )
}
