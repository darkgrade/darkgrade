import { DUST_COLOURS } from '@/app/components/home/cut-dust'
import type { Shot } from '@/app/components/home/cut-scene'
import { approach } from '@/app/components/home/motion'
import type { Frame } from '@/app/components/home/viewport'
import type { Gpu } from '@/app/components/scenes/gpu'
import { Viewer, degreesToRadians } from '@/app/components/scenes/space'

/**
 * Dust flowing behind the whole picture, along hundreds of long lines that lie one above another
 * from the foot of the page to its top. The lines all follow the same slow swells, so they move
 * as a cloth does, drawing together into bright folds and apart again, and every point travels
 * along its line. Each line lies at a depth of its own and the page is seen through a lens: the
 * lines at the focus distance are fine and sharp, the rest soft discs, nearer and further.
 * A point is sent as how far along its line it starts, which line, 0 to 1, and a number of its own.
 */
const SHADERS = /* wgsl */ `
    struct Told {
        projection: mat4x4f,
        viewport: vec2f,
        time: f32,
        phase: f32,
        reach: vec2f,
        lean: vec2f,
        away: f32,
        focus: f32,
        blur: f32,
        projected: f32,
        size: f32,
        mostSize: f32,
        opacity: f32,
        calmLeft: f32,
    }
    @group(0) @binding(0) var<uniform> told: Told;

    struct Sprite {
        @builtin(position) position: vec4f,
        @location(0) fromCentre: vec2f,
        @location(1) light: f32,
        @location(2) gold: f32,
        @location(3) open: f32,
    }

    const CREAM = vec3f(${DUST_COLOURS.cream.join(', ')});
    const GOLD = vec3f(${DUST_COLOURS.gold.join(', ')});
    /** Under half a step of the canvas's eight bits (0.5 / 255) a pixel adds nothing to what is there. */
    const FAINTEST = 0.0019;
    const NOT_DRAWN = Sprite(vec4f(2.0, 2.0, 2.0, 1.0), vec2f(0.0), 0.0, 0.0, 0.0);

    @vertex fn pointVertex(@location(0) point: vec3f, @builtin(vertex_index) corner: u32) -> Sprite {
        let line = point.y;
        let depth = fract(line * 71.3) - 0.5;
        let pace = 0.004 + 0.007 * fract(line * 13.7);
        let along = fract(point.x + told.time * pace);
        let at = vec2f(along, line) * 2.0 - 1.0;
        let flow = told.time * 0.05 + told.phase;
        // the swells every line follows: neighbours bend together, so the lines read as one cloth
        let bend =
            sin(at.x * 1.7 + at.y * 2.3 + flow * 1.3) * 0.3 +
            sin(at.x * 3.2 - at.y * 1.5 - flow * 0.9 + 2.0) * 0.14 +
            sin(at.x * 0.8 + at.y * 4.6 + flow * 0.55) * 0.27;
        let fold = sin(at.x * 2.4 - at.y * 3.1 + flow * 0.8 + 1.0);

        let place = vec3f(
            at.x * told.reach.x + told.lean.x * depth * 1.2,
            (at.y * 1.2 + bend) * told.reach.y + told.lean.y * depth * 0.8,
            -(told.away + depth * 5.0 + fold * 1.3)
        );

        let away = max(0.05, -place.z);
        let circle = told.blur * abs(away - told.focus) / away * told.projected;
        let size = min(told.mostSize, told.size + circle * 2.0);
        let spread = (told.size * told.size) / (size * size);
        // light runs along each line in long pulses, the way it runs along a thread
        let pulse = 0.5 + 0.5 * sin(along * 15.0 + line * 37.0 - told.time * 0.5);
        // one point in forty is a bright one: out of focus, these are the discs that are seen
        let own = 0.35 + 0.65 * point.z + 4.0 * step(0.975, fract(point.z * 57.3));
        // a line goes out before the place where its points come round again
        let ends = smoothstep(0.0, 0.06, along) * (1.0 - smoothstep(0.94, 1.0, along));
        var light = told.opacity * own * (0.3 + 0.7 * pulse * pulse) * mix(spread, sqrt(spread), 0.55) * ends * smoothstep(0.6, 2.4, away);
        let onScreen = told.projection * vec4f(place, 1.0);
        // the words stand on the left of a wide window: the dust is quieter behind them
        light *= mix(1.0, smoothstep(-1.1, 0.25, onScreen.x / onScreen.w), told.calmLeft);
        // a point that faint all over is not drawn
        if (light < FAINTEST) {
            return NOT_DRAWN;
        }
        let open = smoothstep(1.5, 5.0, circle / told.size);
        // Only as much of a point's square is drawn as can show. An open disc can show to its rim, and so all of
        // its square is drawn; a speck alone falls away from its centre, and is drawn as far out as the speck and
        // what little there is of the disc can together reach FAINTEST.
        var shows = 1.0;
        if (0.55 * open * light < FAINTEST * 0.5) {
            shows = min(1.0, sqrt(max(0.0, log(2.0 * (1.0 - open) * light / FAINTEST)) / 3.4) + 0.02);
        }
        let fromCentre = (vec2f(f32(corner & 1u), f32(corner >> 1u)) * 2.0 - 1.0) * shows;
        let offset = fromCentre * size * onScreen.w / told.viewport;
        return Sprite(vec4f(onScreen.xy + offset, onScreen.zw), fromCentre, light, pulse * (0.3 + 0.6 * fract(line * 29.3)), open);
    }

    @fragment fn pointFragment(sprite: Sprite) -> @location(0) vec4f {
        let fromCentre = length(sprite.fromCentre);
        let speck = exp(-fromCentre * fromCentre * 3.4);
        let disc = (1.0 - smoothstep(0.78, 1.0, fromCentre)) * (0.8 + 0.3 * smoothstep(0.4, 0.9, fromCentre));
        let alpha = min(1.0, mix(speck, disc * 0.5, sprite.open) * sprite.light);
        if (alpha < FAINTEST) {
            discard;
        }
        // colour and cover go together: the canvas is composed with its colour already multiplied by its cover, and a colour above its cover is cut down to it, channel by channel, which turns gold green
        return vec4f(mix(CREAM, GOLD, sprite.gold) * alpha, alpha);
    }
`

