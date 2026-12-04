import { pageProbe } from './studio-probe'
import { walkStudio } from './studio-walk'
import { _electron as electron, test } from '@playwright/test'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'

const studioDirectory = resolve(import.meta.dirname, '..')
const camera = process.env.DARKGRADE_CAMERA ?? 'attached-camera'
const screenshotDirectory = join(import.meta.dirname, 'results', camera.replace(/[^a-z0-9]+/gi, '-'))

test(`Studio feature walk (${camera})`, async () => {
    if (!process.env.DARKGRADE_CAMERA_LEASE)
        throw new Error('Run the walk through the camera lease: bun run --cwd apps/studio e2e (see "Studio" in AGENTS.md)')
    const main = join(studioDirectory, 'out/main/index.js')
    if (!existsSync(main)) throw new Error(`${main} is missing; build Studio first with bun run --cwd apps/studio build`)
    const executablePath = createRequire(join(studioDirectory, 'package.json'))('electron')
    if (typeof executablePath !== 'string') throw new Error('The electron package did not resolve to an executable path')

    // In the background unless told otherwise, also when Playwright is run directly: see run-each-camera.ts.
    const environment = { ...definedEnvironment(), STUDIO_E2E_BACKGROUND: process.env.STUDIO_E2E_BACKGROUND ?? '1' }
    const application = await electron.launch({ executablePath, args: [main], cwd: studioDirectory, env: environment })
    try {
        const page = await application.firstWindow()
        await walkStudio({
            probe: await pageProbe(page),
            page,
            screenshotDirectory,
            connectTimeoutMilliseconds: 90000,
            includeVisionOverlays: process.env.DARKGRADE_E2E_VISION === '1',
            background: environment.STUDIO_E2E_BACKGROUND === '1',
            application,
        })
    } finally {
        // Quit as a person does, so Studio stops live view and closes the camera's session (its before-quit waits up
        // to 15 s). A forced close mid-transfer leaves a Canon body waiting in its transaction until power-cycled.
        // Never throw here: an app that already exited must not hide the step that failed.
        const child = (() => {
            try {
                return application.process()
            } catch {
                return undefined
            }
        })()
        if (child && child.exitCode === null && child.signalCode === null) {
            const exited = new Promise<boolean>(resolve => child.once('exit', () => resolve(true)))
            await application.evaluate(({ app }) => app.quit()).catch(() => {})
            const quit = await Promise.race([exited, new Promise<boolean>(resolve => setTimeout(() => resolve(false), 25000))])
            if (!quit) await application.close().catch(() => {})
        }
    }
})

function definedEnvironment(): Record<string, string> {
    return Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined))
}
