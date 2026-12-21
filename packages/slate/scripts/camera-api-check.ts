/**
 * Calls every public Camera method once on every attached camera, in parallel, through the library only.
 * Usage: bun run --cwd packages/slate camera:api-check [-- --only sony|canon|nikon]
 * Rules: "Tests and real cameras" in AGENTS.md
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { isNumericControl, type CameraCapabilities, type CameraControlState } from '@camera/controls'
import { Camera } from '@camera/index'
import { typedSettingIds } from '@camera/settings/typed-settings'
import { killMacCameraDaemons } from '@transport/usb/macos-camera-daemons'
import { vendorTable } from '@vendors/vendors'
import { checkCameraMedia } from './check-camera-media'

type Outcome = 'pass' | 'unsupported' | 'read-only' | 'fail'
interface Step { step: string; outcome: Outcome; milliseconds: number; detail: string }

/** The vendors with a driver of their own, by the vendor table's make ('sony', 'canon', 'nikon'). */
const VENDORS: Record<number, string> = Object.fromEntries(
    vendorTable.filter(vendor => vendor.driver === 'dedicated').map(vendor => [vendor.vendorId, vendor.make.toLowerCase()])
)
const STEP_TIMEOUT_MILLISECONDS = 30_000
const only = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] : undefined

const pause = (milliseconds: number) => new Promise(resolve => setTimeout(resolve, milliseconds))
const capitalized = (id: string) => id[0].toUpperCase() + id.slice(1)
const describe = (value: unknown) => {
    if (value instanceof Uint8Array) return `${value.byteLength} bytes`
    const text = JSON.stringify(value, (_key, item) => (item instanceof Uint8Array ? `${item.byteLength} bytes` : item))
    return text === undefined ? '' : text.length > 160 ? `${text.slice(0, 157)}...` : text
}


/** A value to write that differs from the current one: another advertised choice, or an end of a number setting's range. */
function otherValue(id: string, control: CameraControlState): string | number | undefined {
    const choice = control.allowedValues?.find(value => value !== control.value)
    if (choice !== undefined || !isNumericControl(id) || !control.range) return choice
    return Number(control.value) === control.range.minimum ? control.range.maximum : control.range.minimum
}

async function checkCamera(device: Awaited<ReturnType<typeof Camera.discover>>[number]) {
    const vendor = VENDORS[device.vendorId]
    const camera = new Camera({
        device: { usb: { filters: [{ vendorId: device.vendorId, productId: device.productId, serialNumber: device.serialNumber }] } },
    })
    const result = await checkCameraApi(async () => {
        await camera.connect()
        return camera
    })
    return { vendor, model: device.model, serialNumber: device.serialNumber, ...result }
}

