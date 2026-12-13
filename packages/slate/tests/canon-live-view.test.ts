import { CanonLiveViewDatasetCodec, canonLiveViewPosition } from '@vendors/canon/datasets/canon-live-view-dataset'
import { createCanonRegistry } from '@vendors/registry'
import { canonTestCamera } from '@tests/fixtures/canon-camera'
import { describe, expect, it, vi } from 'vitest'

function segment(type: number, payload: Uint8Array): Uint8Array {
    const buffer = new Uint8Array(8 + payload.length)
    const view = new DataView(buffer.buffer)
    view.setUint32(0, buffer.length, true)
    view.setUint32(4, type, true)
    buffer.set(payload, 8)
    return buffer
}

function connectedCamera(output = 'CAMERA') {
    const { camera, transport, internals, cache } = canonTestCamera({}, [0x9153, 0x9158])
    cache.set(camera.registry.properties.CanonLiveViewMode, { current: output })
    const writes: number[] = []
    const jpeg = Uint8Array.of(0xff, 0xd8, 0xff, 0xd9)
    camera.send = (async (operation, _parameters, data) => {
        if (operation.code === 0x9110 && data) {
            const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
            const code = view.getUint32(4, true)
            const property = Object.values(camera.registry.properties).find(property => property.code === code)!
            const codec = typeof property.codec === 'function' ? property.codec(camera.registry) : property.codec
            cache.set(property, { ...cache.get(property), current: codec.decode(data, 8).value })
            writes.push(view.getUint32(8, true))
        }
        if (operation.code === 0x9153) return { code: 0x2001, data: { image: jpeg, segments: [] } }
        return { code: 0x2001 }
    }) as typeof camera.send
    return { camera, cache, writes, transport, internals }
}

describe('Canon live-view framing', () => {
    const codec = new CanonLiveViewDatasetCodec(createCanonRegistry(true))
    const jpeg = Uint8Array.of(0xff, 0xd8, 0xff, 0xd9)

    it('describes focus, audio and lens metadata to a native host and restores the prior output', async () => {
        const { camera, writes } = connectedCamera()
        const { recipe, focusFrames, audioMeters, stop } = await camera.prepareNativeLiveView()
        expect(recipe).toMatchObject({ operation: 0x9153, parameters: [0x200000, 0, 0], layout: { kind: 'segments', littleEndian: true, headerBytes: 8, lengthAt: 0, typeAt: 4, imageTypes: [1, 9, 11], metadataTypes: [4, 8, 19, 30, 33] } })
        const words = (type: number, values: number[]) => {
            const data = new Uint8Array(values.length * 4)
            values.forEach((value, i) => new DataView(data.buffer).setUint32(i * 4, value, true))
            return segment(type, data)
        }
        const liveMeter = words(30,[17,18,14,15]);expect(audioMeters?.(liveMeter)).toEqual([{level:4/21,peak:7/21},{level:3/21,peak:6/21}])
        expect(audioMeters?.(words(30,[21,0,21,0]))).toEqual([{level:0,peak:0},{level:1,peak:1}])
        for (const bad of [words(15,[1,2,3,4]),words(30,[0,0,0]),words(30,[1,2,3,22]),Uint8Array.of(...liveMeter,...liveMeter),new Uint8Array()]) expect(audioMeters?.(bad)).toBeUndefined()
        const metadata = Uint8Array.of(...words(4, [1]), ...words(8, [1, 0, 0, 10, 15, 10, 20]), ...words(19, [0, 0, 100, 100]))
        expect(focusFrames(metadata)).toEqual([{ kind: 'focus', focused: false, centerX: .15, centerY: .25, width: .1, height: .2 }])
        const changes = vi.fn();camera.subscribe('settingsChanged', changes)
        focusFrames(words(33, [24]));focusFrames(words(33, [24]))
        expect(camera.liveFocalLength).toBe(24);expect(changes).toHaveBeenCalledTimes(1)
        focusFrames(words(33, [105]));expect(camera.liveFocalLength).toBe(105)
        focusFrames(metadata);expect(camera.liveFocalLength).toBeNull()
        focusFrames(words(33, [24]))
        expect(() => focusFrames(metadata.subarray(1))).toThrow()
        await stop(); expect(audioMeters?.(liveMeter)).toBeUndefined(); expect(writes.at(-1)).toBe(1);focusFrames(words(33, [24]));expect(camera.liveFocalLength).toBeNull()
    })

    it('reads the R6 III header, JPEG, unknown metadata and terminal segment with a nonzero buffer offset', () => {
        const parts = [
            segment(0xffffffff, new Uint8Array(36)),
            segment(1, jpeg),
            segment(35, new Uint8Array(84)),
            segment(0, new Uint8Array()),
        ]
        const buffer = new Uint8Array(3 + parts.reduce((length, part) => length + part.length, 0))
        let offset = 3
        for (const part of parts) {
            buffer.set(part, offset)
            offset += part.length
        }
        const result = codec.decode(buffer, 3)
        expect(result.value.image).toEqual(jpeg)
        expect(result.value.segments.map(part => part.type)).toEqual([0xffffffff, 1, 35, 0])
        expect(result.bytesRead).toBe(buffer.length - 3)
    })

    it('rejects zero-length loops, out-of-bounds lengths, partial headers and incomplete JPEGs', () => {
        for (const length of [0, 7, 100]) {
            const buffer = new Uint8Array(8)
            new DataView(buffer.buffer).setUint32(0, length, true)
            expect(() => codec.decode(buffer)).toThrow('segment length')
        }
        expect(() => codec.decode(new Uint8Array(7))).toThrow('segment header')
        expect(() => codec.decode(segment(1, Uint8Array.of(0xff, 0xd8, 0)))).toThrow('Truncated')
    })

    it('does not mistake arbitrary metadata containing JPEG markers or raw movie bytes for a JPEG frame', () => {
        expect(() => codec.decode(segment(17, jpeg))).toThrow('no JPEG')
        expect(() => codec.decode(segment(9, Uint8Array.of(1, 2, 3, 4)))).toThrow('no JPEG')
        expect(codec.decode(segment(11, jpeg)).value.image).toEqual(jpeg)
    })
})

