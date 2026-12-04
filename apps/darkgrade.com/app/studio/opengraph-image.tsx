import { CARD_CONTENT_TYPE, CARD_SIZE_PIXELS, drawPageCard } from '@/app/components/page-card'

export const alt = 'Darkgrade Studio: tethered shooting and camera control on a Mac'
export const size = CARD_SIZE_PIXELS
export const contentType = CARD_CONTENT_TYPE

export default function OpenGraphImage() {
    return drawPageCard({
        main: 'Darkgrade Studio',
        sub: 'Tethered shooting and camera control on a Mac, for Sony, Canon and Nikon',
        path: '/studio',
    })
}
