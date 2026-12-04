import { inspectorRows, isOnOffControl, type InspectorGroup } from '@shared/inspector-rows'
import type { CameraControls, CameraState, FileEntry, Preferences } from '@shared/ipc'
import type { ShortcutActionId } from '@shared/shortcuts'
import type { StudioProbe } from './studio-probe'
import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import { extname, join } from 'node:path'

export interface WalkOptions {
    probe: StudioProbe
    /** Absent for the fake: every step after the connection needs Studio's window. */
    page: Page | undefined
    screenshotDirectory: string
    connectTimeoutMilliseconds: number
    /** Also flip the vision overlays (Depth Pro, SAM 3), which can download their models first. */
    includeVisionOverlays: boolean
    /** The running Studio, to open Settings and use the application menu. */
    application?: ElectronApplication
    /** Studio was launched in the background (never shown or focused): steps that need its window in front are skipped. */
    background?: boolean
}

const pollMilliseconds = 250

async function waitFor<T>(description: string, timeoutMilliseconds: number, read: () => Promise<T | undefined>): Promise<T> {
    const deadline = Date.now() + timeoutMilliseconds
    for (;;) {
        const value = await read()
        if (value !== undefined) return value
        if (Date.now() > deadline) throw new Error(`Timed out after ${timeoutMilliseconds / 1000} s waiting for ${description}`)
        await new Promise(resolve => setTimeout(resolve, pollMilliseconds))
    }
}

function changedControls(before: CameraControls | null, after: CameraControls | null): string[] {
    if (!before || !after) return []
    return Object.entries(after)
        .filter(([name, control]) => control?.value !== before[name as keyof CameraControls]?.value)
        .map(([name, control]) => `${name}=${control?.value}`)
}

/**
 * Studio's feature list in order. Each step acts through the UI, checks what the UI shows and what the
 * camera reports back through Studio's main process, and saves a screenshot. Settings it changes are
 * restored; files it downloads to this Mac are removed again; nothing on the card is deleted.
 */
