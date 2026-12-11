/**
 * Measures what the home page's picture costs: with each chapter held and through one scroll of the whole
 * page, the main thread's work, the GPU process's, the GPU's power and the frames drawn; then, with the
 * display's frame limit off, how many frames a second each chapter can be drawn at; and the memory of the
 * page's process and of the GPU's. With a production build of this site up (bun run build && bun run start):
 *
 *   bun run bench -- --url http://localhost:3000 --out /tmp/bench/branch.json [--seconds 6] [--width 1728 --height 1000 --scale 2]
 *   bun run bench -- --compare /tmp/bench/before.json,/tmp/bench/after.json
 *
 * And whether two builds draw the same picture, pixel for pixel, at each place a chapter is held:
 *
 *   bun run bench -- --url http://localhost:3000 --stills /tmp/bench/stills-branch
 *   bun run bench -- --same /tmp/bench/stills-before,/tmp/bench/stills-after
 *
 * For the stills the page's frames are counted, not timed: every frame is told it came a sixtieth of a second
 * after the last, and only while the bench says so, so two builds are shown the very same run of frames. Take a
 * set alone (two at once disturb each other's transitions), and always the whole set: a place's picture depends
 * on the places before it. A build taken twice should come out the same; if one place does not (the menus
 * chapter's errors are still arriving now and then), take the set again.
 *
 * The GPU's power is read with macmon (brew install macmon), and is left out without it.
 */
