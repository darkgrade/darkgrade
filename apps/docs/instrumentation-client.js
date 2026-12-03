import posthog from 'posthog-js'

// darkgrade.com's client, started only where Vercel gives it a key (not in local development).
if (process.env.NEXT_PUBLIC_POSTHOG_KEY)
    posthog.init(process.env.NEXT_PUBLIC_POSTHOG_KEY, {
        api_host: process.env.NEXT_PUBLIC_POSTHOG_HOST,
        defaults: '2025-11-30',
        autocapture: true,
        disable_session_recording: true,
        disable_surveys: true,
        capture_dead_clicks: false,
    })
