import type { UsbDevice } from './parsing.ts'
import { socketAbsent, uiSocket, unchanged, type Socket } from './replug-guards.ts'

// The power driver owns the finally that restores the two original handles. Errors from
// whileOff (including an expired walk or missing USB absence) must propagate through it.
export async function walkCycle(
    selector: string,
    pin: string | undefined,
    io: {
        inventory(): UsbDevice[]
        idle(): Promise<void>
        finalProof(before: Socket): Promise<void>
        active(): void
        restoreRequested(): boolean
        cycle(before: Socket, final: () => Promise<void>, whileOff: () => Promise<void>): Promise<void>
        wait(ms: number, predicate: () => boolean): Promise<boolean>
    }
) {
    const before = uiSocket(io.inventory(), selector, pin)
    await io.idle()
    io.active()
    await io.cycle(
        before,
        async () => {
            await io.finalProof(before)
            unchanged(before, uiSocket(io.inventory(), selector, pin))
            io.active()
            if (io.restoreRequested()) throw Error('Unexpected early reconnect request')
        },
        async () => {
            if (
                !(await io.wait(20000, () => {
                    io.active()
                    return socketAbsent(io.inventory(), before) && io.restoreRequested()
                }))
            )
                throw Error('Missing registry absence or walk reconnect prompt')
            console.log('Walk operator: confirmed absent', before.camera.entry)
        }
    )
    let entry: string | undefined
    if (
        !(await io.wait(12000, () => {
            io.active()
            const devices = io.inventory()
            if (!devices.some(d => before.belowSocket(d.bus, d.path))) return false
            const after = uiSocket(devices, selector, pin, true)
            unchanged(before, after, true)
            entry = after.camera.entry
            return true
        }))
    )
        throw Error('Restored but no new attachment')
    return { selector, from: before.camera.entry, to: entry, bus: before.camera.bus, path: before.camera.path }
}