import { type Browser, type CDPSession, type Page, chromium } from '@playwright/test'
import { type ChildProcess, spawn, spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { parseArgs } from 'node:util'

const { values } = parseArgs({
    options: {
        url: { type: 'string', default: 'http://localhost:3000' },
        out: { type: 'string', default: '/tmp/bench/bench.json' },
        seconds: { type: 'string', default: '6' },
        width: { type: 'string', default: '1728' },
        height: { type: 'string', default: '1000' },
        scale: { type: 'string', default: '2' },
        /** Two or more results to set side by side, comma-separated; nothing is measured. */
        compare: { type: 'string' },
        /** A folder to put a still of each held place in, instead of measuring. */
        stills: { type: 'string' },
        /** Two folders of stills to compare pixel by pixel, comma-separated. */
        same: { type: 'string' },
    },
})

const HOLD_SECONDS = Number(values.seconds)
const SETTLE_SECONDS = 3
const SCROLL_SECONDS = 30
const UNCAPPED_SECONDS = 3
const WINDOW = { width: Number(values.width), height: Number(values.height) }

interface Cost {
    /** Milliseconds of work a second: the page's main thread, of which script, style and layout; and the GPU process. */
    mainThread: number
    script: number
    styleAndLayout: number
    gpuProcess: number
    /** Milliwatts, and the share of its time the GPU was busy, 0..1. Absent without macmon. */
    gpuPower?: number
    gpuBusy?: number
    framesPerSecond: number
    /** Milliseconds between frames: the 95th percentile and the longest. */
    frameP95: number
    frameLongest: number
    /** Megabytes of JavaScript heap allocated a second. */
    allocated: number
}

interface Result {
    url: string
    window: string
    renderer: string
    readyMilliseconds: number
    held: Record<string, Cost>
    scroll: Cost
    uncappedFramesPerSecond: Record<string, number>
    memory: { heapMegabytes: number; pageMegabytes: number; gpuProcessMegabytes: number }
}

const sleep = (seconds: number) => new Promise(resolve => setTimeout(resolve, seconds * 1000))

/** Reads the GPU's power and busy share until stopped, with macmon. */
function watchTheGpu(): { stop(): { power?: number; busy?: number } } {
    let watcher: ChildProcess | undefined
    const samples: { power: number; busy: number }[] = []
    try {
        watcher = spawn('macmon', ['pipe', '-i', '500'], { stdio: ['ignore', 'pipe', 'ignore'] })
        watcher.on('error', () => undefined)
        let pending = ''
        watcher.stdout?.on('data', (chunk: Buffer) => {
            pending += chunk.toString()
            const lines = pending.split('\n')
            pending = lines.pop() ?? ''
            for (const line of lines) {
                if (!line.trim()) continue
                const sample = JSON.parse(line) as { gpu_power: number; gpu_usage: [number, number] }
                samples.push({ power: sample.gpu_power * 1000, busy: sample.gpu_usage[1] })
            }
        })
    } catch {
        watcher = undefined
    }
    const mean = (numbers: number[]) => numbers.reduce((sum, value) => sum + value, 0) / numbers.length
    return {
        stop() {
            watcher?.kill()
            // the first sample covers time before the watch began
            const kept = samples.slice(1)
            if (kept.length === 0) return {}
            return { power: mean(kept.map(sample => sample.power)), busy: mean(kept.map(sample => sample.busy)) }
        },
    }
}

async function processTimes(browserSession: CDPSession): Promise<{ gpuSeconds: number; gpuProcess: number }> {
    const { processInfo } = (await browserSession.send('SystemInfo.getProcessInfo')) as {
        processInfo: { type: string; id: number; cpuTime: number }[]
    }
    const gpu = processInfo.find(process => process.type === 'GPU')
    return { gpuSeconds: gpu?.cpuTime ?? 0, gpuProcess: gpu?.id ?? 0 }
}

async function pageMetrics(session: CDPSession): Promise<Record<string, number>> {
    const { metrics } = (await session.send('Performance.getMetrics')) as { metrics: { name: string; value: number }[] }
    return Object.fromEntries(metrics.map(metric => [metric.name, metric.value]))
}

/** Counts frames and the time between them, and what the heap grows by between collections, until read. */
async function startCounting(page: Page) {
    await page.evaluate(() => {
        const counted = { gaps: [] as number[], last: 0, allocated: 0, heap: 0, running: true }
        ;(window as unknown as { counted: typeof counted }).counted = counted
        const memory = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory
        requestAnimationFrame(function count(now) {
            if (!counted.running) return
            if (counted.last) counted.gaps.push(now - counted.last)
            counted.last = now
            const heap = memory?.usedJSHeapSize ?? 0
            if (heap > counted.heap && counted.heap) counted.allocated += heap - counted.heap
            counted.heap = heap
            requestAnimationFrame(count)
        })
    })
}

async function stopCounting(page: Page): Promise<{ gaps: number[]; allocated: number }> {
    return page.evaluate(() => {
        const counted = (window as unknown as { counted: { gaps: number[]; allocated: number; running: boolean } })
            .counted
        counted.running = false
        return { gaps: counted.gaps, allocated: counted.allocated }
    })
}

async function measure(
    page: Page,
    session: CDPSession,
    browserSession: CDPSession,
    seconds: number,
    during: () => Promise<unknown> = () => sleep(seconds)
): Promise<Cost> {
    const gpu = watchTheGpu()
    const [before, gpuBefore] = [await pageMetrics(session), await processTimes(browserSession)]
    const started = performance.now()
    await startCounting(page)
    await during()
    const { gaps, allocated } = await stopCounting(page)
    const [after, gpuAfter] = [await pageMetrics(session), await processTimes(browserSession)]
    const elapsed = (performance.now() - started) / 1000
    const { power, busy } = gpu.stop()
    const sorted = [...gaps].sort((first, second) => first - second)
    const perSecond = (name: string) => ((after[name] - before[name]) * 1000) / elapsed
    return {
        mainThread: perSecond('TaskDuration'),
        script: perSecond('ScriptDuration'),
        styleAndLayout: perSecond('RecalcStyleDuration') + perSecond('LayoutDuration'),
        gpuProcess: ((gpuAfter.gpuSeconds - gpuBefore.gpuSeconds) * 1000) / elapsed,
        gpuPower: power,
        gpuBusy: busy,
        framesPerSecond: gaps.length / elapsed,
        frameP95: sorted[Math.floor(sorted.length * 0.95)] ?? 0,
        frameLongest: sorted[sorted.length - 1] ?? 0,
        allocated: allocated / 1e6 / elapsed,
    }
}

/** Where to scroll to hold each of the picture's shots: the middle of its section, or of its mark, at the middle of the window. */
async function stops(page: Page): Promise<{ name: string; top: number }[]> {
    return page.evaluate(() => {
        const found: { name: string; top: number }[] = []
        for (const section of document.querySelectorAll<HTMLElement>('[data-chapter]')) {
            const marks = [...section.querySelectorAll<HTMLElement>(':scope > span[aria-hidden]')]
            const held = marks.length > 0 ? marks : [section]
            held.forEach((element, index) => {
                const bounds = element.getBoundingClientRect()
                const name = section.dataset.chapter + (held.length > 1 ? `-${index + 1}` : '')
                found.push({ name, top: Math.max(0, bounds.top + scrollY + bounds.height / 2 - innerHeight / 2) })
            })
        }
        return found
    })
}

async function open(browser: Browser): Promise<{ page: Page; session: CDPSession; readyMilliseconds: number }> {
    const context = await browser.newContext({ viewport: WINDOW, deviceScaleFactor: Number(values.scale) })
    const page = await context.newPage()
    page.on('pageerror', error => console.error('page error:', error.message))
    page.on('console', message => {
        if (message.type() === 'error') console.error('console:', message.text())
    })
    const session = await context.newCDPSession(page)
    await session.send('Performance.enable')
    const started = performance.now()
    await page.goto(values.url)
    await page.waitForSelector('canvas.opacity-100', { timeout: 60_000 })
    return { page, session, readyMilliseconds: performance.now() - started }
}

/** How many frames the picture is given to settle at each place, and how long whatever the page animates in its own time is given after. */
const STILL_FRAMES = 480
const STILL_SETTLE_SECONDS = 2
/** Where anything that runs on for ever (the first cut's playhead) is stopped for its still. */
const STILL_ANIMATION_MILLISECONDS = 1000

async function takeStills(folder: string) {
    mkdirSync(folder, { recursive: true })
    const browser = await chromium.launch({ headless: false, args: LAUNCH })
    const context = await browser.newContext({ viewport: WINDOW, deviceScaleFactor: Number(values.scale) })
    const page = await context.newPage()
    await page.addInitScript(() => {
        const counted = window as unknown as { framesToRun: number }
        counted.framesToRun = 0
        let milliseconds = 0
        let lastFrame = -1
        const requestFrame = window.requestAnimationFrame.bind(window)
        window.requestAnimationFrame = callback =>
            requestFrame(now => {
                // every callback of one real frame is told the same counted time
                if (now !== lastFrame && counted.framesToRun > 0) {
                    counted.framesToRun--
                    milliseconds += 1000 / 60
                }
                lastFrame = now
                callback(milliseconds)
            })
        performance.now = () => milliseconds
    })
    await page.goto(values.url)
    await page.waitForSelector('canvas.opacity-100', { timeout: 60_000 })
    await sleep(1.5)
    const realFrames = (count: number) =>
        page.evaluate(
            frames =>
                new Promise<void>(resolve => {
                    let left = frames
                    requestAnimationFrame(function step() {
                        if (--left <= 0) resolve()
                        else requestAnimationFrame(step)
                    })
                }),
            count
        )
    for (const { name, top } of await stops(page)) {
        await page.evaluate(to => scrollTo({ top: to, behavior: 'instant' }), top)
        await realFrames(3)
        await page.evaluate(
            frames => ((window as unknown as { framesToRun: number }).framesToRun = frames),
            STILL_FRAMES
        )
        await page.waitForFunction(() => (window as unknown as { framesToRun: number }).framesToRun === 0, undefined, {
            timeout: 60_000,
        })
        await sleep(STILL_SETTLE_SECONDS)
        await page.evaluate(at => {
            for (const animation of document.getAnimations()) {
                if (animation.playState !== 'running') continue
                animation.pause()
                animation.currentTime = at
            }
        }, STILL_ANIMATION_MILLISECONDS)
        await realFrames(4)
        await page.screenshot({ path: `${folder}/${name}.png` })
        await page.evaluate(at => {
            for (const animation of document.getAnimations())
                if (animation.playState === 'paused' && animation.currentTime === at) animation.play()
        }, STILL_ANIMATION_MILLISECONDS)
        console.error(`${name}.png`)
    }
    await browser.close()
}

/** Compares two folders of stills, and exits with 1 unless every pixel of every still is the same. */
async function sameStills(first: string, second: string) {
    const browser = await chromium.launch()
    const page = await browser.newPage()
    await page.setContent('<canvas></canvas>')
    let differing = 0
    for (const file of readdirSync(first)
        .filter(name => name.endsWith('.png'))
        .sort()) {
        const pictures = [first, second].map(folder => readFileSync(`${folder}/${file}`).toString('base64'))
        const { pixels, most } = await page.evaluate(async ([one, other]) => {
            const canvas = document.querySelector('canvas')!
            const context = canvas.getContext('2d', { willReadFrequently: true })!
            const pixelsOf = async (png: string) => {
                const picture = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob())
                canvas.width = picture.width
                canvas.height = picture.height
                context.drawImage(picture, 0, 0)
                return context.getImageData(0, 0, picture.width, picture.height).data
            }
            const [here, there] = [await pixelsOf(one), await pixelsOf(other)]
            let pixels = here.length === there.length ? 0 : Math.max(here.length, there.length) / 4
            let most = 0
            for (let at = 0; at < Math.min(here.length, there.length); at += 4) {
                const apart = Math.max(
                    Math.abs(here[at] - there[at]),
                    Math.abs(here[at + 1] - there[at + 1]),
                    Math.abs(here[at + 2] - there[at + 2])
                )
                if (apart === 0) continue
                pixels++
                most = Math.max(most, apart)
            }
            return { pixels, most }
        }, pictures)
        if (pixels > 0) differing++
        console.log(
            file.padEnd(28) + (pixels === 0 ? 'identical' : `${pixels} pixels differ, by ${most} of 255 at most`)
        )
    }
    await browser.close()
    console.log(differing === 0 ? 'every still is identical' : `${differing} stills differ`)
    process.exitCode = differing === 0 ? 0 : 1
}

