'use client'

import { type RefObject, useEffect, useRef, useState } from 'react'

import { CALLOUT_NAMES, CALLOUT_SIDE, FIRST_READINGS, leaderPixels } from '@/app/components/home/callouts'
import { CameraErrors, MONITOR_WIDTH_PIXELS } from '@/app/components/home/camera-errors'
import { CALLOUTS, CHAPTERS, type Callout, type Chapter } from '@/app/components/home/chapters'
import {
    DREAM,
    HERO,
    LINKS,
    MANIFESTO,
    PRINCIPLES,
    SLATE as SLATE_PRODUCT,
    STUDIO,
} from '@/app/components/home/content'
import { FIRST_CUT_COPY, FirstCutApp } from '@/app/components/home/cut-screen'
import { HomeFooter, HomeHeader } from '@/app/components/home/home-chrome'
import { LaptopScreen, SCREEN_WIDTH_PIXELS, transformOnto } from '@/app/components/home/laptop-screen'
import { animateWhileSeen, between, watch } from '@/app/components/home/motion'
import { PageTimeline, type TimelineClip, type TimelineControls } from '@/app/components/home/page-timeline'
import { PrincipleSteps } from '@/app/components/home/principle-steps'
import { Questions } from '@/app/components/home/questions'
import { useHeldWords } from '@/app/components/home/rise'
import { SlateDesk, type SlateDeskControls } from '@/app/components/home/slate-desk'
import { TitleBlock } from '@/app/components/home/title-block'
import { FeatureList } from '@/app/components/products'
import { fetchModelFile } from '@/app/components/scenes/model-files'
import { BTN_GHOST, BTN_SOLID } from '@/app/components/site-links'

import '@/app/components/home/home.css'

const DOCUMENT_NUMBER = 'DG-HP-006'
/** The first line of the thesis opens with the word for the one button it is about, which is set in the red of a recording light. */
const [RECORD_WORD, ...WORDS_AFTER_RECORD] = MANIFESTO[0].split(' ')
const AFTER_RECORD = WORDS_AFTER_RECORD.join(' ')

/** The slate and caption of each sheet of the page, in order. The first has no caption: its title block is there instead. */
const SHEETS = [
    { scene: 'Scene 01', title: HERO.eyebrow, caption: '' },
    { scene: 'Scene 02', title: 'Our thesis', caption: 'The shutter button.' },
    { scene: 'Scene 03', title: 'Our thesis', caption: 'Every control it has, all at once.' },
    { scene: 'Scene 04', title: 'Our thesis', caption: 'Every control but one, removed.' },
    {
        scene: 'Act I',
        title: SLATE_PRODUCT.kind,
        caption: 'Ask on the laptop; Slate makes the call; the camera answers.',
    },
    { scene: 'Act II', title: STUDIO.kind, caption: 'The studio, lit. Move your pointer: the lights lean after it.' },
    {
        scene: 'Act II',
        title: 'First cut',
        caption: 'On the laptop: the takes close up, titles go on, music runs under.',
    },
    { scene: 'Scene 08', title: 'Principles', caption: 'The director’s chair.' },
    { scene: 'Scene 09', title: 'The dream', caption: 'The camera, then light.' },
]
/** Which sheet each of the scene's chapters is on: the last two share one. */
const SHEET_OF_CHAPTER = [0, 1, 2, 3, 4, 5, 6, 7, 8, 8]

/** How tall each sheet of the thesis is, in windows: half the usual, so the three of them pass as quickly as one line follows another. */
const THESIS_WINDOWS_TALL = 0.875
/** The picture is drawn at this many device pixels to a CSS pixel at most. */
const MOST_PIXEL_RATIO = 1.75
/**
 * A window narrower than this is a phone's or an upright tablet's, and its picture has at most
 * this many device pixels. An upright tablet's window is tall as well as dense, and at the full
 * ratio it asks for more than twice the pixels a phone does.
 */
const NARROW_WINDOW_PIXELS = 900
const MOST_PIXELS_WHEN_NARROW = 2_300_000

/**
 * The scene and what draws it are a chunk of their own, asked for here as soon as this file runs in a browser:
 * before React has taken over the page, so that the download runs alongside it and does not wait for it.
 */
const loadSceneCode = () =>
    Promise.all([import('@/app/components/home/viewport'), import('@/app/components/home/cut-scene')])
const sceneCode = typeof window === 'undefined' ? undefined : loadSceneCode()
// and the models with it: their bytes are on the way while the code that reads them is
if (typeof window !== 'undefined')
    for (const model of ['camera', 'studio', 'laptop']) void fetchModelFile(model).catch(() => {})

/** What this page last set each property of an element's own style to. Nothing else sets the ones it sets. */
const lastSet = new WeakMap<HTMLElement, Map<string, string>>()

/**
 * Sets a property of an element's own style only when its value is new: setting one, even to what it was, can
 * restyle everything inside, and most of what the picture tells the page each frame is what it told it the
 * frame before. What was set is remembered here, so nothing is read back from the page to find out.
 */
function setWhenChanged(element: HTMLElement | null, property: string, value: string) {
    if (!element) return
    let set = lastSet.get(element)
    if (!set) lastSet.set(element, (set = new Map()))
    if (set.get(property) === value) return
    set.set(property, value)
    element.style.setProperty(property, value)
}

function pixelRatioFor(cssWidth: number, cssHeight: number): number {
    if (cssWidth >= NARROW_WINDOW_PIXELS) return MOST_PIXEL_RATIO
    return Math.min(MOST_PIXEL_RATIO, Math.sqrt(MOST_PIXELS_WHEN_NARROW / (cssWidth * cssHeight)))
}

