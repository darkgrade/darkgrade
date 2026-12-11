/**
 * Pictures every sheet of the home page and every other page in the windows of Apple's screens, upright and
 * turned, and reports where words overlap each other, the picture's furniture or the drawn camera, and where a
 * page is wider than its window. With this site's dev server up:
 *
 *   bun run viewports -- --url http://localhost:3000 --out /tmp/viewports [--only iphone-se,ipad-mini] [--pages home] [--still] [--webkit] [--sizes split=683x962t]
 *
 * Each window is the part of the screen Safari leaves to the page (its bars taken off), in CSS pixels.
 */
import { chromium, type Page, webkit } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'

const { values } = parseArgs({
    options: {
        url: { type: 'string', default: 'http://localhost:3000' },
        out: { type: 'string', default: '/tmp/viewports' },
        only: { type: 'string' },
        pages: { type: 'string', default: 'home,about,blog,careers,changelog,press-kit,pricing,privacy,missing' },
        /** Ask for reduced motion, so the picture holds still and two runs can be compared pixel for pixel. */
        still: { type: 'boolean', default: false },
        /** Draw in WebKit, Safari's engine, instead of Chromium. */
        webkit: { type: 'boolean', default: false },
        /** Other windows to picture, as name=WIDTHxHEIGHT[t] (t for touch), comma-separated: an iPad's Split View, say. */
        sizes: { type: 'string' },
    },
})

interface Screen {
    name: string
    width: number
    height: number
    touch: boolean
}
/** [name, width, height upright, touch]; the turned window is the same screen on its side. */
const SCREENS: [string, number, number, number, number, boolean][] = [
    // name, upright w×h, turned w×h (Safari's bars differ by orientation), touch
    ['iphone-se', 375, 553, 667, 331, true],
    ['iphone-mini', 375, 629, 812, 323, true],
    // on its side Safari keeps its address bar and tab bar on top: iPhone 17e's 844×390 leaves about 315
    ['iphone-17e', 390, 664, 844, 315, true],
    ['iphone-17', 402, 707, 874, 354, true],
    ['iphone-air', 420, 762, 912, 372, true],
    ['iphone-pro-max', 440, 798, 956, 394, true],
    // iPhone Duo's two screens, from its simulator: folded 466×678 points and open 669×951, less Safari's bars
    ['iphone-duo-folded', 466, 590, 678, 404, true],
    ['iphone-duo-open', 669, 850, 951, 572, true],
    ['ipad-mini', 744, 1063, 1133, 674, true],
    ['ipad', 820, 1110, 1180, 750, true],
    ['ipad-pro-11', 834, 1140, 1210, 764, true],
    ['ipad-pro-13', 1032, 1306, 1376, 962, true],
]
const DESKS: [string, number, number][] = [
    ['macbook-air-13', 1470, 832],
    ['macbook-pro-14', 1512, 860],
    ['macbook-pro-16', 1728, 1000],
    ['imac-24', 2240, 1145],
    ['studio-display', 2560, 1330],
    ['studio-display-xdr', 3008, 1580],
]
const ALL: Screen[] = [
    ...SCREENS.flatMap(([name, w, h, tw, th, touch]) => [
        { name: `${name}-portrait`, width: w, height: h, touch },
        { name: `${name}-landscape`, width: tw, height: th, touch },
    ]),
    ...DESKS.map(([name, width, height]) => ({ name, width, height, touch: false })),
]
const only = values.only?.split(',')
const extra: Screen[] = (values.sizes?.split(',') ?? []).map(entry => {
    const match = /^([\w-]+)=(\d+)x(\d+)(t?)$/.exec(entry)
    if (!match) throw new Error(`--sizes takes name=WIDTHxHEIGHT[t], not ${entry}`)
    return { name: match[1], width: Number(match[2]), height: Number(match[3]), touch: match[4] === 't' }
})
const screens = [
    ...ALL.filter(screen => (!only && !values.sizes) || only?.some(name => screen.name.startsWith(name))),
    ...extra,
]
const pages = values.pages.split(',')
const origin = values.url.replace(/\/$/, '')

