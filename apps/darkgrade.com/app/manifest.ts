import type { MetadataRoute } from 'next'

/** The web app manifest: what names and icons the site when someone adds it to a home screen. */
export default function manifest(): MetadataRoute.Manifest {
    return {
        name: 'Darkgrade',
        short_name: 'Darkgrade',
        start_url: '/',
        display: 'browser',
        theme_color: '#0A0A0B',
        background_color: '#0A0A0B',
        icons: [
            { src: '/android-chrome-192x192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
            { src: '/android-chrome-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
        ],
    }
}
