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

/** The boxed mark on something that is not in Studio yet. */
const SOON = `ml-[6px] inline-block rounded-[2px] border border-hair px-[6px] py-[2px] align-[1px] whitespace-nowrap ${MARK} leading-none text-ink-52`

/** One plan: who it is for, its name, its price, the one thing to know about the price, and what is in it as ruled rows. */
function PlanCard({ plan, index }: { plan: Plan; index: number }) {
    return (
        // The parts of a card share the rows of the grid the cards stand in, so prices and lists line up across the four.
        // Each card is a ruled column of one box; the plan most people buy is tinted and lit along its top.
        <article
            className={`relative row-span-5 grid grid-rows-subgrid gap-y-0 border-r border-b border-hair px-[clamp(20px,1.9vw,28px)] pt-[30px] pb-[34px] ${plan.lit ? 'bg-gold/[.045]' : ''}`}
        >
            {plan.lit && (
                <i
                    aria-hidden="true"
                    className="absolute -inset-x-px -top-px h-[2px] bg-gold shadow-[0_0_14px_rgba(246,185,97,.7)]"
                />
            )}
            <p className={`flex items-baseline gap-3 ${SLATE}`}>
                <span className="text-ink-52">/{String(index + 1).padStart(2, '0')}</span>{' '}
                <span className={plan.lit ? 'text-gold' : 'text-ink-66'}>{plan.audience}</span>
            </p>
            <div className="mt-[12px]">
                <h3 className={`${HEADING} text-[clamp(1.625rem,2.1vw,1.875rem)] leading-[1.1]`}>{plan.name}</h3>
                <p className="mt-[8px] text-body leading-[1.6] text-ink-66">{plan.line}</p>
            </div>
            <p className="mt-[26px] flex flex-wrap items-baseline gap-x-[10px] gap-y-1">
                <span
                    className={`${HEADING} text-[clamp(2.5rem,3.3vw,3rem)] leading-none ${plan.lit ? 'glow-hot' : ''}`}
                >
                    {plan.price}
                </span>{' '}
                <span className={`${MARK} text-ink-52`}>{plan.per}</span>
            </p>
            <p className="mt-[12px] text-body leading-[1.6] text-ink-66">{plan.note}</p>
            <ul className="mt-[28px] self-start border-t border-hair text-body leading-[1.6]">
                {plan.adds && <li className="border-b border-hair py-[12px] text-ink">{plan.adds}:</li>}
                {plan.features.map(feature => (
                    <li
                        key={`${feature.lead ?? ''}${feature.text ?? ''}`}
                        className={`relative border-b border-hair py-[12px] pl-[22px] ${feature.next ? 'text-ink-52' : 'text-ink-66'}`}
                    >
                        <i
                            aria-hidden="true"
                            className={`absolute top-[24px] left-[2px] h-px w-[8px] ${feature.next ? 'bg-ink-52' : 'bg-gold'}`}
                        />
                        {feature.lead && (
                            <b className={`font-semibold ${feature.next ? 'text-ink-66' : 'text-ink'}`}>
                                {feature.lead}
                            </b>
                        )}
                        {feature.text} {feature.next && <span className={SOON}>Next</span>}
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
                <i aria-hidden="true" className="inline-block size-[8px] rounded-full bg-gold align-middle" />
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
            <table className="w-full min-w-[760px] table-fixed max-[700px]:min-w-[620px] border-collapse text-left text-body leading-[1.5]">
                <thead>
                    <tr className="text-[17px] text-ink">
                        <th scope="col" className={`w-[34%] py-[14px] max-[700px]:w-[150px] ${STAYS}`}>
                            <span className="sr-only">Feature</span>
                        </th>
                        {PLANS.map(plan => (
                            <th
                                key={plan.name}
                                scope="col"
                                className={`py-[14px] pl-5 font-semibold ${plan.lit ? 'text-gold' : ''}`}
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
                                className={`border-t border-hair pt-[30px] pb-[13px] font-normal ${MARK} text-gold`}
                            >
                                <span className="sticky left-0">{group.name}</span>
                            </th>
                        </tr>
                        {group.rows.map(([name, ...cells]) => (
                            <tr key={name} className="border-t border-hair">
                                <th scope="row" className={`py-[13px] pr-5 font-normal text-ink ${STAYS}`}>
                                    {name}
                                </th>
                                {cells.map((cell, index) => (
                                    <td key={PLANS[index].name} className="py-[13px] pl-5">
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
                <div className="mt-[clamp(28px,4.4vh,44px)] grid grid-cols-4 border-t border-l border-hair max-[1100px]:grid-cols-2 max-[700px]:grid-cols-1">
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