function megabytesOf(process: number): number {
    const report = spawnSync('footprint', [String(process)], { encoding: 'utf8' }).stdout ?? ''
    const found = /Footprint:\s*([\d.]+)\s*(KB|MB|GB)/.exec(report)
    if (!found) return 0
    return Number(found[1]) * { KB: 1 / 1024, MB: 1, GB: 1024 }[found[2] as 'KB' | 'MB' | 'GB']
}

const LAUNCH = ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--use-angle=metal', '--enable-precise-memory-info']

async function run(): Promise<Result> {
    const browser = await chromium.launch({ headless: false, args: LAUNCH })
    const browserSession = await browser.newBrowserCDPSession()
    const { page, session, readyMilliseconds } = await open(browser)
    const renderer = await page.evaluate(() => {
        const canvas = document.querySelector('canvas')
        const probe = document.createElement('canvas')
        if (canvas?.getContext('webgpu')) return 'WebGPU'
        return probe.getContext('webgl2') ? 'WebGL' : 'none'
    })
    const held: Record<string, Cost> = {}
    const places = await stops(page)
    for (const { name, top } of places) {
        await page.evaluate(to => scrollTo({ top: to, behavior: 'instant' }), top)
        await sleep(SETTLE_SECONDS)
        held[name] = await measure(page, session, browserSession, HOLD_SECONDS)
        console.error(name, JSON.stringify(held[name]))
    }

    await page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }))
    await sleep(SETTLE_SECONDS)
    const scroll = await measure(page, session, browserSession, SCROLL_SECONDS, () =>
        page.evaluate(
            seconds =>
                new Promise<void>(resolve => {
                    const length = document.documentElement.scrollHeight - innerHeight
                    const started = performance.now()
                    requestAnimationFrame(function step(now) {
                        const through = Math.min(1, (now - started) / (seconds * 1000))
                        scrollTo({ top: through * length, behavior: 'instant' })
                        if (through < 1) requestAnimationFrame(step)
                        else resolve()
                    })
                }),
            SCROLL_SECONDS
        )
    )
    console.error('scroll', JSON.stringify(scroll))

    await session.send('HeapProfiler.collectGarbage')
    const { usedSize } = (await session.send('Runtime.getHeapUsage')) as { usedSize: number }
    const { processInfo } = (await browserSession.send('SystemInfo.getProcessInfo')) as {
        processInfo: { type: string; id: number; cpuTime: number }[]
    }
    // the browser keeps spare renderers about: the page's is the one that has done the work
    const pageProcess =
        processInfo
            .filter(process => process.type === 'renderer')
            .sort((first, second) => second.cpuTime - first.cpuTime)[0]?.id ?? 0
    const gpuProcess = processInfo.find(process => process.type === 'GPU')?.id ?? 0
    const memory = {
        heapMegabytes: usedSize / 1e6,
        pageMegabytes: megabytesOf(pageProcess),
        gpuProcessMegabytes: megabytesOf(gpuProcess),
    }
    await browser.close()

    const unlimited = await chromium.launch({
        headless: false,
        args: [...LAUNCH, '--disable-gpu-vsync', '--disable-frame-rate-limit'],
    })
    const uncapped = await open(unlimited)
    const uncappedFramesPerSecond: Record<string, number> = {}
    for (const { name, top } of places) {
        await uncapped.page.evaluate(to => scrollTo({ top: to, behavior: 'instant' }), top)
        await sleep(SETTLE_SECONDS)
        await startCounting(uncapped.page)
        await sleep(UNCAPPED_SECONDS)
        uncappedFramesPerSecond[name] = (await stopCounting(uncapped.page)).gaps.length / UNCAPPED_SECONDS
    }
    console.error('uncapped', JSON.stringify(uncappedFramesPerSecond))
    await unlimited.close()

    return {
        url: values.url,
        window: `${WINDOW.width}x${WINDOW.height}@${values.scale}`,
        renderer,
        readyMilliseconds,
        held,
        scroll,
        uncappedFramesPerSecond,
        memory,
    }
}

