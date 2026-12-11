import type { Gpu } from '@/app/components/scenes/gpu'
import { Matrix4, Node, type Viewer } from '@/app/components/scenes/space'

/** A surface to scatter points over: its corners, already where they should stand, and its triangles. */
export interface DustSurface {
    positions: Float32Array
    triangles: ArrayLike<number>
    /** How many times the points its area would draw. */
    weight: number
    /** 0 for cream, 1 for gold. */
    tint: number
}

/** The two colours of the dust, as red, green and blue from 0 to 1. The gold is a little deeper than the gold of lines and words, as light is at its edge. */
export const DUST_COLOURS = {
    cream: [0.918, 0.902, 0.863],
    gold: [0.962, 0.773, 0.477],
} as const

/** How much wider than its core a dot's sprite is, to hold its halo. */
const HALO = 3.2
/** How wide a dot's sprite is, in CSS pixels. */
export const DUST_SPRITE_PIXELS = 5.8

/** A steady source of numbers from 0 to 1, so every visit draws the same dust. */
function randomSource(seed: number): () => number {
    let state = seed
    return () => {
        state = (state + 0x6d2b79f5) | 0
        let mixed = Math.imul(state ^ (state >>> 15), 1 | state)
        mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed
        return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296
    }
}

/** The area of a surface's triangles, added up one after another, so a number up to the total picks a triangle by its size. */
function runningAreas(surface: DustSurface): Float64Array {
    const { positions, triangles } = surface
    const running = new Float64Array(triangles.length / 3)
    let total = 0
    for (let triangle = 0; triangle < running.length; triangle++) {
        const first = triangles[triangle * 3] * 3
        const second = triangles[triangle * 3 + 1] * 3
        const third = triangles[triangle * 3 + 2] * 3
        const sideX = positions[second] - positions[first]
        const sideY = positions[second + 1] - positions[first + 1]
        const sideZ = positions[second + 2] - positions[first + 2]
        const otherX = positions[third] - positions[first]
        const otherY = positions[third + 1] - positions[first + 1]
        const otherZ = positions[third + 2] - positions[first + 2]
        total +=
            Math.hypot(
                sideY * otherZ - sideZ * otherY,
                sideZ * otherX - sideX * otherZ,
                sideX * otherY - sideY * otherX
            ) / 2
        running[triangle] = total
    }
    return running
}

function firstReaching(running: Float64Array, value: number): number {
    let low = 0
    let high = running.length - 1
    while (low < high) {
        const middle = (low + high) >> 1
        if (running[middle] < value) low = middle + 1
        else high = middle
    }
    return low
}

/** How many numbers a point is sent as: where it stands, three numbers of its own from 0 to 1, and its tint. */
const POINT_FLOATS = 7

/** `count` points spread evenly by area over some surfaces, as they are sent to the GPU. */
function scatterOver(surfaces: DustSurface[], count: number): Float32Array {
    const random = randomSource(20261112)
    const areas = surfaces.map(runningAreas)
    const running = new Float64Array(surfaces.length)
    let total = 0
    surfaces.forEach((surface, index) => {
        total += (areas[index][areas[index].length - 1] ?? 0) * surface.weight
        running[index] = total
    })
    const points = new Float32Array(count * POINT_FLOATS)
    for (let point = 0; point < count; point++) {
        const chosen = firstReaching(running, random() * total)
        const { positions, triangles, tint } = surfaces[chosen]
        const triangle = firstReaching(areas[chosen], random() * areas[chosen][areas[chosen].length - 1])
        const first = triangles[triangle * 3] * 3
        const second = triangles[triangle * 3 + 1] * 3
        const third = triangles[triangle * 3 + 2] * 3
        const drawnOne = random()
        const drawnTwo = random()
        // Folding the unit square onto the triangle keeps the points even across it.
        const folded = drawnOne + drawnTwo > 1
        const alongSide = folded ? 1 - drawnOne : drawnOne
        const alongOther = folded ? 1 - drawnTwo : drawnTwo
        for (let axis = 0; axis < 3; axis++) {
            const origin = positions[first + axis]
            points[point * POINT_FLOATS + axis] =
                origin +
                (positions[second + axis] - origin) * alongSide +
                (positions[third + axis] - origin) * alongOther
            points[point * POINT_FLOATS + 3 + axis] = random()
        }
        points[point * POINT_FLOATS + 6] = tint
    }
    return points
}