/** The sheet the principles are stepped through on. The chair's shot is a mark near its end, not its middle. */
const PRINCIPLES_SHEET = 'principles-sheet'
/** How tall that sheet is, in windows: room to scroll through the principles one at a time. */
const PRINCIPLES_WINDOWS_TALL = 3.1
/** How far above the sheet's end the chair's shot is reached: where the middle of an ordinary sheet would be, so the way on to the lens is as long as it was. */
const CHAIR_WINDOWS_FROM_END = 0.875

/** The page as an editor's timeline: one clip a run of sections. */
const CLIPS: TimelineClip[] = [
    { id: 'intro', label: 'Intro', sections: ['hero'], sound: 'quiet' },
    { id: 'thesis', label: 'The thesis', sections: ['fun', 'menus', 'delete'], sound: 'room' },
    { id: 'link', label: 'Slate', sections: ['link'], sound: 'speech' },
    { id: 'studio', label: 'Studio', sections: ['studio'], sound: 'speech' },
    { id: 'first-cut', label: 'First cut', sections: ['cut'], sound: 'speech' },
    { id: 'principles', label: 'Principles', sections: [PRINCIPLES_SHEET], sound: 'room' },
    { id: 'the-dream', label: 'The dream', sections: ['dream'], sound: 'quiet' },
]

/**
 * When the words of the last two sheets go and come, as shares of the picture's moves: the
 * principles go out early in the move from the chair to the lens, well before their sheet stops
 * holding them; the closing words come up over the second half of the ring's forming.
 */
const WORDS = { principlesGoFrom: 0.04, principlesGoneBy: 0.42, dreamComesFrom: 0.45, dreamHereBy: 0.95 }

/** The principles as this page words them: the first is retitled. */
const PRINCIPLES_HERE = PRINCIPLES.map((principle, index) =>
    index === 0 ? { ...principle, title: 'Human-First. No Slop.' } : principle
)

/** The sheet each shot that is a mark, not a sheet of its own, is held on: its words are that sheet's. */
const SHEET_OF_SHOT: Partial<Record<Chapter, string>> = { principles: PRINCIPLES_SHEET, lens: 'dream', ring: 'dream' }
/** How far the picture's subject keeps from the slate above it and the words below it in a narrow window, in pixels. */
const ROOM_MARGIN_PIXELS = 14

/** How tall the header is at its tallest, in pixels. */
const HEADER_PIXELS = 76

/** The window under the tabs and above the timeline: what the picture and each pinned sheet fill. */
const STAGE_HEIGHT = 'h-[calc(100dvh-var(--timeline-h))]'
/** Everything fixed over the page rides up with the last of it when the footer comes in, by `--lift`, so the picture stays where its words are. */
const LIFTED = '[translate:0_calc(var(--lift,0px)*-1)]'
/**
 * Each thing fixed over the picture that is marked with this is a layer of its own for the compositor (home.css),
 * from when the picture is first drawn. Left to itself the browser decides afresh, as the page scrolls under them,
 * which of them share a layer, and paints again whichever it regroups: the header's fade was being redrawn through
 * a whole scroll, and what is redrawn can miss a frame.
 */
const OWN_LAYER = 'own-layer'
const STAGE = `pointer-events-none fixed inset-x-0 top-0 ${LIFTED} ${STAGE_HEIGHT}`
/** The side of the window the words take: opposite the camera. */
const LEFT = 'max-w-[min(560px,46%)] narrow:max-w-none'
const THESIS = 'font-serif text-[clamp(2.125rem,4.4vw,4.5rem)] leading-[1.04] heading-weight tracking-[-.045em]'
const ACT_TITLE = 'font-serif leading-[1.02] heading-weight tracking-[-.045em] text-balance'
/** The name of a product and what kind of thing it is, over its tagline. */
const KICKER = 'flex items-baseline gap-3 text-[15px] font-medium'
const KIND = 'font-mono text-[11px] font-normal tracking-[.06em] text-ink-52 uppercase'
const SLATE = 'font-mono text-[11px] leading-[22px] tracking-[.18em] uppercase'
/** One row of a rolling slate: the window shows exactly one, and the column of them slides behind it. */
const SLATE_ROW = 'flex h-[22px] items-center whitespace-nowrap'

/** A registration mark: the circle and cross a printer lines sheets up with. */
function RegistrationMark() {
    return (
        <svg
            viewBox="0 0 24 24"
            aria-hidden="true"
            className="size-[18px] shrink-0 text-ink/40"
            fill="none"
            stroke="currentColor"
            strokeWidth="1"
        >
            <circle cx="12" cy="12" r="6.5" />
            <path d="M12 0v24M0 12h24" />
        </svg>
    )
}

/**
 * The slate at the top of the picture and the caption at its foot. Both stay where they are for
 * the whole page; their words roll, as the boards of names in the title block do, from one
 * sheet's to the next as the picture changes. The page slides `head` and `foot` to do it.
 */
