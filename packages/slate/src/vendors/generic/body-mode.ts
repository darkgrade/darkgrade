import type { CameraInfo } from '@camera/driver'
import { CameraOutcomeUnknownError } from '@camera/errors'
import { messageOf } from '@vendors/generic/typed-failure'

/*
 * What Slate changes on a body and how it is put back. An operation that needs the body in another
 * mode (still mode for a photo, remote mode for a selector write, host priority for a destination)
 * holds it with `holdModes`, which a driver's `withMode` builds on; what outlives the operation
 * (the focus area a focus point switched) is kept by `FocusPointChanges` until resetFocusPoint or
 * disconnect puts it back with `restoreAll`.
 */

/** A mode an operation needs the body in, entered by the driver's `withMode` and left afterwards. */
export type BodyMode = 'still'

/** One temporary change an operation makes: applied before it runs, restored after it, whatever happened. */
export interface ModeChange {
    /** Makes the change. Its `restore` runs even when this fails: a write can reach the body before its answer is lost. */
    apply(): Promise<void>
    /** Puts the body back; it reads first where the change may not have happened. */
    restore(): Promise<void>
}

/**
 * A change, or the read that decides it once the changes before it hold (a mode the body offers only
 * under host priority). Undefined: nothing needs changing.
 */
export type ModeStep = ModeChange | (() => Promise<ModeChange | undefined>)

/** How a failed restoration is reported: every restore failure, and the operation's own failure when it failed. */
export type RestorationFailure = (errors: unknown[], failure: { error: unknown } | undefined) => unknown

/**
 * Applies each change in order (deciding a lazy one when its turn comes), runs `action`, then restores
 * every change it began, last first, each one even when another fails. When every restore succeeds the action's own failure is rethrown unchanged.
 * Otherwise `label` names what was being put back (`Sony movie mode`), or `report` builds the error.
 */
export async function holdModes<Result>(
    steps: readonly ModeStep[],
    action: () => Promise<Result>,
    label: string,
    report: RestorationFailure = (errors, failure) => restorationFailure(label, errors, failure)
): Promise<Result> {
    const begun: ModeChange[] = []
    let failure: { error: unknown } | undefined
    try {
        for (const step of steps) {
            const change = typeof step === 'function' ? await step() : step
            if (!change) continue
            begun.unshift(change)
            await change.apply()
        }
        return await action()
    } catch (error) {
        failure = { error }
        throw error
    } finally {
        const errors = await failuresOf(begun.map(change => () => change.restore()))
        if (errors.length) throw report(errors, failure)
    }
}

/** One restore failure alone is itself; anything more is one AggregateError that says what failed. */
export function restorationFailure(label: string, errors: unknown[], failure: { error: unknown } | undefined): unknown {
    if (!failure && errors.length === 1) return errors[0]
    const restoring = `restoring ${label}: ${errors.map(String).join('; ')}`
    return new AggregateError(
        [...(failure ? [failure.error] : []), ...errors],
        failure ? `${String(failure.error)}; ${restoring}` : restoring
    )
}

/** Runs every step even when one fails; resolves to what failed, in order. */
async function failuresOf(steps: readonly (() => Promise<void>)[]): Promise<unknown[]> {
    const failures: unknown[] = []
    for (const step of steps) {
        try {
            await step()
        } catch (error) {
            failures.push(error)
        }
    }
    return failures
}

/** Runs every restoration step even when one fails; reports all failures together. */
export async function restoreAll(operation: string, steps: (() => Promise<void>)[]): Promise<void> {
    const failures = await failuresOf(steps)
    if (failures.length === 1) throw failures[0]
    if (failures.length) throw new CameraOutcomeUnknownError(operation, failures.map(messageOf).join('; '))
}

/** One setting a focus point changed: the value it replaced and the value it left on the body. */
interface FocusPointChange {
    original: string
    placed: string
}

type Changes = Map<string, FocusPointChange>

/** Each body's changes, by make, model and serial number, for the life of the process. */
const changesByBody = new Map<string, Changes>()

/**
 * What setFocusPoint changed so the point could be placed (the focus area it switched from, the
 * subject detection it paused), so resetFocusPoint and disconnect can put it back. The record belongs
 * to the body, not the session or the Camera object: once the body has been identified by its serial
 * number, a later session or a new Camera on the same body (a host that opens one per call, or a
 * session that ended without a clean disconnect) still finds it. A change is undone only while the
 * body still shows the value Slate left, so anything chosen on the camera or with a setter since stays.
 */
export class FocusPointChanges {
    #changes: Changes = new Map()

    /** Joins this body's record; a body without a serial number keeps its record on this object only. */
    identify(info: Pick<CameraInfo, 'manufacturer' | 'model' | 'serialNumber'>): void {
        if (!info.serialNumber) return
        const key = `${info.manufacturer}\u0000${info.model}\u0000${info.serialNumber}`
        const shared = changesByBody.get(key) ?? new Map()
        if (shared === this.#changes) return
        for (const [setting, change] of this.#changes)
            shared.set(setting, { original: shared.get(setting)?.original ?? change.original, placed: change.placed })
        changesByBody.set(key, shared)
        this.#changes = shared
    }

    /**
     * Records that `setting` went from `from` to `placed`. Where `from` is what an earlier change left,
     * the value from before that change is the one kept.
     */
    changed(setting: string, from: string, placed: string): void {
        const earlier = this.#changes.get(setting)
        this.#changes.set(setting, { original: earlier?.placed === from ? earlier.original : from, placed })
    }

    /** Drops a change: the setting was chosen since, so it is no longer Slate's to undo. */
    forget(setting: string): void {
        this.#changes.delete(setting)
    }

    get empty(): boolean {
        return this.#changes.size === 0
    }

    /**
     * The steps that put each changed setting back, in the order the changes were made, where the body still shows
     * the value Slate left. A change is dropped before its write, so a failed write is never repeated.
     */
    restoreSteps(
        read: (setting: string) => Promise<string | undefined>,
        write: (setting: string, value: string) => Promise<void>
    ): (() => Promise<void>)[] {
        return [...this.#changes.entries()].map(([setting, { original, placed }]) => async () => {
            this.#changes.delete(setting)
            if ((await read(setting)) === placed) await write(setting, original)
        })
    }
}
