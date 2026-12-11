import type { Shape } from '@/app/components/scenes/shapes'
import { Colour, Node } from '@/app/components/scenes/space'

let materialsMade = 0

interface Numbered {
    /** Counts up as materials are made: surfaces are drawn material by material, in the order they were made. */
    readonly id: number
}

/**
 * A fill between two colours, lit from one fixed direction: in `steps` flat steps of shade, or smoothly when
 * that is 0, with the `rim` colour added where the surface turns away from the viewer. Both sides are drawn,
 * so the inside of an open shell shows its fill and not the outline hull behind it, and a little behind the
 * lines laid over it.
 */
export interface ToneMaterial extends Numbered {
    kind: 'tone'
    shadow: Colour
    light: Colour
    rim: Colour
    rimPower: number
    rimStrength: number
    steps: number
}

/** The inverted hull: back faces pushed out a fixed number of pixels, drawn in the line colour, further back than the fill. */
export interface HullMaterial extends Numbered {
    kind: 'hull'
    colour: Colour
    widthPixels: number
}

/** Lines one pixel wide. */
export interface LineMaterial extends Numbered {
    kind: 'line'
    colour: Colour
    opacity: number
}

/** One flat colour on both sides of a surface, blended over what is behind it and hiding nothing drawn after it. */
export interface FlatMaterial extends Numbered {
    kind: 'flat'
    colour: Colour
    opacity: number
}

/** Square dots a fixed number of pixels across, fading from `fadeFrom` of the way out to `reach` from the middle of their floor. */
export interface DotMaterial extends Numbered {
    kind: 'dots'
    colour: Colour
    sizePixels: number
    reach: number
    fadeFrom: number
}

export type Material = ToneMaterial | HullMaterial | LineMaterial | FlatMaterial | DotMaterial

/** Every material made, in the order of their ids. */
export const MATERIALS: Material[] = []

function made<Made extends Material>(material: Omit<Made, 'id'>): Made {
    const numbered = { ...material, id: materialsMade++ } as Made
    MATERIALS.push(numbered)
    return numbered
}

export interface ToneOptions {
    /** The colour edges catch where the surface turns away from the viewer. */
    rim?: string
    rimPower?: number
    rimStrength?: number
    /** How many flat steps of shade; smooth when 0 or left out. */
    steps?: number
}

export function toneMaterial(shadow: string, light: string, options: ToneOptions = {}): ToneMaterial {
    return made<ToneMaterial>({
        kind: 'tone',
        shadow: new Colour(shadow),
        light: new Colour(light),
        rim: new Colour(options.rim ?? light),
        rimPower: options.rimPower ?? 3,
        rimStrength: options.rimStrength ?? 0,
        steps: options.steps ?? 0,
    })
}

export function outlineMaterial(colour: string, widthPixels: number): HullMaterial {
    return made<HullMaterial>({ kind: 'hull', colour: new Colour(colour), widthPixels })
}

export function lineMaterial(colour: string, opacity = 1): LineMaterial {
    return made<LineMaterial>({ kind: 'line', colour: new Colour(colour), opacity })
}

export function flatMaterial(colour: string, opacity: number): FlatMaterial {
    return made<FlatMaterial>({ kind: 'flat', colour: new Colour(colour), opacity })
}

export function dotMaterial(colour: string, sizePixels: number, reach: number, fadeFrom: number): DotMaterial {
    return made<DotMaterial>({ kind: 'dots', colour: new Colour(colour), sizePixels, reach, fadeFrom })
}

/** A shape drawn in a material, standing where its parent does unless it is `placed` on its own. */
export class Drawing extends Node {
    /** Where its matrix is among those sent to the GPU this frame, and how far off it is: the painter's own notes. */
    slot = 0
    depth = 0

    constructor(
        readonly shape: Shape,
        readonly material: Material,
        placed = false
    ) {
        super(!placed)
    }
}