function Slates({ head, foot }: { head: RefObject<HTMLDivElement | null>; foot: RefObject<HTMLDivElement | null> }) {
    return (
        <div aria-hidden="true" data-nosnippet data-lifted className={`${STAGE} ${OWN_LAYER} z-[7]`}>
            {/* the slate hangs from the foot of the header, which is half as tall in a narrow window; a phone on its side has no room for it */}
            <div className="shell pt-[76px] compact:pt-[38px] short:hidden">
                <div className={`flex items-center justify-between gap-4 border-t border-hair pt-[10px] ${SLATE}`}>
                    <div className="h-[22px] min-w-0 flex-1 overflow-hidden">
                        <div ref={head} className="will-change-transform">
                            {SHEETS.map((sheet, index) => (
                                <div key={index} className={`${SLATE_ROW} justify-between gap-6`}>
                                    <span className="flex min-w-0 items-center gap-4">
                                        <span className="shrink-0 text-gold">{sheet.scene}</span>
                                        <span className="truncate text-ink-66">{sheet.title}</span>
                                    </span>
                                    <span className="flex shrink-0 items-center gap-4 text-ink-52">
                                        <span className="max-[700px]:hidden">{DOCUMENT_NUMBER}</span>
                                        <span>
                                            Sheet {index + 1} of {SHEETS.length}
                                        </span>
                                    </span>
                                </div>
                            ))}
                        </div>
                    </div>
                    <RegistrationMark />
                </div>
            </div>
            <div className="shell absolute inset-x-0 bottom-[16px] narrow:hidden [@media(max-height:760px)]:hidden">
                <div className={`h-[22px] overflow-hidden ${SLATE}`}>
                    <div ref={foot} className="will-change-transform">
                        {SHEETS.map((sheet, index) => (
                            <div key={index} className={SLATE_ROW}>
                                {sheet.caption && <span className="mr-3 text-gold">Fig. {index + 1}</span>}
                                <span className="text-ink-52">{sheet.caption}</span>
                            </div>
                        ))}
                    </div>
                </div>
            </div>
        </div>
    )
}

interface SheetProps {
    id: string
    /** The name links on the page reach this sheet by, when it has one. */
    anchor?: string
    register: (id: string, element: HTMLElement | null) => void
    /** Where the words sit in the window while the sheet passes. */
    align?: 'middle' | 'bottom' | 'centre'
    /**
     * Shots that are not a sheet of their own: each is reached when the window's middle is this
     * many window-heights below the top of this sheet (above it, when negative).
     */
    marks?: { shot: string; windowsDown: number }[]
    /** How tall the sheet is, in windows, when it needs more scroll than the usual. */
    windowsTall?: number
    children?: React.ReactNode
}

/** Where a sheet's words sit. In the middle they drop to the bottom on a phone, under the camera; centred they sit at the exact middle of the stage. */
const WORDS_AT = {
    middle: 'pt-[124px] pb-[52px] items-center narrow:items-end narrow:pb-[3vh] short:pt-[48px] short:pb-[14px]',
    bottom: 'pb-[62px] items-end narrow:pb-[3vh] short:pb-[14px]',
    // the same on every screen, with no room kept for the slate: the ring is about the middle of the stage, and so must its words be
    centre: 'items-center',
}

/** One chapter: taller than the window, with its words held in place while the picture makes its move. */
function Sheet({ id, anchor, register, align = 'middle', marks = [], windowsTall, children }: SheetProps) {
    return (
        <section
            ref={element => register(id, element)}
            id={anchor}
            data-chapter={id}
            className={`relative ${marks.length > 0 ? 'min-h-[215vh]' : 'min-h-[175vh]'}`}
            style={windowsTall ? { minHeight: `${windowsTall * 100}vh` } : undefined}
        >
            {marks.map(mark => (
                <span
                    key={mark.shot}
                    ref={element => register(mark.shot, element)}
                    aria-hidden="true"
                    className="pointer-events-none absolute left-0 h-[2px] w-px"
                    style={{ top: `${mark.windowsDown * 100}vh` }}
                />
            ))}
            <div data-words="ahead" className={`sticky top-0 flex ${STAGE_HEIGHT} ${WORDS_AT[align]}`}>
                <div className="shell">{children}</div>
            </div>
        </section>
    )
}

const order = (place: number) => ({ '--rise-order': place }) as React.CSSProperties

/**
 * The home page. One camera that every section moves,
 * drawn in line from first to last: it opens in pieces, comes together for the thesis, and is
 * driven from a laptop that then rides to the studio with it. Studio gear gathers out of dust
 * around them; the first cut runs on that laptop; the principles are told from the director's
 * chair; and at the end the camera goes to dust and the dust to a ring of light around the
 * closing words. Along the bottom the page is an editor's timeline, and a slate at the top and
 * a caption at the foot roll from sheet to sheet.
 */
