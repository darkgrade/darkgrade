// Analytics start after the page has loaded and the browser is idle: PostHog is this site's second-largest script, and
// loading it before hydration delayed the first screen. Web vitals are still measured (the browser buffers them).

/** Answer engines that send visitors here, by the host of the referring page or the utm_source they add. */
const AI_REFERRERS = {
    chatgpt: ['chatgpt.com', 'chat.openai.com'],
    perplexity: ['perplexity.ai'],
    copilot: ['copilot.microsoft.com'],
    claude: ['claude.ai'],
    gemini: ['gemini.google.com'],
}

/** The answer engine this visit came from, if any. Read at once: the landing address changes as the visitor moves. */
function aiReferrer() {
    const hosts = [new URLSearchParams(location.search).get('utm_source') ?? '']
    try {
        hosts.push(new URL(document.referrer).hostname)
    } catch {
        // No referring page.
    }
    const from = host => hosts.some(seen => seen === host || seen.endsWith(`.${host}`))
    return Object.keys(AI_REFERRERS).find(name => AI_REFERRERS[name].some(from))
}

const referrer = aiReferrer()

async function start() {
    const { default: posthog } = await import('posthog-js')
    posthog.init(process.env.NEXT_PUBLIC_POSTHOG_KEY, {
        api_host: process.env.NEXT_PUBLIC_POSTHOG_HOST,
        defaults: '2025-11-30',
        autocapture: true,
        disable_session_recording: true,
        disable_surveys: true,
        capture_dead_clicks: false,
        capture_performance: { web_vitals: true },
        // Before the first pageview is sent, so every pageview of the visit carries it.
        loaded: client => referrer && client.register_for_session({ ai_referrer: referrer }),
    })
}

const whenIdle = () =>
    window.requestIdleCallback ? window.requestIdleCallback(start, { timeout: 4000 }) : setTimeout(start, 1)

if (process.env.NEXT_PUBLIC_POSTHOG_KEY) {
    if (document.readyState === 'complete') whenIdle()
    else window.addEventListener('load', whenIdle, { once: true })
}