/** Use the same checks with a leased Wi-Fi session. The caller owns pairing and initial identity checks. */
export async function checkCameraApi(connect: () => Promise<Camera>, sessionTimeout = STEP_TIMEOUT_MILLISECONDS) {
    const steps: Step[] = []
    const operations = () => latestCapabilities?.operations ?? {}
    let latestCapabilities: Awaited<ReturnType<Camera['getCapabilities']>> | undefined

    async function step<Result>(name: string, run: () => Promise<Result>, operation?: string, timeout = STEP_TIMEOUT_MILLISECONDS): Promise<Result | undefined> {
        const started = performance.now()
        try {
            const result = await Promise.race([
                run(),
                pause(timeout).then(() => { throw new Error(`timed out after ${timeout / 1000} s`) }),
            ])
            steps.push({ step: name, outcome: 'pass', milliseconds: Math.round(performance.now() - started), detail: name === 'connect' ? '' : describe(result) })
            return result as Result
        } catch (error) {
            const unsupported = error instanceof Error && error.name === 'CameraUnsupportedError'
            // "getLiveViewFrame.overlay" is an option of an operation: getCapabilities reports it under options.
            const [operationName, option] = operation?.split('.') ?? []
            const availability = operationName ? operations()[operationName as keyof ReturnType<typeof operations>] : undefined
            const advertised = (option ? availability?.options?.[option] : availability)?.supported === true
            steps.push({
                step: name,
                outcome: unsupported && !advertised ? 'unsupported' : 'fail',
                milliseconds: Math.round(performance.now() - started),
                detail: `${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}${unsupported && advertised ? ' (getCapabilities said supported)' : ''}`,
            })
            return undefined
        }
    }

    const started = performance.now()
    const settingsChanged: unknown[] = []
    const mediaAdded: unknown[] = []
    const onSettingsChanged = (event: unknown) => settingsChanged.push(event)
    const onMediaAdded = (event: unknown) => mediaAdded.push(event)

    const camera = await step('connect', connect)
    if (!camera) return { seconds: (performance.now() - started) / 1000, steps }
    await step('getInfo', () => camera.getInfo())
    latestCapabilities = await step('getCapabilities', () => camera.getCapabilities())
    await step('on settingsChanged + mediaAdded', async () => {
        camera.on('settingsChanged', onSettingsChanged)
        camera.on('mediaAdded', onMediaAdded)
    })

    const methods = camera as unknown as Record<string, (value?: unknown) => Promise<unknown>>
    const ordered = [...typedSettingIds].sort((left, right) => Number(left === 'photoVideoMode') - Number(right === 'photoVideoMode'))
    for (const id of ordered) {
        const control = latestCapabilities?.controls[id as keyof typeof latestCapabilities.controls]
        await step(`get${capitalized(id)}`, () => methods[`get${capitalized(id)}`]())
        if (!control) continue
        const choice = otherValue(id, control)
        if (!control.writable || choice === undefined) {
            steps.push({ step: `set${capitalized(id)}`, outcome: 'read-only', milliseconds: 0, detail: control.writable ? 'only one choice' : 'not writable now' })
            continue
        }
        const written = await step(`set${capitalized(id)} ${choice}`, () => methods[`set${capitalized(id)}`](choice))
        const original = isNumericControl(id) ? Number(control.value) : control.value
        if (written !== undefined) await step(`setControl ${id} back to ${control.value}`, () => camera.setControl(id as never, original as never))
        // A failed setter may still have written (a readback its typed reader could not name): put the
        // original back through setControl, which needs no typed name, and record whether it took.
        else {
            const now = (await camera.getCapabilities().catch(() => undefined))?.controls[id as keyof CameraCapabilities['controls']]
            if (now && now.value !== control.value)
                await step(`setControl ${id} back to ${control.value} after the failed write`, async () => {
                    const restored = await camera.setControl(id as never, original as never)
                    if (restored.value !== control.value) throw new Error(`${id} reads ${restored.value}, not ${control.value}`)
                    return restored.value
                })
        }
    }

    await step('autofocus', () => camera.autofocus(), 'autofocus')
    await step('setFocusPoint 0.5 0.5', () => camera.setFocusPoint(0.5, 0.5), 'setFocusPoint')
    await step('resetFocusPoint', () => camera.resetFocusPoint(), 'resetFocusPoint')
    await step('nudgeFocus near small', () => camera.nudgeFocus('near', 'small'), 'nudgeFocus')
    const focalLength = latestCapabilities?.lens?.focalLengthMillimetres
    await step(`zoomTo ${focalLength ?? 35}`, () => camera.zoomTo(focalLength ?? 35), 'zoomTo')
    await step('startZoom in slow', () => camera.startZoom('in', { speed: 'slow' }), 'startZoom')
    await step('stopZoom', () => camera.stopZoom(), 'stopZoom')
    await step('getLiveViewFrame', () => camera.getLiveViewFrame(), 'getLiveViewFrame')
    await step('getLiveViewFrame overlay', () => camera.getLiveViewFrame({ overlay: true }), 'getLiveViewFrame.overlay')

    await checkCameraMedia(camera, step)

    await step('getBattery', () => camera.getBattery(), 'getBattery')
    await step('getOverheating', () => camera.getOverheating(), 'getOverheating')
    await step('setClock', () => camera.setClock(), 'setClock')
    steps.push({
        step: 'events delivered',
        outcome: mediaAdded.length > 0 ? 'pass' : 'fail',
        milliseconds: 0,
        detail: `settingsChanged ${settingsChanged.length}, mediaAdded ${mediaAdded.length}`,
    })
    await step('off settingsChanged + mediaAdded', async () => {
        camera.off('settingsChanged', onSettingsChanged)
        camera.off('mediaAdded', onMediaAdded)
    })
    await step('recover', async () => {
        const report = await camera.recover()
        if (!report.recovered) throw new Error(JSON.stringify(report.steps))
        return report
    }, undefined, sessionTimeout)
    await step('connect after recover', () => camera.connect(), undefined, sessionTimeout)
    await step('disconnect', () => camera.disconnect())

    return { seconds: Math.round((performance.now() - started) / 100) / 10, steps }
}

if (import.meta.main) await main()

async function main() {
    const daemons = setInterval(() => void killMacCameraDaemons(), 1_000)
    await killMacCameraDaemons()
    const discovered = (await Camera.discover()).filter(device => VENDORS[device.vendorId] && (!only || VENDORS[device.vendorId] === only))
    console.log(`Checking ${discovered.map(device => `${VENDORS[device.vendorId]} ${device.model ?? ''}`.trim()).join(', ') || 'no cameras'}`)
    const results = await Promise.all(discovered.map(checkCamera))
    clearInterval(daemons)

    for (const result of results) {
        const count = (outcome: Outcome) => result.steps.filter(step => step.outcome === outcome).length
        console.log(`\n== ${result.vendor} ${result.model ?? ''}: ${result.seconds} s · pass ${count('pass')} · unsupported ${count('unsupported')} · read-only ${count('read-only')} · fail ${count('fail')}`)
        for (const step of result.steps) {
            if (step.outcome === 'pass') continue
            console.log(`  ${step.outcome.padEnd(11)} ${step.step}: ${step.detail}`)
        }
    }
    // Keep the last result of every camera not checked this time, so --only or an asleep body loses nothing.
    const resultsPath = '/tmp/camera-api-check.json'
    const earlier = existsSync(resultsPath) ? (JSON.parse(readFileSync(resultsPath, 'utf8')) as { serialNumber?: string; vendor?: string }[]) : []
    const checkedAt = new Date().toISOString()
    const kept = earlier.filter(result => !results.some(checked => checked.vendor === result.vendor && checked.serialNumber === result.serialNumber))
    writeFileSync(resultsPath, JSON.stringify([...kept, ...results.map(result => ({ ...result, checkedAt }))], null, 2))
    console.log('\nFull results: /tmp/camera-api-check.json')
    process.exit(results.some(result => result.steps.some(step => step.outcome === 'fail')) ? 1 : 0)
}
