import { pageMetadata } from '@/app/components/page-metadata'
import { Turntable } from '@/app/press-kit/turntable/turntable'

export const metadata = pageMetadata({
    title: 'Turntable · Darkgrade',
    description: 'The camera turning, as the home page’s moving link card draws it.',
    path: '/press-kit/turntable',
    index: false,
})

export default function TurntablePage() {
    return <Turntable />
}
