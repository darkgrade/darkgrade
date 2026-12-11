import { DEPTH_FORMAT, type Gpu, SAMPLES, WHOLE_PICTURE_VERTEX } from '@/app/components/scenes/gpu'
import { Drawing, MATERIALS, type Material } from '@/app/components/scenes/materials'
import type { Shape, Vertices } from '@/app/components/scenes/shapes'
import { Matrix4, type Node, type Viewer, encodedOf } from '@/app/components/scenes/space'

/**
 * Draws scenes of shapes. Every matrix of a frame goes to the GPU in one array and every material in
 * another, both written once; a shape is then one draw call that names its matrix, with nothing else to set
 * unless its material or its model changes. Surfaces are drawn first, material by material; whatever is
 * blended follows, the furthest first.
 */

const SHADERS = /* wgsl */ `
    struct Frame {
        projection: mat4x4f,
        viewport: vec2f,
    }
    struct Material {
        first: vec4f,
        second: vec4f,
        third: vec4f,
    }
    @group(0) @binding(0) var<uniform> frame: Frame;
    @group(0) @binding(1) var<storage, read> placements: array<mat4x4f>;
    @group(1) @binding(0) var<uniform> material: Material;

    const LIGHT_DIRECTION = vec3f(-0.42426407, 0.70710678, 0.56568542);

    /** A linear colour as the screen is given it. */
    fn encoded(linear: vec3f) -> vec3f {
        return select(pow(linear, vec3f(0.41666)) * 1.055 - vec3f(0.055), linear * 12.92, linear <= vec3f(0.0031308));
    }

    struct Surface {
        @builtin(position) position: vec4f,
        @location(0) viewNormal: vec3f,
        @location(1) toViewer: vec3f,
    }

    @vertex fn toneVertex(
        @location(0) position: vec3f,
        @location(1) normal: vec4f,
        @builtin(instance_index) placement: u32,
    ) -> Surface {
        let inView = placements[placement] * vec4f(position, 1.0);
        let viewNormal = normalize((placements[placement] * vec4f(normal.xyz, 0.0)).xyz);
        return Surface(frame.projection * inView, viewNormal, -inView.xyz);
    }

    // first: shadow and the rim's power; second: light and the rim's strength; third: the rim's colour and the steps of shade
    @fragment fn toneFragment(surface: Surface, @builtin(front_facing) front: bool) -> @location(0) vec4f {
        let normal = normalize(surface.viewNormal) * select(-1.0, 1.0, front);
        var tone = dot(normal, LIGHT_DIRECTION) * 0.5 + 0.5;
        let steps = material.third.w;
        if (steps > 0.0) {
            tone = floor(tone * steps + 0.5) / steps;
        }
        var colour = mix(material.first.rgb, material.second.rgb, clamp(tone, 0.0, 1.0));
        if (material.second.w > 0.0) {
            let fresnel = pow(1.0 - max(dot(normal, normalize(surface.toViewer)), 0.0), material.first.w);
            colour += material.third.rgb * fresnel * material.second.w;
        }
        return vec4f(encoded(colour), 1.0);
    }

    // first: the colour as shown, and how many pixels wide
    @vertex fn hullVertex(
        @location(0) position: vec3f,
        @location(1) normal: vec4f,
        @builtin(instance_index) placement: u32,
    ) -> @builtin(position) vec4f {
        var onScreen = frame.projection * (placements[placement] * vec4f(position, 1.0));
        let viewNormal = normalize((placements[placement] * vec4f(normal.xyz, 0.0)).xyz);
        let direction = normalize(viewNormal.xy + vec2f(0.00001));
        onScreen = vec4f(onScreen.xy + direction * material.first.w * 2.0 * onScreen.w / frame.viewport, onScreen.zw);
        return onScreen;
    }

    // first: the colour as shown, and how much of it shows
    @vertex fn plainVertex(@location(0) position: vec3f, @builtin(instance_index) placement: u32) -> @builtin(position) vec4f {
        return frame.projection * (placements[placement] * vec4f(position, 1.0));
    }

    @fragment fn plainFragment() -> @location(0) vec4f {
        return material.first;
    }

    @fragment fn hullFragment() -> @location(0) vec4f {
        return vec4f(material.first.rgb, 1.0);
    }

    struct Dot {
        @builtin(position) position: vec4f,
        @location(0) strength: f32,
    }

    // first: the colour as shown, and how many pixels across; second: how far the floor reaches, and from what share of that the dots fade.
    // A dot is two triangles whose four corners all stand at the dot: the way each corner "faces" is which corner it is.
    @vertex fn dotVertex(
        @location(0) position: vec3f,
        @location(1) corner: vec4f,
        @builtin(instance_index) placement: u32,
    ) -> Dot {
        var onScreen = frame.projection * (placements[placement] * vec4f(position, 1.0));
        onScreen = vec4f(onScreen.xy + sign(corner.xy) * material.first.w * onScreen.w / frame.viewport, onScreen.zw);
        let strength = 1.0 - smoothstep(material.second.y, 1.0, length(position.xz) / material.second.x);
        return Dot(onScreen, strength);
    }

    @fragment fn dotFragment(dot: Dot) -> @location(0) vec4f {
        return vec4f(material.first.rgb, dot.strength);
    }

    ${WHOLE_PICTURE_VERTEX}

    @fragment fn veilFragment() -> @location(0) vec4f {
        return vec4f(0.0);
    }
`