/**
 * What every kind of dust is told, as the GPU reads it: the matrix that takes a point to the screen; the
 * picture's size in pixels, the time and a sprite's size in pixels; how much of the dust shows and three
 * numbers of its kind; four more numbers; and four vectors of its kind.
 */
const TOLD_FLOATS = 44
const TOLD = { viewport: 16, time: 18, size: 19, opacity: 20, numbers: 21, vectors: 28 }

const SHARED = /* wgsl */ `
    struct Told {
        toScreen: mat4x4f,
        viewport: vec2f,
        time: f32,
        size: f32,
        opacity: f32,
        first: f32,
        second: f32,
        third: f32,
        more: vec4f,
        a: vec4f,
        b: vec4f,
        c: vec4f,
        d: vec4f,
    }
    @group(0) @binding(0) var<uniform> told: Told;

    struct Point {
        @location(0) position: vec3f,
        @location(1) seed: vec3f,
        @location(2) tint: f32,
    }

    struct Sprite {
        @builtin(position) position: vec4f,
        @location(0) fromCentre: vec2f,
        @location(1) gold: f32,
        @location(2) light: f32,
    }

    const PI = 3.14159265;
    const CREAM = vec3f(${DUST_COLOURS.cream.join(', ')});
    const GOLD = vec3f(${DUST_COLOURS.gold.join(', ')});
    const HALO = ${HALO.toFixed(1)};
    /** Under half a step of the canvas's eight bits (0.5 / 255) a pixel neither adds to what is there nor hides any of it. */
    const FAINTEST = 0.0019;

    /**
     * A point's square sprite, 'size' pixels across, round where the point stands on the screen. Only as much of
     * the square is drawn as can show: the core always, and the halo as far out as it is brighter than FAINTEST
     * for a point this bright. A point too faint to show at its centre is not drawn at all.
     */
    fn spriteOf(corner: u32, at: vec4f, size: f32, light: f32, gold: f32) -> Sprite {
        if (light * 0.36 < FAINTEST) {
            return Sprite(vec4f(2.0, 2.0, 2.0, 1.0), vec2f(0.0), gold, 0.0);
        }
        let haloShows = 1.0 - sqrt(FAINTEST / (0.2 * 0.36 * light));
        let shows = min(1.0, max(1.2 / HALO, haloShows) + 0.02);
        let fromCentre = vec2f(f32(corner & 1u), f32(corner >> 1u)) * 2.0 - 1.0;
        let offset = fromCentre * shows * size * at.w / told.viewport;
        return Sprite(vec4f(at.xy + offset, at.zw), fromCentre * shows, gold, light);
    }

    @fragment fn spriteFragment(sprite: Sprite) -> @location(0) vec4f {
        let distanceOut = length(sprite.fromCentre) * HALO;
        let core = 1.0 - smoothstep(0.75, 1.2, distanceOut);
        let halo = 0.2 * pow(max(0.0, 1.0 - distanceOut / HALO), 2.0);
        let alpha = max(core, halo) * sprite.light * 0.36;
        if (alpha < FAINTEST) {
            discard;
        }
        // Light adds up where points crowd, but each also hides a little of what is behind it, so a crowd glows in its own colour and never burns out to white.
        return vec4f(mix(CREAM, GOLD, sprite.gold) * alpha, alpha * 0.62);
    }
`

type DustKind = 'settling' | 'ring' | 'stream'

interface DustPipelines {
    of: Record<DustKind, GPURenderPipeline>
}
const pipelinesOf = new WeakMap<GPUDevice, DustPipelines>()

