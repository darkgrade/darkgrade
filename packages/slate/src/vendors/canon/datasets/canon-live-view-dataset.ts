import type { FocusFrame } from '@camera/driver'
import { CustomCodec } from '@ptp/types/codec'

export interface CanonLiveViewFrame {
    image: Uint8Array
    segments: Array<{ type: number; data: Uint8Array }>
}

export interface CanonLiveViewPosition {
    x: number
    y: number
    width: number
    height: number
    sensorWidth: number
    sensorHeight: number
    magnification: number
    minimumX: number
    minimumY: number
    maximumX: number
    maximumY: number
}

/** A segment's little-endian words, or undefined when it is absent or not `count` words (any count when omitted). */
function segmentWords(frame: Pick<CanonLiveViewFrame, 'segments'>, type: number, count?: number): number[] | undefined {
    const data = frame.segments.find(segment => segment.type === type)?.data
    if (!data || data.length % 4 || (count !== undefined && data.length !== count * 4)) return undefined
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
    return Array.from({ length: data.length / 4 }, (_, index) => view.getUint32(index * 4, true))
}

/** EOS R6 III: viewfinder record 30 supplies two current meter indices followed by two peak indices.
 * Canon's scale counts down towards clipping. The other (older) record type 15 has different units.
 * An absent or unknown dataset is not silence. Report no readout rather than retaining the last one. */
export function canonAudioMeters(frame: Pick<CanonLiveViewFrame, 'segments'>) {
    if (frame.segments.filter(s => s.type === 30).length !== 1) return undefined
    const values = segmentWords(frame, 30, 4)
    if (!values || values.some(v => v > 21)) return undefined
    return [0, 1].map(i => ({ level: (21 - values[i]!) / 21, peak: (21 - values[i + 2]!) / 21 }))
}

/**
 * The AF frames an EOS body draws over its live view (viewfinder segment 8): a count, then six words per frame
 * (flags, kind, x, y, width, height) in sensor coordinates, shown within the visible area (segment 19) at 1x. On an
 * R6 Mark III single points set at 0.5,0.5 and 0.8,0.7 were centred exactly there (darkgrade02, 2026-12-03); in Wide
 * area it sends none. Flags bit 0 is set while the shutter is half-pressed, focused or not, so no frame is ever
 * reported in focus. Magnified live view is not mapped yet: it reports none.
 */
export function canonFocusFrames(frame: Pick<CanonLiveViewFrame, 'segments'>): FocusFrame[] {
    const list = segmentWords(frame, 8)
    const visible = segmentWords(frame, 19, 4)
    if (!list?.length || !visible || segmentWords(frame, 4, 1)?.[0] !== 1) return []
    const [count] = list as [number]
    const [left, top, width, height] = visible as [number, number, number, number]
    if (count > 64 || list.length !== 1 + count * 6 || !width || !height) return []
    const frames: FocusFrame[] = []
    for (let index = 0; index < count; index++) {
        const [, , x, y, frameWidth, frameHeight] = list.slice(1 + index * 6, 7 + index * 6) as number[]
        if (!frameWidth || !frameHeight || x! < left || y! < top || x! + frameWidth > left + width || y! + frameHeight > top + height) continue
        frames.push({
            kind: 'focus',
            focused: false,
            centerX: (x! + frameWidth / 2 - left) / width,
            centerY: (y! + frameHeight / 2 - top) / height,
            width: frameWidth / width,
            height: frameHeight / height,
        })
    }
    return frames
}

/** R6 III position/crop records; return unknown when a body's record layout differs. */
export function canonLiveViewPosition(frame: CanonLiveViewFrame): CanonLiveViewPosition | undefined {
    const zoom = segmentWords(frame, 4, 1)
    const position = segmentWords(frame, 5, 2)
    const crop = segmentWords(frame, 13, 4)
    const sensor = segmentWords(frame, 14, 2)
    const visible = segmentWords(frame, 19, 4)
    if (!zoom || !position || !crop || !sensor || !visible) return undefined
    const [x, y] = position
    const [, , width, height] = crop
    const [sensorWidth, sensorHeight] = sensor
    const [minimumX, minimumY, visibleWidth, visibleHeight] = visible
    const maximumX = minimumX + visibleWidth - width
    const maximumY = minimumY + visibleHeight - height
    if (
        crop[0] !== x ||
        crop[1] !== y ||
        ![1, 5, 6, 10, 15].includes(zoom[0]) ||
        [width, height, sensorWidth, sensorHeight].includes(0) ||
        x + width > sensorWidth ||
        y + height > sensorHeight ||
        visibleWidth < width ||
        visibleHeight < height ||
        minimumX + visibleWidth > sensorWidth ||
        minimumY + visibleHeight > sensorHeight ||
        x < minimumX ||
        y < minimumY ||
        x > maximumX ||
        y > maximumY
    )
        return undefined
    const magnification = zoom[0]
    return { x, y, width, height, sensorWidth, sensorHeight, magnification, minimumX, minimumY, maximumX, maximumY }
}

/** Length-prefixed EOS viewfinder segments, including the optional 0xffffffff header. */
export class CanonLiveViewDatasetCodec extends CustomCodec<CanonLiveViewFrame> {
    encode(): Uint8Array {
        throw new Error('Canon live-view frames are read only')
    }

    decode(buffer: Uint8Array, offset = 0): { value: CanonLiveViewFrame; bytesRead: number } {
        const segments = canonSegments(buffer, offset)
        let image: Uint8Array | undefined
        for (const { type, data } of segments) {
            if ([1, 9, 11].includes(type) && data[0] === 0xff && data[1] === 0xd8) {
                if (data[data.length - 2] !== 0xff || data[data.length - 1] !== 0xd9)
                    throw new Error('Truncated Canon live-view JPEG')
                image ??= data
            }
        }
        if (!image)
            throw new Error('Canon viewfinder data contains no JPEG frame; the current output format may be unsupported')
        return { value: { image, segments }, bytesRead: buffer.length - offset }
    }
}

export function canonSegments(buffer: Uint8Array, offset = 0) {
    if (!Number.isInteger(offset) || offset < 0 || offset > buffer.length)
        throw new Error('Invalid Canon live-view dataset offset')
    const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength)
    const segments: CanonLiveViewFrame['segments'] = []
    let position = offset
    while (position < buffer.length) {
        if (buffer.length - position < 8) throw new Error('Truncated Canon live-view segment header')
        const length = view.getUint32(position, true)
        const type = view.getUint32(position + 4, true)
        if (length < 8 || length > buffer.length - position)
            throw new Error(`Invalid Canon live-view segment length ${length}`)
        const data = buffer.subarray(position + 8, position + length)
        segments.push({ type, data })
        position += length
    }
    return segments
}
