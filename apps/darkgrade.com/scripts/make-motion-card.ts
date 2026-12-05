/**
 * A home page's moving link card: a site's own card, unchanged, with the intact camera from /press-kit/turntable
 * turning once in its right third. Written as an H.264 MP4 the way ghost.ai's plays in iMessage: 1200 × 630,
 * 24 frames a second, one seamless turn in 10 seconds, yuv420p, no sound, the index at the front. The still beside
 * it is the video's first frame, so nothing jumps when the video takes over. With this site's dev server up:
 *
 *   bun run motion-card -- --url http://localhost:3000                                   # darkgrade.com
 *   bun run motion-card -- --card http://localhost:3001/opengraph-image --out drkgrd.co/public
 *   bun run motion-card -- --card <kevinschaich.com>/opengraph.png --out <its apps/site/public> --name opengraph_motion
 */
import { chromium } from '@playwright/test'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

import { TURN_SECONDS, TURNTABLE_AREA } from '../app/press-kit/turntable/turntable'

const FRAMES_PER_SECOND = 24
const FRAME_COUNT = TURN_SECONDS * FRAMES_PER_SECOND
const here = dirname(fileURLToPath(import.meta.url))
const { values } = parseArgs({
    options: {
        /** This site, which draws the camera. */
        url: { type: 'string', default: 'http://localhost:3000' },
        /** The card the camera turns over: this site's own unless given. */
        card: { type: 'string' },
        /** The folder the video and still are written to, from this site's folder: its own public folder unless given. */
        out: { type: 'string', default: 'public' },
        name: { type: 'string', default: 'darkgrade_opengraph_motion' },
    },
})
const origin = values.url.replace(/\/$/, '')
const cardAddress = values.card ?? `${origin}/opengraph-image`
const folder = resolve(here, '..', values.out)
const VIDEO = join(folder, `${values.name}.mp4`)
const STILL = join(folder, `${values.name}.png`)
const work = mkdtempSync(join(tmpdir(), 'darkgrade-motion-card-'))

const card = await fetch(cardAddress)
if (!card.ok) throw new Error(`${cardAddress}: ${card.status}`)
writeFileSync(join(work, 'card.png'), Buffer.from(await card.arrayBuffer()))

const browser = await chromium.launch({ args: ['--use-angle=metal', '--enable-gpu'] })
try {
    const page = await browser.newPage({ viewport: { width: TURNTABLE_AREA.width, height: TURNTABLE_AREA.height } })
    await page.goto(`${origin}/press-kit/turntable`)
    await page.waitForSelector('canvas[data-ready]', { timeout: 120_000 })
    for (let frame = 0; frame < FRAME_COUNT; frame++) {
        const png = await page.evaluate(degrees => {
            window.drawTurntable?.(degrees)
            return document.querySelector('canvas')?.toDataURL('image/png') ?? ''
        }, (frame * 360) / FRAME_COUNT)
        writeFileSync(join(work, `turn-${String(frame).padStart(4, '0')}.png`), Buffer.from(png.split(',')[1] ?? '', 'base64'))
    }
} finally {
    await browser.close()
}

const composite =
    `[1:v]scale=${TURNTABLE_AREA.width}:${TURNTABLE_AREA.height}:flags=lanczos[turn];` +
    `[0:v][turn]overlay=${TURNTABLE_AREA.x}:${TURNTABLE_AREA.y}:shortest=1:format=rgb`
const inputs = [
    ...['-v', 'error', '-y'],
    ...['-loop', '1', '-framerate', String(FRAMES_PER_SECOND), '-i', join(work, 'card.png')],
    ...['-framerate', String(FRAMES_PER_SECOND), '-i', join(work, 'turn-%04d.png')],
]
const runs = [
    [
        ...inputs,
        ...['-filter_complex', `${composite},format=yuv420p[out]`, '-map', '[out]'],
        ...['-frames:v', String(FRAME_COUNT), '-an'],
        ...['-c:v', 'libx264', '-profile:v', 'high', '-preset', 'veryslow', '-crf', '28', '-tune', 'animation'],
        ...['-movflags', '+faststart', VIDEO],
    ],
    [...inputs, ...['-filter_complex', `${composite}[out]`, '-map', '[out]', '-frames:v', '1', STILL]],
].map(argumentList => spawnSync('ffmpeg', argumentList, { stdio: 'inherit' }).status)
rmSync(work, { recursive: true, force: true })
if (runs.some(status => status !== 0)) throw new Error('ffmpeg could not write the card')
for (const file of [VIDEO, STILL]) console.log(`${file}: ${Math.round(statSync(file).size / 1024)} KB`)
