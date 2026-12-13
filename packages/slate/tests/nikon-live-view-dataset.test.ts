import { describe, expect, it } from 'vitest'
import { nikonAudioMeters, NikonLiveViewDatasetCodec } from '@vendors/nikon/datasets/nikon-live-view-dataset'
import { createNikonRegistry } from '@vendors/registry'

describe('NikonLiveViewDatasetCodec', () => {
    const legacyImage = () => {
        const jpeg = new Uint8Array(700).fill(0x5a)
        jpeg.set([0xff, 0xd8], 0)
        jpeg.set([0xff, 0xd9], jpeg.length - 2)
        return jpeg
    }
    it.each([
        ['a 700-byte', legacyImage()],
        ['a short', Uint8Array.of(0xff, 0xd8, 0xff, 0xd9)],
    ])('uses the declared 512-byte display-info size of older bodies for %s image, reading no newer telemetry', (_size, jpeg) => {
        const displayInfoSize = 512
        const data = new Uint8Array(displayInfoSize + jpeg.length)
        const view = new DataView(data.buffer)
        view.setUint16(0, 1, false)
        view.setUint32(8, displayInfoSize, false)
        view.setUint32(12, jpeg.length, false)
        data.set(jpeg, displayInfoSize)

        const decoded = new NikonLiveViewDatasetCodec(createNikonRegistry(true)).decode(data)

        expect(decoded.bytesRead).toBe(data.length)
        expect(decoded.value.displayInfoSize).toBe(512)
        expect(decoded.value.liveViewImageSize).toBe(jpeg.length)
        expect(decoded.value.liveViewImage).toEqual(jpeg)
        expect(decoded.value.videoRecordingInfo).toBeUndefined()
        expect(decoded.value.imagingTemperatureStatus).toBeUndefined()
        expect(decoded.value.afFrameData.length).toBe(512 - 56)
    })

    it('bounds declared media at a nonzero offset and preserves modern recording telemetry', () => {
        const data = new Uint8Array(7 + 1024 + 4 + 9)
        const view = new DataView(data.buffer)
        view.setUint32(7 + 8, 1024, false)
        view.setUint32(7 + 12, 4, false)
        data[7 + 828] = 1
        data.set([0xff, 0xd8, 0xff, 0xd9], 7 + 1024)
        const codec = new NikonLiveViewDatasetCodec(createNikonRegistry(true))
        const decoded = codec.decode(data, 7)
        expect(decoded.value.videoRecordingInfo).toBe(1)
        expect(decoded.bytesRead).toBe(1028)
        expect(decoded.value.liveViewImage).toEqual(Uint8Array.of(0xff, 0xd8, 0xff, 0xd9))
        expect(() => codec.decode(data.slice(0, 7 + 1026), 7)).toThrow('declared header or image')
        view.setUint32(7 + 8, 0, false)
        expect(() => codec.decode(data, 7)).toThrow('declared header or image')
        expect(() => codec.decode(data.slice(0, 15))).toThrow('incomplete header')
    })

    it('decodes all 96 AF frame slots, the first being the AF frame', () => {
        const data = new Uint8Array(1024 + 4)
        const view = new DataView(data.buffer)
        view.setUint32(8, 1024, false)
        view.setUint32(12, 4, false)
        data[44] = 2 // AF area number
        for (const [slot, [w, h, x, y]] of [[0, [738, 639, 2818, 1249]], [1, [217, 217, 2598, 1254]], [95, [9, 9, 9, 9]]] as const) {
            view.setUint16(48 + slot * 8, w, false)
            view.setUint16(50 + slot * 8, h, false)
            view.setUint16(52 + slot * 8, x, false)
            view.setUint16(54 + slot * 8, y, false)
        }
        data.set([0xff, 0xd8, 0xff, 0xd9], 1024)
        const { value } = new NikonLiveViewDatasetCodec(createNikonRegistry(true)).decode(data)
        expect(value.afFrames).toHaveLength(96)
        expect(value.afFrames[0]).toEqual({ size: { horizontal: 738, vertical: 639 }, center: { horizontal: 2818, vertical: 1249 } })
        expect(value.afFrames[0]!.size).toEqual(value.afFrameSize)
        expect(value.afFrames[1]).toEqual({ size: { horizontal: 217, vertical: 217 }, center: { horizontal: 2598, vertical: 1254 } })
        expect(value.afFrames[95]!.center).toEqual({ horizontal: 9, vertical: 9 })
    })
})

it('reads stereo bars only from a complete v2.1 movie header, including genuine silence', () => {
    const h = new Uint8Array(1033).subarray(9), v = new DataView(h.buffer, h.byteOffset, h.length)
    v.setUint16(0, 2); v.setUint16(2, 1); v.setUint32(8, 1024)
    expect(nikonAudioMeters(h, 'VIDEO')).toEqual([{level:0, peak:0}, {level:0, peak:0}])
    h.set([14, 7, 1, 2], 824)
    expect(nikonAudioMeters(h, 'VIDEO')).toEqual([{level:1/14, peak:1}, {level:2/14, peak:0.5}])
    for (const mode of ['PHOTO', 'UNKNOWN'] as const) expect(nikonAudioMeters(h, mode)).toBeUndefined()
    for (const cut of [0, 16, 512, 827, 828]) expect(nikonAudioMeters(h.subarray(0,cut),'VIDEO')).toBeUndefined()
    h[825]=255; expect(nikonAudioMeters(h,'VIDEO')).toBeUndefined(); h[825]=7
    v.setUint16(2,2); expect(nikonAudioMeters(h,'VIDEO')).toBeUndefined(); v.setUint16(2,1)
    v.setUint32(8,512); expect(nikonAudioMeters(h,'VIDEO')).toBeUndefined()
})
