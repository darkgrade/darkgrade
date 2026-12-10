/**
 * Finds the edges worth drawing on a triangle mesh that has no line data of its own.
 *
 * An edge is a crease when it borders one triangle, or when the two triangles on it meet at more
 * than `creaseDegrees`. It is a wire edge at more than WIRE_DEGREES, which hides the triangulation
 * inside flat faces and keeps the lines that follow the shape. Vertices that share a position
 * are treated as one, so seams in normals or texture coordinates do not count as borders.
 */
const WIRE_DEGREES = 5
const WIRE_COSINE = Math.cos((WIRE_DEGREES * Math.PI) / 180)
const WELD_STEPS_PER_MILLIMETRE = 50

/** The smallest power of two that leaves a table of `count` entries at most half full. */
function tableSize(count: number): number {
    let size = 16
    while (size < count * 2) size *= 2
    return size
}

/**
 * For every vertex, the first vertex that stands in the same place. The places are kept in a table of numbers
 * and not under a key of text, which made a string for every vertex of every part.
 */
function weldByPosition(positions: Float32Array): Uint32Array {
    const count = positions.length / 3
    const welded = new Uint32Array(count)
    const steps = new Float64Array(count * 3)
    const mask = tableSize(count) - 1
    const table = new Int32Array(mask + 1).fill(-1)
    for (let vertex = 0; vertex < count; vertex++) {
        const x = (steps[vertex * 3] = Math.round(positions[vertex * 3] * WELD_STEPS_PER_MILLIMETRE))
        const y = (steps[vertex * 3 + 1] = Math.round(positions[vertex * 3 + 1] * WELD_STEPS_PER_MILLIMETRE))
        const z = (steps[vertex * 3 + 2] = Math.round(positions[vertex * 3 + 2] * WELD_STEPS_PER_MILLIMETRE))
        let slot = (Math.imul(x | 0, 73856093) ^ Math.imul(y | 0, 19349663) ^ Math.imul(z | 0, 83492791)) & mask
        for (;;) {
            const existing = table[slot]
            if (existing < 0) {
                table[slot] = vertex
                welded[vertex] = vertex
                break
            }
            if (steps[existing * 3] === x && steps[existing * 3 + 1] === y && steps[existing * 3 + 2] === z) {
                welded[vertex] = existing
                break
            }
            slot = (slot + 1) & mask
        }
    }
    return welded
}

export function deriveLines<IndexArray extends Uint16Array | Uint32Array>(
    positions: Float32Array,
    triangles: IndexArray,
    creaseDegrees: number
): { wire: IndexArray; crease: IndexArray } {
    const creaseCosine = Math.cos((creaseDegrees * Math.PI) / 180)
    const welded = weldByPosition(positions)

    // The edges, in the order they are first met, each a row across these arrays and not an object, and found
    // again through a table by the two welded vertices it joins. A triangle has three, so there are no more.
    const most = triangles.length
    const firsts = new Uint32Array(most)
    const seconds = new Uint32Array(most)
    const lows = new Uint32Array(most)
    const highs = new Uint32Array(most)
    const normals = new Float64Array(most * 3)
    const cosines = new Float64Array(most)
    const faces = new Uint32Array(most)
    const mask = tableSize(most) - 1
    const table = new Int32Array(mask + 1).fill(-1)
    let edgeCount = 0

    for (let offset = 0; offset < triangles.length; offset += 3) {
        const cornerA = triangles[offset]
        const cornerB = triangles[offset + 1]
        const cornerC = triangles[offset + 2]
        const a = cornerA * 3
        const b = cornerB * 3
        const c = cornerC * 3
        const abX = positions[b] - positions[a]
        const abY = positions[b + 1] - positions[a + 1]
        const abZ = positions[b + 2] - positions[a + 2]
        const acX = positions[c] - positions[a]
        const acY = positions[c + 1] - positions[a + 1]
        const acZ = positions[c + 2] - positions[a + 2]
        let normalX = abY * acZ - abZ * acY
        let normalY = abZ * acX - abX * acZ
        let normalZ = abX * acY - abY * acX
        const length = Math.hypot(normalX, normalY, normalZ)
        if (length === 0) continue
        normalX /= length
        normalY /= length
        normalZ /= length

        for (let side = 0; side < 3; side++) {
            const first = side === 0 ? cornerA : side === 1 ? cornerB : cornerC
            const second = side === 0 ? cornerB : side === 1 ? cornerC : cornerA
            const low = Math.min(welded[first], welded[second])
            const high = Math.max(welded[first], welded[second])
            if (low === high) continue
            let slot = (Math.imul(low, 73856093) ^ Math.imul(high, 19349663)) & mask
            let edge = table[slot]
            while (edge >= 0 && (lows[edge] !== low || highs[edge] !== high)) {
                slot = (slot + 1) & mask
                edge = table[slot]
            }
            if (edge < 0) {
                edge = table[slot] = edgeCount++
                firsts[edge] = first
                seconds[edge] = second
                lows[edge] = low
                highs[edge] = high
                normals[edge * 3] = normalX
                normals[edge * 3 + 1] = normalY
                normals[edge * 3 + 2] = normalZ
                cosines[edge] = 1
                faces[edge] = 1
                continue
            }
            faces[edge]++
            cosines[edge] = Math.min(
                cosines[edge],
                normals[edge * 3] * normalX + normals[edge * 3 + 1] * normalY + normals[edge * 3 + 2] * normalZ
            )
        }
    }

    let wireCount = 0
    let creaseCount = 0
    for (let edge = 0; edge < edgeCount; edge++) {
        const border = faces[edge] !== 2
        if (border || cosines[edge] < WIRE_COSINE) wireCount++
        if (border || cosines[edge] < creaseCosine) creaseCount++
    }
    const IndexArray = triangles.constructor as new (length: number) => IndexArray
    const wire = new IndexArray(wireCount * 2)
    const crease = new IndexArray(creaseCount * 2)
    wireCount = creaseCount = 0
    for (let edge = 0; edge < edgeCount; edge++) {
        const border = faces[edge] !== 2
        if (border || cosines[edge] < WIRE_COSINE) {
            wire[wireCount++] = firsts[edge]
            wire[wireCount++] = seconds[edge]
        }
        if (border || cosines[edge] < creaseCosine) {
            crease[creaseCount++] = firsts[edge]
            crease[creaseCount++] = seconds[edge]
        }
    }
    return { wire, crease }
}