const MATERIAL_BYTES = 256
const MATERIAL_FLOATS = MATERIAL_BYTES / 4
const MOST_MATERIALS = 256
const FRAME_FLOATS = 20

type Kind = Material['kind']

interface Pipelines {
    of: Record<Kind, GPURenderPipeline>
    veil: GPURenderPipeline
    frameLayout: GPUBindGroupLayout
    materials: GPUBuffer
    materialGroup: GPUBindGroup
}

const pipelinesOf = new WeakMap<GPUDevice, Promise<Pipelines>>()

/** Blended over what is there, colour by its own cover; the cover adds up as it does on a canvas whose colours are already multiplied by it. */
const BLENDED: GPUBlendState = {
    color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha' },
    alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
}

async function makePipelines({ device, format }: Gpu): Promise<Pipelines> {
    const module = device.createShaderModule({ code: SHADERS })
    const frameLayout = device.createBindGroupLayout({
        entries: [
            { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
            { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        ],
    })
    const materialLayout = device.createBindGroupLayout({
        entries: [
            {
                binding: 0,
                visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
                buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: 48 },
            },
        ],
    })
    const layout = device.createPipelineLayout({ bindGroupLayouts: [frameLayout, materialLayout] })
    const positions: GPUVertexBufferLayout = {
        arrayStride: 12,
        attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }],
    }
    const normals: GPUVertexBufferLayout = {
        arrayStride: 4,
        attributes: [{ shaderLocation: 1, offset: 0, format: 'snorm8x4' }],
    }
    interface Recipe {
        vertex: string
        fragment: string
        buffers: GPUVertexBufferLayout[]
        topology?: GPUPrimitiveTopology
        cullMode?: GPUCullMode
        blend?: GPUBlendState
        depthWrite?: boolean
        depthBias?: number
        depthBiasSlopeScale?: number
    }
    const pipeline = (recipe: Recipe) =>
        device.createRenderPipelineAsync({
            layout,
            vertex: { module, entryPoint: recipe.vertex, buffers: recipe.buffers },
            fragment: { module, entryPoint: recipe.fragment, targets: [{ format, blend: recipe.blend }] },
            primitive: { topology: recipe.topology ?? 'triangle-list', cullMode: recipe.cullMode ?? 'none' },
            depthStencil: {
                format: DEPTH_FORMAT,
                depthCompare: 'less-equal',
                depthWriteEnabled: recipe.depthWrite ?? true,
                depthBias: recipe.depthBias ?? 0,
                depthBiasSlopeScale: recipe.depthBiasSlopeScale ?? 0,
            },
            multisample: { count: SAMPLES },
        })
    const [tone, hull, line, flat, dots, veil] = await Promise.all([
        // a little behind the lines laid over it
        pipeline({
            vertex: 'toneVertex',
            fragment: 'toneFragment',
            buffers: [positions, normals],
            depthBias: 2,
            depthBiasSlopeScale: 1.5,
        }),
        // back faces only, and further back than the fill, so inside an open shell the fill covers the hull
        pipeline({
            vertex: 'hullVertex',
            fragment: 'hullFragment',
            buffers: [positions, normals],
            cullMode: 'front',
            depthBias: 16,
            depthBiasSlopeScale: 4,
        }),
        pipeline({
            vertex: 'plainVertex',
            fragment: 'plainFragment',
            buffers: [positions],
            topology: 'line-list',
            blend: BLENDED,
        }),
        pipeline({
            vertex: 'plainVertex',
            fragment: 'plainFragment',
            buffers: [positions],
            blend: BLENDED,
            depthWrite: false,
        }),
        pipeline({
            vertex: 'dotVertex',
            fragment: 'dotFragment',
            buffers: [positions, normals],
            blend: BLENDED,
            depthWrite: false,
        }),
        // keeps a share of everything drawn so far, colour and cover alike: the share is the pass's blend constant
        device.createRenderPipelineAsync({
            layout: 'auto',
            vertex: { module, entryPoint: 'wholePicture' },
            fragment: {
                module,
                entryPoint: 'veilFragment',
                targets: [
                    {
                        format,
                        blend: {
                            color: { srcFactor: 'zero', dstFactor: 'constant' },
                            alpha: { srcFactor: 'zero', dstFactor: 'constant' },
                        },
                    },
                ],
            },
            depthStencil: { format: DEPTH_FORMAT, depthCompare: 'always', depthWriteEnabled: false },
            multisample: { count: SAMPLES },
        }),
    ])
    const materials = device.createBuffer({
        size: MOST_MATERIALS * MATERIAL_BYTES,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    })
    const materialGroup = device.createBindGroup({
        layout: materialLayout,
        entries: [{ binding: 0, resource: { buffer: materials, size: 48 } }],
    })
    return { of: { tone, hull, line, flat, dots }, veil, frameLayout, materials, materialGroup }
}