export async function walkStudio(options: WalkOptions): Promise<void> {
    const { probe } = options
    mkdirSync(options.screenshotDirectory, { recursive: true })
    let shotNumber = 0
    const requirePage = (): Page => {
        if (!options.page) throw new Error(`${probe.description} has no window to drive`)
        return options.page
    }
    const screenshot = async (name: string): Promise<void> => {
        shotNumber++
        const path = join(options.screenshotDirectory, `${String(shotNumber).padStart(2, '0')}-${name}.png`)
        await requirePage().screenshot({ path })
    }
    const expectNoCameraErrors = async (step: string, errorsBefore: number): Promise<void> => {
        const errors = (await probe.cameraErrors()).slice(errorsBefore)
        expect(errors.map(entry => entry.message), `camera errors during ${step}`).toEqual([])
    }
    const errorCount = async (): Promise<number> => (await probe.cameraErrors()).length

    const connected = await test.step('wait for the camera', () =>
        waitFor(`${probe.description} to report a connected camera`, options.connectTimeoutMilliseconds, async () => {
            const state = await probe.state()
            return state.connected ? state : undefined
        }).catch(error => {
            throw new Error(
                `${probe.description} did not report a connected camera` +
                    `${process.env.DARKGRADE_CAMERA ? ` (DARKGRADE_CAMERA=${process.env.DARKGRADE_CAMERA})` : ''}: ` +
                    `${error instanceof Error ? error.message : String(error)}`
            )
        })
    )
    const page = requirePage()
    const sidebar = page.getByRole('complementary', { name: 'Camera controls' })
    await screenshot(`connected-${connected.model ?? 'camera'}`)

    await test.step('battery and card readouts', async () => {
        const state = await probe.state()
        const pill = page.getByRole('button', { name: new RegExp(escapeRegularExpression(state.model ?? 'camera'), 'i') }).first()
        // The pill itself names the camera, its lens, the battery and, with several attached, how many.
        if (state.lens?.name) await expect(pill).toContainText(state.lens.name)
        if (state.battery?.percent != null) await expect(pill).toContainText(`${state.battery.percent}%`)
        if (state.cameras.length > 1) await expect(pill).toContainText(`${state.cameras.length} attached`)
        await pill.click()
        const detail = (term: string): Locator => page.locator('dt', { hasText: new RegExp(`^${term}$`) }).locator('xpath=following-sibling::dd[1]')
        await expect(detail('Connection')).toHaveText('USB')
        if (state.serial) await expect(detail('Serial')).toHaveText(state.serial.replace(/^0+(?=.)/, ''))
        await expect(detail('Live view')).toBeVisible()
        await expect(detail('Recording')).toBeVisible()
        // The cameras to choose from are listed only when there is more than one; the walk never switches body.
        const chooser = page.getByRole('radiogroup', { name: 'Camera to control' })
        if (state.cameras.length > 1) {
            await expect(chooser.getByRole('radio')).toHaveCount(state.cameras.length)
            await expect(chooser.getByRole('radio', { checked: true })).toHaveCount(1)
        } else await expect(chooser).toHaveCount(0)
        if (state.battery?.percent != null) await expect(detail('Battery')).toContainText(String(state.battery.percent))
        else await expect(detail('Battery')).toBeVisible()
        const digits = (text: string): string => text.replace(/\D/g, '')
        if (state.card?.remainingPhotos != null && (await detail('Photos left').count()) > 0)
            expect(digits(await detail('Photos left').innerText())).toBe(String(state.card.remainingPhotos))
        if (state.card?.remainingVideoSeconds != null) await expect(detail('Video left')).toBeVisible()
        await screenshot('readouts')
        if (state.osdOverlay !== null) {
            const display = page.locator('label', { hasText: 'Show camera display' }).getByRole('switch')
            for (const wanted of [!state.osdOverlay, state.osdOverlay]) {
                await display.click()
                await waitFor(`camera display ${wanted ? 'on' : 'off'}`, 10000, async () =>
                    (await probe.state()).osdOverlay === wanted ? true : undefined
                )
                if (wanted !== state.osdOverlay) await screenshot('camera-display')
            }
        }
        await page.keyboard.press('Escape')
    })

    /** The open setting menu: Studio shows one at a time (its trigger names no aria-controls). */
    const openMenu = () => page.locator('[role=listbox]:visible')
    /** Picks a choice in the open menu, once it has finished opening and the choice is scrolled into view. */
    const pick = async (_trigger: Locator, choice: string) => {
        const list = openMenu()
        await expect(list).toHaveCount(1)
        const option = list.getByRole('option', { name: choice, exact: true })
        await page.waitForTimeout(250)
        await option.scrollIntoViewIfNeeded()
        await expect(option).toBeInViewport()
        await option.click()
    }

    /** One titled section of the sidebar: Exposure, Colour, Focus, Lens, Recording, Card. */
    const section = (title: string): Locator =>
        sidebar.locator('section', { has: page.getByRole('heading', { name: title, exact: true }) })
    /** Opens every collapsed section (Card starts closed), so its rows and files can be reached. */
    const openSections = async (): Promise<void> => {
        const closed = sidebar.locator('header button[aria-expanded="false"]:has(h2)')
        for (let remaining = await closed.count(); remaining > 0; remaining--) await closed.first().click()
        await expect(closed).toHaveCount(0)
    }

    await test.step('every setting the camera reports has its row, in its section', async () => {
        await openSections()
        const { controls } = await probe.state()
        const sections: Record<InspectorGroup, string> = {
            exposure: 'Exposure',
            colour: 'Colour',
            focus: 'Focus',
            lens: 'Lens',
            photo: 'Recording',
            video: 'Recording',
        }
        for (const [group, title] of Object.entries(sections) as [InspectorGroup, string][]) {
            for (const row of inspectorRows(group, controls)) {
                const control = controls?.[row.name]
                const shown =
                    row.toggle && control && isOnOffControl(control)
                        ? section(title).locator('label', { hasText: row.label }).getByRole('switch')
                        : section(title).locator(`button[aria-label="${row.label}"]`)
                await expect(shown.first(), `${title} › ${row.label} (${row.name})`).toBeVisible()
            }
        }
        // White balance and Temperature sit under Colour now, not Exposure.
        for (const label of ['White balance', 'Temperature'])
            await expect(section('Exposure').locator(`button[aria-label="${label}"]`)).toHaveCount(0)
        if (inspectorRows('colour', controls).length === 0) await expect(section('Colour')).toHaveCount(0)
        await screenshot('sections')
    })

    await test.step('each setting row', async () => {
        const triggers = sidebar.locator('button[aria-haspopup]')
        const labels = await triggers.evaluateAll(elements => elements.map(element => element.getAttribute('aria-label') ?? ''))
        expect(labels.length, 'setting rows in the sidebar (selector out of date?)').toBeGreaterThan(0)
        for (const [index, label] of labels.entries()) {
            const trigger = triggers.nth(index)
            if (!(await trigger.isVisible()) || (await trigger.isDisabled())) continue
            const original = (await trigger.innerText()).trim()
            const before = await probe.state()
            await trigger.click()
            const opened = openMenu()
            await expect(opened, `${label}'s menu opened, and only it`).toHaveCount(1)
            const choices = (await opened.getByRole('option').allInnerTexts()).map(text => text.trim())
            // The choice next to the current one: a step a person would take (not 30″ from 1/50), and in view.
            const at = choices.indexOf(original)
            const choice = choices[at + 1] ?? choices[at - 1] ?? choices.find(text => text !== original)
            // A value the menu does not list (a dash, or one the camera reports but no longer offers) could not be put back.
            if (!choice || at < 0) {
                await page.keyboard.press('Escape')
                continue
            }
            const errorsBefore = await errorCount()
            await pick(trigger, choice)
            await expect(trigger, `${label} shows the confirmed value`).toHaveText(choice, { timeout: 15000 })
            const changes = await waitFor(`the camera to report a new ${label}`, 15000, async () => {
                const changed = changedControls(before.controls, (await probe.state()).controls)
                return changed.length > 0 ? changed : undefined
            })
            await screenshot(`setting-${label}`)
            await trigger.click()
            await pick(trigger, original)
            await expect(trigger, `${label} restored`).toHaveText(original, { timeout: 15000 })
            await waitFor(`${label} to read back as before (changed: ${changes.join(', ')})`, 15000, async () =>
                changedControls(before.controls, (await probe.state()).controls).length === 0 ? true : undefined
            )
            await expectNoCameraErrors(`setting ${label}`, errorsBefore)
        }
    })

    await test.step('click to focus, then Focus', async () => {
        const state = await probe.state()
        const errorsBefore = await errorCount()
        if (state.clickToFocus) {
            await page.getByRole('img', { name: 'Live view from the camera' }).click({ position: { x: 40, y: 40 } })
            await page.waitForTimeout(1500)
            await screenshot('click-to-focus')
        } else test.info().annotations.push({ type: 'skipped', description: 'the camera cannot place a focus point now' })
        await page.getByRole('button', { name: 'Autofocus' }).click()
        await page.waitForTimeout(1500)
        await screenshot('focus')
        // F is the window's own key for the same button.
        await expect(page.getByRole('button', { name: 'Autofocus' })).toBeEnabled({ timeout: 15000 })
        await page.keyboard.press('f')
        await page.waitForTimeout(1500)
        await expectNoCameraErrors('focus', errorsBefore)
    })

    const photo = await test.step('take photo', async () => {
        const before = new Set((await probe.files()).map(entry => entry.id))
        const errorsBefore = await errorCount()
        await page.getByRole('button', { name: 'Take photo' }).click()
        const added = await waitFor('a new photo on the card', 60000, async () =>
            (await probe.files()).find(entry => !before.has(entry.id) && entry.kind === 'photo')
        )
        await screenshot('photo')
        await expectNoCameraErrors('take photo', errorsBefore)
        return added
    })

    await test.step('record then stop', async () => {
        const before = new Set((await probe.files()).map(entry => entry.id))
        const errorsBefore = await errorCount()
        await page.getByRole('button', { name: 'Record video' }).click()
        try {
            await waitFor('the camera to report recording', 30000, async () =>
                (await probe.state()).recordingState === 'recording' ? true : undefined
            )
            await page.waitForTimeout(3000)
            await screenshot('recording')
        } finally {
            // Stop is never skipped: if anything above failed, the camera may still be recording.
            const stop = page.getByRole('button', { name: 'Stop recording' })
            if (await stop.isVisible()) await stop.click()
        }
        await waitFor('the camera to report idle', 60000, async () =>
            (await probe.state()).recordingState === 'idle' ? true : undefined
        )
        await waitFor('a new clip on the card', 60000, async () =>
            (await probe.files()).find(entry => !before.has(entry.id) && entry.kind === 'clip')
        )
        await screenshot('stopped')
        await expectNoCameraErrors('record then stop', errorsBefore)
    })

    await test.step('card browser: search, selection, thumbnail, preview and download', async () => {
        await openSections()
        await checkCardBrowser(page, await probe.state(), photo, screenshot)
    })

    await test.step('switches in the sidebar: settings and overlays', async () => {
        const switches = sidebar.getByRole('switch')
        const count = await switches.count()
        for (let index = 0; index < count; index++) {
            const overlaySwitch = switches.nth(index)
            const name = (await overlaySwitch.locator('xpath=ancestor::label[1]').innerText().catch(() => '')).trim() || `switch ${index + 1}`
            if (!options.includeVisionOverlays && /depth|sam/i.test(name)) continue
            if (!(await overlaySwitch.isVisible()) || (await overlaySwitch.isDisabled())) continue
            const original = await overlaySwitch.getAttribute('aria-checked')
            const errorsBefore = await errorCount()
            await overlaySwitch.click()
            // A camera setting's switch moves once the camera confirms it, which takes longer than a click.
            await expect(overlaySwitch, `${name} flipped`).not.toHaveAttribute('aria-checked', original ?? '', { timeout: 15000 })
            await page.waitForTimeout(1000)
            await screenshot(`switch-${name}`)
            await expect(overlaySwitch, `${name} can be put back`).toBeEnabled({ timeout: 15000 })
            await overlaySwitch.click()
            await expect(overlaySwitch, `${name} restored`).toHaveAttribute('aria-checked', original ?? '', { timeout: 15000 })
            await expectNoCameraErrors(`overlay ${name}`, errorsBefore)
        }
    })

    await test.step('every other control in the window', async () => {
        const exercised = await exerciseControls(page, 'window', screenshot, errorCount, expectNoCameraErrors)
        test.info().annotations.push({ type: 'window controls', description: exercised.join(' · ') })
    })

    if (options.application) {
        const application = options.application
        await test.step('application menu', async () => {
            const exercised = await exerciseMenu(application, page, probe, screenshot, errorCount, expectNoCameraErrors)
            test.info().annotations.push({ type: 'menu items', description: exercised.join(' · ') })
        })
        await test.step('Camera menu: each item presses its toolbar button', async () => {
            await checkCameraMenu(application, page, probe, screenshot, errorCount, expectNoCameraErrors, options.background === true)
        })
        await test.step('Settings window', async () => {
            const opened = application.waitForEvent('window')
            await clickMenuItem(application, ['Settings…'])
            const settings = await opened
            await settings.waitForLoadState('domcontentloaded')
            await settings.waitForTimeout(1000)
            const shot = async (name: string) => {
                shotNumber++
                await settings.screenshot({ path: join(options.screenshotDirectory, `${String(shotNumber).padStart(2, '0')}-settings-${name}.png`) })
            }
            await shot('opened')
            await checkShortcutSettings(settings, shot)
            const exercised = await exerciseControls(settings, 'settings', shot, errorCount, expectNoCameraErrors)
            test.info().annotations.push({ type: 'settings controls', description: exercised.join(' · ') })
            await settings.close()
        })
    }

    await test.step('disconnect, then reconnect', async () => {
        const state = await probe.state()
        await page.getByRole('button', { name: new RegExp(escapeRegularExpression(state.model ?? 'camera'), 'i') }).first().click()
        await page.getByRole('button', { name: 'Disconnect' }).click()
        await waitFor('Studio to report the camera disconnected', 30000, async () => ((await probe.state()).connected ? undefined : true))
        await screenshot('disconnected')
        const connect = page.getByRole('button', { name: /^Connect$/ }).first()
        // The pill's popover may have closed with the session; the pill reads "No camera" now.
        if (!(await connect.isVisible().catch(() => false))) await page.getByRole('button', { name: /No camera/ }).first().click()
        await connect.click()
        await waitFor('Studio to reconnect', 90000, async () => ((await probe.state()).connected ? true : undefined))
        await screenshot('reconnected')
    })
}

