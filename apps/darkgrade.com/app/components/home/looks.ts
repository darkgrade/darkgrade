import type { ModelPiece } from '@/app/components/scenes/load-model'
import {
    Drawing,
    type HullMaterial,
    type LineMaterial,
    type ToneMaterial,
    lineMaterial,
    outlineMaterial,
    toneMaterial,
} from '@/app/components/scenes/materials'

/** The site's colours, for scenes that draw on its near-black page. */
export const PALETTE = {
    background: '#0a0a0b',
    panel: '#111113',
    cream: '#eae6dc',
    gold: '#f5cd8a',
    amber: '#f0ad55',
    red: '#e0483e',
    graphite: '#1b1b1e',
    steel: '#3a3a40',
} as const

/** How a look draws one part. */
export type Look = (piece: ModelPiece) => Drawing[]

function isGlass(piece: ModelPiece): boolean {
    return piece.surface === 'element' || piece.surface === 'glass'
}

export interface InkOptions {
    fillShadow?: string
    fillLight?: string
    line?: string
    lineOpacity?: number
    outline?: string
    outlineWidth?: number
    accent?: string
    rim?: string
    rimStrength?: number
}

/** The materials of the ink look, kept so a scene can change them as it runs. */
export interface InkMaterials {
    fill: ToneMaterial
    glassFill: ToneMaterial
    ink: LineMaterial
    accentInk: LineMaterial
    hull: HullMaterial
    look: Look
}

/** The house look: dark tonal fill, cream crease lines, a heavier outline, glass picked out in gold. */
export function inkMaterials(options: InkOptions = {}): InkMaterials {
    const accent = options.accent ?? PALETTE.gold
    const fill = toneMaterial(options.fillShadow ?? '#0b0b0d', options.fillLight ?? '#26262a', {
        rim: options.rim ?? PALETTE.cream,
        rimStrength: options.rimStrength ?? 0,
    })
    const glassFill = toneMaterial('#0b0b0d', '#1a1814', { rim: accent, rimStrength: 0.55, rimPower: 2.2 })
    const ink = lineMaterial(options.line ?? PALETTE.cream, options.lineOpacity ?? 0.62)
    const accentInk = lineMaterial(accent, 0.9)
    const hull = outlineMaterial(options.outline ?? PALETTE.cream, options.outlineWidth ?? 1.1)
    return {
        fill,
        glassFill,
        ink,
        accentInk,
        hull,
        look: piece => [
            new Drawing(piece.solid, isGlass(piece) ? glassFill : fill),
            new Drawing(piece.solid, hull),
            new Drawing(piece.crease, isGlass(piece) ? accentInk : ink),
        ],
    }
}