interface SentVertices {
    positions: GPUBuffer
    normals: GPUBuffer | undefined
    version: number
}
interface SentShape {
    indices: GPUBuffer
    format: GPUIndexFormat
    first: number
}
const sentVertices = new WeakMap<Vertices, SentVertices>()
const sentShapes = new WeakMap<Shape, SentShape>()

function sendVertices(device: GPUDevice, vertices: Vertices): SentVertices {
    const buffer = (data: Float32Array | Int8Array) => {
        const made = device.createBuffer({
            size: Math.ceil(data.byteLength / 4) * 4,
            usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
        })
        device.queue.writeBuffer(made, 0, data as GPUAllowSharedBufferSource)
        return made
    }
    const sent = {
        positions: buffer(vertices.positions),
        normals: vertices.normals && buffer(vertices.normals),
        version: vertices.version,
    }
    sentVertices.set(vertices, sent)
    return sent
}

/** Sends the indices of shapes not yet on the GPU, all in one buffer: as 16-bit numbers when every shape is small enough. */
function sendShapes(device: GPUDevice, shapes: Shape[]) {
    const small = shapes.every(shape => shape.vertexCount <= 65536)
    const count = shapes.reduce((sum, shape) => sum + shape.indices.length, 0)
    const all = small ? new Uint16Array(count + (count % 2)) : new Uint32Array(count)
    let first = 0
    const indices = device.createBuffer({ size: all.byteLength, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST })
    for (const shape of shapes) {
        all.set(shape.indices, first)
        sentShapes.set(shape, { indices, format: small ? 'uint16' : 'uint32', first })
        first += shape.indices.length
    }
    device.queue.writeBuffer(indices, 0, all)
}

/** The drawings of one scene for one frame, in the order they are drawn. */
export interface Layer {
    /** Surfaces, by the id of their material. */
    surfaces: Drawing[][]
    surfaceMaterials: number[]
    /** Everything blended, the furthest first. */
    blended: Drawing[]
    /** The surfaces in the order they are drawn, and the blended after them: each as it was last recorded for the GPU. */
    recorded: [Recording, Recording]
}