/**
 * Controls a walk must never press blind: they delete, send or end something that cannot be undone from here, copy
 * the card onto this Mac, or change a saved shortcut. Downloads and shortcuts have steps of their own.
 */
const NEVER_PRESS =
    /^(delete( shared data)?|withdraw|remove (email|address)|send|request|confirm|disconnect|quit|take photo|record video|stop recording|download|clear the .* shortcut|.* shortcut: (change it|record one))\b/i

/**
 * Presses every visible control in a window that the walk's own steps did not: buttons, switches, tabs, checkboxes
 * and radios, then sliders by keyboard. A switch or checkbox is pressed again to put it back; a popover or dialog it
 * opens is closed with Escape (a confirmation is cancelled, never accepted). Each control's press is checked for
 * camera errors and screenshotted. Returns the labels it pressed.
 */
async function exerciseControls(
    page: Page,
    where: string,
    screenshot: (name: string) => Promise<void>,
    errorCount: () => Promise<number>,
    expectNoCameraErrors: (step: string, errorsBefore: number) => Promise<void>
): Promise<string[]> {
    const pressed: string[] = []
    const seen = new Set<string>()
    const selector = 'button, [role=switch], [role=tab], [role=checkbox], [role=radio], [role=slider]'
    const label = (element: Locator) =>
        element.evaluate(node => (node.getAttribute('aria-label') || node.textContent || node.getAttribute('title') || '').trim().replace(/\s+/g, ' ').slice(0, 60))
    for (let pass = 0; pass < 3; pass++) {
        const controls = page.locator(selector)
        const count = await controls.count()
        let found = false
        for (let index = 0; index < count; index++) {
            const control = controls.nth(index)
            if (!(await control.isVisible().catch(() => false)) || (await control.isDisabled().catch(() => true))) continue
            const name = await label(control).catch(() => '')
            const role = (await control.getAttribute('role')) ?? (await control.evaluate(node => node.tagName.toLowerCase()))
            const key = `${role}:${name}`
            if (!name || seen.has(key) || NEVER_PRESS.test(name)) continue
            if ((await control.getAttribute('aria-haspopup')) && where === 'window') continue // setting menus: their own step
            // Choosing another attached body would move the whole walk onto it.
            if ((await control.locator('xpath=ancestor::*[@role="radiogroup"][@aria-label="Camera to control"]').count()) > 0) continue
            seen.add(key)
            found = true
            const errorsBefore = await errorCount()
            const checked = await control.getAttribute('aria-checked')
            if (role === 'slider') {
                await control.focus()
                await page.keyboard.press('ArrowRight')
                await page.keyboard.press('ArrowLeft')
            } else {
                await control.click({ timeout: 10000 }).catch(error => {
                    throw new Error(`${where}: pressing "${name}" failed: ${error instanceof Error ? error.message : String(error)}`)
                })
            }
            await page.waitForTimeout(800)
            await screenshot(`${where}-${name.replace(/[^a-z0-9]+/gi, '-').slice(0, 40)}`)
            if (checked !== null && role !== 'tab' && role !== 'radio' && (await control.isVisible().catch(() => false))) {
                await control.click({ timeout: 10000 })
                await expect(control, `${name} put back`).toHaveAttribute('aria-checked', checked)
            }
            const cancel = page.getByRole('alertdialog').getByRole('button', { name: /cancel/i })
            if (await cancel.isVisible().catch(() => false)) await cancel.click()
            await page.keyboard.press('Escape')
            await expectNoCameraErrors(`${where} control ${name}`, errorsBefore)
            pressed.push(name)
            break // the window may have changed: list its controls again
        }
        if (found) pass = -1 // keep going until a full pass finds nothing new
    }
    return pressed
}