/** The home page's shots: each chapter's (its section's middle at the window's middle) and halfway to the next. */
async function homeShots(page: Page): Promise<{ name: string; y: number }[]> {
    return page.evaluate(() => {
        const ids = [
            'hero',
            'fun',
            'menus',
            'delete',
            'link',
            'studio',
            'cut',
            'principles-sheet',
            'principles',
            'lens',
            'ring',
        ]
        const marks = ids.map(id => {
            const element = [...document.querySelectorAll<HTMLElement>('[data-chapter], span')].find(
                candidate => candidate.dataset.chapter === id
            )
            return element
        })
        // the marks of shots that are not sheets are spans the page registers; find them by order instead
        const sections = [...document.querySelectorAll<HTMLElement>('section[data-chapter]')]
        const centre = (element: Element) => {
            const bounds = element.getBoundingClientRect()
            return scrollY + bounds.top + bounds.height / 2 - innerHeight / 2
        }
        const shots: { name: string; y: number }[] = []
        for (const section of sections) {
            const id = section.dataset.chapter!
            if (id === 'hero') shots.push({ name: 'hero', y: 0 })
            else shots.push({ name: id, y: centre(section) })
            for (const mark of section.querySelectorAll(':scope > span[aria-hidden]')) {
                shots.push({ name: `${id}-mark-${(mark as HTMLElement).style.top}`, y: centre(mark) })
            }
        }
        void marks
        shots.sort((a, b) => a.y - b.y)
        const withHalves: { name: string; y: number }[] = []
        shots.forEach((shot, index) => {
            withHalves.push(shot)
            const next = shots[index + 1]
            if (next) withHalves.push({ name: `${shot.name}~half`, y: (shot.y + next.y) / 2 })
        })
        const end = document.documentElement.scrollHeight - innerHeight
        withHalves.push({ name: 'questions', y: end - innerHeight * 1.2 }, { name: 'footer', y: end })
        return withHalves.map(shot => ({ ...shot, y: Math.max(0, Math.round(shot.y)) }))
    })
}

/** Boxes of what is readable and visible now, by the layer it belongs to. */
async function measure(page: Page) {
    return page.evaluate(() => {
        const visible = (element: Element) => {
            let node: Element | null = element
            while (node) {
                const style = getComputedStyle(node)
                if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) < 0.35)
                    return false
                node = node.parentElement
            }
            return true
        }
        const layerOf = (element: Element): string => {
            if (element.closest('header')) return 'header'
            if (element.closest('[data-timeline]') || element.closest('nav[aria-label*="imeline" i]')) return 'timeline'
            if (element.closest('[data-words]')) return 'words'
            if (element.closest('.panel')) return 'panel'
            const fixed = element.closest('[aria-hidden="true"]')
            return fixed ? `furniture:${(fixed.className as string).slice(0, 40)}` : 'other'
        }
        const boxes: { layer: string; text: string; x: number; y: number; w: number; h: number }[] = []
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
        while (walker.nextNode()) {
            const text = walker.currentNode as Text
            if (!text.textContent?.trim()) continue
            const parent = text.parentElement
            if (!parent || !visible(parent)) continue
            const range = document.createRange()
            range.selectNodeContents(text)
            // what an ancestor that hides its overflow leaves of the text
            let clip = { left: -1e9, top: -1e9, right: 1e9, bottom: 1e9 }
            for (let node: Element | null = parent; node; node = node.parentElement) {
                const style = getComputedStyle(node)
                if (style.overflowX !== 'visible' || style.overflowY !== 'visible' || style.clipPath !== 'none') {
                    const b = node.getBoundingClientRect()
                    clip = {
                        left: Math.max(clip.left, b.left),
                        top: Math.max(clip.top, b.top),
                        right: Math.min(clip.right, b.right),
                        bottom: Math.min(clip.bottom, b.bottom),
                    }
                }
            }
            for (const whole of range.getClientRects()) {
                const left = Math.max(whole.left, clip.left)
                const top = Math.max(whole.top, clip.top)
                const rect = {
                    left,
                    top,
                    width: Math.min(whole.right, clip.right) - left,
                    height: Math.min(whole.bottom, clip.bottom) - top,
                    right: Math.min(whole.right, clip.right),
                    bottom: Math.min(whole.bottom, clip.bottom),
                }
                if (rect.width < 2 || rect.height < 2) continue
                if (rect.bottom < 0 || rect.top > innerHeight || rect.right < 0 || rect.left > innerWidth) continue
                boxes.push({
                    layer: layerOf(parent),
                    text: text.textContent.trim().slice(0, 30),
                    x: rect.left,
                    y: rect.top,
                    w: rect.width,
                    h: rect.height,
                })
            }
        }
        const overflowX = document.documentElement.scrollWidth - innerWidth
        const clipped = boxes.filter(box => box.x < -1 || box.x + box.w > innerWidth + 1)
        return { boxes, overflowX, clipped }
    })
}