function makePipelines({ device, format }: Gpu): DustPipelines {
    const pipeline = (vertex: string) => {
        const module = device.createShaderModule({ code: SHARED + vertex })
        return device.createRenderPipeline({
            layout: 'auto',
            vertex: {
                module,
                entryPoint: 'pointVertex',
                buffers: [
                    {
                        arrayStride: POINT_FLOATS * 4,
                        stepMode: 'instance',
                        attributes: [
                            { shaderLocation: 0, offset: 0, format: 'float32x3' },
                            { shaderLocation: 1, offset: 12, format: 'float32x3' },
                            { shaderLocation: 2, offset: 24, format: 'float32' },
                        ],
                    },
                ],
            },
            fragment: {
                module,
                entryPoint: 'spriteFragment',
                targets: [
                    {
                        format,
                        blend: {
                            color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
                            alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
                        },
                    },
                ],
            },
            primitive: { topology: 'triangle-strip' },
        })
    }
    return { of: { settling: pipeline(SETTLING_VERTEX), ring: pipeline(RING_VERTEX), stream: pipeline(STREAM_VERTEX) } }
}

/** A cloud of points of light, drawn straight onto the canvas over whatever is there. */
export interface Dust {
    /** Where the cloud stands: placed, turned and sized like anything else in a scene. */
    node: Node
    visible: boolean
    /** The time, in seconds; a sprite's size, in pixels; how much of the dust shows; and up to seven numbers and four vectors of its kind. */
    time: number
    size: number
    opacity: number
    numbers: Float32Array
    vectors: Float32Array
    /** Tells the GPU where the cloud is on a picture `width` by `height` pixels, and everything above. */
    send(viewer: Viewer, width: number, height: number): void
    draw(pass: GPURenderPassEncoder): void
    dispose(): void
}

const toScreen = new Matrix4()

function dustOf(gpu: Gpu, kind: DustKind, points: Float32Array): Dust {
    const { device } = gpu
    let pipelines = pipelinesOf.get(device)
    if (!pipelines) pipelinesOf.set(device, (pipelines = makePipelines(gpu)))
    const pipeline = pipelines.of[kind]
    const count = points.length / POINT_FLOATS
    const buffer = device.createBuffer({
        size: points.byteLength,
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    })
    device.queue.writeBuffer(buffer, 0, points as GPUAllowSharedBufferSource)
    const told = new Float32Array(TOLD_FLOATS)
    const toldBuffer = device.createBuffer({
        size: told.byteLength,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    })
    const group = device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: { buffer: toldBuffer } }],
    })
    const dust: Dust = {
        node: new Node(),
        visible: false,
        time: 0,
        size: 6,
        opacity: 0,
        numbers: told.subarray(TOLD.numbers, TOLD.numbers + 7),
        vectors: told.subarray(TOLD.vectors, TOLD.vectors + 16),
        send(viewer, width, height) {
            dust.node.updateMatrixWorld()
            toScreen
                .multiplyMatrices(viewer.matrixWorldInverse, dust.node.matrixWorld)
                .premultiply(viewer.projectionForGpu)
            told.set(toScreen.elements)
            told[TOLD.viewport] = width
            told[TOLD.viewport + 1] = height
            told[TOLD.time] = dust.time
            told[TOLD.size] = dust.size
            told[TOLD.opacity] = dust.opacity
            device.queue.writeBuffer(toldBuffer, 0, told)
        },
        draw(pass) {
            pass.setPipeline(pipeline)
            pass.setBindGroup(0, group)
            pass.setVertexBuffer(0, buffer)
            pass.draw(4, count)
        },
        dispose() {
            buffer.destroy()
            toldBuffer.destroy()
        },
    }
    return dust
}

// first: how far the points are thrown, 1 to 0; second: how far that is, in millimetres
const SETTLING_VERTEX = /* wgsl */ `
    @vertex fn pointVertex(point: Point, @builtin(vertex_index) corner: u32) -> Sprite {
        let seed = point.seed;
        // Each point is thrown its own way and comes home at its own moment, the nearest first.
        var away = clamp(told.first * 1.5 - seed.x * 0.5, 0.0, 1.0);
        away = away * away * (3.0 - 2.0 * away);
        let thrown = normalize(seed - 0.5 + vec3f(0.0, 0.18, 0.0));
        let current = vec3f(sin(told.time * 0.8 + seed.y * 40.0), cos(told.time * 0.7 + seed.z * 40.0), sin(told.time * 0.6 + seed.x * 40.0));
        let place = point.position + thrown * away * told.second * (0.35 + seed.y) + current * told.second * (0.004 + away * 0.07);
        let light = told.opacity * (0.55 + point.tint * 0.6) * (1.0 - away * 0.55);
        return spriteOf(corner, told.toScreen * vec4f(place, 1.0), told.size * (0.8 + seed.z * 0.4), light, point.tint);
    }
`