export function Home() {
    const page = useRef<HTMLDivElement>(null)
    const canvas = useRef<HTMLCanvasElement>(null)
    const sections = useRef(new Map<string, HTMLElement>())
    const callouts = useRef(new Map<Callout, HTMLElement>())
    const readings = useRef(new Map<Callout, HTMLElement>())
    const laptopScreen = useRef<HTMLDivElement>(null)
    const monitor = useRef<HTMLDivElement>(null)
    const linkLayer = useRef<HTMLDivElement>(null)
    const cutLayer = useRef<HTMLDivElement>(null)
    const slateHead = useRef<HTMLDivElement>(null)
    const slateFoot = useRef<HTMLDivElement>(null)
    const footer = useRef<HTMLDivElement>(null)
    const underWords = useRef<HTMLDivElement>(null)
    const behindWords = useRef<HTMLDivElement>(null)
    const titleBlock = useRef<HTMLDivElement>(null)
    const principlesWords = useRef<HTMLDivElement>(null)
    const dreamWords = useRef<HTMLDivElement>(null)
    const slateDesk = useRef<SlateDeskControls>(null)
    const [principle, setPrinciple] = useState(0)
    const [ready, setReady] = useState(false)
    // What is laid over the picture's screens and parts shows only once the picture is drawn, so it is put on the page in the browser and is not in the page as it is sent.
    const [afterTheFilm, setAfterTheFilm] = useState(false)
    const [staged, setStaged] = useState(false)
    useEffect(() => setStaged(true), [])
    useHeldWords(page)
    const timeline = useRef<TimelineControls>(null)
    const watchItInAction = () => timeline.current?.playFromStart()

    useEffect(() => {
        const [target, host] = [canvas.current, page.current]
        if (!target || !host) return
        const recordingLight = host.querySelector<HTMLElement>('[data-recording-light]')
        // Where each sheet's words leave the picture room in a narrow window. The words are fixed to the
        // stage, so their boxes move only when the window or the words themselves change size: they are
        // measured then, and the picture reads the result each frame without laying the page out again.
        const rooms = new Map<string, { top: number; bottom: number }>()
        const measureRooms = () => {
            const slate = slateHead.current?.parentElement?.parentElement
            if (!slate) return
            for (const [id, section] of sections.current) {
                const words = section.querySelector<HTMLElement>('[data-words] > .shell')
                if (!words) continue
                // the words' own box, as laid out: it is the same while they rise or go
                const stage = words.parentElement!.getBoundingClientRect().top
                rooms.set(id, {
                    top: slate.getBoundingClientRect().bottom - stage + ROOM_MARGIN_PIXELS,
                    bottom: words.getBoundingClientRect().top - stage - ROOM_MARGIN_PIXELS,
                })
            }
        }
        const resized = new ResizeObserver(measureRooms)
        for (const section of sections.current.values()) {
            const words = section.querySelector('[data-words] > .shell')
            if (words) resized.observe(words)
        }
        const slateRow = slateHead.current?.parentElement?.parentElement
        if (slateRow) resized.observe(slateRow)
        resized.observe(document.documentElement)
        measureRooms()
        let stop: (() => void) | undefined
        let unmounted = false
        const header = host.querySelector('header')
        let headerLayered = false
        void (sceneCode ?? loadSceneCode()).then(([{ runViewport }, { buildCutScene }]) => {
            if (unmounted) return
            stop = runViewport(
                target,
                gpu =>
                    buildCutScene(
                        {
                            sections: CHAPTERS.map(chapter => sections.current.get(chapter)!),
                            // the words are laid out for the window, so it, not the canvas under the timeline, says how they and the picture share it
                            wordsWindow: () => ({ width: innerWidth, height: innerHeight }),
                            roomFor: chapter => rooms.get(SHEET_OF_SHOT[chapter] ?? chapter) ?? { top: 0, bottom: 0 },
                            placeCallout(callout, x, y, strength, cameraTopAbove) {
                                const element = callouts.current.get(callout)
                                if (!element) return
                                setWhenChanged(element, 'opacity', strength.toFixed(3))
                                // one that cannot be seen is not moved: moving it restyles it and has the page's layers worked out again, every frame
                                if (strength === 0) return
                                setWhenChanged(element, 'transform', `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`)
                                setWhenChanged(
                                    element,
                                    '--leader',
                                    `${leaderPixels(callout, cameraTopAbove).toFixed(1)}px`
                                )
                            },
                            setReading(callout, text) {
                                const element = readings.current.get(callout)
                                if (element) element.textContent = text
                            },
                            // told to the desk itself: kept here, every request typed, sent and answered would draw the whole page again
                            typeCall: request => slateDesk.current?.typeCall(request),
                            logCall: (request, call) => slateDesk.current?.logCall(request, call),
                            answerCall: () => slateDesk.current?.answerCall(),
                            showState(state) {
                                // each on the one element that reads it, and only when it moves: a property set on the page restyles all of it
                                setWhenChanged(cutLayer.current, '--cut', state.cut.toFixed(4))
                                setWhenChanged(recordingLight, '--rolling', state.rolling.toFixed(3))
                                setWhenChanged(
                                    behindWords.current,
                                    '--words-over-picture',
                                    state.wordsOverPicture.toFixed(3)
                                )
                                setWhenChanged(underWords.current, '--room-ends-at', `${state.roomEndsAt.toFixed(1)}px`)
                            },
                            showChapter(chapter) {
                                const index = Math.min(SHEET_OF_CHAPTER.length - 1, Math.floor(chapter))
                                const next = Math.min(SHEET_OF_CHAPTER.length - 1, index + 1)
                                const sheet =
                                    SHEET_OF_CHAPTER[index] +
                                    (SHEET_OF_CHAPTER[next] - SHEET_OF_CHAPTER[index]) * (chapter - index)
                                const rolled = `translateY(${((-sheet / SHEETS.length) * 100).toFixed(3)}%)`
                                setWhenChanged(slateHead.current, 'transform', rolled)
                                setWhenChanged(slateFoot.current, 'transform', rolled)
                                const leavingTheChair = chapter - CHAPTERS.indexOf('principles')
                                setWhenChanged(
                                    principlesWords.current,
                                    'opacity',
                                    (
                                        1 - between(leavingTheChair, WORDS.principlesGoFrom, WORDS.principlesGoneBy)
                                    ).toFixed(3)
                                )
                                const dream = between(
                                    chapter - CHAPTERS.indexOf('lens'),
                                    WORDS.dreamComesFrom,
                                    WORDS.dreamHereBy
                                )
                                if (!dreamWords.current) return
                                setWhenChanged(dreamWords.current, 'opacity', dream.toFixed(3))
                                // The header is a layer of its own until the closing words come up under it. From then the browser
                                // splits it as it always has: its links would otherwise sit a shade (2 in 255) off where they were.
                                if (header && (dream === 0) !== headerLayered) {
                                    headerLayered = dream === 0
                                    header.classList.toggle(OWN_LAYER, headerLayered)
                                }
                                // Only the words themselves take the pointer, and only once they can be seen: the layer they are held in covers the stage.
                                const words = dreamWords.current.firstElementChild
                                if (words instanceof HTMLElement)
                                    setWhenChanged(words, 'pointer-events', dream > 0.5 ? 'auto' : 'none')
                            },
                            placeMonitor(corners, widthOverHeight, strength) {
                                const element = monitor.current
                                if (!element) return
                                const height = MONITOR_WIDTH_PIXELS / widthOverHeight
                                setWhenChanged(element, 'height', `${height.toFixed(1)}px`)
                                setWhenChanged(element, 'opacity', strength.toFixed(3))
                                if (strength > 0)
                                    setWhenChanged(
                                        element,
                                        'transform',
                                        transformOnto(MONITOR_WIDTH_PIXELS, height, corners)
                                    )
                                animateWhileSeen(element, strength > 0)
                            },
                            placeScreen(corners, widthOverHeight, showing) {
                                const element = laptopScreen.current
                                if (!element) return
                                const height = SCREEN_WIDTH_PIXELS / widthOverHeight
                                const shown = Math.max(showing.link, showing.cut)
                                setWhenChanged(element, 'height', `${height.toFixed(1)}px`)
                                setWhenChanged(element, 'opacity', shown.toFixed(3))
                                if (shown > 0)
                                    setWhenChanged(
                                        element,
                                        'transform',
                                        transformOnto(SCREEN_WIDTH_PIXELS, height, corners)
                                    )
                                setWhenChanged(linkLayer.current, 'opacity', showing.link > showing.cut ? '1' : '0')
                                setWhenChanged(cutLayer.current, 'opacity', showing.cut >= showing.link ? '1' : '0')
                                animateWhileSeen(linkLayer.current, shown > 0 && showing.link > showing.cut)
                                animateWhileSeen(cutLayer.current, shown > 0 && showing.cut >= showing.link)
                            },
                        },
                        gpu
                    ),
                { maximumPixelRatio: pixelRatioFor, onReady: () => setReady(true) }
            )
        })
        return () => {
            unmounted = true
            resized.disconnect()
            stop?.()
        }
    }, [])

    // How far the footer has come up into the window is how far everything fixed over the page is lifted.
    useEffect(() => {
        const [host, foot] = [page.current, footer.current]
        if (!host || !foot) return
        // Each property is set on the elements that read it, never on the page, which would restyle all of it every frame it moved.
        const lifted = [...host.querySelectorAll<HTMLElement>('[data-lifted], [data-words]')]
        const timelineBar = host.querySelector<HTMLElement>('[data-timeline]')
        const stopLifting = watch(
            () => Math.max(0, innerHeight - foot.getBoundingClientRect().top),
            lift => {
                const pixels = `${lift.toFixed(1)}px`
                for (const element of lifted) setWhenChanged(element, '--lift', pixels)
                // Once the words after the film have come up as far as the header, they scroll under it.
                setAfterTheFilm(lift > innerHeight - HEADER_PIXELS)
            }
        )
        // The timeline is below the first fold, as if it were the next thing on the page: scrolling brings it up until it docks.
        // The timeline's height changes only with the window, so it is read then and not every frame: reading a computed style restyles whatever is waiting to be.
        const readTimelineHeight = () => parseFloat(getComputedStyle(host).getPropertyValue('--timeline-h'))
        let timelineHeight = readTimelineHeight()
        const onResize = () => (timelineHeight = readTimelineHeight())
        addEventListener('resize', onResize)
        const stopDropping = watch(
            () => Math.max(0, timelineHeight - scrollY),
            drop => {
                setWhenChanged(timelineBar, '--drop', `${drop.toFixed(1)}px`)
                setWhenChanged(titleBlock.current, '--first-fold', (drop / timelineHeight).toFixed(3))
            }
        )
        const stopStepping = watch(
            () => Math.min(PRINCIPLES_HERE.length - 1, Math.floor(principlesRead() * PRINCIPLES_HERE.length)),
            setPrinciple
        )
        return () => {
            removeEventListener('resize', onResize)
            stopLifting()
            stopDropping()
            stopStepping()
        }
    }, [])

    // Turning a phone or tablet changes how tall every sheet is: keep the reader where they were in the sheet they were reading, not at the same number of pixels down.
    useEffect(() => {
        // Where each sheet is on the page, measured when the window changes size, never while scrolling: a scroll only notes how far down it is.
        const pageTop = (element: HTMLElement) => {
            let top = 0
            for (let at: HTMLElement | null = element; at; at = at.offsetParent as HTMLElement | null)
                top += at.offsetTop
            return top
        }
        let laidOut: { sheet: HTMLElement; top: number; height: number }[] = []
        let windowHeight = innerHeight
        const measure = () => {
            windowHeight = innerHeight
            laidOut = [...sections.current.values()]
                .filter(element => element.tagName === 'SECTION')
                .map(sheet => ({ sheet, top: pageTop(sheet), height: sheet.offsetHeight }))
        }
        let scrolled = scrollY
        let upright = innerHeight > innerWidth
        const noteScroll = () => {
            scrolled = scrollY
        }
        const turned = () => {
            const nowUpright = innerHeight > innerWidth
            // a window made narrower or wider without turning, or Safari's bars coming and going, keeps its scroll
            if (nowUpright === upright) return measure()
            upright = nowUpright
            // the reader's place, from where the sheets were before the turn
            const middle = scrolled + windowHeight / 2
            const was = laidOut.find(item => item.top <= middle && item.top + item.height > middle)
            const through = was ? (middle - was.top) / was.height : 0
            // once the turned window is laid out
            requestAnimationFrame(() =>
                requestAnimationFrame(() => {
                    measure()
                    if (!was) return
                    const to = pageTop(was.sheet) + through * was.sheet.offsetHeight - innerHeight / 2
                    scrollTo({ top: to, behavior: 'instant' })
                    scrolled = scrollY
                })
            )
        }
        measure()
        const listening = new AbortController()
        addEventListener('scroll', noteScroll, { passive: true, signal: listening.signal })
        addEventListener('resize', turned, { signal: listening.signal })
        return () => listening.abort()
    }, [])

    /** How far the principles' sheet has to scroll, from being pinned to the chair's shot being reached, in pixels. */
    const principlesScroll = () => {
        const [sheet, chair] = [sections.current.get(PRINCIPLES_SHEET), sections.current.get('principles')]
        if (!sheet || !chair) return { top: 0, length: 0 }
        const top = sheet.getBoundingClientRect().top
        return { top, length: chair.getBoundingClientRect().top - top - innerHeight / 2 }
    }
    /** The share of that scroll already made: each principle is open for an equal part of it. */
    const principlesRead = () => {
        const { top, length } = principlesScroll()
        return length > 0 ? Math.min(0.999, Math.max(0, -top / length)) : 0
    }
    /** Scrolls to the middle of a principle's part, which opens it. */
    const goToPrinciple = (index: number) => {
        const { top, length } = principlesScroll()
        scrollTo({ top: scrollY + top + ((index + 0.5) / PRINCIPLES_HERE.length) * length, behavior: 'smooth' })
    }

    const register = (id: string, element: HTMLElement | null) => {
        if (element) sections.current.set(id, element)
    }

    return (
        <div ref={page} id="top" data-layered={ready ? '' : undefined} className="home relative bg-bg text-ink">
            <HomeHeader overScrollingWords={afterTheFilm} />

            <canvas
                ref={canvas}
                aria-hidden="true"
                data-lifted
                className={`fixed inset-x-0 top-0 z-0 w-full transition-opacity duration-[900ms] ${LIFTED} ${STAGE_HEIGHT} ${ready ? 'opacity-100' : 'opacity-0'}`}
            />
            {/* on a phone the words run under the camera: the page darkens from where the camera's room ends, so they stay readable over whatever of the picture reaches them. It is moved there by a transform, which follows the room each frame without laying the page out. */}
            <div
                ref={underWords}
                aria-hidden="true"
                data-lifted
                className={`pointer-events-none fixed inset-x-0 top-0 z-0 hidden h-dvh ${OWN_LAYER} [translate:0_calc(var(--room-ends-at,36dvh)-40px-var(--lift,0px))] bg-gradient-to-b from-transparent to-bg to-[54px] narrow:block`}
            />

            {/* where the words lie over the studio, the picture is dimmed behind them: across the whole stage and fading out sideways, so it has no edge */}
            <div
                ref={behindWords}
                aria-hidden="true"
                data-lifted
                className={`${STAGE} ${OWN_LAYER} z-[1] bg-[linear-gradient(to_right,rgba(10,10,11,.88),rgba(10,10,11,.72)_34%,transparent_58%)] short:bg-[linear-gradient(to_right,rgba(10,10,11,.94),rgba(10,10,11,.86)_44%,transparent_72%)] opacity-[var(--words-over-picture,0)] narrow:hidden`}
            />

            <main className="relative z-10">
                {/* the first fold is the whole window: the timeline is not in it, and the title block is the last thing on it */}
                <section
                    ref={element => register('hero', element)}
                    data-chapter="hero"
                    className="relative flex h-dvh min-h-[620px] flex-col short:min-h-0"
                >
                    {/* the first fold's words are in place when the page is first painted: nothing waits for the script to say they are here */}
                    <div
                        data-words="here"
                        className="flex h-dvh min-h-0 flex-1 items-center pt-[124px] narrow:items-end narrow:pb-[26px] short:pt-[46px] short:pb-[14px]"
                    >
                        <div className="shell">
                            {/* on a phone on its side the lede needs more of the width to fit the height */}
                            <div className={`${LEFT} short:max-w-[min(600px,64%)]`}>
                                <h1
                                    className="ml-[-.04em] font-serif text-[clamp(2.5rem,min(8.2vw,12.5svh),8.5rem)] leading-[.94] heading-weight tracking-[-.05em] short:text-[2rem]"
                                    data-rise
                                    style={order(1)}
                                >
                                    <span className="block whitespace-nowrap">Shoot more.</span>{' '}
                                    <span className="block whitespace-nowrap">
                                        Edit <span className="glow-hot italic">less.</span>
                                    </span>
                                </h1>
                                <p
                                    className="mt-[clamp(18px,3vh,36px)] max-w-[52ch] text-lede leading-[1.65] text-ink-66 short:mt-[10px] short:text-[13px] short:leading-[1.5]"
                                    data-rise
                                    style={order(2)}
                                >
                                    {HERO.lede}
                                </p>
                                <div
                                    className="mt-[clamp(20px,3.4vh,40px)] flex flex-wrap items-center gap-[18px] short:mt-[12px] short:flex-nowrap short:gap-[10px] short:[&>*]:py-[10px] short:[&>*]:px-[18px] short:[&>*]:text-[13px]"
                                    data-rise
                                    style={order(3)}
                                >
                                    <button
                                        type="button"
                                        className={`${BTN_SOLID} cursor-pointer`}
                                        onClick={watchItInAction}
                                    >
                                        <span>{HERO.watch}</span>
                                        <svg
                                            width="14"
                                            height="14"
                                            viewBox="0 0 24 24"
                                            fill="currentColor"
                                            aria-hidden="true"
                                        >
                                            <path d="M5 3l14 9-14 9V3z" />
                                        </svg>
                                    </button>
                                    <a className={BTN_GHOST} href={HERO.secondary.href} target="_blank" rel="noopener">
                                        <span>{HERO.secondary.label}</span>
                                    </a>
                                </div>
                            </div>
                        </div>
                    </div>
                </section>

                <Sheet id="fun" register={register} windowsTall={THESIS_WINDOWS_TALL}>
                    <p className={`${THESIS} ${LEFT}`} data-rise>
                        <span className="text-rec">{RECORD_WORD}</span> {AFTER_RECORD}
                    </p>
                </Sheet>

                <Sheet id="menus" register={register} windowsTall={THESIS_WINDOWS_TALL}>
                    <p className={`${THESIS} ${LEFT}`} data-rise>
                        {MANIFESTO[1]}
                    </p>
                </Sheet>

                <Sheet id="delete" register={register} windowsTall={THESIS_WINDOWS_TALL}>
                    <p className={`${THESIS} ${LEFT}`} data-rise>
                        We’re deleting <em className="glow-hot italic">the rest.</em>
                    </p>
                </Sheet>

                <div id="product" />
                {/* Slate was called Link, and links to that name still land here */}
                <div id="link" />
                {/* the camera is up and to the left with what Slate is under it; the laptop it is driven from is on the right */}
                <Sheet id="link" anchor="slate" register={register} align="bottom">
                    <div className="max-w-[min(460px,36%)] narrow:max-w-none">
                        <p className={KICKER} data-rise>
                            <span className="text-gold">{SLATE_PRODUCT.name}</span>{' '}
                            <span className={KIND}>{SLATE_PRODUCT.kind}</span>
                        </p>
                        <h2
                            className={`${ACT_TITLE} mt-[10px] text-[clamp(1.75rem,min(3vw,5.2vh),2.875rem)] short:mt-[6px] short:text-[1.625rem]`}
                            data-rise
                            style={order(1)}
                        >
                            {SLATE_PRODUCT.tagline}
                        </h2>
                        <p
                            className="mt-[clamp(8px,1.4vh,14px)] max-w-[44ch] text-body leading-[1.5] text-ink-66 [@media(max-height:960px)]:hidden"
                            data-rise
                            style={order(2)}
                        >
                            {SLATE_PRODUCT.does}
                        </p>
                        {/* a phone on its side has room for the tagline, not the list */}
                        <div className="mt-[clamp(12px,2vh,22px)] short:hidden" data-rise style={order(3)}>
                            <FeatureList features={SLATE_PRODUCT.features} />
                        </div>
                    </div>
                </Sheet>

                <Sheet id="studio" anchor="studio" register={register}>
                    <div className="max-w-[min(520px,42%)] narrow:max-w-none">
                        <p className={KICKER} data-rise>
                            <span className="text-gold">{STUDIO.name}</span> <span className={KIND}>{STUDIO.kind}</span>
                        </p>
                        <h2
                            className={`${ACT_TITLE} mt-[12px] text-[clamp(2.25rem,min(4.2vw,7vh),4rem)] short:mt-[6px] short:text-[1.625rem]`}
                            data-rise
                            style={order(1)}
                        >
                            {STUDIO.tagline}
                        </h2>
                        <p
                            className="mt-[clamp(10px,1.8vh,18px)] max-w-[44ch] text-body leading-[1.5] text-ink-66 short:hidden"
                            data-rise
                            style={order(2)}
                        >
                            {STUDIO.does}
                        </p>
                        <div className="mt-[clamp(14px,2.4vh,26px)] short:hidden" data-rise style={order(3)}>
                            <FeatureList features={STUDIO.features} />
                        </div>
                    </div>
                </Sheet>

                {/* on a wide window the laptop's screen says all of this itself; a narrow one's screen is too small to read, so the words stand under it */}
                <Sheet id="cut" register={register} align="bottom">
                    <div className="wide:sr-only">
                        <p className={KICKER} data-rise>
                            <span className="text-gold">{FIRST_CUT_COPY.title}</span>{' '}
                            <span className={KIND}>{FIRST_CUT_COPY.status}</span>
                        </p>
                        <h2
                            className={`${ACT_TITLE} mt-[10px] text-[clamp(1.75rem,min(5vw,5.2vh),2.875rem)]`}
                            data-rise
                            style={order(1)}
                        >
                            {FIRST_CUT_COPY.tagline}
                        </h2>
                        <p
                            className="mt-[clamp(8px,1.4vh,14px)] max-w-[44ch] text-body leading-[1.5] text-ink-66"
                            data-rise
                            style={order(2)}
                        >
                            {FIRST_CUT_COPY.does}
                        </p>
                        {/* a phone has no room for these under the screen; an upright tablet has */}
                        <div
                            className="mt-[clamp(12px,2vh,22px)] [@media(max-height:900px)]:hidden"
                            data-rise
                            style={order(3)}
                        >
                            <FeatureList features={FIRST_CUT_COPY.steps.map(text => ({ text, on: false }))} />
                        </div>
                    </div>
                </Sheet>

                {/* these words do not scroll away: they go out where they stand as the view leaves the chair, before their sheet lets go of them */}
                <Sheet
                    id={PRINCIPLES_SHEET}
                    anchor="principles"
                    register={register}
                    windowsTall={PRINCIPLES_WINDOWS_TALL}
                    marks={[{ shot: 'principles', windowsDown: PRINCIPLES_WINDOWS_TALL - CHAIR_WINDOWS_FROM_END }]}
                >
                    <div ref={principlesWords} className={LEFT}>
                        <h2
                            className="font-serif text-[clamp(2rem,min(4vw,5.6vh),3.75rem)] leading-[1.04] heading-weight tracking-[-.045em] short:text-[1.5rem]"
                            data-rise
                        >
                            You stay <em className="glow-hot italic">the director.</em>
                        </h2>
                        <div className="mt-[clamp(18px,3.2vh,40px)] short:mt-[8px]" data-rise style={order(1)}>
                            <PrincipleSteps principles={PRINCIPLES_HERE} active={principle} onChoose={goToPrinciple} />
                        </div>
                    </div>
                </Sheet>

                {/* the view leaves the chair for the camera while the principles are still up; the camera goes to dust as this sheet arrives, and is a ring when its words are in place */}
                <Sheet
                    id="dream"
                    register={register}
                    align="centre"
                    marks={[
                        { shot: 'lens', windowsDown: -0.2 },
                        { shot: 'ring', windowsDown: 0.47 },
                    ]}
                ></Sheet>

                {/* The closing words are not part of the page that scrolls: they are held at the middle of the stage, where the ring forms, and come up in place as it does. */}
                <div ref={dreamWords} data-lifted className={`${STAGE} z-[11] flex items-center opacity-0`}>
                    {/* the words sit inside the ring of light, so they are held to its width */}
                    <div className="mx-auto w-[min(86vw,calc((100dvh-var(--timeline-h))*.62),52vw)] text-center narrow:w-[min(58vw,calc((100dvh-var(--timeline-h))*.4))]">
                        <h2 className="font-serif text-[clamp(1.25rem,2.3vw,2.25rem)] leading-[1.2] heading-weight tracking-[-.04em] narrow:text-[clamp(1rem,2.7vw,1.5rem)] short:hidden">
                            {DREAM.line} <span className="text-ink-52">{DREAM.turn}</span>
                        </h2>
                        <p className="glow-hot mx-auto mt-[clamp(14px,3vh,30px)] max-w-[20ch] font-serif text-[clamp(1.375rem,2.5vw,2.5rem)] leading-[1.1] heading-weight tracking-[-.04em] italic narrow:mt-[12px] narrow:text-[clamp(1.125rem,3vw,1.75rem)] short:mt-0 short:text-[1.0625rem]">
                            {DREAM.punch}
                        </p>
                        <div className="mt-[clamp(20px,4vh,40px)] flex flex-wrap justify-center gap-[14px] narrow:mt-[18px] narrow:gap-[8px] short:mt-[12px]">
                            <a className={BTN_GHOST} href={LINKS.discord} target="_blank" rel="noopener">
                                <span>{DREAM.action}</span>
                            </a>
                        </div>
                    </div>
                </div>

                {/* the timeline's place once the footer has pushed it up off the bottom of the window */}
                <div className="h-[var(--timeline-h)]" />
                {/* what comes after the film of the page: the questions, opened by the scroll as the principles are, then the footer */}
                <div ref={footer} className="panel">
                    <Questions />
                    <HomeFooter />
                </div>
            </main>

            {/* What follows is the picture's furniture: fixed over the page, and after the page's words in the document so they are read first. */}
            <div
                aria-hidden="true"
                data-nosnippet
                data-lifted
                className={`${STAGE} ${OWN_LAYER} z-[5] overflow-hidden narrow:hidden short:hidden`}
            >
                {staged &&
                    CALLOUTS.map(callout => (
                        <div
                            key={callout}
                            ref={element => {
                                if (element) callouts.current.set(callout, element)
                            }}
                            className="absolute top-0 left-0 opacity-0 will-change-transform"
                            style={{ '--leader': `${leaderPixels(callout, 0)}px` } as React.CSSProperties}
                        >
                            <span className="absolute top-[-3px] left-[-3px] size-[7px] rounded-full bg-gold shadow-[0_0_10px_rgba(244,198,110,.9)]" />
                            {/* the leader runs up from the dot as far as the page says each frame (`--leader`): far enough that the words stand clear of the camera */}
                            <span className="absolute bottom-0 left-0 h-[var(--leader)] w-px bg-gradient-to-t from-gold/80 to-gold/20" />
                            <span
                                className={`absolute top-[calc(var(--leader)*-1)] flex -translate-y-full flex-col border-gold/60 pb-[2px] whitespace-nowrap ${CALLOUT_SIDE[callout] === 'left' ? 'right-0 items-end border-r pr-[10px]' : 'left-[-1px] border-l pl-[10px]'}`}
                            >
                                <span className="font-mono text-[10px] tracking-[.1em] text-ink-55 uppercase">
                                    {CALLOUT_NAMES[callout]}
                                </span>
                                <span
                                    ref={element => {
                                        if (element) readings.current.set(callout, element)
                                    }}
                                    className="glow-sm font-serif text-[1.375rem] leading-[1.1] font-medium tracking-[-.03em] tabular-nums"
                                >
                                    {FIRST_READINGS[callout]}
                                </span>
                            </span>
                        </div>
                    ))}
            </div>

            {/* what runs on the laptop, and what the camera's own monitor says in the menus chapter, each laid over its screen in the picture */}
            <div
                aria-hidden="true"
                data-nosnippet
                data-lifted
                className={`${STAGE} ${OWN_LAYER} z-[6] overflow-hidden`}
            >
                {staged && (
                    <>
                        <CameraErrors frame={monitor} />
                        <LaptopScreen
                            frame={laptopScreen}
                            link={{ layer: linkLayer, children: <SlateDesk controls={slateDesk} /> }}
                            cut={{ layer: cutLayer, children: <FirstCutApp /> }}
                        />
                    </>
                )}
            </div>

            <Slates head={slateHead} foot={slateFoot} />

            {/* the title block is the last thing on the first fold; it stays where it is and fades as the page is scrolled and the timeline comes up over it */}
            <div
                ref={titleBlock}
                aria-hidden="true"
                data-nosnippet
                className={`pointer-events-none fixed inset-x-0 bottom-[22px] z-[8] opacity-[var(--first-fold,1)] ${OWN_LAYER} [@media(max-height:700px)]:hidden`}
            >
                <div className="shell">
                    <TitleBlock document={DOCUMENT_NUMBER} sheet={1} sheets={SHEETS.length} />
                </div>
            </div>

            <PageTimeline clips={CLIPS} sections={sections} after={footer} controls={timeline} />
        </div>
    )
}
