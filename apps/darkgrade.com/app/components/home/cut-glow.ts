import { type Gpu, WHOLE_PICTURE_VERTEX } from '@/app/components/scenes/gpu'
import { Colour } from '@/app/components/scenes/space'

/** The light that spills from what is gold in the picture, as it was tuned by eye. */
const LIGHT = {
    /** How bright a part of the picture must be before it throws light, and how gradually it starts to. */
    threshold: 0.48,
    knee: 0.4,
    /** The tight glow round a light, the wide halo film puts beyond it, and the streak a lens draws across it. */
    glow: 0.39,
    halo: 0.58,
    haloColour: '#ff5a26',
    streak: 0.115,
    streakColour: '#ffd9a8',
    /** How strong all of it is while nothing in the picture is flashing. */
    strength: 2.5,
}

const SHADERS = /* wgsl */ `
    ${WHOLE_PICTURE_VERTEX}

    @group(0) @binding(0) var input: texture_2d<f32>;
    @group(0) @binding(1) var inputSampler: sampler;
    /** For the pass that keeps what is bright: a pixel of the picture, the threshold and the knee. For a blur: the step between taps. For two blurs in one pass: the first's step, then the second's. */
    @group(0) @binding(2) var<uniform> told: vec4f;
    /** What the second of two blurs in one pass reads, when it is not what the first reads. */
    @group(0) @binding(3) var second: texture_2d<f32>;

    /**
     * Keeps what throws light, at a quarter of the picture's size: only what is both bright and
     * warm. The cream lines of the drawing are bright too, and are left as they are.
     */
    @fragment fn brightFragment(picture: WholePicture) -> @location(0) vec4f {
        let colour = (
            textureSampleLevel(input, inputSampler, picture.uv + told.xy * vec2f(-1.0, -1.0), 0.0).rgb +
            textureSampleLevel(input, inputSampler, picture.uv + told.xy * vec2f(1.0, -1.0), 0.0).rgb +
            textureSampleLevel(input, inputSampler, picture.uv + told.xy * vec2f(-1.0, 1.0), 0.0).rgb +
            textureSampleLevel(input, inputSampler, picture.uv + told.xy * vec2f(1.0, 1.0), 0.0).rgb
        ) * 0.25;
        let brightest = max(colour.r, max(colour.g, colour.b));
        let warm = smoothstep(0.1, 0.3, (colour.r - colour.b) / max(brightest, 0.001));
        return vec4f(colour * warm * smoothstep(told.z, told.z + told.w, brightest), 1.0);
    }

    /** A gaussian blur of a picture along the step, for a glow. */
    fn blurred(source: texture_2d<f32>, uv: vec2f, step: vec2f) -> vec4f {
        var colour = textureSampleLevel(source, inputSampler, uv, 0.0).rgb * 0.227027;
        colour += (
            textureSampleLevel(source, inputSampler, uv + step * 1.384615, 0.0).rgb +
            textureSampleLevel(source, inputSampler, uv - step * 1.384615, 0.0).rgb
        ) * 0.316216;
        colour += (
            textureSampleLevel(source, inputSampler, uv + step * 3.230769, 0.0).rgb +
            textureSampleLevel(source, inputSampler, uv - step * 3.230769, 0.0).rgb
        ) * 0.07027;
        return vec4f(colour, 1.0);
    }

    /** A long even fall of a picture along the step, for a streak. */
    fn streaked(source: texture_2d<f32>, uv: vec2f, step: vec2f) -> vec4f {
        var colour = vec3f(0.0);
        var total = 0.0;
        for (var tap = -9; tap <= 9; tap++) {
            let weight = exp(-abs(f32(tap)) * 0.3);
            colour += textureSampleLevel(source, inputSampler, uv + step * f32(tap), 0.0).rgb * weight;
            total += weight;
        }
        return vec4f(colour / total, 1.0);
    }

    @fragment fn blurFragment(picture: WholePicture) -> @location(0) vec4f {
        return blurred(input, picture.uv, told.xy);
    }

    struct StreakAndBlur {
        @location(0) streak: vec4f,
        @location(1) blur: vec4f,
    }

    /** The streak's first pass and the glow's, both of the sharp highlights, drawn in one. */
    @fragment fn firstStreakAndBlur(picture: WholePicture) -> StreakAndBlur {
        return StreakAndBlur(streaked(input, picture.uv, told.xy), blurred(input, picture.uv, told.zw));
    }

    /** The second pass of each, drawn in one: the streak along what its first pass left, the glow down what its own did. */
    @fragment fn secondStreakAndBlur(picture: WholePicture) -> StreakAndBlur {
        return StreakAndBlur(streaked(input, picture.uv, told.xy), blurred(second, picture.uv, told.zw));
    }
`