describe('Canon viewport position readback', () => {
    const frameAt = (x: number, y: number, zoom = 5) => ({
        image: Uint8Array.of(0xff, 0xd8, 0xff, 0xd9),
        segments: [
            [4, [zoom]],
            [5, [x, y]],
            [13, [x, y, 1392, 928]],
            [14, [6960, 4640]],
            [19, [0, 485, 6960, 3670]],
        ].map(([type, words]) => {
            const data = new Uint8Array((words as number[]).length * 4)
            const view = new DataView(data.buffer)
            ;(words as number[]).forEach((word, index) => view.setUint32(index * 4, word, true))
            return { type: type as number, data }
        }),
    })

    it('does not infer a position from missing, mismatched or out-of-bounds records', () => {
        expect(canonLiveViewPosition({ image: new Uint8Array(), segments: [] })).toBeUndefined()
        const mismatch = frameAt(2784, 1856)
        new DataView(mismatch.segments[2].data.buffer).setUint32(0, 100, true)
        expect(canonLiveViewPosition(mismatch)).toBeUndefined()
        expect(canonLiveViewPosition(frameAt(6960, 1856))).toBeUndefined()
    })

    it('waits past stale frames before reporting an applied position', async () => {
        const { camera, internals } = connectedCamera()
        internals.supportedOperations!.add(0x9159)
        const frames = [frameAt(2784, 1856), frameAt(2784, 1856), frameAt(2584, 1856)]
        camera.captureViewfinderFrame = async () => frames.shift()!
        const landed = await camera.setLiveViewPosition(2584, 1856)
        expect(landed.x).toBe(2584)
        expect(frames).toHaveLength(0)
    })

    it('rejects out-of-bounds positions before sending an operation', async () => {
        const { camera, internals } = connectedCamera()
        internals.supportedOperations!.add(0x9159)
        camera.captureViewfinderFrame = async () => frameAt(2784, 1856)
        camera.send = (async () => {
            throw new Error('Unexpected operation')
        }) as typeof camera.send
        await expect(camera.setLiveViewPosition(6960, 0)).rejects.toThrow('measured crop bounds')
        await expect(camera.setLiveViewPosition(-1, 0)).rejects.toThrow('nonnegative integers')
    })

    it('reports camera refusal and does not claim a stale position applied', async () => {
        const { camera, internals } = connectedCamera()
        internals.supportedOperations!.add(0x9159)
        camera.captureViewfinderFrame = async () => frameAt(2784, 1856)
        camera.send = (async () => ({ code: 0x2005 })) as typeof camera.send
        await expect(camera.setLiveViewPosition(2584, 1856)).rejects.toThrow('position returned 0x2005')
    })

    it('sends the position again after DeviceBusy, which applied nothing, and still refuses a lasting busy', async () => {
        // An R8 II and an R6 III answered 0x2019 once each during resetFocusPoint (2026-12-02).
        const { camera, internals } = connectedCamera()
        internals.supportedOperations!.add(0x9159)
        let position = frameAt(2784, 1856)
        camera.captureViewfinderFrame = async () => position
        const replies = [0x2019, 0x2019, 0x2001]
        let sent = 0
        camera.send = (async () => {
            sent++
            const code = replies.shift()!
            if (code === 0x2001) position = frameAt(2584, 1856)
            return { code }
        }) as typeof camera.send
        expect((await camera.setLiveViewPosition(2584, 1856)).x).toBe(2584)
        expect(sent).toBe(3)

        camera.send = (async () => ({ code: 0x2019 })) as typeof camera.send
        await expect(camera.setLiveViewPosition(2784, 1856)).rejects.toThrow('position returned 0x2019')
    })

    it('returns the camera-rounded origin at the visible boundary', async () => {
        const { camera, internals } = connectedCamera()
        internals.supportedOperations!.add(0x9159)
        const frames = [frameAt(2784, 1856), frameAt(2784, 486)]
        camera.captureViewfinderFrame = async () => frames.shift()!
        expect((await camera.setLiveViewPosition(2784, 485)).y).toBe(486)
    })

    it("accepts an 80D's coarse rounding of the origin", async () => {
        // The 80D (3-1.0.3) asked for (2204, 1171) showed the box at (2208, 1150) after about 900 ms.
        const { camera, internals } = connectedCamera()
        internals.supportedOperations!.add(0x9159)
        const at = (x: number, y: number) => {
            const frame = frameAt(x, y, 1)
            const words = (type: number, values: number[]) => {
                const view = new DataView(frame.segments.find(segment => segment.type === type)!.data.buffer)
                values.forEach((value, index) => view.setUint32(index * 4, value, true))
            }
            words(13, [x, y, 1200, 800])
            words(14, [6000, 3996])
            words(19, [0, 0, 6000, 3996])
            return frame
        }
        const frames = [at(2400, 1598), at(2400, 1598), at(2208, 1150)]
        camera.captureViewfinderFrame = async () => frames.shift() ?? at(2208, 1150)
        expect(await camera.setLiveViewPosition(2204, 1171)).toMatchObject({ x: 2208, y: 1150 })
    })

    it('does not mistake an ignored large movement for coordinate rounding', async () => {
        const { camera, internals } = connectedCamera()
        internals.supportedOperations!.add(0x9159)
        camera.captureViewfinderFrame = async () => frameAt(2784, 1856)
        await expect(camera.setLiveViewPosition(2584, 1856)).rejects.toThrow('did not apply')
    })

    it('clamps pan to the visible image instead of the full sensor', async () => {
        const { camera } = connectedCamera()
        camera.captureViewfinderFrame = async () => frameAt(2784, 485)
        let target: number[] | undefined
        camera.setLiveViewPosition = async (x, y) => {
            target = [x, y]
            return canonLiveViewPosition(frameAt(x, y))!
        }
        await camera.panLiveView('up')
        expect(target).toEqual([2784, 485])
    })

    it('does not pan an unmagnified feed or accept an unknown direction', async () => {
        const { camera } = connectedCamera()
        camera.captureViewfinderFrame = async () => frameAt(2784, 1856, 1)
        await expect(camera.panLiveView('left')).rejects.toThrow('Magnify')
        await expect(camera.panLiveView('menu' as 'left')).rejects.toThrow('direction')
    })
})