/**
 * Draw calls kept by the GPU to be run again. A scene is hundreds of calls a frame, and each is checked and
 * carried to the GPU's process one by one; while the same drawings are drawn in the same order, the calls
 * of the frame before are run again as one.
 */
interface Recording {
    drawings: Drawing[]
    bundle: GPURenderBundle | undefined
    /** What the calls are bound to, which a larger array of matrices replaces. */
    frameGroup: GPUBindGroup | undefined
    /** The models the calls draw from: one that has moved is sent again before they run. */
    vertices: Vertices[]
}

const newRecording = (): Recording => ({ drawings: [], bundle: undefined, frameGroup: undefined, vertices: [] })

function sameDrawings(first: Drawing[], second: Drawing[]): boolean {
    if (first.length !== second.length) return false
    for (let index = 0; index < first.length; index++) if (first[index] !== second[index]) return false
    return true
}

function isBlended(material: Material): boolean {
    return material.kind !== 'tone' && material.kind !== 'hull'
}

export class Painter {
    private readonly device: GPUDevice
    private readonly frame = new Float32Array(FRAME_FLOATS)
    private readonly frameBuffer: GPUBuffer
    private placements = new Float32Array(1024 * 16)
    private placementBuffer: GPUBuffer | undefined
    private frameGroup: GPUBindGroup | undefined
    private readonly materialData = new Float32Array(MOST_MATERIALS * MATERIAL_FLOATS)
    private slots = 0
    private stamp = 0
    private readonly layers = new Map<Node, Layer>()
    private readonly order: Drawing[] = []
    private readonly format: GPUTextureFormat
    private readonly unsent: Shape[] = []
    private readonly view = new Matrix4()
    /** View and projection as one, for telling how far off things are and what is out of view. */
    private readonly toScreen = new Matrix4()
    /** The six sides of what the viewer sees, four numbers each: a point is inside when `x*a + y*b + z*c + d` is not negative. */
    private readonly sides = new Float64Array(24)

    private constructor(
        gpu: Gpu,
        private readonly pipelines: Pipelines
    ) {
        this.device = gpu.device
        this.format = gpu.format
        this.frameBuffer = gpu.device.createBuffer({
            size: FRAME_FLOATS * 4,
            usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        })
    }

    static async make(gpu: Gpu): Promise<Painter> {
        let pipelines = pipelinesOf.get(gpu.device)
        if (!pipelines) pipelinesOf.set(gpu.device, (pipelines = makePipelines(gpu)))
        return new Painter(gpu, await pipelines)
    }

    /** Starts a frame seen by `viewer` on a picture `width` by `height` pixels. */
    begin(viewer: Viewer, width: number, height: number) {
        this.stamp++
        this.view.copy(viewer.matrixWorldInverse)
        this.toScreen.multiplyMatrices(viewer.projectionMatrix, this.view)
        this.frame.set(viewer.projectionForGpu.elements)
        this.frame[16] = width
        this.frame[17] = height
        const e = this.toScreen.elements
        for (let side = 0; side < 6; side++) {
            const axis = side >> 1
            const sign = side & 1 ? -1 : 1
            const [a, b, c, d] = [0, 4, 8, 12].map(column => e[column + 3] + sign * e[column + axis])
            const length = Math.hypot(a, b, c)
            this.sides.set([a / length, b / length, c / length, d / length], side * 4)
        }
    }

    /** Works out where everything under `root` stands, and lists what of it is to be drawn. */
    collect(root: Node): Layer {
        let layer = this.layers.get(root)
        if (!layer) {
            layer = { surfaces: [], surfaceMaterials: [], blended: [], recorded: [newRecording(), newRecording()] }
            this.layers.set(root, layer)
        }
        for (const id of layer.surfaceMaterials) layer.surfaces[id].length = 0
        layer.surfaceMaterials.length = 0
        layer.blended.length = 0
        this.visit(root, true, layer)
        layer.surfaceMaterials.sort((first, second) => first - second)
        layer.blended.sort((first, second) => second.depth - first.depth || first.id - second.id)
        return layer
    }