function compare(files: string[]) {
    const results = files.map(file => JSON.parse(readFileSync(file, 'utf8')) as Result)
    const names = files.map(file => file.replace(/^.*\//, '').replace(/\.json$/, ''))
    const row = (label: string, read: (result: Result) => number | undefined, digits = 1) => {
        const cells = results.map(result => {
            const value = read(result)
            return (value === undefined ? '-' : value.toFixed(digits)).padStart(14)
        })
        console.log(label.padEnd(44) + cells.join(''))
    }
    console.log(''.padEnd(44) + names.map(name => name.slice(-13).padStart(14)).join(''))
    console.log(''.padEnd(44) + results.map(result => result.renderer.padStart(14)).join(''))
    row('scene ready (ms)', result => result.readyMilliseconds, 0)
    const chapters = Object.keys(results[0].held)
    const columns: [string, (cost: Cost) => number | undefined, number][] = [
        ['main thread (ms/s)', cost => cost.mainThread, 1],
        ['script (ms/s)', cost => cost.script, 1],
        ['GPU process (ms/s)', cost => cost.gpuProcess, 1],
        ['GPU power (mW)', cost => cost.gpuPower, 0],
        ['GPU busy (%)', cost => (cost.gpuBusy === undefined ? undefined : cost.gpuBusy * 100), 1],
        ['frames a second', cost => cost.framesPerSecond, 1],
        ['frame p95 (ms)', cost => cost.frameP95, 1],
        ['allocated (MB/s)', cost => cost.allocated, 2],
    ]
    for (const [label, read, digits] of columns) {
        console.log(`\n${label}`)
        for (const chapter of chapters) row(`  ${chapter}`, result => read(result.held[chapter]), digits)
        const mean = (result: Result) => {
            const all = chapters.map(chapter => read(result.held[chapter]))
            if (all.some(value => value === undefined)) return undefined
            return (all as number[]).reduce((sum, value) => sum + value, 0) / all.length
        }
        row('  mean of the chapters', mean, digits)
        row('  the whole page scrolled', result => read(result.scroll), digits)
    }
    console.log('\nframes a second with no limit')
    for (const chapter of chapters) row(`  ${chapter}`, result => result.uncappedFramesPerSecond[chapter], 0)
    console.log('\nmemory (MB)')
    row('  JavaScript heap', result => result.memory.heapMegabytes)
    row('  page process', result => result.memory.pageMegabytes)
    row('  GPU process', result => result.memory.gpuProcessMegabytes)
}

if (values.compare) compare(values.compare.split(','))
else if (values.same) await sameStills(...(values.same.split(',') as [string, string]))
else if (values.stills) await takeStills(values.stills)
else {
    const result = await run()
    writeFileSync(values.out, JSON.stringify(result, null, 2))
    console.log(`written to ${values.out}`)
}
