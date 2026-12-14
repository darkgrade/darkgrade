/** Start on the dummy battery first. A zero-draw supply can require a longer discharge. */
export async function startOnExternalPower(
    power: {
        usb: (on: boolean) => Promise<unknown>
        hdmi?: (on: boolean) => Promise<unknown>
        supply: (on: boolean) => Promise<unknown>
    },
    wait: (milliseconds: number) => Promise<void>,
    holdMilliseconds: number,
    startup?: { keepHdmi: boolean; usbDelayMs: number }
) {
    const restore = new Set<(on: boolean) => Promise<unknown>>()
    try {
        for (const switchPower of [power.usb, power.hdmi, power.supply]) {
            if (!switchPower || (startup?.keepHdmi && switchPower === power.hdmi)) continue
            restore.add(switchPower)
            await switchPower(false)
        }
        await wait(holdMilliseconds)
        for (const [enable, delay] of [
            [power.supply, startup?.usbDelayMs ?? 10000],
            [power.usb, 3000],
            [power.hdmi, 0],
        ] as const) {
            if (!enable || !restore.has(enable)) continue
            await enable(true)
            restore.delete(enable)
            if (delay) await wait(delay)
        }
    } catch (error) {
        const failures = [error]
        for (const enable of [power.supply, power.usb, power.hdmi]) {
            if (!enable || !restore.has(enable)) continue
            try {
                await enable(true)
            } catch (restoreError) {
                failures.push(restoreError)
            }
        }
        throw new AggregateError(failures, failures.map(String).join(', '))
    }
}