/** Clicks a menu item by its labels from the top (['Settings…'] searches every menu). */
async function clickMenuItem(application: ElectronApplication, path: string[]): Promise<void> {
    const clicked = await application.evaluate(({ Menu, BrowserWindow }, labels) => {
        const find = (items: Electron.MenuItem[], depth: number): Electron.MenuItem | undefined => {
            for (const item of items) {
                if (item.label === labels[depth] || (labels.length === 1 && item.label === labels[0])) {
                    if (depth === labels.length - 1 || labels.length === 1) return item
                    if (item.submenu) return find(item.submenu.items, depth + 1)
                }
                if (labels.length === 1 && item.submenu) {
                    const inside = find(item.submenu.items, depth)
                    if (inside) return inside
                }
            }
        }
        const item = find(Menu.getApplicationMenu()?.items ?? [], 0)
        if (!item) return false
        item.click(undefined, BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0], undefined as never)
        return true
    }, path)
    if (!clicked) throw new Error(`No menu item ${path.join(' › ')}`)
}

/**
 * Uses each of Studio's own menu items (Developer Mode, the experimental decoder and USB transports, the vision
 * models and Depth Pro size, the view zoom and reload) and puts each back. macOS's own items (About, Hide, Quit,
 * Services) are left alone.
 */
