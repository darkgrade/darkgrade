import type { ModelPiece } from '@/app/components/scenes/load-model'
import { Drawing, dotMaterial, lineMaterial, outlineMaterial, toneMaterial } from '@/app/components/scenes/materials'
import { shapeOf } from '@/app/components/scenes/shapes'

/** The palette of the site's isometric drawings. */
export const ANATOMY = {
    shadeDark: '#100e0b',
    shadeLight: '#221e18',
    edge: '#e6dfcf',
    crease: '#857c6f',
    lit: '#f5cd8a',
    litShade: '#2c2418',
    litTop: '#3e3120',
    dot: '#4a443b',
} as const

/** The two ways the drawings render a part: plain, in flat warm shades with a cream outline, or picked out in gold. */
export interface IsometricLayers {
    plain(piece: ModelPiece): Drawing[]
    gold(piece: ModelPiece): Drawing[]
}

export function isometricLayers(): IsometricLayers {
    const shade = toneMaterial(ANATOMY.shadeDark, ANATOMY.shadeLight, { steps: 4 })
    const litShade = toneMaterial(ANATOMY.litShade, ANATOMY.litTop, { steps: 3 })
    const edge = outlineMaterial(ANATOMY.edge, 1)
    const creases = lineMaterial(ANATOMY.crease, 0.85)
    const litEdge = outlineMaterial(ANATOMY.lit, 1)
    const litCreases = lineMaterial(ANATOMY.lit, 0.9)
    return {
        plain: piece => [
            new Drawing(piece.solid, shade),
            new Drawing(piece.solid, edge),
            new Drawing(piece.crease, creases),
        ],
        gold: piece => [
            new Drawing(piece.solid, litShade),
            new Drawing(piece.solid, litEdge),
            new Drawing(piece.crease, litCreases),
        ],
    }
}

/** Where the dots start to dissolve, as a share of the floor's radius: almost from the middle, so the floor is a soft round pool. */
const DOTS_FADE_FROM = 0.08
const DOT_SIZE_PIXELS = 3
/** Which corner of its square each of a dot's four corners is, as the bytes a surface's facing is sent in. */
const DOT_CORNERS = [-127, -127, 127, -127, 127, 127, -127, 127]

/** A round floor of dots, `halfCount` dots from the middle to its rim, fading all the way out from the middle. */
export function dotGrid(groundY: number, spacingMillimetres: number, halfCount: number): Drawing {
    const dots: number[] = []
    for (let column = -halfCount; column <= halfCount; column++) {
        for (let row = -halfCount; row <= halfCount; row++) {
            if (Math.hypot(column, row) <= halfCount)
                dots.push(column * spacingMillimetres, groundY, row * spacingMillimetres)
        }
    }
    // A dot is a square a fixed number of pixels across: four corners that all stand at the dot, pushed apart on the screen.
    const count = dots.length / 3
    const positions = new Float32Array(count * 12)
    const corners = new Int8Array(count * 16)
    const indices = new Uint32Array(count * 6)
    for (let dot = 0; dot < count; dot++) {
        for (let corner = 0; corner < 4; corner++) {
            positions.set(dots.slice(dot * 3, dot * 3 + 3), (dot * 4 + corner) * 3)
            corners.set(DOT_CORNERS.slice(corner * 2, corner * 2 + 2), (dot * 4 + corner) * 4)
        }
        indices.set(
            [0, 1, 2, 0, 2, 3].map(corner => dot * 4 + corner),
            dot * 6
        )
    }
    const shape = shapeOf(positions, indices, 'triangles')
    shape.vertices.normals = corners
    const reach = halfCount * spacingMillimetres
    return new Drawing(shape, dotMaterial(ANATOMY.dot, DOT_SIZE_PIXELS, reach, DOTS_FADE_FROM))
}
