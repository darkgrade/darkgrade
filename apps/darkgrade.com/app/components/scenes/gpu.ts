/// <reference types="@webgpu/types" />

/** The GPU the page draws with, and the pixel format its canvases are shown in. One device is shared by every canvas. */
export interface Gpu {
    device: GPUDevice
    format: GPUTextureFormat
}

/** How many samples a pixel has where the edges of surfaces are smoothed. */
export const SAMPLES = 4
export const DEPTH_FORMAT: GPUTextureFormat = 'depth24plus'

let shared: Promise<Gpu> | undefined

/** Asks for the GPU once, however many canvases draw with it. Fails in a browser without WebGPU. */
export function requestGpu(): Promise<Gpu> {
    shared ??= (async () => {
        const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' })
        if (!adapter) throw new Error('This browser cannot draw with WebGPU')
        const device = await adapter.requestDevice()
        void device.lost.then(lost => {
            if (lost.reason !== 'destroyed') console.error('The GPU was lost', lost.message)
        })
        return { device, format: navigator.gpu.getPreferredCanvasFormat() }
    })()
    return shared
}

/**
 * A canvas the GPU draws on. Surfaces are drawn into a texture of four samples a pixel, which is resolved
 * onto the canvas when their pass ends; everything else is drawn on the canvas itself, which can also be
 * read back as a texture between passes.
 */
export class Surface {
    width = 1
    height = 1
    private readonly context: GPUCanvasContext
    private smoothedColour: GPUTexture | undefined
    private smoothedDepth: GPUTexture | undefined
    private smoothedViews: { colour: GPUTextureView; depth: GPUTextureView } | undefined

    constructor(
        readonly gpu: Gpu,
        readonly canvas: HTMLCanvasElement
    ) {
        const context = canvas.getContext('webgpu')
        if (!context) throw new Error('The canvas cannot be drawn on with WebGPU')
        this.context = context
        context.configure({
            device: gpu.device,
            format: gpu.format,
            alphaMode: 'premultiplied',
            usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
        })
    }

    resize(width: number, height: number) {
        if (this.width === width && this.height === height) return
        this.width = this.canvas.width = width
        this.height = this.canvas.height = height
        this.releaseSmoothed()
    }

    /** The canvas's own texture for the frame being drawn. */
    texture(): GPUTexture {
        return this.context.getCurrentTexture()
    }

    /** The four-sample colour and depth a pass of surfaces is drawn into. Made when first asked for, at the canvas's size. */
    smoothed(): { colour: GPUTextureView; depth: GPUTextureView } {
        if (this.smoothedViews) return this.smoothedViews
        const size = [this.width, this.height]
        // Both are cleared when their pass begins and thrown away when it ends (the colour is resolved onto the canvas),
        // so they are asked for as transient: a GPU that draws in tiles then keeps no memory for them at all, where four
        // samples of colour and depth were some 200 MB at a wide window. A browser without the flag (it is undefined) keeps them as before.
        const usage = GPUTextureUsage.RENDER_ATTACHMENT | (GPUTextureUsage.TRANSIENT_ATTACHMENT ?? 0)
        const { device, format } = this.gpu
        this.smoothedColour = device.createTexture({ size, format, sampleCount: SAMPLES, usage })
        this.smoothedDepth = device.createTexture({ size, format: DEPTH_FORMAT, sampleCount: SAMPLES, usage })
        this.smoothedViews = { colour: this.smoothedColour.createView(), depth: this.smoothedDepth.createView() }
        return this.smoothedViews
    }

    private releaseSmoothed() {
        this.smoothedColour?.destroy()
        this.smoothedDepth?.destroy()
        this.smoothedColour = this.smoothedDepth = this.smoothedViews = undefined
    }

    dispose() {
        this.releaseSmoothed()
        this.context.unconfigure()
    }
}

/** One triangle that covers the whole picture. `uv` runs 0..1 across and down it, as textures are read. */
export const WHOLE_PICTURE_VERTEX = /* wgsl */ `
    struct WholePicture {
        @builtin(position) position: vec4f,
        @location(0) uv: vec2f,
    }
    @vertex fn wholePicture(@builtin(vertex_index) corner: u32) -> WholePicture {
        let at = vec2f(f32((corner << 1u) & 2u), f32(corner & 2u));
        return WholePicture(vec4f(at * 2.0 - 1.0, 0.0, 1.0), vec2f(at.x, 1.0 - at.y));
    }
`
