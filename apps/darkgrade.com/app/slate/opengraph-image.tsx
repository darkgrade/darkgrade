import { CARD_CONTENT_TYPE, CARD_SIZE_PIXELS, drawPageCard } from '@/app/components/page-card'

export const alt = 'Darkgrade Slate: control a camera from TypeScript'
export const size = CARD_SIZE_PIXELS
export const contentType = CARD_CONTENT_TYPE

export default function OpenGraphImage() {
    return drawPageCard({
        main: 'Darkgrade Slate',
        sub: 'Control a Sony, Canon or Nikon camera from TypeScript',
        path: '/slate',
    })
}
