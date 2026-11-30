import { protocolAccess } from '@camera/protocol-session'
import type { Camera } from '@camera/index'
import type { SonyCamera, SonyPropertyState } from '@vendors/sony/sony-camera'
import { sonyCounterpartExposureProgram, sonyExposureProgramKind } from '@vendors/sony/exposure-program'
import { readSonyMovieCard } from '@vendors/sony/card-storage'
import { CameraConfirmationError, confirmCameraValue } from '@camera/confirmation'
import type { ModeStep } from '@vendors/generic/body-mode'

/**
 * Explicit recording preparation: photoVideoMode selects the camera-advertised movie counterpart of
 * the current program (`@vendors/sony/exposure-program`), the one photo/movie switch Slate has.
 */
export async function openSonyRecordingMode(camera: Camera) {
    if (await camera.getRecordingState() !== 'idle') throw new Error('Stop Sony recording before preparing movie mode')
    const before = (await camera.getCapabilities()).controls.photoVideoMode
    const original = before?.value
    if (original !== 'video' && (!before?.writable || !before.allowedValues?.includes('video')))
        throw new Error('Select Movie mode on the Sony camera; no corresponding writable movie mode was advertised')
    let changed = false
    const selectMode = async (requested: 'photo' | 'video') => {
        const before = (await camera.getCapabilities()).controls.photoVideoMode?.value
        try { await camera.setControl('photoVideoMode', requested) }
        catch (error) {
            protocolAccess(camera).driver.recordStateSnapshot('recording', 'failure')
            // Sony's shipped sample reconciles acknowledged, unapplied mode selections.
            // Generic writes stay single-attempt; only an unchanged, writable, idle mode
            // admits one extra idempotent selection. I/O errors and unknown outcomes stop.
            if (!(error instanceof CameraConfirmationError) || error.operation !== 'photoVideoMode' ||
                error.expected !== requested || error.observed !== before ||
                await camera.getRecordingState() !== 'idle') throw error
            const observed = (await camera.getCapabilities()).controls.photoVideoMode
            if (observed?.value !== before || !observed.enabled || !observed.writable ||
                !observed.allowedValues?.includes(requested)) throw error
            try { await camera.setControl('photoVideoMode', requested) }
            catch (second) {
                if (second instanceof Error && second.cause === undefined) second.cause = error
                throw second
            }
        }
    }
    const restore = async () => {
        if (!changed) return
        if (await camera.getRecordingState() !== 'idle')
            throw new Error('Sony recording is not confirmed stopped; preserve its movie mode')
        if ((await camera.getCapabilities()).controls.photoVideoMode?.value === 'photo') {
            changed = false
            return
        }
        // The a6700 reports idle before file finalization makes the mode writable.
        // Poll admission only; never retry a mode write after an uncertain response.
        await confirmCameraValue('photoVideoMode', 'writable after recording', async () => {
            if (await camera.getRecordingState() !== 'idle')
                throw new Error('Sony recording is not confirmed stopped; preserve its movie mode')
            const mode = (await camera.getCapabilities()).controls.photoVideoMode
            return mode?.enabled && mode.writable && mode.allowedValues?.includes('photo')
                ? 'writable after recording' : null
        }, 5000)
        await selectMode('photo')
        changed = false
    }
    try {
        if (original !== 'video') {
            // Retain restoration even when the write reaches the body but its readback fails.
            changed = true
            await selectMode('video')
        }
        const card = await readSonyMovieCard(camera)
        if (card.remainingMovieSeconds === 0) throw new Error('No movie recording time remains on the selected Sony memory card')
        return { restore }
    } catch (error) {
        try { await restore() }
        catch (cleanup) { throw new AggregateError([error, cleanup], 'Sony recording preparation and restoration failed') }
        throw error
    }
}

const SONY_EXPOSURE_PROGRAM_MODE = 0x500e
const SONY_STILL_MODES = ['Manual', 'Program Auto', 'Program', 'Still']

/** How long the body may take to show the still mode it was set to, and how often it is read meanwhile. */
const STILL_MODE_READBACK_MILLISECONDS = 2000
const STILL_MODE_POLL_MILLISECONDS = 100

/** Waits until the body's exposure program reads `target` (in place of a fixed half second). */
async function stillModeShown(driver: SonyCamera, target: unknown): Promise<void> {
    const deadline = Date.now() + STILL_MODE_READBACK_MILLISECONDS
    do {
        const mode = (await driver.refreshPropertyStates()).find(property => property.code === SONY_EXPOSURE_PROGRAM_MODE)
        if (mode?.value === target) return
        await new Promise(resolve => setTimeout(resolve, STILL_MODE_POLL_MILLISECONDS))
    } while (Date.now() < deadline)
    throw new Error(`Sony did not show ${String(target)} after it was selected for the photo`)
}

/**
 * What a photo needs from a body in a movie program: host priority where the session left the dial's
 * (an observe-only connection), then the program's photo counterpart (as photoVideoMode selects it),
 * else an advertised still mode, shown before the shutter; both are put back after. A body already in
 * a still program, or offering none, needs nothing.
 */
export function sonyStillMode(driver: SonyCamera): ModeStep[] {
    const priority = driver.registry.properties.PositionKeySetting
    let movieProgram: SonyPropertyState | undefined
    let claimed = false
    return [
        async () => {
            const states = await driver.refreshPropertyStates()
            const mode = states.find(property => property.code === SONY_EXPOSURE_PROGRAM_MODE)
            if (!mode || sonyExposureProgramKind(mode.value) !== 'video') return undefined
            movieProgram = mode
            // The still programs the body offers, and whether it takes a program write, follow host priority.
            if (states.find(property => property.code === priority.code)?.value !== 'CAMERA_PRIORITY') return undefined
            claimed = true
            return { apply: () => driver.set(priority, 'HOST_PRIORITY'), restore: () => driver.set(priority, 'CAMERA_PRIORITY') }
        },
        async () => {
            const mode = claimed
                ? (await driver.refreshPropertyStates()).find(property => property.code === SONY_EXPOSURE_PROGRAM_MODE)
                : movieProgram
            if (!mode || !movieProgram) return undefined
            const original = movieProgram.value
            const counterpart = sonyCounterpartExposureProgram(original)
            const target = mode.allowedValues?.find(value => value === counterpart) ??
                mode.allowedValues?.find(value => SONY_STILL_MODES.includes(String(value)))
            if (target === undefined) return undefined
            return {
                apply: async () => {
                    await driver.set(driver.registry.properties.ExposureProgramMode, String(target))
                    await stillModeShown(driver, target)
                },
                restore: async () => {
                    // The body disables the program control while it writes the photo to the card (darkgrade02's
                    // FX2, 2026-11-30: a card-only photo's restore met availability flag 2). Wait for it, bounded,
                    // then restore either way and let the camera's answer decide.
                    await driver.waitForPropertyEnabled(SONY_EXPOSURE_PROGRAM_MODE)
                    await driver.set(driver.registry.properties.ExposureProgramMode, String(original))
                },
            }
        },
    ]
}