/** Where each thing the GPU is told is, among the numbers it is sent. */
const TOLD = {
    viewport: 16,
    time: 18,
    phase: 19,
    reach: 20,
    lean: 22,
    away: 24,
    focus: 25,
    blur: 26,
    projected: 27,
    size: 28,
    mostSize: 29,
    opacity: 30,
    calmLeft: 31,
}

/** How many points lie along a line, and how many lines there are. */
const GRID = { wide: [300, 170], narrow: [130, 120] }
const FIELD_OF_VIEW_DEGREES = 30
/** How far off the middle of the lines' depths is, in the backdrop's own units, and how far the lines reach either side of the middle of the page, across and up. */
const AWAY = 10
const REACH = { across: 7.6, up: 3.5 }
/** A point's disc out of focus, as a share of how far off it is. */
const BLUR = 0.018
const CSS_PIXELS_ACROSS_A_POINT = 1.7
/** How bright the sheet is, at most: it lies behind words. */
const OPACITY = 0.8

export interface Backdrop {
    /** Told every frame, with the shot as it is being held. */
    update(frame: Frame, shot: Readonly<Shot>): void
    /** Laid under whatever is already on the canvas: it shows only where the picture has left the canvas clear. */
    draw(pass: GPURenderPassEncoder): void
    dispose(): void
}

/** A steady source of numbers from 0 to 1, so every visit draws the same backdrop. */
function randomSource(seed: number): () => number {
    let state = seed
    return () => {
        state = (state + 0x6d2b79f5) | 0
        let mixed = Math.imul(state ^ (state >>> 15), 1 | state)
        mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed
        return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296
    }
}

/**
 * The backdrop of the home page: dust in the same cream and gold as the ring the page ends on,
 * flowing behind everything along lines that move as a cloth does. It is drawn after the picture
 * and only where the picture has left the canvas clear. Its swells roll on with time and a little further with every move the
 * viewer makes about the camera, its focus is pulled as those moves are made, and the pointer
 * leans it.
 */
