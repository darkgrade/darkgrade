/**
 * The home page's moving link card: the card `app/opengraph-image.tsx` draws, unchanged, with the intact camera
 * from /press-kit/turntable turning once in its right third. Written as an H.264 MP4 the way ghost.ai's plays in
 * iMessage: 1200 × 630, 24 frames a second, one seamless turn in 10 seconds, yuv420p, no sound, the index at the
 * front. The still beside it is the video's first frame, so nothing jumps when the video takes over. Both are
 * copied to drkgrd.co, which shares the same card. Run
 * `bun run motion-card` with the dev server up (`--url` if it is not on port 3000).
 */
import { chromium } from '@playwright/test'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

import { TURN_SECONDS, TURNTABLE_AREA } from '../app/press-kit/turntable/turntable'

const FRAMES_PER_SECOND = 24
const FRAME_COUNT = TURN_SECONDS * FRAMES_PER_SECOND
const here = dirname(fileURLToPath(import.meta.url))
const VIDEO = join(here, '../public/darkgrade_opengraph_motion.mp4')
const STILL = join(here, '../public/darkgrade_opengraph_motion.png')
/** drkgrd.co shares the same card, from copies in its own public folder. */
const COPIES = join(here, '../drkgrd.co/public')

const { values } = parseArgs({ options: { url: { type: 'string', default: 'http://localhost:3000' } } })
const origin = values.url.replace(/\/$/, '')
const work = mkdtempSync(join(tmpdir(), 'darkgrade-motion-card-'))

const card = await fetch(`${origin}/opengraph-image`)
if (!card.ok) throw new Error(`${origin}/opengraph-image: ${card.status}`)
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
for (const file of [VIDEO, STILL]) copyFileSync(file, join(COPIES, basename(file)))
for (const file of [VIDEO, STILL]) console.log(`${file}: ${Math.round(statSync(file).size / 1024)} KB`)