/**
 * Points of light on some surfaces, which `scatter` throws out into the dark around them (1 thrown as far
 * as `reachMillimetres`, 0 settled on the surface). `opacity` is how much of them shows.
 */
export interface SettlingDust extends Dust {
    scatter(amount: number): void
}

export function makeSettlingDust(
    gpu: Gpu,
    count: number,
    surfaces: DustSurface[],
    reachMillimetres: number
): SettlingDust {
    const dust = dustOf(gpu, 'settling', scatterOver(surfaces, count))
    dust.numbers[0] = 1
    dust.numbers[1] = reachMillimetres
    return Object.assign(dust, {
        scatter(amount: number) {
            dust.numbers[0] = amount
        },
    })
}

// first: the wave; second: how far the ring is in; third: how far it has turned gold; more.x: its radius;
// a: its centre; b: the way across it; c: the way up it; d: where it is stirred, and how hard
const RING_VERTEX = /* wgsl */ `
    @vertex fn pointVertex(point: Point, @builtin(vertex_index) corner: u32) -> Sprite {
        let seed = point.seed;
        let time = told.time;
        let dream = told.third;
        let radius = told.more.x;
        let right = told.b.xyz;
        let up = told.c.xyz;
        let forward = cross(right, up);

        // The ring: most points in one bright band, the rest in fainter lanes outside it, all slowly circling.
        let lane = seed.z;
        let outside = smoothstep(0.7, 1.0, lane);
        let reach = 1.0 + (fract(lane * 9.37) - 0.5) * 0.07 + outside * outside * (0.12 + 1.1 * fract(lane * 23.1));
        let angle = seed.y * PI * 2.0 + time * 0.07 / pow(reach, 1.5);
        let bright = 0.62 + 0.38 * sin(angle * 3.0 - time * 0.5 + reach * 7.0);
        let onRing = told.a.xyz + ((right * cos(angle) + up * sin(angle)) + forward * (fract(lane * 5.71) - 0.5) * 0.25) * radius * reach;
        let ringLight = mix(1.05 * bright, 0.42, outside) * 0.64;
        let ringGold = 1.0 - outside * 0.5;

        // A wave runs up the camera from its back and puts each point out as it passes. A point that
        // is out takes its place in the ring, unseen, and is lit again there: so nothing is seen to fly.
        let passed = smoothstep(point.position.z - 2.0, point.position.z + 14.0, told.first);
        let inRing = step(0.995, passed);
        var place = mix(point.position, onRing, inRing);

        // Nothing is ever quite still, and one point in ten is dust that hangs off the ring.
        let loose = smoothstep(0.9, 1.0, seed.z);
        let wobble = vec3f(sin(time * 0.9 + seed.y * 50.0), cos(time * 0.8 + seed.z * 70.0), sin(time * 0.7 + seed.x * 30.0));
        place += wobble * radius * (0.004 + loose * 0.068) * mix(0.3, 1.0, inRing);

        // The pointer stirs the ring like a hand through dust in a beam: pushed aside and swirled.
        let fromPointer = place - told.d.xyz;
        let stirred = exp(-dot(fromPointer, fromPointer) / (radius * radius * 0.07)) * told.d.w * inRing;
        let outward = normalize(fromPointer + forward * 0.0001);
        place += (outward * (0.3 + 1.4 * seed.y * seed.y) * 0.1 + cross(forward, outward) * 0.09 * sin(time * 1.7 + seed.z * 6.28)) * stirred * radius;

        // On the camera a point is cream, or gold on glass. In the ring the band comes up first, cream, as the last of
        // the camera goes: the lens's own rim, left standing. Then it turns to gold and the lanes outside it come up.
        let onCamera = (1.0 - passed) * (0.5 + point.tint * 0.5);
        let inTheRing = told.second * mix(dream, 1.0, 1.0 - outside) * ringLight * mix(0.42, 1.0, dream) * (1.0 - loose * 0.45);
        let gold = mix(point.tint, ringGold * dream, inRing);
        let light = told.opacity * mix(onCamera, inTheRing, inRing);
        return spriteOf(corner, told.toScreen * vec4f(place, 1.0), told.size, light, gold);
    }
`

