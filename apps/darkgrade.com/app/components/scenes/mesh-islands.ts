import { type Shape, positionsOf } from '@/app/components/scenes/shapes'

/** Points closer together than this, in the shape's own units, are taken to be one point. */
const SAME_POINT_WITHIN = 0.02

/** The name two points share when they are in the same place: a mesh often repeats a point, once for each face that meets there. */
function placeKey(x: number, y: number, z: number): string {
    return `${Math.round(x / SAME_POINT_WITHIN)},${Math.round(y / SAME_POINT_WITHIN)},${Math.round(z / SAME_POINT_WITHIN)}`
}

/**
 * The separate shapes a mesh is made of: each is the points joined to one another through its
 * triangles, given by their indices. A button modelled inside a body, touching nothing, is one.
 */
export function islandsOf(shape: Shape): number[][] {
    const positions = positionsOf(shape)
    const corners = shape.indices
    const placeOf: number[] = []
    const places = new Map<string, number>()
    for (let point = 0; point < shape.vertexCount; point++) {
        const key = placeKey(positions[point * 3], positions[point * 3 + 1], positions[point * 3 + 2])
        if (!places.has(key)) places.set(key, places.size)
        placeOf.push(places.get(key) ?? 0)
    }
    // Each place points at another place of its island; the one that points at itself names the island.
    const joinedTo = Array.from({ length: places.size }, (_, place) => place)
    function islandOf(place: number): number {
        while (joinedTo[place] !== place) {
            joinedTo[place] = joinedTo[joinedTo[place]]
            place = joinedTo[place]
        }
        return place
    }
    for (let corner = 0; corner < corners.length; corner += 3) {
        const first = islandOf(placeOf[corners[corner]])
        joinedTo[islandOf(placeOf[corners[corner + 1]])] = first
        joinedTo[islandOf(placeOf[corners[corner + 2]])] = first
    }
    const islands = new Map<number, number[]>()
    for (let point = 0; point < shape.vertexCount; point++) {
        const island = islandOf(placeOf[point])
        const points = islands.get(island)
        if (points) points.push(point)
        else islands.set(island, [point])
    }
    return [...islands.values()]
}
