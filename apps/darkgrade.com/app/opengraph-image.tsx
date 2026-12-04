import { CARD_CONTENT_TYPE, CARD_SIZE_PIXELS, drawPageCard } from '@/app/components/page-card'

// The home page's link preview, and that of any page without a card of its own. The words for someone who cannot
// see it are `alt`: Next reads an opengraph-image.alt.txt only beside a picture file, not beside a drawn card.
export const alt = 'Darkgrade: run Sony, Canon and Nikon cameras from your computer'
export const size = CARD_SIZE_PIXELS
export const contentType = CARD_CONTENT_TYPE

export default function OpenGraphImage() {
    return drawPageCard({
        main: 'Shoot more. Edit less.',
        sub: 'Run your Sony, Canon or Nikon camera from your computer',
        path: '',
    })
}