/**
 * Points of light on some surfaces that end as a ring about `centre`, lying in the plane of `right` and
 * `up`. `wave` is how far along the surfaces' own z a wave has run that puts their points out, the lowest z
 * first. `ringIn` brings up the ring's one bright band, cream, where the points that are out have gone;
 * `dream` then turns it gold and brings up the fainter lanes around it. `stir` is a point the ring is pushed
 * away from, and how hard.
 */
export interface RingDust extends Dust {
    shape(wave: number, ringIn: number, dream: number, radius: number): void
    /** The ring's centre, the way across it, the way up it and where it is stirred: four numbers each, the last of the first three unused. */
    centre: Float32Array
    right: Float32Array
    up: Float32Array
    stir: Float32Array
}

export function makeRingDust(gpu: Gpu, count: number, surfaces: DustSurface[]): RingDust {
    const dust = dustOf(gpu, 'ring', scatterOver(surfaces, count))
    dust.numbers.set([-1e6, 0, 0, 40])
    dust.vectors.set([0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0])
    return Object.assign(dust, {
        shape(wave: number, ringIn: number, dream: number, radius: number) {
            dust.numbers.set([wave, ringIn, dream, radius])
        },
        centre: dust.vectors.subarray(0, 4),
        right: dust.vectors.subarray(4, 8),
        up: dust.vectors.subarray(8, 12),
        stir: dust.vectors.subarray(12, 16),
    })
}

// first: how far the burst has gone; a: where it leaves; b: where it lands
const STREAM_VERTEX = /* wgsl */ `
    @vertex fn pointVertex(point: Point, @builtin(vertex_index) corner: u32) -> Sprite {
        let seed = point.seed;
        // Each point leaves at its own moment, so the stream has a head and a tail.
        let along = clamp(told.first * 1.7 - seed.x * 0.7, 0.0, 1.0);
        let eased = along * along * (3.0 - 2.0 * along);
        let whole = told.b.xyz - told.a.xyz;
        let span = length(whole);
        let up = vec3f(0.0, 1.0, 0.0);
        let side = normalize(cross(whole, up) + 0.0001);
        let swell = sin(eased * PI);
        // Wide where it leaves the screen, a loose arc on the way, a point where it lands.
        let spread = (side * (seed.y - 0.5) + up * (seed.z - 0.5)) * span * (0.34 * (1.0 - eased) * (1.0 - eased) + 0.1 * swell);
        let place = mix(told.a.xyz, told.b.xyz, eased) + up * span * 0.16 * swell + spread;
        let light = told.opacity * sin(along * PI) * (0.55 + seed.z * 0.6);
        return spriteOf(corner, told.toScreen * vec4f(place, 1.0), told.size * (0.7 + seed.y * 0.5), light, 1.0);
    }
`

/**
 * A burst of points that leaves `from`, arcs over and lands on `to` as `progress` goes from 0 to 1. Nothing
 * shows before 0 or after 1.
 */
export interface StreamDust extends Dust {
    progress(amount: number): void
    from: Float32Array
    to: Float32Array
}

export function makeStreamDust(gpu: Gpu, count: number): StreamDust {
    const random = randomSource(7)
    const points = new Float32Array(count * POINT_FLOATS)
    for (let point = 0; point < count; point++) {
        for (let axis = 0; axis < 3; axis++) points[point * POINT_FLOATS + 3 + axis] = random()
    }
    const dust = dustOf(gpu, 'stream', points)
    dust.numbers[0] = 2
    return Object.assign(dust, {
        progress(amount: number) {
            dust.numbers[0] = amount
        },
        from: dust.vectors.subarray(0, 4),
        to: dust.vectors.subarray(4, 8),
    })
}
