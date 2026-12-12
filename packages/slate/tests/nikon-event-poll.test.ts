import { Camera } from '@camera/index'
import { protocolSession } from '@camera/protocol-session'
import { fakeTransport } from '@tests/fixtures/camera-fixtures'
import { nikonCamera } from '@tests/fixtures/nikon'
import { vendorDriver } from '@tests/fixtures/vendor-driver'
import { TransportType } from '@transport/interfaces/transport-types'
import { NikonEventListCodec } from '@vendors/nikon/datasets/nikon-event-list-dataset'
import { NikonEventDataCodec } from '@vendors/nikon/event-data'
import { NikonCamera } from '@vendors/nikon/nikon-camera'
import { describe, expect, it, vi } from 'vitest'

describe('Nikon event polling', () => {
    it('delivers movie, SDRAM and extended property notifications without losing unknown records', async () => {
        const wrapper = new Camera({ vendorId: 0x04b0, transport: fakeTransport() })
        const camera = protocolSession(wrapper).driver as NikonCamera
        const codec = new NikonEventDataCodec(camera.registry)
        const recorded = [
            { code: 0xc101, parameters: [0xffff0001] },
            { code: 0xc108, parameters: [2, 3] },
            { code: 0xc105, parameters: [2, 0] },
            { code: 0x4006, parameters: [0x1000d020] },
            { code: 0xc1ff, parameters: [1, 2, 3] },
        ]
        const send = vi.spyOn(camera, 'send').mockResolvedValue({ code: 0x2001, data: codec.decode(codec.encode(recorded)).value } as any)
        const [object, complete, interrupted, property] = [vi.fn(), vi.fn(), vi.fn(), vi.fn()]
        camera.on(camera.registry.events.ObjectAddedInSdram, object)
        camera.on(camera.registry.events.MovieRecordComplete, complete)
        camera.on(camera.registry.events.MovieRecordInterrupted, interrupted)
        camera.on(camera.registry.events.DevicePropChanged, property)
        const changed = vi.fn()
        wrapper.on('recordingChanged', changed)
        try { expect(await vendorDriver(wrapper, NikonCamera).pollEvents()).toEqual(recorded) }
        finally { wrapper.off('recordingChanged', changed) }
        expect(changed).toHaveBeenCalledTimes(2)
        expect(object).toHaveBeenCalledWith({ ObjectHandle: 0xffff0001 })
        expect(complete).toHaveBeenCalledWith({ RecordKind: 2, StopCode: 3 })
        expect(interrupted).toHaveBeenCalledWith({ ErrorCode: 2, RecordKind: 0 })
        expect(property).toHaveBeenCalledWith({ DevicePropCode: 0x1000d020 })
        expect(send).toHaveBeenCalledTimes(1)
    })

    it('falls back to the one-parameter queue only when GetEventEx itself is unsupported', async () => {
        const camera = nikonCamera()
        const codec = new NikonEventListCodec(camera.registry)
        const send = vi.spyOn(camera, 'send').mockResolvedValueOnce({ code: 0x2005 } as any).mockResolvedValueOnce({
            code: 0x2001,
            data: codec.decode(codec.encode([{ code: 0xc108, parameter: 1 }])).value,
        } as any)
        const complete = vi.fn()
        camera.on(camera.registry.events.MovieRecordComplete, complete)
        expect(await camera.pollEvents()).toEqual([{ code: 0xc108, parameters: [1] }])
        expect(complete).toHaveBeenCalledWith({ RecordKind: 1 })
        expect(send.mock.calls.map(([operation]) => operation.code)).toEqual([0x941c, 0x90c7])
        send.mockReset().mockResolvedValue({ code: 0x2019 } as any)
        await expect(camera.pollEvents()).rejects.toMatchObject({ code: 0x2019, operation: 'GetEventEx' })
        expect(send).toHaveBeenCalledTimes(1)
        send.mockReset().mockResolvedValue({ code: 0x2001 } as any)
        await expect(camera.pollEvents()).rejects.toThrow('no event dataset')
    })

    it('reuses a successful USB fallback within a session and renegotiates after reopening', async () => {
        const camera = nikonCamera({ getType: () => TransportType.USB })
        const legacy = new NikonEventListCodec(camera.registry)
        const extended = new NikonEventDataCodec(camera.registry)
        camera.sessionId = 1
        const send = vi.spyOn(camera, 'send')
            .mockResolvedValueOnce({ code: 0x2005 })
            .mockImplementationOnce(async () => ({
                code: 0x2001,
                data: legacy.decode(legacy.encode([{ code: 0x4006, parameter: 0x500f }])).value,
            }))
            .mockImplementationOnce(async () => ({ code: 0x2001, data: legacy.decode(legacy.encode([])).value }))
            .mockImplementationOnce(async () => ({
                code: 0x2001,
                data: extended.decode(extended.encode([{ code: 0xc108, parameters: [2, 3] }])).value,
            }))

        expect(await camera.pollEvents()).toEqual([{ code: 0x4006, parameters: [0x500f] }])
        expect(await camera.pollEvents()).toEqual([])
        camera.sessionId = 2
        expect(await camera.pollEvents()).toEqual([{ code: 0xc108, parameters: [2, 3] }])
        expect(send.mock.calls.map(([operation]) => operation.code)).toEqual([0x941c, 0x90c7, 0x90c7, 0x941c])
    })

    it('tries the extended queue again after a failed legacy poll', async () => {
        const camera = nikonCamera({ getType: () => TransportType.USB })
        camera.sessionId = 1
        const send = vi.spyOn(camera, 'send')
            .mockResolvedValueOnce({ code: 0x2005 })
            .mockResolvedValueOnce({ code: 0x2019 })
            .mockImplementationOnce(async () => ({ code: 0x2001, data: [] }))

        await expect(camera.pollEvents()).rejects.toMatchObject({ code: 0x2019, operation: 'GetEvent' })
        expect(await camera.pollEvents()).toEqual([])
        expect(send.mock.calls.map(([operation]) => operation.code)).toEqual([0x941c, 0x90c7, 0x941c])
    })
})
