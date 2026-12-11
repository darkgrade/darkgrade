/**
 * Reads a model file off the main thread: unzips it, decodes each part with Draco, works out the lines worth
 * drawing on it, and hands back every part's corners in one array each of positions, facings, triangles and
 * lines, which go to the GPU as they are.
 */
import { deriveLines } from '@/app/components/scenes/derive-lines'

const DRACO_FOLDER = '/models/draco'
const CREASE_DEGREES = 32

/** A part of a model as its file describes it, and as it is handed back: where its corners, triangles and lines are in the model's arrays. */
export interface ReadPart {
    name: string
    group: string
    material: string
    firstVertex: number
    vertexCount: number
    firstTriangleIndex: number
    triangleIndexCount: number
    firstLineIndex: number
    lineIndexCount: number
    /** The box that holds it, least corner then greatest, and how far its furthest corner is from the box's middle. */
    box: [number, number, number, number, number, number]
    radius: number
}

export interface ReadModel {
    joints: unknown[]
    parts: ReadPart[]
    positions: Float32Array
    /** Four signed bytes a corner: x, y and z over 127, and one spare. */
    normals: Int8Array
    /** Each part's count from its own first corner. */
    triangles: Uint32Array
    lines: Uint32Array
}

interface Description {
    joints?: unknown[]
    parts: { name: string; group: string; material: string; byteStart: number; byteLength: number }[]
}

/** As much of the Draco decoder as is used here. */
interface DracoMesh {
    ptr: number
    num_points(): number
    num_faces(): number
}
interface DracoDecoder {
    DecodeArrayToMesh(bytes: Int8Array, byteLength: number, mesh: DracoMesh): { ok(): boolean; error_msg(): string }
    GetAttributeId(mesh: DracoMesh, kind: number): number
    GetAttribute(mesh: DracoMesh, id: number): unknown
    GetAttributeDataArrayForAllPoints(
        mesh: DracoMesh,
        attribute: unknown,
        dataType: number,
        byteLength: number,
        pointer: number
    ): boolean
    GetTrianglesUInt32Array(mesh: DracoMesh, byteLength: number, pointer: number): boolean
}
interface Draco {
    Decoder: new () => DracoDecoder
    Mesh: new () => DracoMesh
    POSITION: number
    NORMAL: number
    DT_FLOAT32: number
    HEAPF32: Float32Array
    _malloc(byteLength: number): number
    _free(pointer: number): void
    destroy(thing: unknown): void
}

/** The decoder's own script leaves its factory in a variable of the worker. */
declare function importScripts(address: string): void
declare const DracoDecoderModule: (settings: object) => unknown

async function loadDraco(): Promise<Draco> {
    importScripts(`${DRACO_FOLDER}/draco_wasm_wrapper.js`)
    const wasmBinary = await fetch(`${DRACO_FOLDER}/draco_decoder.wasm`).then(response => response.arrayBuffer())
    return new Promise(resolve => {
        void DracoDecoderModule({ wasmBinary, onModuleLoaded: (draco: Draco) => resolve(draco) })
    })
}

async function gunzip(compressed: ArrayBuffer): Promise<ArrayBuffer> {
    const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream('gzip'))
    return new Response(stream).arrayBuffer()
}

interface DecodedPart {
    positions: Float32Array
    normals: Float32Array
    triangles: Uint32Array
}

function decodePart(draco: Draco, bytes: Uint8Array, name: string): DecodedPart {
    const decoder = new draco.Decoder()
    const mesh = new draco.Mesh()
    const status = decoder.DecodeArrayToMesh(
        new Int8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength),
        bytes.byteLength,
        mesh
    )
    if (!status.ok() || mesh.ptr === 0) throw new Error(`${name} could not be decoded: ${status.error_msg()}`)
    const floats = (kind: number): Float32Array => {
        const attribute = decoder.GetAttribute(mesh, decoder.GetAttributeId(mesh, kind))
        const count = mesh.num_points() * 3
        const pointer = draco._malloc(count * 4)
        decoder.GetAttributeDataArrayForAllPoints(mesh, attribute, draco.DT_FLOAT32, count * 4, pointer)
        const values = new Float32Array(draco.HEAPF32.buffer, pointer, count).slice()
        draco._free(pointer)
        return values
    }
    const positions = floats(draco.POSITION)
    const normals = floats(draco.NORMAL)
    const count = mesh.num_faces() * 3
    if (count === 0) throw new Error(`${name} has no triangles`)
    const pointer = draco._malloc(count * 4)
    decoder.GetTrianglesUInt32Array(mesh, count * 4, pointer)
    const triangles = new Uint32Array(draco.HEAPF32.buffer, pointer, count).slice()
    draco._free(pointer)
    draco.destroy(mesh)
    draco.destroy(decoder)
    return { positions, normals, triangles }
}