/** The light alone, to be added to the picture already on the canvas. */
const LIGHT_SHADERS = /* wgsl */ `
    ${WHOLE_PICTURE_VERTEX}

    struct Told {
        haloColour: vec3f,
        glow: f32,
        streakColour: vec3f,
        halo: f32,
        streak: f32,
        strength: f32,
    }
    @group(0) @binding(0) var glow: texture_2d<f32>;
    @group(0) @binding(1) var halo: texture_2d<f32>;
    @group(0) @binding(2) var streak: texture_2d<f32>;
    @group(0) @binding(3) var soft: sampler;
    @group(0) @binding(4) var<uniform> told: Told;

    @fragment fn lightFragment(picture: WholePicture) -> @location(0) vec4f {
        let light = (
            textureSampleLevel(glow, soft, picture.uv, 0.0).rgb * told.glow +
            textureSampleLevel(halo, soft, picture.uv, 0.0).rgb * told.haloColour * told.halo +
            textureSampleLevel(streak, soft, picture.uv, 0.0).rgb * told.streakColour * told.streak
        ) * told.strength;
        let peak = max(light.r, max(light.g, light.b));
        // Most of the picture is out of reach of any light. Less than half a step of the canvas's eight bits
        // (0.5 / 255) adds nothing to it, so nothing is written there and the picture is not blended with it.
        if (peak < 0.0019) {
            discard;
        }
        return vec4f(light, peak);
    }
`

const SOFT_FORMAT: GPUTextureFormat = 'rgba16float'

/** A blur from one soft picture into another: which way and how far its taps step, in texels of the picture it reads. */
interface BlurStep {
    from: number
    to: number
    across: number
    down: number
}

/** The soft pictures the light is worked out in: five at a quarter of the picture's size and two at an eighth. */
const QUARTER = 0
const STREAK_SPARE = 1
const STREAK = 2
const GLOW_SPARE = 3
const EIGHTH = 4
const EIGHTH_SPARE = 5
/**
 * The streak and the glow are each two blurs of the sharp highlights. They are drawn two to a pass, each pass
 * into two pictures at once: a pass costs the GPU's process much the same whatever is drawn in it, and the light
 * was ten of the twelve passes in a frame.
 */
const STREAKS: [BlurStep, BlurStep] = [
    { from: QUARTER, to: STREAK_SPARE, across: 2.4, down: 0 },
    { from: STREAK_SPARE, to: STREAK, across: 5.5, down: 0 },
]
const GLOWS: [BlurStep, BlurStep] = [
    { from: QUARTER, to: GLOW_SPARE, across: 1, down: 0 },
    { from: GLOW_SPARE, to: QUARTER, across: 0, down: 1 },
]
/** The halo is the glow blurred again, at an eighth. */
const HALOS: BlurStep[] = [
    { from: QUARTER, to: EIGHTH_SPARE, across: 1, down: 0 },
    { from: EIGHTH_SPARE, to: EIGHTH, across: 0, down: 1 },
    { from: EIGHTH, to: EIGHTH_SPARE, across: 2.2, down: 0 },
    { from: EIGHTH_SPARE, to: EIGHTH, across: 0, down: 2.2 },
]