describe('Canon live-view lifecycle and controls', () => {
    it.each([false, true])('keeps polling paused through overlapping reads (first fails: %s)', async failure => {
        const { camera, internals: polling } = connectedCamera('HOST')
        const pending: (() => void)[] = []
        let eventReads = 0
        const originalSend = camera.send.bind(camera)
        camera.send = (async (operation, ...arguments_) => {
            if (operation.code === 0x9116) {
                eventReads++
                return { code: 0x2001, data: [] }
            }
            if (operation.code === 0x9153) {
                const index = pending.length
                await new Promise<void>(resolve => pending.push(resolve))
                if (failure && index === 0) throw new Error('Frame read failed')
            }
            return originalSend(operation, ...arguments_)
        }) as typeof camera.send
        let drain!: () => void
        polling.polling = true
        polling.pollingLoop = new Promise<void>(resolve => { drain = resolve })
        const first = camera.captureViewfinderFrame().catch(error => error as Error)
        const second = camera.captureViewfinderFrame()
        try {
            await Promise.resolve()
            await Promise.resolve()
            // Both callers must wait for an already-running event transaction.
            expect(pending).toHaveLength(0)
            drain()
            await vi.waitFor(() => expect(pending).toHaveLength(2))
            pending[0]()
            const result = await first
            expect(result instanceof Error).toBe(failure)
            expect(eventReads).toBe(0)
            pending[1]()
            await second
            expect(eventReads).toBe(1)
        } finally {
            drain()
            await vi.waitFor(() => expect(pending).toHaveLength(2))
            for (const release of pending) release()
            await Promise.allSettled([first, second])
            await camera.disconnect()
        }
    })

    it('does not resume event polling when a frame finishes after disconnect', async () => {
        const { camera, internals } = connectedCamera('HOST')
        let finish!: () => void
        let entered!: () => void
        const started = new Promise<void>(resolve => { entered = resolve })
        const held = new Promise<void>(resolve => { finish = resolve })
        let eventReads = 0
        const originalSend = camera.send.bind(camera)
        camera.send = (async (operation, ...arguments_) => {
            if (operation.code === 0x9116) {
                eventReads++
                return { code: 0x2001, data: [] }
            }
            if (operation.code === 0x9153) {
                entered()
                await held
            }
            return originalSend(operation, ...arguments_)
        }) as typeof camera.send
        internals.polling = true
        const frame = camera.captureViewfinderFrame()
        try {
            await started
            await camera.disconnect()
            finish()
            await frame
            expect(eventReads).toBe(0)
        } finally {
            finish()
            await frame
            await camera.disconnect()
        }
    })

    it('closes the transport even if restoring live-view output is rejected', async () => {
        const { camera, transport } = connectedCamera()
        await camera.captureLiveView()
        let disconnected = false
        transport.disconnect = async () => {
            disconnected = true
        }
        camera.send = (async () => ({ code: 0x2005 })) as typeof camera.send
        await expect(camera.disconnect()).rejects.toThrow('write returned 0x2005')
        expect(disconnected).toBe(true)
    })
    it.each([
        ['CAMERA', [3, 1]],
        ['NONE', [3, 0]],
        ['HOST', []],
    ])('enables host output from %s once, returns frame data and restores it', async (output, expected) => {
        const { camera, writes } = connectedCamera(output)
        expect((await camera.captureLiveView()).data).toEqual(Uint8Array.of(0xff, 0xd8, 0xff, 0xd9))
        await camera.captureLiveView()
        await camera.stopLiveView()
        expect(writes).toEqual(expected)
    })

    it('rejects unsupported operations before changing display output', async () => {
        const { camera, writes, internals } = connectedCamera()
        internals.supportedOperations = new Set()
        await expect(camera.captureLiveView()).rejects.toThrow('not advertised')
        expect(writes).toEqual([])
    })

    // Admission (an advertised Kelvin only) is setControl's, as for every control.
    it('writes a temperature and reads it back', async () => {
        const { camera, cache } = connectedCamera()
        cache.set(camera.registry.properties.CanonColorTemperature, { current: 5200, allowed: [5200, 5300] })
        const property = camera.registry.properties.CanonColorTemperature
        await camera.set(property, 5300)
        expect(await camera.get(property)).toBe(5300)
    })

    it('surfaces rejected property writes instead of claiming success from stale cache', async () => {
        const { camera, cache } = connectedCamera()
        cache.set(camera.registry.properties.CanonColorTemperature, { current: 5200, allowed: [5200, 5300] })
        camera.send = (async () => ({ code: 0x2005 })) as typeof camera.send
        const property = camera.registry.properties.CanonColorTemperature
        await expect(camera.set(property, 5300)).rejects.toThrow('write returned 0x2005')
        expect(await camera.get(property)).toBe(5200)
    })

    it('waits past an empty event poll for a delayed aperture update', async () => {
        const { camera, cache } = connectedCamera()
        const property = camera.registry.properties.CanonAperture
        cache.set(property, { current: 'f/7.1' })
        let eventPolls = 0
        camera.send = (async operation => {
            if (operation.code !== 0x9116) return { code: 0x2001 }
            eventPolls++
            return {
                code: 0x2001,
                data:
                    eventPolls === 1
                        ? []
                        : [
                              {
                                  code: 0xc189,
                                  parameters: [property.code, 0x28],
                                  valueData: camera.registry.codecs.uint32.encode(0x28),
                              },
                          ],
            }
        }) as typeof camera.send
        await camera.set(property, 'f/4')
        expect(eventPolls).toBe(2)
        expect(await camera.get(property)).toBe('f/4')
    })

    it('uses the advertised aperture encoding when half/third stops share a display name', async () => {
        const { camera, cache, internals } = connectedCamera()
        const property = camera.registry.properties.CanonAperture
        cache.set(property, { current: 'f/7.1', allowed: ['f/4.5'] })
        internals.advertisedPropertyData.set(property, [camera.registry.codecs.uint32.encode(0x2b)])
        let written: number | undefined
        camera.send = (async (operation, _parameters, data) => {
            if (operation.code === 0x9110 && data)
                written = new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(8, true)
            if (operation.code === 0x9116)
                return {
                    code: 0x2001,
                    data: [
                        {
                            code: 0xc189,
                            parameters: [property.code, 0x2b],
                            valueData: camera.registry.codecs.uint32.encode(0x2b),
                        },
                    ],
                }
            return { code: 0x2001 }
        }) as typeof camera.send
        await camera.set(property, 'f/4.5')
        expect(written).toBe(0x2b)
        expect(await camera.get(property)).toBe('f/4.5')
    })

    it('does not require the movie stop command to echo zero when the body reports standby', async () => {
        const { camera, cache } = connectedCamera()
        const property = camera.registry.properties.CanonRecordStatus
        cache.set(property, { current: 'SDRAM' })
        camera.send = (async operation =>
            operation.code === 0x9116 ? { code: 0x2001, data: [] } : { code: 0x2001 }) as typeof camera.send
        await camera.sendStopRecording()
        expect(await camera.get(property)).toBe('SDRAM')
    })

    it('keeps reading until zoom frames reflect the new magnification', async () => {
        const { camera } = connectedCamera()
        let frames = 0
        const originalSend = camera.send.bind(camera)
        camera.send = (async (operation, parameters, data, length) => {
            if (operation.code !== 0x9153) return originalSend(operation, parameters, data, length)
            frames++
            return {
                code: 0x2001,
                data: {
                    image: Uint8Array.of(0xff, 0xd8, 0xff, 0xd9),
                    segments: [{ type: 4, data: camera.registry.codecs.uint32.encode(frames === 1 ? 1 : 5) }],
                },
            }
        }) as typeof camera.send
        await camera.setLiveViewZoom(5)
        expect(frames).toBe(2)
    })
})