    private visit(node: Node, shown: boolean, layer: Layer) {
        node.place()
        const visible = shown && node.visible
        if (visible && node instanceof Drawing) this.enlist(node, layer)
        const { children } = node
        for (let index = 0; index < children.length; index++) this.visit(children[index], visible, layer)
    }

    private outOfView(world: Matrix4, ball: NonNullable<Shape['ball']>): boolean {
        const e = world.elements
        const { x, y, z } = ball.centre
        const worldX = e[0] * x + e[4] * y + e[8] * z + e[12]
        const worldY = e[1] * x + e[5] * y + e[9] * z + e[13]
        const worldZ = e[2] * x + e[6] * y + e[10] * z + e[14]
        const radius = ball.radius * world.largestScale()
        const { sides } = this
        for (let side = 0; side < 24; side += 4) {
            if (sides[side] * worldX + sides[side + 1] * worldY + sides[side + 2] * worldZ + sides[side + 3] < -radius)
                return true
        }
        return false
    }

    private enlist(drawing: Drawing, layer: Layer) {
        const world = drawing.matrixWorld
        const { shape, material } = drawing
        if (shape.ball && this.outOfView(world, shape.ball)) return
        // a matrix keeps its place among those sent from frame to frame, so the calls that name it can be run again
        if (world.slot < 0) {
            world.slot = this.slots++
            if (this.slots * 16 > this.placements.length) this.grow()
        }
        if (world.stamp !== this.stamp) {
            world.stamp = this.stamp
            Matrix4.multiplyInto(this.placements, world.slot * 16, this.view, world)
        }
        drawing.slot = world.slot
        if (!sentShapes.has(shape)) this.unsent.push(shape)
        if (!isBlended(material)) {
            const list = (layer.surfaces[material.id] ??= [])
            if (list.length === 0) layer.surfaceMaterials.push(material.id)
            list.push(drawing)
            return
        }
        // how far off its own origin is, as the viewer sees it
        const e = world.elements
        const s = this.toScreen.elements
        drawing.depth =
            (s[2] * e[12] + s[6] * e[13] + s[10] * e[14] + s[14]) /
            (s[3] * e[12] + s[7] * e[13] + s[11] * e[14] + s[15])
        layer.blended.push(drawing)
    }

    private grow() {
        const larger = new Float32Array(this.placements.length * 2)
        larger.set(this.placements)
        this.placements = larger
        this.placementBuffer?.destroy()
        this.placementBuffer = undefined
    }

    /** Sends the frame's matrices and materials, and any shape not sent before. Called once every scene of the frame has been collected. */
    send() {
        const { device } = this
        if (!this.placementBuffer) {
            this.placementBuffer = device.createBuffer({
                size: this.placements.byteLength,
                usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
            })
            this.frameGroup = device.createBindGroup({
                layout: this.pipelines.frameLayout,
                entries: [
                    { binding: 0, resource: { buffer: this.frameBuffer } },
                    { binding: 1, resource: { buffer: this.placementBuffer } },
                ],
            })
        }
        device.queue.writeBuffer(this.frameBuffer, 0, this.frame)
        if (this.slots > 0) device.queue.writeBuffer(this.placementBuffer, 0, this.placements, 0, this.slots * 16)
        this.sendMaterials()
        if (this.unsent.length === 0) return
        const fresh = [...new Set(this.unsent)]
        this.unsent.length = 0
        for (const shape of fresh) if (!sentVertices.has(shape.vertices)) sendVertices(device, shape.vertices)
        sendShapes(device, fresh)
    }

    private sendMaterials() {
        const data = this.materialData
        for (let index = 0; index < MATERIALS.length; index++) {
            const material = MATERIALS[index]
            const at = index * MATERIAL_FLOATS
            if (material.kind === 'tone') {
                const { shadow, light, rim } = material
                data.set([shadow.r, shadow.g, shadow.b, material.rimPower], at)
                data.set([light.r, light.g, light.b, material.rimStrength], at + 4)
                data.set([rim.r, rim.g, rim.b, material.steps], at + 8)
                continue
            }
            const { colour } = material
            data[at] = encodedOf(colour.r)
            data[at + 1] = encodedOf(colour.g)
            data[at + 2] = encodedOf(colour.b)
            data[at + 3] =
                material.kind === 'hull'
                    ? material.widthPixels
                    : material.kind === 'dots'
                      ? material.sizePixels
                      : material.opacity
            if (material.kind !== 'dots') continue
            data[at + 4] = material.reach
            data[at + 5] = material.fadeFrom
        }
        this.device.queue.writeBuffer(this.pipelines.materials, 0, data, 0, MATERIALS.length * MATERIAL_FLOATS)
    }

