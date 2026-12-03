import { BRANDS } from '@/lib/brands'
import { icons, type LucideIcon } from 'lucide-react'

// Mintlify names icons the Font Awesome way; these are the Lucide drawings for the names that differ.
const ALIASES: Record<string, string> = {
    'magnifying-glass': 'search',
    'layer-group': 'layers',
    fire: 'flame',
    'fire-flame-curved': 'flame',
    gear: 'settings',
    gears: 'settings',
    bolt: 'zap',
    envelope: 'mail',
    'circle-info': 'info',
    'triangle-exclamation': 'triangle-alert',
    'circle-exclamation': 'circle-alert',
    'puzzle-piece': 'puzzle',
    cube: 'box',
    cubes: 'boxes',
    microchip: 'cpu',
    mobile: 'smartphone',
    'mobile-screen': 'smartphone',
    desktop: 'monitor',
    trash: 'trash-2',
    'trash-can': 'trash-2',
    sliders: 'sliders-horizontal',
    robot: 'bot',
    'wand-magic-sparkles': 'wand-sparkles',
    'wand-magic': 'wand',
    flask: 'flask-conical',
    comment: 'message-circle',
    comments: 'messages-square',
    question: 'circle-help',
    'circle-question': 'circle-help',
    'code-branch': 'git-branch',
    'code-merge': 'git-merge',
    'code-pull-request': 'git-pull-request',
    xmark: 'x',
    'circle-xmark': 'circle-x',
    'arrow-up-right-from-square': 'external-link',
    'up-right-from-square': 'external-link',
    'chart-simple': 'chart-column',
    'chart-bar': 'chart-column',
    'chart-pie': 'chart-pie',
    'file-lines': 'file-text',
    'file-code': 'file-code',
    house: 'house',
    'location-dot': 'map-pin',
    'paper-plane': 'send',
    'pen-to-square': 'square-pen',
    'floppy-disk': 'save',
    'right-left': 'arrow-left-right',
    'arrows-rotate': 'refresh-cw',
    rotate: 'rotate-cw',
    'shield-halved': 'shield',
    'user-group': 'users',
    'battery-full': 'battery-full',
    film: 'film',
    'circle-play': 'circle-play',
    images: 'images',
    'camera-retro': 'camera',
    aperture: 'aperture',
    'wave-square': 'activity',
    hashtag: 'hash',
    'list-ul': 'list',
    'list-ol': 'list-ordered',
    'book-open-reader': 'book-open',
    'diagram-project': 'workflow',
    sitemap: 'network',
    'hard-drive': 'hard-drive',
    'sd-card': 'memory-stick',
    'circle-nodes': 'share-2',
    'square-terminal': 'square-terminal',
    'clock-rotate-left': 'history',
}

const pascal = (name: string) => name.replace(/(^|-)([a-z0-9])/g, (_, __, c: string) => c.toUpperCase())

export function lucideFor(name: string): LucideIcon | undefined {
    const key = ALIASES[name] ?? name
    return (icons as Record<string, LucideIcon>)[pascal(key)]
}

/** An icon by Mintlify name: a brand mark, a Lucide drawing, or an image URL. */
export function Icon({ icon, size = 16, className }: { icon: string; size?: number; className?: string }) {
    if (/^(https?:|\/)/.test(icon)) return <img src={icon} alt="" width={size} height={size} className={className} />
    const brand = BRANDS[icon]
    if (brand)
        return (
            <svg viewBox={brand[0]} width={size} height={size} fill="currentColor" aria-hidden className={className}>
                <path d={brand[1]} />
            </svg>
        )
    const Drawing = lucideFor(icon) ?? icons.Circle
    return <Drawing size={size} strokeWidth={1.75} aria-hidden className={className} />
}