function boxAndRadius(positions: Float32Array): Pick<ReadPart, 'box' | 'radius'> {
    const box: ReadPart['box'] = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]
    for (let offset = 0; offset < positions.length; offset += 3) {
        for (let axis = 0; axis < 3; axis++) {
            box[axis] = Math.min(box[axis], positions[offset + axis])
            box[axis + 3] = Math.max(box[axis + 3], positions[offset + axis])
        }
    }
    const middle = [(box[0] + box[3]) / 2, (box[1] + box[4]) / 2, (box[2] + box[5]) / 2]
    let furthest = 0
    for (let offset = 0; offset < positions.length; offset += 3) {
        const [x, y, z] = [
            positions[offset] - middle[0],
            positions[offset + 1] - middle[1],
            positions[offset + 2] - middle[2],
        ]
        furthest = Math.max(furthest, x * x + y * y + z * z)
    }
    return { box, radius: Math.sqrt(furthest) }
}

async function read(file: ArrayBuffer): Promise<ReadModel> {
    const [draco, unzipped] = await Promise.all([loadDraco(), gunzip(file)])
    const container = new Uint8Array(unzipped)
    const descriptionBytes = new DataView(unzipped).getUint32(0, true)
    const description = JSON.parse(new TextDecoder().decode(container.subarray(4, 4 + descriptionBytes))) as Description
    const meshes = container.subarray(4 + descriptionBytes)
    const decoded = description.parts.map(part =>
        decodePart(draco, meshes.subarray(part.byteStart, part.byteStart + part.byteLength), part.name)
    )
    const lines = decoded.map(part => deriveLines(part.positions, part.triangles, CREASE_DEGREES).crease)
    const total = (lengthOf: (index: number) => number) => decoded.reduce((sum, _, index) => sum + lengthOf(index), 0)
    const model: ReadModel = {
        joints: description.joints ?? [],
        parts: [],
        positions: new Float32Array(total(index => decoded[index].positions.length)),
        normals: new Int8Array((total(index => decoded[index].positions.length) / 3) * 4),
        triangles: new Uint32Array(total(index => decoded[index].triangles.length)),
        lines: new Uint32Array(total(index => lines[index].length)),
    }
    let [firstVertex, firstTriangleIndex, firstLineIndex] = [0, 0, 0]
    decoded.forEach((part, index) => {
        const vertexCount = part.positions.length / 3
        model.positions.set(part.positions, firstVertex * 3)
        for (let vertex = 0; vertex < vertexCount; vertex++) {
            for (let axis = 0; axis < 3; axis++)
                model.normals[(firstVertex + vertex) * 4 + axis] = Math.round(part.normals[vertex * 3 + axis] * 127)
        }
        model.triangles.set(part.triangles, firstTriangleIndex)
        model.lines.set(lines[index], firstLineIndex)
        const { name, group, material } = description.parts[index]
        model.parts.push({
            name,
            group,
            material,
            firstVertex,
            vertexCount,
            firstTriangleIndex,
            triangleIndexCount: part.triangles.length,
            firstLineIndex,
            lineIndexCount: lines[index].length,
            ...boxAndRadius(part.positions),
        })
        firstVertex += vertexCount
        firstTriangleIndex += part.triangles.length
        firstLineIndex += lines[index].length
    })
    return model
}

const worker = self as unknown as {
    onmessage: (event: MessageEvent<ArrayBuffer>) => void
    postMessage(message: unknown, transfer?: Transferable[]): void
}

worker.onmessage = event => {
    read(event.data).then(
        model =>
            worker.postMessage(model, [
                model.positions.buffer,
                model.normals.buffer,
                model.triangles.buffer,
                model.lines.buffer,
            ]),
        (error: unknown) => worker.postMessage({ failed: error instanceof Error ? error.message : String(error) })
    )
}
