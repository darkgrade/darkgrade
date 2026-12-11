import { ANATOMY, dotGrid, isometricLayers } from '@/app/components/scenes/isometric-look'
import type { Model, ModelPiece } from '@/app/components/scenes/load-model'
import { Drawing, lineMaterial } from '@/app/components/scenes/materials'
import { shapeOf } from '@/app/components/scenes/shapes'
import { Box3, Node, Vector3, degreesToRadians } from '@/app/components/scenes/space'
import { type ItemRig, createItemRig } from '@/app/components/scenes/studio-rig'

/** The nine items of the studio kit, as studio.bin names them. Each stands at the origin facing +z. */
export type StudioItem =
    'softbox' | 'spotlight' | 'floorLamp' | 'parabolicLamp' | 'chair' | 'case' | 'crate' | 'ladder' | 'cableReel'

/** Where one copy of an item stands, in metres from the middle of the stage. The gear stands on the +back side. */
export interface Placement {
    /** What an animation calls this copy. */
    id?: string
    item: StudioItem
    across: number
    back: number
    /** Degrees turned to its left from where the arrangement aims it. */
    turnDegrees?: number
    /** Metres off the floor, for things stood on other things. */
    raised?: number
}

export interface Arrangement {
    /** Whether every item turns to face the middle of the stage, or all face the same way. */
    aim: 'stage' | 'ahead'
    /** How far across the round stage's floor mark is, in metres, or none. */
    stageMetres?: number
    placements: Placement[]
}

/** One copy of an item standing on the set, with where it belongs. */
export interface StandingItem {
    placement: Placement
    rig: ItemRig
    /** Its place among the gear, in millimetres, and the way it faces there, in radians. */
    home: Vector3
    homeTurn: number
}

export interface StudioSet {
    /** Everything that stands on the set, and the floor of dots under it. */
    turntable: Node
    /** The gear, in whose frame placements are measured: x across, z back from the middle of the stage. */
    gear: Node
    items: StandingItem[]
    byId(id: string): StandingItem
    /** Puts every copy back where it belongs, unposed, with its light on. */
    rest(): void
    /** Applies every copy's pose. */
    update(): void
}

export const MILLIMETRES_PER_METRE = 1000
const DOT_SPACING_MILLIMETRES = 500
/** The gear stands beyond the far corner of the stage, facing the viewer across it. */
const GEAR_HEADING_RADIANS = Math.PI / 4
const STAGE_MARK_HEIGHT_MILLIMETRES = 2
const STAGE_MARK_STEPS = 96

/** A point on a circle about the middle of the stage: `degrees` round from straight back, `metres` out. */
export function onArc(item: StudioItem, degrees: number, metres: number, more: Partial<Placement> = {}): Placement {
    const angle = degreesToRadians(degrees)
    return { item, across: metres * Math.sin(angle), back: metres * Math.cos(angle), ...more }
}

/** The stage's rim: a circle on the floor. */
function stageMark(acrossMetres: number): Drawing {
    const radius = (acrossMetres / 2) * MILLIMETRES_PER_METRE
    const rim = new Float32Array(STAGE_MARK_STEPS * 3)
    const joins = new Uint32Array(STAGE_MARK_STEPS * 2)
    for (let step = 0; step < STAGE_MARK_STEPS; step++) {
        const angle = (step / STAGE_MARK_STEPS) * Math.PI * 2
        rim.set([Math.cos(angle) * radius, STAGE_MARK_HEIGHT_MILLIMETRES, Math.sin(angle) * radius], step * 3)
        joins.set([step, (step + 1) % STAGE_MARK_STEPS], step * 2)
    }
    return new Drawing(shapeOf(rim, joins, 'lines'), lineMaterial(ANATOMY.lit, 0.8))
}

function groupByItem(pieces: ModelPiece[]): Map<string, ModelPiece[]> {
    const items = new Map<string, ModelPiece[]>()
    for (const piece of pieces) items.set(piece.group, [...(items.get(piece.group) ?? []), piece])
    return items
}

/** The box round everything drawn under a node, as it stands in the world. */
function boundsOf(node: Node): Box3 {
    const bounds = new Box3()
    node.traverse(child => {
        if (child instanceof Drawing) bounds.expandByMovedBox(child.shape.bounds, child.matrixWorld)
    })
    return bounds
}

/** Stands an arrangement's gear around its stage, on a floor of dots. */
export function buildStudioSet(model: Model, arrangement: Arrangement): StudioSet {
    const piecesOf = groupByItem(model.pieces)
    const layers = isometricLayers()
    const gear = new Node()
    gear.rotation.y = GEAR_HEADING_RADIANS

    const items: StandingItem[] = arrangement.placements.map(placement => {
        const rig = createItemRig(
            piecesOf.get(placement.item) ?? [],
            model.joints.filter(joint => joint.item === placement.item),
            layers
        )
        const home = new Vector3(placement.across, placement.raised ?? 0, placement.back).multiplyScalar(
            MILLIMETRES_PER_METRE
        )
        const towards = arrangement.aim === 'stage' ? Math.atan2(-placement.across, -placement.back) : Math.PI
        gear.add(rig.root)
        return { placement, rig, home, homeTurn: towards + degreesToRadians(placement.turnDegrees ?? 0) }
    })

    const set: StudioSet = {
        turntable: new Node(),
        gear,
        items,
        byId(id) {
            const found = items.find(item => item.placement.id === id)
            if (!found) throw new Error(`The set has no copy called ${id}`)
            return found
        },
        rest() {
            for (const item of items) {
                item.rig.root.position.copy(item.home)
                item.rig.root.rotation.y = item.homeTurn
                item.rig.root.visible = true
                for (const joint in item.rig.pose) item.rig.pose[joint] = 0
                item.rig.lit = true
                item.rig.highlighted = false
            }
        },
        update() {
            for (const item of items) item.rig.update()
        },
    }
    set.rest()

    const standing = new Node()
    standing.add(gear)
    if (arrangement.stageMetres) standing.add(stageMark(arrangement.stageMetres))

    // The floor of dots lies under the middle of everything standing on the set, and reaches a little past it.
    standing.updateMatrixWorld()
    const bounds = boundsOf(standing)
    const centre = bounds.getCenter(new Vector3())
    const size = bounds.getSize(new Vector3())
    const reach = Math.hypot(size.x, size.z) / 2
    standing.position.set(-centre.x, 0, -centre.z)
    set.turntable.add(
        standing,
        dotGrid(0, DOT_SPACING_MILLIMETRES, Math.ceil((reach * 1.15) / DOT_SPACING_MILLIMETRES))
    )
    set.turntable.updateMatrixWorld()
    return set
}
