import { CARD_CONTENT_TYPE, CARD_SIZE_PIXELS, drawPageCard } from '@/app/components/page-card'

export const alt = 'Darkgrade CLI: control a camera from the command line'
export const size = CARD_SIZE_PIXELS
export const contentType = CARD_CONTENT_TYPE

export default function OpenGraphImage() {
    return drawPageCard({
        main: 'Darkgrade CLI',
        sub: 'Control a Sony, Canon or Nikon camera from the command line',
        path: '/cli',
    })
}