async function exerciseMenu(
    application: ElectronApplication,
    page: Page,
    probe: StudioProbe,
    screenshot: (name: string) => Promise<void>,
    errorCount: () => Promise<number>,
    expectNoCameraErrors: (step: string, errorsBefore: number) => Promise<void>
): Promise<string[]> {
    const menu = await application.evaluate(({ Menu }) => {
        const walk = (items: Electron.MenuItem[], path: string[]): { path: string[]; type: string; checked: boolean; role?: string }[] =>
            items.flatMap(item => [
                ...(item.label && item.visible !== false && item.type !== 'separator' && !item.submenu
                    ? [{ path: [...path, item.label], type: item.type, checked: item.checked, role: item.role ?? undefined }]
                    : []),
                ...(item.submenu ? walk(item.submenu.items, [...path, item.label]) : []),
            ])
        return walk(Menu.getApplicationMenu()?.items ?? [], [])
    })
    const skip = /^(about|hide|hideothers|unhide|quit|services|close|minimize|zoom|front|togglefullscreen|toggledevtools|undo|redo|cut|copy|paste|pasteandmatchstyle|delete|selectall|startspeaking|stopspeaking)$/i
    const used: string[] = []
    for (const item of menu) {
        const name = item.path.join(' › ')
        if ((item.role && skip.test(item.role)) || item.path.at(-1) === 'Settings…') continue
        // The Camera menu fires the shutter and starts a recording: its own step presses each item and stops the take.
        if (item.path[0] === 'Camera') continue
        const errorsBefore = await errorCount()
        const radioGroupBefore = item.type === 'radio' ? menu.filter(other => other.type === 'radio' && other.path.slice(0, -1).join() === item.path.slice(0, -1).join() && other.checked)[0] : undefined
        await clickMenuItem(application, item.path)
        await page.waitForTimeout(item.role === 'reload' || /USB Transport/.test(name) ? 6000 : 1200)
        if (item.role === 'reload' || /USB Transport/.test(name))
            await waitFor(`Studio to be connected after ${name}`, 90000, async () => ((await probe.state()).connected ? true : undefined))
        await screenshot(`menu-${name.replace(/[^a-z0-9]+/gi, '-').slice(0, 40)}`)
        if (item.type === 'checkbox') await clickMenuItem(application, item.path) // put it back
        if (radioGroupBefore && radioGroupBefore.path.join() !== item.path.join()) {
            await clickMenuItem(application, radioGroupBefore.path)
            await page.waitForTimeout(/USB Transport/.test(name) ? 6000 : 1200)
            if (/USB Transport/.test(name)) await waitFor(`Studio to be connected after restoring ${name}`, 90000, async () => ((await probe.state()).connected ? true : undefined))
        }
        await expectNoCameraErrors(`menu ${name}`, errorsBefore)
        used.push(name)
    }
    return used
}

