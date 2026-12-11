/** 0..1, eased at both ends. */
export function smooth(value: number): number {
    const clamped = Math.min(1, Math.max(0, value))
    return clamped * clamped * (3 - 2 * clamped)
}

/** 0 before `start`, 1 after `end`, eased in between. */
export function between(value: number, start: number, end: number): number {
    return smooth((value - start) / (end - start))
}

export function mix(from: number, to: number, amount: number): number {
    return from + (to - from) * amount
}

/** Moves `current` towards `target`, covering the same share of the gap each second whatever the frame rate. */
export function approach(current: number, target: number, ratePerSecond: number, deltaSeconds: number): number {
    return target + (current - target) * Math.exp(-ratePerSecond * deltaSeconds)
}

/**
 * Calls `onChange` whenever `read()` gives a new number. What is read is where things are in the window, which
 * moves only when the page is scrolled, the window resized or the page laid out to a new size: it is read in
 * the frame after any of those, and not at all while the page is still. Returns how to stop.
 */
export function watch(read: () => number, onChange: (value: number) => void): () => void {
    const watcher: Watcher = { read, onChange, last: Number.NaN }
    if (watchers.size === 0) startListening()
    watchers.add(watcher)
    checkNextFrame()
    return () => {
        watchers.delete(watcher)
        if (watchers.size > 0) return
        cancelAnimationFrame(checking)
        checking = 0
        listening?.abort()
        resized?.disconnect()
    }
}

interface Watcher {
    read: () => number
    onChange: (value: number) => void
    last: number
}
/** Everything watched is read in one frame callback, however much is watched: every value first, then what follows from the ones that changed, so nothing read is made stale by something written. */
const watchers = new Set<Watcher>()
let checking = 0
let listening: AbortController | undefined
let resized: ResizeObserver | undefined
const changed: Watcher[] = []

function startListening() {
    listening = new AbortController()
    const options = { passive: true, signal: listening.signal }
    addEventListener('scroll', checkNextFrame, options)
    addEventListener('resize', checkNextFrame, options)
    resized = new ResizeObserver(checkNextFrame)
    resized.observe(document.body)
}

function checkNextFrame() {
    if (checking === 0) checking = requestAnimationFrame(checkWatchers)
}

function checkWatchers() {
    checking = 0
    for (const watcher of watchers) {
        const value = watcher.read()
        if (value !== watcher.last) {
            watcher.last = value
            changed.push(watcher)
        }
    }
    for (const watcher of changed) watcher.onChange(watcher.last)
    changed.length = 0
}

interface Held {
    animations: { animation: Animation; startTime: CSSNumberish }[]
    /** False while something inside was yet to start, and so could not be held: it is looked for again. */
    all: boolean
}
const held = new WeakMap<Element, Held>()
const listenedTo = new WeakSet<Element>()

/** Holds whatever is running inside an element and is not held yet. */
function hold(element: Element, holding: Held) {
    holding.all = true
    for (const animation of element.getAnimations({ subtree: true })) {
        if (animation.playState !== 'running') continue
        // one that has not begun has no start to be given back
        if (animation.startTime === null) holding.all = false
        else {
            holding.animations.push({ animation, startTime: animation.startTime })
            animation.pause()
        }
    }
}

/**
 * Holds whatever is animating inside an element while it cannot be seen, and lets it go on once it can. An
 * animation that loops out of sight still has the page restyled for it every frame, and laid out too if it moves
 * something. Each is given back the start it had, so it is at the moment it would have reached had it never
 * been held: nothing can tell that it was.
 */
export function animateWhileSeen(element: Element | null, seen: boolean) {
    if (!element) return
    const holding = held.get(element)
    if (seen) {
        if (!holding) return
        held.delete(element)
        // One that was cancelled meanwhile (its class was taken away) is left alone: a start would bring it back.
        for (const { animation, startTime } of holding.animations)
            if (animation.playState === 'paused') animation.startTime = startTime
    } else if (!holding) {
        const taken: Held = { animations: [], all: true }
        held.set(element, taken)
        hold(element, taken)
        if (listenedTo.has(element)) return
        listenedTo.add(element)
        // what starts inside while it is out of sight is held as well
        element.addEventListener('animationstart', () => {
            const now = held.get(element)
            if (now) hold(element, now)
        })
    } else if (!holding.all) hold(element, holding)
}