    /** Draws a collected scene in a pass of four samples a pixel with depth. */
    paint(pass: GPURenderPassEncoder, layer: Layer) {
        const { order } = this
        const [surfaces, blended] = layer.recorded
        order.length = 0
        for (const id of layer.surfaceMaterials) for (const drawing of layer.surfaces[id]) order.push(drawing)
        this.record(surfaces, order)
        this.record(blended, layer.blended)
        // executing recorded calls leaves the pass with nothing set, as the veil after them expects
        if (surfaces.bundle && blended.bundle) return pass.executeBundles([surfaces.bundle, blended.bundle])
        if (surfaces.bundle ?? blended.bundle) pass.executeBundles([(surfaces.bundle ?? blended.bundle)!])
    }

    /** Records the calls that draw `drawings` in turn, unless the calls recorded last are the same, and sends any model of theirs that has moved. */
    private record(recording: Recording, drawings: Drawing[]) {
        const current = recording.frameGroup === this.frameGroup && sameDrawings(recording.drawings, drawings)
        if (!current) this.recordAfresh(recording, drawings)
        for (const vertices of recording.vertices) {
            const sent = sentVertices.get(vertices)!
            if (sent.version === vertices.version) continue
            this.device.queue.writeBuffer(sent.positions, 0, vertices.positions as GPUAllowSharedBufferSource)
            sent.version = vertices.version
        }
    }

    private recordAfresh(recording: Recording, drawings: Drawing[]) {
        const { pipelines } = this
        recording.frameGroup = this.frameGroup
        recording.drawings.length = 0
        recording.vertices.length = 0
        recording.bundle = undefined
        if (drawings.length === 0) return
        const calls = this.device.createRenderBundleEncoder({
            colorFormats: [this.format],
            depthStencilFormat: DEPTH_FORMAT,
            sampleCount: SAMPLES,
        })
        let pipeline: GPURenderPipeline | undefined
        let material: Material | undefined
        let vertices: Vertices | undefined
        let indices: GPUBuffer | undefined
        calls.setBindGroup(0, this.frameGroup)
        for (const drawing of drawings) {
            const { shape } = drawing
            recording.drawings.push(drawing)
            if (drawing.material !== material) {
                material = drawing.material
                const wanted = pipelines.of[material.kind]
                if (wanted !== pipeline) {
                    calls.setPipeline((pipeline = wanted))
                    // a pipeline of positions alone and one with facings as well take different buffers
                    vertices = undefined
                }
                calls.setBindGroup(1, pipelines.materialGroup, [material.id * MATERIAL_BYTES])
            }
            if (shape.vertices !== vertices) {
                vertices = shape.vertices
                const sent = sentVertices.get(vertices)!
                if (!recording.vertices.includes(vertices)) recording.vertices.push(vertices)
                calls.setVertexBuffer(0, sent.positions)
                if (material.kind !== 'line' && material.kind !== 'flat') calls.setVertexBuffer(1, sent.normals)
            }
            const sent = sentShapes.get(shape)!
            if (sent.indices !== indices) calls.setIndexBuffer((indices = sent.indices), sent.format)
            calls.drawIndexed(shape.indices.length, 1, sent.first, shape.firstVertex, drawing.slot)
        }
        recording.bundle = calls.finish()
    }

    /** Keeps `keep` of everything drawn so far in the pass, colour and cover alike. */
    veil(pass: GPURenderPassEncoder, keep: number) {
        pass.setPipeline(this.pipelines.veil)
        pass.setBlendConstant([keep, keep, keep, keep])
        pass.draw(3)
    }

    dispose() {
        this.frameBuffer.destroy()
        this.placementBuffer?.destroy()
    }
}