/**
 * Light that spills, as it does through a lens onto film. Once the picture is on the canvas, what is bright
 * and warm in it is blurred three ways (a tight glow, a wide coloured halo, a faint streak across), and that
 * light is added over the picture. The picture itself is not redrawn or changed.
 */
export function createGlow({ device, format }: Gpu) {
    const module = device.createShaderModule({ code: SHADERS })
    const lightModule = device.createShaderModule({ code: LIGHT_SHADERS })
    const softPass = (entryPoint: string, targets = 1) =>
        device.createRenderPipeline({
            layout: 'auto',
            vertex: { module, entryPoint: 'wholePicture' },
            fragment: { module, entryPoint, targets: Array.from({ length: targets }, () => ({ format: SOFT_FORMAT })) },
        })
    const pipelines = {
        bright: softPass('brightFragment'),
        blur: softPass('blurFragment'),
        firstStreakAndBlur: softPass('firstStreakAndBlur', 2),
        secondStreakAndBlur: softPass('secondStreakAndBlur', 2),
        light: device.createRenderPipeline({
            layout: 'auto',
            vertex: { module: lightModule, entryPoint: 'wholePicture' },
            fragment: {
                module: lightModule,
                entryPoint: 'lightFragment',
                targets: [
                    {
                        format,
                        blend: {
                            color: { srcFactor: 'one', dstFactor: 'one' },
                            alpha: { srcFactor: 'one', dstFactor: 'one' },
                        },
                    },
                ],
            },
        }),
    }
    const sharp = device.createSampler()
    const soft = device.createSampler({ magFilter: 'linear', minFilter: 'linear' })
    const uniform = (floats: number) =>
        device.createBuffer({ size: floats * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST })
    const brightTold = uniform(4)
    const pairTold = [uniform(4), uniform(4)]
    const haloTold = HALOS.map(() => uniform(4))
    const lightTold = uniform(12)
    const [haloColour, streakColour] = [new Colour(LIGHT.haloColour), new Colour(LIGHT.streakColour)]
    const lightNumbers = new Float32Array([
        ...[haloColour.r, haloColour.g, haloColour.b, LIGHT.glow],
        ...[streakColour.r, streakColour.g, streakColour.b, LIGHT.halo],
        ...[LIGHT.streak, LIGHT.strength, 0, 0],
    ])
    device.queue.writeBuffer(lightTold, 0, lightNumbers)

    let size = { width: 0, height: 0 }
    let pictures: GPUTexture[] = []
    let views: GPUTextureView[] = []
    let pairGroups: GPUBindGroup[] = []
    let haloGroups: GPUBindGroup[] = []
    let lightGroup: GPUBindGroup | undefined
    let strength = LIGHT.strength

    /** Makes the soft pictures for a picture of a new size, and tells each pass what that size makes of its steps. */
    function fit(width: number, height: number) {
        size = { width, height }
        for (const picture of pictures) picture.destroy()
        const [quarterWidth, quarterHeight] = [Math.ceil(width / 4), Math.ceil(height / 4)]
        const eighth = [Math.ceil(quarterWidth / 2), Math.ceil(quarterHeight / 2)]
        const quarter = [quarterWidth, quarterHeight]
        const sizes = [quarter, quarter, quarter, quarter, eighth, eighth]
        pictures = sizes.map(each =>
            device.createTexture({
                size: each,
                format: SOFT_FORMAT,
                usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
            })
        )
        views = pictures.map(picture => picture.createView())
        device.queue.writeBuffer(brightTold, 0, new Float32Array([1 / width, 1 / height, LIGHT.threshold, LIGHT.knee]))
        const stepOf = (blur: BlurStep) => [blur.across / sizes[blur.from][0], blur.down / sizes[blur.from][1]]
        pairGroups = [0, 1].map(pass => {
            device.queue.writeBuffer(
                pairTold[pass],
                0,
                new Float32Array([...stepOf(STREAKS[pass]), ...stepOf(GLOWS[pass])])
            )
            const reads: GPUBindGroupEntry[] = [
                { binding: 0, resource: views[STREAKS[pass].from] },
                { binding: 1, resource: soft },
                { binding: 2, resource: { buffer: pairTold[pass] } },
            ]
            // the first pass reads the highlights for both; the second reads what each first pass left
            if (pass === 1) reads.push({ binding: 3, resource: views[GLOWS[pass].from] })
            const pipeline = pass === 0 ? pipelines.firstStreakAndBlur : pipelines.secondStreakAndBlur
            return device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: reads })
        })
        haloGroups = HALOS.map((blur, index) => {
            device.queue.writeBuffer(haloTold[index], 0, new Float32Array([...stepOf(blur), 0, 0]))
            return device.createBindGroup({
                layout: pipelines.blur.getBindGroupLayout(0),
                entries: [
                    { binding: 0, resource: views[blur.from] },
                    { binding: 1, resource: soft },
                    { binding: 2, resource: { buffer: haloTold[index] } },
                ],
            })
        })
        lightGroup = device.createBindGroup({
            layout: pipelines.light.getBindGroupLayout(0),
            entries: [
                { binding: 0, resource: views[QUARTER] },
                { binding: 1, resource: views[EIGHTH] },
                { binding: 2, resource: views[STREAK] },
                { binding: 3, resource: soft },
                { binding: 4, resource: { buffer: lightTold } },
            ],
        })
    }

    /** Draws over the whole of each target, which is cleared first unless it is `kept`. */
    function whole(
        encoder: GPUCommandEncoder,
        targets: GPUTextureView[],
        pipeline: GPURenderPipeline,
        group: GPUBindGroup,
        kept = false
    ) {
        const pass = encoder.beginRenderPass({
            colorAttachments: targets.map(view => ({ view, loadOp: kept ? 'load' : 'clear', storeOp: 'store' })),
        })
        pass.setPipeline(pipeline)
        pass.setBindGroup(0, group)
        pass.draw(3)
        pass.end()
    }

    return {
        /** How strong the light is against its usual: 1 at rest. */
        strengthen: (amount: number) => {
            if (LIGHT.strength * amount === strength) return
            strength = lightNumbers[9] = LIGHT.strength * amount
            device.queue.writeBuffer(lightTold, 0, lightNumbers)
        },
        /** Adds the light over the picture that has just been drawn on the canvas, whose passes have ended. */
        over: (encoder: GPUCommandEncoder, canvas: GPUTextureView, width: number, height: number) => {
            if (size.width !== width || size.height !== height) fit(width, height)
            const brightGroup = device.createBindGroup({
                layout: pipelines.bright.getBindGroupLayout(0),
                entries: [
                    { binding: 0, resource: canvas },
                    { binding: 1, resource: sharp },
                    { binding: 2, resource: { buffer: brightTold } },
                ],
            })
            whole(encoder, [views[QUARTER]], pipelines.bright, brightGroup)
            whole(encoder, [views[STREAKS[0].to], views[GLOWS[0].to]], pipelines.firstStreakAndBlur, pairGroups[0])
            whole(encoder, [views[STREAKS[1].to], views[GLOWS[1].to]], pipelines.secondStreakAndBlur, pairGroups[1])
            HALOS.forEach((blur, index) => whole(encoder, [views[blur.to]], pipelines.blur, haloGroups[index]))
            whole(encoder, [canvas], pipelines.light, lightGroup!, true)
        },
        dispose: () => {
            for (const picture of pictures) picture.destroy()
            for (const buffer of [brightTold, lightTold, ...pairTold, ...haloTold]) buffer.destroy()
        },
    }
}