function overlaps(boxes: Awaited<ReturnType<typeof measure>>['boxes']) {
    const found: string[] = []
    for (let i = 0; i < boxes.length; i++)
        for (let j = i + 1; j < boxes.length; j++) {
            const [a, b] = [boxes[i], boxes[j]]
            if (a.layer === b.layer) continue
            const x = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)
            const y = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)
            if (x > 2 && y > 2) found.push(`${a.layer}「${a.text}」× ${b.layer}「${b.text}」`)
        }
    return [...new Set(found)]
}

/** How much of the words' boxes the drawn picture covers: share of their pixels that are bright lines. */
async function pictureUnderWords(page: Page, boxes: { layer: string; x: number; y: number; w: number; h: number }[]) {
    const words = boxes.filter(box => box.layer === 'words')
    if (words.length === 0) return 0
    await page.addStyleTag({
        content: 'body * { visibility: hidden !important } canvas { visibility: visible !important }',
    })
    const png = (await page.screenshot()).toString('base64')
    await page.evaluate(() =>
        document.querySelectorAll('style').forEach(s => s.textContent?.startsWith('body * { visibility') && s.remove())
    )
    return page.evaluate(
        async ({ png, words }) => {
            const image = new Image()
            image.src = `data:image/png;base64,${png}`
            await image.decode()
            const canvas = document.createElement('canvas')
            canvas.width = image.width
            canvas.height = image.height
            const context = canvas.getContext('2d')!
            context.drawImage(image, 0, 0)
            const scale = image.width / innerWidth
            let bright = 0
            let all = 0
            for (const box of words) {
                const data = context.getImageData(
                    box.x * scale,
                    box.y * scale,
                    Math.max(1, box.w * scale),
                    Math.max(1, box.h * scale)
                ).data
                for (let i = 0; i < data.length; i += 4) {
                    all++
                    if (data[i] + data[i + 1] + data[i + 2] > 150) bright++
                }
            }
            return all ? bright / all : 0
        },
        { png, words }
    )
}

const browser = values.webkit
    ? await webkit.launch()
    : await chromium.launch({ args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] })
const report: Record<string, unknown> = {}
try {
    for (const screen of screens) {
        const context = await browser.newContext({
            viewport: { width: screen.width, height: screen.height },
            deviceScaleFactor: 1,
            isMobile: screen.touch && screen.width < 1100,
            hasTouch: screen.touch,
            reducedMotion: values.still ? 'reduce' : 'no-preference',
        })
        // the font chooser and the badge the dev server shows on this machine are not part of the page
        await context.addInitScript(() =>
            addEventListener('DOMContentLoaded', () => {
                const style = document.createElement('style')
                style.textContent = '[class*="z-[300]"], nextjs-portal { display: none !important }'
                document.head.append(style)
            })
        )
        const page = await context.newPage()
        const folder = join(values.out, screen.name)
        mkdirSync(folder, { recursive: true })
        const findings: Record<string, unknown> = {}
        for (const name of pages) {
            const address = name === 'home' ? '/' : name === 'missing' ? '/no-such-page' : `/${name}`
            await page.goto(`${origin}${address}`, { waitUntil: 'networkidle' })
            if (name === 'home') {
                await page.waitForSelector('canvas.opacity-100', { timeout: 60_000 })
                await page.waitForTimeout(1200)
                const shots = await homeShots(page)
                let index = 0
                for (const shot of shots) {
                    await page.evaluate(y => scrollTo(0, y), shot.y)
                    await page.waitForTimeout(shot.name === 'hero' ? 600 : 2500)
                    const file = `${String(index++).padStart(2, '0')}-${shot.name.replace(/[^a-z0-9~-]/gi, '')}.png`
                    await page.screenshot({ path: join(folder, file) })
                    const { boxes, overflowX, clipped } = await measure(page)
                    const under = await pictureUnderWords(page, boxes)
                    findings[`home/${file}`] = {
                        overlaps: overlaps(boxes),
                        overflowX,
                        clipped: clipped.map(box => `${box.layer}「${box.text}」`),
                        pictureUnderWords: Number(under.toFixed(3)),
                    }
                }
            } else {
                await page.waitForTimeout(500)
                await page.screenshot({ path: join(folder, `${name}.png`), fullPage: true })
                const { overflowX, clipped } = await measure(page)
                findings[name] = { overflowX, clipped: clipped.map(box => `${box.layer}「${box.text}」`) }
            }
        }
        report[screen.name] = findings
        await context.close()
        console.log(`${screen.name} ${screen.width}×${screen.height}`)
    }
} finally {
    await browser.close()
}
writeFileSync(join(values.out, 'report.json'), JSON.stringify(report, null, 2))
console.log(`wrote ${join(values.out, 'report.json')}`)