export function makeBackdrop({ device, format }: Gpu): Backdrop {
    const [columns, rows] = innerWidth < 900 ? GRID.narrow : GRID.wide
    const random = randomSource(1113)
    const places = new Float32Array(columns * rows * 3)
    for (let row = 0; row < rows; row++) {
        for (let column = 0; column < columns; column++) {
            const point = (row * columns + column) * 3
            // points are shaken along their line, so it reads as dust; every point of a line shares its line exactly
            places[point] = (column + random()) / columns
            places[point + 1] = (row + 0.5) / rows
            places[point + 2] = random()
        }
    }
    const points = device.createBuffer({
        size: places.byteLength,
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    })
    device.queue.writeBuffer(points, 0, places)
    const module = device.createShaderModule({ code: SHADERS })
    const pipeline = device.createRenderPipeline({
        layout: 'auto',
        vertex: {
            module,
            entryPoint: 'pointVertex',
            buffers: [
                {
                    arrayStride: 12,
                    stepMode: 'instance',
                    attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }],
                },
            ],
        },
        fragment: {
            module,
            entryPoint: 'pointFragment',
            targets: [
                {
                    format,
                    // laid under whatever is already drawn
                    blend: {
                        color: { srcFactor: 'one-minus-dst-alpha', dstFactor: 'one' },
                        alpha: { srcFactor: 'one-minus-dst-alpha', dstFactor: 'one' },
                    },
                },
            ],
        },
        primitive: { topology: 'triangle-strip' },
    })
    const told = new Float32Array(32)
    told.set([REACH.across, REACH.up], TOLD.reach)
    told[TOLD.away] = AWAY
    told[TOLD.blur] = BLUR
    const toldBuffer = device.createBuffer({
        size: told.byteLength,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    })
    const group = device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: { buffer: toldBuffer } }],
    })
    const viewer = new Viewer(FIELD_OF_VIEW_DEGREES, 1, 0.05, 100)
    let focus = AWAY
    let phase: number | undefined
    let leanAcross = 0
    let leanDown = 0

    return {
        update(frame, shot) {
            const turned = degreesToRadians(shot.azimuth)
            // every move the viewer makes about the camera rolls the swells on and pulls the focus through them
            const wantedPhase = turned * 0.55
            const wantedFocus = AWAY * (1 + 0.16 * Math.sin(turned * 1.3 + 0.6))
            phase =
                phase === undefined || frame.still ? wantedPhase : approach(phase, wantedPhase, 1.4, frame.deltaSeconds)
            focus = frame.still ? wantedFocus : approach(focus, wantedFocus, 1.4, frame.deltaSeconds)
            leanAcross = approach(leanAcross, frame.pointerSeen ? frame.pointer.x : 0, 2, frame.deltaSeconds)
            leanDown = approach(leanDown, frame.pointerSeen ? frame.pointer.y : 0, 2, frame.deltaSeconds)
            const pixelRatio = frame.width / frame.cssWidth
            if (viewer.aspect !== frame.width / frame.height) {
                viewer.aspect = frame.width / frame.height
                viewer.updateProjectionMatrix()
            }
            told.set(viewer.projectionForGpu.elements)
            told.set([frame.width, frame.height, frame.seconds, phase], TOLD.viewport)
            told.set([-leanAcross, leanDown], TOLD.lean)
            told[TOLD.focus] = focus
            told[TOLD.projected] = frame.height / (2 * Math.tan(degreesToRadians(FIELD_OF_VIEW_DEGREES / 2)))
            told[TOLD.size] = CSS_PIXELS_ACROSS_A_POINT * pixelRatio
            told[TOLD.mostSize] = 30 * pixelRatio
            // it steps back for the laptop's screen and for the closing ring
            told[TOLD.opacity] = OPACITY * shot.ink * (1 - 0.6 * shot.onScreen) * (1 - 0.45 * shot.ring)
            told[TOLD.calmLeft] = frame.cssWidth < 900 ? 0 : 0.6 * (1 - shot.onLens)
            device.queue.writeBuffer(toldBuffer, 0, told)
        },
        draw(pass) {
            pass.setPipeline(pipeline)
            pass.setBindGroup(0, group)
            pass.setVertexBuffer(0, points)
            pass.draw(4, columns * rows)
        },
        dispose() {
            points.destroy()
            toldBuffer.destroy()
        },
    }
}
