// darkgrade.com's client, started only where Vercel gives it a key (not in local development), and only once the
// page has loaded: the library is fetched after the load event, so it never competes with the page's own content.

// An answer engine that sent the reader here, from the referrer or the utm_source it adds to links it cites.
const ANSWER_ENGINES = {
    'chatgpt.com': 'chatgpt',
    'chat.openai.com': 'chatgpt',
    'perplexity.ai': 'perplexity',
    'copilot.microsoft.com': 'copilot',
    'claude.ai': 'claude',
    'gemini.google.com': 'gemini',
}

function answerEngine() {
    const from = [new URLSearchParams(location.search).get('utm_source') ?? '']
    try {
        from.push(new URL(document.referrer).hostname)
    } catch {}
    for (const host of from) {
        const bare = host.toLowerCase().replace(/^www\./, '')
        for (const [domain, name] of Object.entries(ANSWER_ENGINES))
            if (bare === domain || bare.endsWith(`.${domain}`)) return name
    }
}

function start() {
    // Read now: the first pageview is sent as the library starts.
    const engine = answerEngine()
    void import('posthog-js').then(({ default: posthog }) => {
        posthog.init(process.env.NEXT_PUBLIC_POSTHOG_KEY, {
            api_host: process.env.NEXT_PUBLIC_POSTHOG_HOST,
            defaults: '2025-11-30',
            autocapture: true,
            disable_session_recording: true,
            disable_surveys: true,
            capture_dead_clicks: false,
            capture_performance: { web_vitals: true },
            // Every event of a visit that began at an answer engine carries which one.
            loaded: client => engine && client.register_for_session({ ai_referrer: engine }),
        })
    })
}

if (process.env.NEXT_PUBLIC_POSTHOG_KEY) {
    const idle = () =>
        window.requestIdleCallback ? requestIdleCallback(start, { timeout: 3000 }) : setTimeout(start, 1)
    if (document.readyState === 'complete') idle()
    else window.addEventListener('load', idle, { once: true })
}
