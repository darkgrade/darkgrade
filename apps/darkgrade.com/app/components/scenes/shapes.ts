import { Box3, Vector3 } from '@/app/components/scenes/space'

/**
 * The corners many shapes are drawn from, kept together so that they reach the GPU as one buffer: three
 * numbers a corner for where it is and, for surfaces, four signed bytes for the way it faces (x, y, z over
 * 127, and one spare).
 */
export interface Vertices {
    positions: Float32Array
    normals?: Int8Array
    /** Counted up when the positions are written again, so they are sent again. */
    version: number
}

/** Something to draw: triangles or lines between some of a set of corners. */
export interface Shape {
    vertices: Vertices
    /** The first of its corners among the set's, and how many it has. Its indices count from that first. */
    firstVertex: number
    vertexCount: number
    indices: Uint32Array
    topology: 'triangles' | 'lines'
    /** A ball that holds all of it, for telling when none of it is in view. None for a shape that is always drawn. */
    ball?: { centre: Vector3; radius: number }
    bounds: Box3
}

/** A shape's own corners: three numbers each. */
export function positionsOf(shape: Shape): Float32Array {
    return shape.vertices.positions.subarray(shape.firstVertex * 3, (shape.firstVertex + shape.vertexCount) * 3)
}

/** A shape of corners all its own, with the ball that holds them. */
export function shapeOf(positions: Float32Array, indices: Uint32Array, topology: Shape['topology']): Shape {
    const bounds = new Box3().setFromPositions(positions)
    const centre = bounds.getCenter(new Vector3())
    let furthest = 0
    for (let offset = 0; offset < positions.length; offset += 3) {
        const [x, y, z] = [
            positions[offset] - centre.x,
            positions[offset + 1] - centre.y,
            positions[offset + 2] - centre.z,
        ]
        furthest = Math.max(furthest, x * x + y * y + z * z)
    }
    return {
        vertices: { positions, version: 0 },
        firstVertex: 0,
        vertexCount: positions.length / 3,
        indices,
        topology,
        ball: { centre, radius: Math.sqrt(furthest) },
        bounds,
    }
}
