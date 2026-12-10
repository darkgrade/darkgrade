import { CARD_CONTENT_TYPE, CARD_SIZE_PIXELS, drawPageCard } from '@/app/components/page-card'

export const alt = 'Pricing · Darkgrade'
export const size = CARD_SIZE_PIXELS
export const contentType = CARD_CONTENT_TYPE

export default function OpenGraphImage() {
    return drawPageCard({
        main: 'Pricing',
        sub: 'Camera control is free. The rest of Studio is one purchase, with thirty days to try it first',
        path: '/pricing',
    })
}