/** The notices Studio is showing now (a refused shortcut says why in one). */
const notice = (page: Page, text: string): Locator => page.getByText(text, { exact: true }).first()

/**
 * The Camera menu (Voice, Take Photo, Start or Stop Recording, Autofocus): each item presses its toolbar button, so
 * it does what the button does, and where the camera says the button is off it says why and does nothing.
 */
async function checkCameraMenu(
    application: ElectronApplication,
    page: Page,
    probe: StudioProbe,
    screenshot: (name: string) => Promise<void>,
    errorCount: () => Promise<number>,
    expectNoCameraErrors: (step: string, errorsBefore: number) => Promise<void>,
    background: boolean
): Promise<void> {
    const labels = await application.evaluate(({ Menu }) =>
        (Menu.getApplicationMenu()?.items.find(item => item.label === 'Camera')?.submenu?.items ?? []).map(item => item.label)
    )
    expect(labels).toEqual(['Voice', 'Take Photo', 'Start or Stop Recording', 'Autofocus'])
    const errorsBefore = await errorCount()
    /** The camera's own reason an action is off now, as its toolbar button shows it; null when it is on. */
    const refused = async (action: 'autofocus' | 'takePhoto' | 'startRecording'): Promise<string | null> => {
        const availability = (await probe.state()).actions?.[action]
        return availability && !availability.supported ? availability.reason : null
    }
    const ready = (label: string) => expect(page.getByRole('button', { name: label }), `${label} is on`).toBeEnabled({ timeout: 30000 })

    // Voice's item toggles the panel only while Studio's window has the keyboard: pressed with the window behind
    // another app and voice not set up, it opens the setup step instead, so a background walk leaves it out.
    if (background) test.info().annotations.push({ type: 'skipped', description: 'Camera › Voice toggle: needs Studio’s window in front' })
    else {
        const voicePanel = page.locator('#voice-panel')
        const voiceOpen = (await voicePanel.getAttribute('data-expanded')) === 'true'
        await clickMenuItem(application, ['Camera', 'Voice'])
        await expect(voicePanel).toHaveAttribute('data-expanded', String(!voiceOpen))
        await screenshot('camera-menu-voice')
        await clickMenuItem(application, ['Camera', 'Voice'])
        await expect(voicePanel).toHaveAttribute('data-expanded', String(voiceOpen))
    }

    const focusRefused = await refused('autofocus')
    if (focusRefused) {
        await clickMenuItem(application, ['Camera', 'Autofocus'])
        await expect(notice(page, focusRefused)).toBeVisible()
    } else {
        await ready('Autofocus')
        await clickMenuItem(application, ['Camera', 'Autofocus'])
        await page.waitForTimeout(1500)
    }

    const photoRefused = await refused('takePhoto')
    const photosBefore = new Set((await probe.files()).map(entry => entry.id))
    if (photoRefused) {
        await clickMenuItem(application, ['Camera', 'Take Photo'])
        await expect(notice(page, photoRefused)).toBeVisible()
    } else {
        await ready('Take photo')
        await clickMenuItem(application, ['Camera', 'Take Photo'])
        await waitFor('a new photo on the card from Camera › Take Photo', 60000, async () =>
            (await probe.files()).find(entry => !photosBefore.has(entry.id) && entry.kind === 'photo')
        )
    }
    await screenshot('camera-menu-photo')

    const recordRefused = await refused('startRecording')
    if (recordRefused) {
        await clickMenuItem(application, ['Camera', 'Start or Stop Recording'])
        await expect(notice(page, recordRefused)).toBeVisible()
        expect((await probe.state()).recording, 'a refused Record started nothing').toBe(false)
    } else {
        await ready('Record video')
        await clickMenuItem(application, ['Camera', 'Start or Stop Recording'])
        try {
            await waitFor('the camera to report recording from the Camera menu', 30000, async () =>
                (await probe.state()).recordingState === 'recording' ? true : undefined
            )
            await page.waitForTimeout(2000)
            await screenshot('camera-menu-recording')
        } finally {
            // Stop is never skipped: the same item stops the take, and the button is there if the item did not.
            if ((await probe.state()).recording) await clickMenuItem(application, ['Camera', 'Start or Stop Recording'])
            await waitFor('the camera to report idle after the Camera menu’s Stop', 60000, async () =>
                (await probe.state()).recordingState === 'idle' ? true : undefined
            ).catch(async error => {
                const stop = page.getByRole('button', { name: 'Stop recording' })
                if (await stop.isVisible()) await stop.click()
                throw error
            })
        }
    }
    await expectNoCameraErrors('Camera menu', errorsBefore)
}

