'use client'

import { useEffect, useRef } from 'react'

import { PALETTE, inkMaterials } from '@/app/components/home/looks'
import { MODEL_CENTRE, createCameraRig } from '@/app/components/scenes/camera-rig'
import { Surface, requestGpu } from '@/app/components/scenes/gpu'
import { loadModel } from '@/app/components/scenes/load-model'
import { Painter } from '@/app/components/scenes/paint'
import { Node, Viewer, degreesToRadians } from '@/app/components/scenes/space'
import { placeViewer } from '@/app/components/scenes/staging'

/** The part of the 1200 × 630 link card right of its words, in CSS pixels, where the camera turns. */
export const TURNTABLE_AREA = { x: 800, y: 0, width: 400, height: 630 }
/** One turn takes this long, as Ghost's card does. */
export const TURN_SECONDS = 10
const PIXEL_RATIO = 2
const VIEW = { fieldOfView: 24, distance: 980, elevation: 12 }

declare global {
    interface Window {
        /** Draws the camera turned this many degrees from facing the viewer; the canvas holds the frame until the page next paints. */
        drawTurntable?: (degrees: number) => void
    }
}

/**
 * The intact camera alone, in the home page's ink look, on a transparent canvas. Left to itself it turns
 * once every TURN_SECONDS; `scripts/make-motion-card.ts` stops that and draws each frame of the card instead.
 */
export function Turntable() {
    const canvasReference = useRef<HTMLCanvasElement>(null)

    useEffect(() => {
        const canvas = canvasReference.current
        if (!canvas) return
        const [width, height] = [TURNTABLE_AREA.width * PIXEL_RATIO, TURNTABLE_AREA.height * PIXEL_RATIO]
        const viewer = new Viewer(VIEW.fieldOfView, TURNTABLE_AREA.width / TURNTABLE_AREA.height, 10, 9000)
        placeViewer(viewer, MODEL_CENTRE, VIEW.distance, 0, VIEW.elevation)
        let animationFrame = 0
        let stopped = false
        let surface: Surface | undefined

        void Promise.all([loadModel('camera'), requestGpu()]).then(async ([model, gpu]) => {
            const painter = await Painter.make(gpu)
            if (stopped) return
            surface = new Surface(gpu, canvas)
            surface.resize(width, height)
            const ink = inkMaterials({ rim: PALETTE.gold, rimStrength: 0.1 })
            const rig = createCameraRig(model, ink.look)
            rig.root.position.copy(MODEL_CENTRE).negate()
            const turn = new Node()
            turn.position.copy(MODEL_CENTRE)
            turn.add(rig.root)

            const draw = (degrees: number) => {
                if (!surface) return
                turn.rotation.y = degreesToRadians(degrees)
                painter.begin(viewer, width, height)
                const camera = painter.collect(turn)
                painter.send()
                const encoder = gpu.device.createCommandEncoder()
                const smoothed = surface.smoothed()
                const pass = encoder.beginRenderPass({
                    colorAttachments: [
                        {
                            view: smoothed.colour,
                            resolveTarget: surface.texture().createView(),
                            clearValue: [0, 0, 0, 0],
                            loadOp: 'clear',
                            storeOp: 'discard',
                        },
                    ],
                    depthStencilAttachment: {
                        view: smoothed.depth,
                        depthClearValue: 1,
                        depthLoadOp: 'clear',
                        depthStoreOp: 'discard',
                    },
                })
                painter.paint(pass, camera)
                pass.end()
                gpu.device.queue.submit([encoder.finish()])
            }
            const spin = (milliseconds: number) => {
                draw(((milliseconds / 1000) * 360) / TURN_SECONDS)
                animationFrame = requestAnimationFrame(spin)
            }
            window.drawTurntable = degrees => {
                cancelAnimationFrame(animationFrame)
                draw(degrees)
            }
            animationFrame = requestAnimationFrame(spin)
            canvas.dataset.ready = 'true'
        })

        return () => {
            stopped = true
            cancelAnimationFrame(animationFrame)
            delete window.drawTurntable
            surface?.dispose()
        }
    }, [])

    return (
        // The generator's card behind, so the page shows the camera where the motion card puts it.
        <div
            style={{ position: 'relative', width: 1200, height: 630, background: 'url(/opengraph-image) 0 0 / cover' }}
        >
            <canvas
                ref={canvasReference}
                style={{
                    position: 'absolute',
                    left: TURNTABLE_AREA.x,
                    top: TURNTABLE_AREA.y,
                    width: TURNTABLE_AREA.width,
                    height: TURNTABLE_AREA.height,
                }}
            />
        </div>
    )
}
