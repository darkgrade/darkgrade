import { fetchModelFile, forgetModelFile } from '@/app/components/scenes/model-files'
import type { ReadModel } from '@/app/components/scenes/model-worker'
import type { Shape, Vertices } from '@/app/components/scenes/shapes'
import { Box3, Vector3 } from '@/app/components/scenes/space'

/** What a part is made of, as far as the drawing cares: glass and lit faces are picked out in gold. */
export type SurfaceKind = 'body' | 'lensBarrel' | 'glass' | 'element'

/** A part of a model that can move on its own, as a fill and as its crease lines. */
export interface ModelPiece {
    index: number
    name: string
    /** The item the part belongs to: a group of the camera's parts, or one item of the studio kit. */
    group: string
    surface: SurfaceKind
    solid: Shape
    crease: Shape
    bounds: Box3
    centre: Vector3
}

/** How some of a model's parts move against the rest. */
export interface ModelJoint {
    item: string
    /** What a pose calls it. Joints of one item that share a name move together. */
    name: string
    kind: 'turn' | 'slide'
    /** A point on the line it turns about, in millimetres. */
    origin: [number, number, number]
    /** The direction it turns about, or slides along. */
    axis: [number, number, number]
    /** The names of the parts it moves. */
    bodies: string[]
    /** The joint that carries this one, if any. */
    parent?: string
}

export interface Model {
    pieces: ModelPiece[]
    /** Empty for a model with no rig of its own in the file. */
    joints: ModelJoint[]
}

/**
 * The camera, one each of the nine items of a photo studio, or an open laptop. All are in millimetres. A file
 * is gzip([uint32 length of the description][description as JSON][one Draco mesh a part]).
 */
export type ModelName = 'camera' | 'studio' | 'laptop'

const SURFACE_OF_MATERIAL: Record<string, SurfaceKind> = {
    sony_a7rv_kit: 'body',
    sony_a7rv_lens: 'lensBarrel',
    glass: 'glass',
    Lens_1: 'element',
    Lens_2: 'element',
    // The faces a studio light shines from.
    emission: 'element',
}

/**
 * Lets the browser paint and answer input before the work that follows. Building a scene from its models is
 * long enough to hold a frame back on its own.
 */
export function yieldToMain(): Promise<void> {
    const scheduler = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler
    if (scheduler?.yield) return scheduler.yield()
    return new Promise(resolve => setTimeout(resolve, 0))
}

/**
 * A model is read by a worker of its own, which holds the Draco decoder and its memory, and is let go as soon
 * as the model is in: nothing is decoded on the page's own thread, and nothing of the decoder is kept.
 */
function readInWorker(file: ArrayBuffer): Promise<ReadModel> {
    const worker = new Worker(new URL('./model-worker.ts', import.meta.url))
    return new Promise<ReadModel>((resolve, reject) => {
        worker.onmessage = (event: MessageEvent<ReadModel | { failed: string }>) => {
            if ('failed' in event.data) reject(new Error(event.data.failed))
            else resolve(event.data)
        }
        worker.onerror = event => reject(new Error(event.message))
        worker.postMessage(file, [file])
    }).finally(() => worker.terminate())
}

async function load(name: ModelName): Promise<Model> {
    const read = await readInWorker(await fetchModelFile(name))
    forgetModelFile(name)
    const vertices: Vertices = { positions: read.positions, normals: read.normals, version: 0 }
    const pieces = read.parts.map((part, index): ModelPiece => {
        const bounds = new Box3()
        bounds.min.fromArray(part.box, 0)
        bounds.max.fromArray(part.box, 3)
        const centre = bounds.getCenter(new Vector3())
        const shape = { vertices, firstVertex: part.firstVertex, vertexCount: part.vertexCount, bounds }
        const ball = { centre, radius: part.radius }
        const { firstTriangleIndex, triangleIndexCount, firstLineIndex, lineIndexCount } = part
        return {
            index,
            name: part.name,
            group: part.group,
            surface: SURFACE_OF_MATERIAL[part.material] ?? 'body',
            solid: {
                ...shape,
                ball,
                indices: read.triangles.subarray(firstTriangleIndex, firstTriangleIndex + triangleIndexCount),
                topology: 'triangles',
            },
            crease: {
                ...shape,
                ball,
                indices: read.lines.subarray(firstLineIndex, firstLineIndex + lineIndexCount),
                topology: 'lines',
            },
            bounds,
            centre,
        }
    })
    return { pieces, joints: read.joints as ModelJoint[] }
}

const pending = new Map<ModelName, Promise<Model>>()

/** Fetches a model once, however many scenes ask for it. */
export function loadModel(name: ModelName): Promise<Model> {
    let model = pending.get(name)
    if (!model) {
        model = load(name)
        pending.set(name, model)
    }
    return model
}