/**
 * Settings › Shortcuts: a row per toolbar action; a combination typed into an empty one is saved and claimed, and
 * Clear empties it again. The saved shortcuts are put back exactly as they were, whatever happens.
 */
async function checkShortcutSettings(settings: Page, shot: (name: string) => Promise<void>): Promise<void> {
    const preferences = (): Promise<Preferences> =>
        settings.evaluate(async () => {
            const result = await window.studio.getPreferences()
            if (!result.ok) throw new Error(`getPreferences failed: ${result.error}`)
            return result.data
        })
    const original = (await preferences()).shortcuts
    const rows: Record<ShortcutActionId, string> = {
        voice: 'Voice',
        takePhoto: 'Take photo',
        record: 'Start or stop recording',
        autofocus: 'Autofocus',
    }
    for (const label of Object.values(rows))
        await expect(settings.getByRole('button', { name: new RegExp(`^${label} shortcut: (change it|record one)$`) })).toBeVisible()
    await shot('shortcuts')

    const free = (Object.keys(rows) as ShortcutActionId[]).find(id => original[id] === null)
    // Playwright's keyboard has no F13–F24, so the walk types a three-modifier combination, as Voice's default is.
    const letter = ['K', 'J', 'U', 'Y'].find(candidate => !Object.values(original).includes(`Control+Alt+Command+${candidate}`))
    if (!free || !letter) {
        test.info().annotations.push({ type: 'skipped', description: 'every shortcut is set already: none was recorded or cleared' })
        return
    }
    try {
        await settings.getByRole('button', { name: `${rows[free]} shortcut: record one` }).click()
        await expect(settings.getByRole('button', { name: `${rows[free]} shortcut: record one` })).toHaveText('Type shortcut…')
        await settings.keyboard.press(`Control+Alt+Meta+Key${letter}`)
        await expect(settings.getByRole('button', { name: `${rows[free]} shortcut: change it` })).toHaveText(`⌃⌥⌘${letter}`)
        await expect.poll(async () => (await preferences()).shortcuts[free]).toBe(`Control+Alt+Command+${letter}`)
        await shot('shortcut-recorded')
        await settings.getByRole('button', { name: `Clear the ${rows[free]} shortcut` }).click()
        await expect(settings.getByRole('button', { name: `${rows[free]} shortcut: record one` })).toHaveText('Record shortcut')
        await expect.poll(async () => (await preferences()).shortcuts[free]).toBeNull()
        // Escape leaves a shortcut as it was.
        await settings.getByRole('button', { name: `${rows[free]} shortcut: record one` }).click()
        await settings.keyboard.press('Escape')
        await expect(settings.getByRole('button', { name: `${rows[free]} shortcut: record one` })).toHaveText('Record shortcut')
    } finally {
        await settings.evaluate(async shortcuts => void (await window.studio.setPreferences({ shortcuts })), original)
    }
    expect((await preferences()).shortcuts).toEqual(original)
}

