// instrumentation-client.js with a stand-in PostHog and browser: analytics start only after the page has loaded, with
// the same options as before, and a visit from an answer engine is tagged.
import { expect, mock, test } from 'bun:test'

type Options = Record<string, unknown> & { loaded: (client: unknown) => void }
const inits: { key: string; options: Options }[] = []
mock.module('posthog-js', () => ({
    default: { init: (key: string, options: Options) => inits.push({ key, options }) },
}))

test('PostHog loads after the load event and tags a visit from ChatGPT', async () => {
    const listeners: Record<string, () => void> = {}
    const idle: (() => Promise<void>)[] = []
    Object.assign(globalThis, {
        location: { search: '?utm_source=chatgpt.com' },
        document: { readyState: 'loading', referrer: '' },
        window: {
            addEventListener: (name: string, listener: () => void) => (listeners[name] = listener),
            requestIdleCallback: (callback: () => Promise<void>) => idle.push(callback),
        },
    })
    process.env.NEXT_PUBLIC_POSTHOG_KEY = 'phc_test'

    // @ts-expect-error a plain script with no types
    await import('../instrumentation-client.js')
    expect(inits).toEqual([])
    expect(idle).toEqual([])

    listeners.load()
    expect(idle).toHaveLength(1)
    await idle[0]()
    expect(inits).toHaveLength(1)
    const { key, options } = inits[0]
    expect(key).toBe('phc_test')
    expect(options).toMatchObject({
        defaults: '2025-11-30',
        autocapture: true,
        disable_session_recording: true,
        disable_surveys: true,
        capture_dead_clicks: false,
        capture_performance: { web_vitals: true },
    })
    const registered: unknown[] = []
    options.loaded({ register_for_session: (properties: unknown) => registered.push(properties) })
    expect(registered).toEqual([{ ai_referrer: 'chatgpt' }])
})
