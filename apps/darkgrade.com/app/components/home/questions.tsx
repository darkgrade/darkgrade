'use client'

import { useEffect, useRef, useState } from 'react'

import { QUESTIONS } from '@/app/components/home/content'
import { watch } from '@/app/components/home/motion'
import { PrincipleSteps } from '@/app/components/home/principle-steps'

/** How much scroll each question is open for, in windows. */
const WINDOWS_PER_QUESTION = 0.4

const STEPS = QUESTIONS.map((question, index) => ({
    index: `/${String(index + 1).padStart(2, '0')}`,
    title: question.ask,
    body: question.answer,
    link: question.link,
}))

const RISE = 'transition-[opacity,transform] duration-[900ms] ease-[cubic-bezier(.19,1,.22,1)]'

/**
 * What people ask first, read as the principles are: the questions are held in the window while their sheet
 * scrolls under them, and the scroll opens each in turn. Every answer is in the page whichever is open.
 */
export function Questions() {
    const sheet = useRef<HTMLElement>(null)
    const [open, setOpen] = useState(0)
    const [here, setHere] = useState(false)

    /** Where the sheet's top is in the window, and how far it scrolls while its words are held. */
    const scroll = () => {
        const bounds = sheet.current?.getBoundingClientRect()
        return bounds ? { top: bounds.top, length: bounds.height - innerHeight } : { top: 0, length: 0 }
    }
    useEffect(() => {
        const stopStepping = watch(() => {
            const { top, length } = scroll()
            const read = length > 0 ? Math.min(0.999, Math.max(0, -top / length)) : 0
            return Math.floor(read * STEPS.length)
        }, setOpen)
        const stopArriving = watch(
            () => (scroll().top < innerHeight * 0.6 ? 1 : 0),
            arrived => setHere(arrived === 1)
        )
        return () => {
            stopStepping()
            stopArriving()
        }
    }, [])
    /** Scrolls to the middle of a question's part, which opens it. */
    const goTo = (index: number) => {
        const { top, length } = scroll()
        scrollTo({ top: scrollY + top + ((index + 0.5) / STEPS.length) * length, behavior: 'smooth' })
    }
    const risen = here ? 'opacity-100' : 'translate-y-[28px] opacity-0'

    return (
        <section
            ref={sheet}
            id="questions"
            aria-labelledby="questions-title"
            className="relative border-t border-hair"
            style={{ minHeight: `${100 + STEPS.length * WINDOWS_PER_QUESTION * 100}vh` }}
        >
            <div className="sticky top-0 flex h-[100dvh] items-center pt-[72px]">
                <div className="shell grid grid-cols-[minmax(0,4fr)_minmax(0,7fr)] items-start gap-x-[clamp(28px,6vw,96px)] max-[900px]:grid-cols-1">
                    <h2
                        id="questions-title"
                        className={`font-serif text-[clamp(2rem,min(4vw,5.6vh),3.75rem)] leading-[1.04] heading-weight tracking-[-.045em] max-[900px]:mb-[18px] max-[900px]:text-[1.75rem] ${RISE} ${risen}`}
                    >
                        Questions, <em className="glow-hot italic">answered.</em>
                    </h2>
                    <div className={`${RISE} delay-[90ms] ${risen}`}>
                        <PrincipleSteps principles={STEPS} active={open} onChoose={goTo} compact />
                    </div>
                </div>
            </div>
        </section>
    )
}
