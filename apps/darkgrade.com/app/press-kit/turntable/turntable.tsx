'use client'

import { useEffect, useRef } from 'react'
import { Group, MathUtils, PerspectiveCamera, SRGBColorSpace, Scene, WebGLRenderer } from 'three'

import { PALETTE, inkMaterials } from '@/app/components/home/looks'
import { MODEL_CENTRE, createCameraRig } from '@/app/components/scenes/camera-rig'
import { loadModel } from '@/app/components/scenes/load-model'
import { viewportSize } from '@/app/components/scenes/materials'
import { placeCamera } from '@/app/components/scenes/staging'

/** The part of the 1200 × 630 link card right of its words, in CSS pixels, where the camera turns. */
export const TURNTABLE_AREA = { x: 800, y: 0, width: 400, height: 630 }
/** One turn takes this long, as Ghost's card does. */
export const TURN_SECONDS = 10
const PIXEL_RATIO = 2
const VIEW = { fieldOfView: 24, distance: 980, elevation: 12 }

declare global {
    interface Window {
        /** Draws the camera turned this many degrees from facing the viewer; the canvas keeps the frame. */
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
        const renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: true })
        renderer.outputColorSpace = SRGBColorSpace
        renderer.setClearColor(0x000000, 0)
        renderer.setPixelRatio(PIXEL_RATIO)
        renderer.setSize(TURNTABLE_AREA.width, TURNTABLE_AREA.height, false)
        viewportSize.value.set(TURNTABLE_AREA.width * PIXEL_RATIO, TURNTABLE_AREA.height * PIXEL_RATIO)

        const scene = new Scene()
        const viewer = new PerspectiveCamera(VIEW.fieldOfView, TURNTABLE_AREA.width / TURNTABLE_AREA.height, 10, 9000)
        placeCamera(viewer, MODEL_CENTRE, VIEW.distance, 0, VIEW.elevation)
        let animationFrame = 0
        let stopped = false

        void loadModel('camera').then(model => {
            if (stopped) return
            const ink = inkMaterials({ rim: PALETTE.gold, rimStrength: 0.1 })
            const rig = createCameraRig(model, ink.look)
            rig.root.position.copy(MODEL_CENTRE).negate()
            const turn = new Group()
            turn.position.copy(MODEL_CENTRE)
            turn.add(rig.root)
            scene.add(turn)

            const draw = (degrees: number) => {
                turn.rotation.y = MathUtils.degToRad(degrees)
                renderer.render(scene, viewer)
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
            renderer.dispose()
        }
    }, [])

    return (
        // The generator's card behind, so the page shows the camera where the motion card puts it.
        <div style={{ position: 'relative', width: 1200, height: 630, background: 'url(/opengraph-image) 0 0 / cover' }}>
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
