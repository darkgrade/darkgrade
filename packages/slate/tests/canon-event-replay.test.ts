import { CanonCamera } from '@vendors/canon/canon-camera'
import { Camera } from '@camera/index'
import { CanonEventDataCodec } from '@vendors/canon/datasets/canon-event-data-dataset'
import { createCanonRegistry } from '@vendors/registry'
import type { TransportInterface } from '@transport/interfaces/transport.interface'
import { describe, expect, it, vi } from 'vitest'
import { protocolSession } from '@camera/protocol-session'
import { encodedDeviceInfo } from '@tests/fixtures/camera-fixtures'
import { vendorDriver } from '@tests/fixtures/vendor-driver'

const registry = createCanonRegistry(true)
const codec = new CanonEventDataCodec(registry)
const words = (...values: number[]) => {
    const result = new Uint8Array(values.length * 4)
    const view = new DataView(result.buffer)
    values.forEach((value, index) => view.setUint32(index * 4, value, true))
    return result
}
const concat = (...parts: Uint8Array[]) => Uint8Array.from(parts.flatMap(part => [...part]))

describe('Canon polled event replay', () => {
    it('waits past an empty initial event response and clears prior-session settings on reconnect', async () => {
        vi.useFakeTimers()
        let connected=false,session=0,reads=0
        const transport={isLittleEndian:()=>true,isConnected:()=>connected,on:()=>{},
            connect:async()=>{connected=true},disconnect:async()=>{connected=false}} as unknown as TransportInterface
        const camera=protocolSession(new Camera({transport,vendorId:0x04a9})).driver as CanonCamera
        camera.send=(async operation=>{
            if(operation.code===0x1002){session++;reads=0}
            if(operation.code===0x1001)return{code:0x2001,data:encodedDeviceInfo(registry, { manufacturer: 'Canon' })}
            if(operation.code===0x9116){
                reads++
                const property=session===1?0xd1b0:0xd103
                return{code:0x2001,data:reads===3?codec.decode(words(16,0xc189,property,session===1?2:0x48)).value:[]}
            }
            return{code:0x2001}
        }) as typeof camera.send
        const connect=async()=>{const opening=camera.connect();await vi.advanceTimersByTimeAsync(500);await opening}
        const disconnect=async()=>{const closing=camera.disconnect();await vi.advanceTimersByTimeAsync(500);await closing}
        try{
            await connect()
            expect(await camera.get(camera.registry.properties.CanonLiveViewMode)).toBe('HOST')
            await disconnect()
            expect(camera.listPropertyStates()).toEqual([])
            expect(camera.listUnknownPropertyStates()).toEqual([])
            await connect()
            expect(camera.listPropertyStates().some(state=>state.code===0xd1b0)).toBe(false)
            expect(camera.listPropertyStates().find(state=>state.code===0xd103)?.value).toBe('100')
        }finally{await disconnect();vi.useRealTimers()}
    })
    it('retains opaque and header-only events without swallowing later properties', () => {
        const payload = concat(
            words(8, 0xc18b),
            words(16, 0xc1a5, 0x80000518, 0xaabbccdd),
            words(16, 0xc189, 0xd116, 0x80000518),
            words(8, 0)
        )
        const decoded = codec.decode(payload)
        expect(decoded.bytesRead).toBe(payload.length)
        expect(decoded.value.map(event => event.code)).toEqual([0xc18b, 0xc1a5, 0xc189])
        expect(decoded.value[1].parameters).toEqual([])
        expect(decoded.value[1].rawData).toEqual(words(0x80000518, 0xaabbccdd))
        expect(decoded.value[2].parameters).toEqual([0xd116, 0x80000518])
        payload.fill(0)
        expect(decoded.value[1].rawData).toEqual(words(0x80000518, 0xaabbccdd))
    })

    it('keeps short property bytes for the typed codec without inventing a uint32 event parameter', () => {
        const short = Uint8Array.of(0x12, 0x34)
        const [partial, zero] = codec.decode(concat(words(14, 0xc189, 0xd105), short, words(16, 0xc189, 0xd055, 0))).value
        expect(partial?.parameters).toEqual([0xd105])
        expect(partial?.valueData).toEqual(short)
        expect(zero?.parameters).toEqual([0xd055, 0])
    })

    it('rejects malformed records and incomplete lists instead of publishing partial choices', () => {
        for (const payload of [
            words(4, 0xc189),
            words(8, 0xc189),
            words(16, 0xc18a, 0xd103, 3),
            words(28, 0xc18a, 0xd103, 3, 3, 0x48, 0x50),
            words(24, 0xc18a, 0xd1cd, 3, 1, 100),
            words(24, 0xc18a, 0xd120, 3, 1, 2),
            Uint8Array.of(8, 0, 0),
        ])
            expect(() => codec.decode(payload)).toThrow()
        expect(() => codec.decode(words(8, 0), -1)).toThrow('offset')
        const choices = Array.from({ length: 256 }, (_, index) => index)
        const parsed = codec.decode(words(20 + choices.length * 4, 0xc18a, 0xd103, 3, choices.length, ...choices))
        expect(parsed.value[0].allowedValues).toEqual(choices)
        const unknownType = codec.decode(words(24, 0xc18a, 0xd103, 99, 1, 0x48)).value[0]
        expect(unknownType.allowedValueData).toBeUndefined()
        expect(unknownType.rawData).toEqual(words(0xd103, 99, 1, 0x48))
    })

    it('delivers owned opaque records and replaces an old choice list with the complete empty list', async () => {
        vi.useFakeTimers()
        let connected = false
        const transport = {
            isLittleEndian: () => true,
            isConnected: () => connected,
            connect: async () => {
                connected = true
            },
            disconnect: async () => {
                connected = false
            },
            on: () => undefined,
        } as unknown as TransportInterface
        const wrapper = new Camera({
            transport,
            vendorId: 0x04a9,
        })
        const camera = protocolSession(wrapper).driver as CanonCamera
        const polls = [
            concat(
                words(16, 0xc189, 0xd103, 0x48),
                words(28, 0xc18a, 0xd103, 3, 2, 0x48, 0x50),
                words(12, 0xc1a5, 0xaabbccdd)
            ),
            words(20, 0xc18a, 0xd103, 3, 0),
        ]
        const observed: number[] = []
        const mutate = (event: { data: Uint8Array }) => event.data.fill(0)
        vendorDriver(wrapper, CanonCamera).onRawEvent(mutate)
        vendorDriver(wrapper, CanonCamera).onRawEvent(event => {
            if (event.code === 0xc1a5) observed.push(new DataView(event.data.buffer).getUint32(0, true))
        })
        camera.send = (async operation => {
            if (operation.code === 0x1001) return { code: 0x2001, data: encodedDeviceInfo(registry, { manufacturer: 'Canon' }) }
            if (operation.code === 0x9116)
                return { code: 0x2001, data: polls.length ? codec.decode(polls.shift()!).value : [] }
            return { code: 0x2001 }
        }) as typeof camera.send
        try {
            await camera.connect()
            expect(observed).toEqual([0xaabbccdd])
            expect(camera.getPropertyAllowedValues(camera.registry.properties.CanonIso)).toEqual([])
            expect(camera.listPropertyStates().find(state => state.code === 0xd103)?.allowedValues).toEqual([])
            const highValue = camera.registry.events.CanonValueChanged.parameters[1].codec(camera.registry)
            expect(highValue.decode(highValue.encode(0x80000518)).value).toBe(0x80000518)
            vendorDriver(wrapper, CanonCamera).offRawEvent(mutate)
        } finally {
            const disconnecting = camera.disconnect()
            await vi.runAllTimersAsync()
            await disconnecting
            vi.useRealTimers()
        }
    })
})