async function checkCardBrowser(
    page: Page,
    state: CameraState,
    photo: FileEntry,
    screenshot: (name: string) => Promise<void>
): Promise<void> {
    const list = page.getByRole('list', { name: 'Files on the card' })
    await expect(list).toBeVisible()
    await expect(page.getByRole('button', { name: 'Download all' })).toBeVisible()

    // Searching for the new photo leaves it alone in the list (the list draws only the rows in view).
    const search = page.getByRole('textbox', { name: 'Search the card' })
    await search.fill(photo.filename)
    const row = list.getByRole('listitem').filter({ hasText: photo.filename })
    await expect(row).toHaveCount(1)
    await expect(page.getByRole('button', { name: 'Download results' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Download all' })).toHaveCount(0)
    if (photo.previews.includes('thumbnail'))
        await expect
            .poll(() => row.locator('img').evaluateAll(images => images.some(image => image instanceof HTMLImageElement && image.naturalWidth > 0)), {
                message: `thumbnail of ${photo.filename}`,
                timeout: 20000,
            })
            .toBe(true)
    await screenshot('card-search')

    // Selecting it offers a download of the selection; Clear puts the selection away. Nothing is downloaded here.
    const checkbox = page.getByRole('checkbox', { name: `Select ${photo.filename}` })
    await checkbox.click()
    await expect(checkbox).toBeChecked()
    await expect(page.getByText(/^1 selected/)).toBeVisible()
    await expect(page.getByRole('button', { name: 'Download selected files' })).toBeVisible()
    await screenshot('card-selection')
    await page.getByRole('button', { name: 'Clear', exact: true }).click()
    await expect(checkbox).not.toBeChecked()
    await expect(page.getByRole('button', { name: 'Download selected files' })).toHaveCount(0)

    await page.getByRole('button', { name: `Preview ${photo.filename}` }).click()
    const close = page.getByRole('button', { name: 'Close preview' })
    await expect(close).toBeVisible()
    await expect(page.locator('[role=dialog] img, [role=dialog] video').first()).toBeVisible({ timeout: 30000 })
    await screenshot('preview')
    await close.click()

    // Studio never replaces a file: the capture already saved this name here, so the download is numbered
    // ("name (2).jpg"). The walk takes whichever copy appears, and removes only that one.
    const extension = extname(photo.filename)
    const stem = photo.filename.slice(0, photo.filename.length - extension.length)
    const copyName = new RegExp(`^${escapeRegularExpression(stem)}( \\(\\d+\\))?${escapeRegularExpression(extension)}$`)
    const copies = (): string[] => (existsSync(state.downloadDir) ? readdirSync(state.downloadDir).filter(name => copyName.test(name)) : [])
    const copiesBefore = new Set(copies())
    await page.getByRole('button', { name: `Download ${photo.filename}` }).click()
    const downloaded = await waitFor(`a new copy of ${photo.filename} in ${state.downloadDir} with ${photo.sizeBytes} bytes`, 120000, async () =>
        copies().find(name => !copiesBefore.has(name) && statSync(join(state.downloadDir, name)).size === photo.sizeBytes)
    )
    await screenshot('downloaded')
    // Only this Mac's copy, and only the one the walk made; the file on the card and earlier copies stay.
    rmSync(join(state.downloadDir, downloaded))

    await page.getByRole('button', { name: 'Clear search' }).click()
    await expect(search).toHaveValue('')
    await expect(page.getByRole('button', { name: 'Download all' })).toBeVisible()
}

function escapeRegularExpression(text: string): string {
    return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
