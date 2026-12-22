import { SETUP_NOTICE_VERSION } from '@contribute/batch'
import { createApplicationDiagnostics } from '@contribute/application'
import { configureSlateTelemetry } from '@core/telemetry'
import { withWifiSetup } from '@core/wifi-setup'
import { VendorIDs } from '@ptp/definitions/vendor-ids'
import { CameraOutcomeUnknownError } from '@camera/errors'
import { observeTransport } from '@contribute/observe'
import type { DiagnosticEntry } from '@contribute/schema'
import { Camera } from '@camera/index'
import { Logger } from '@core/logger'
import { PTPDisconnectedError, PTPTimeoutError } from '@core/ptp-errors'
import { IPTransport, PTPIPTransactionCancelledError } from '@transport/ip/ip-transport'
import {
    buildDataPacket,
    buildPong,
    buildStartData,
    encodePTPIPPacket,
    PTPIPPacket,
    PTPIPPacketType,
    takePTPIPPackets,
} from '@transport/ip/ptpip-packet'
import { buildContainer, ContainerType, parseContainer } from '@ptp/container'
import { createHash } from 'node:crypto'
import { Server as SshServer, utils } from 'ssh2'
import { DeviceInfoCodec } from '@ptp/datasets/device-info-dataset'
import { createCanonRegistry, createNikonRegistry, createSonyRegistry } from '@vendors/registry'
import { ObjectInfoCodec } from '@ptp/datasets/object-info-dataset'
import { sonyContentList, type SimulatedSonyContent } from '@tests/fixtures/sony-content-list'
import { concatenate, encodedDeviceInfo, encodedObjectInfo, sonyLiveViewDataset, sonyPropertyBytes, syntheticJpeg } from '@tests/fixtures/camera-fixtures'
import { canonAllowedValues, canonValue } from '@tests/fixtures/canon-events'
import { connectCanonWifiCamera } from '@vendors/canon/wifi-camera'
import { connectNikonWifiCamera } from '@vendors/nikon/wifi-camera'
import { connectSonyWifiCamera } from '@vendors/sony/wifi-camera'
import { createConnection, createServer, Server, Socket } from 'node:net'
import * as canonDiscovery from '@vendors/canon/wifi-discovery'
import { afterEach, describe, expect, it, vi } from 'vitest'

function testTransport(options: ConstructorParameters<typeof IPTransport>[0]): IPTransport {
    return new IPTransport(options, new Logger())
}

function uint16(value: number) {
    const bytes = new Uint8Array(2)
    new DataView(bytes.buffer).setUint16(0, value, true)
    return bytes
}

function uint32(value: number) {
    const bytes = new Uint8Array(4)
    new DataView(bytes.buffer).setUint32(0, value, true)
    return bytes
}

function commandAcknowledgement(connectionNumber: number) {
    const cameraName = new Uint8Array(24)
    const cameraNameView = new DataView(cameraName.buffer)
    ;[...'Mock Camera'].forEach((character, index) =>
        cameraNameView.setUint16(index * 2, character.charCodeAt(0), true)
    )
    return encodePTPIPPacket(
        PTPIPPacketType.InitCommandAck,
        concatenate([
            uint32(connectionNumber),
            Uint8Array.from({ length: 16 }, (_, index) => index),
            cameraName,
            uint32(0x00010000),
        ])
    )
}

function operationResponse(code: number, transactionId: number, parameters = new Uint8Array()) {
    return encodePTPIPPacket(
        PTPIPPacketType.OperationResponse,
        concatenate([uint16(code), uint32(transactionId), parameters])
    )
}

function eventPacket(code: number, transactionId: number, parameters: number[]) {
    return encodePTPIPPacket(
        PTPIPPacketType.Event,
        concatenate([uint16(code), uint32(transactionId), ...parameters.map(uint32)])
    )
}

function acceptPackets(socket: Socket, handler: (packet: PTPIPPacket) => void) {
    let buffered: Uint8Array<ArrayBufferLike> = new Uint8Array()
    socket.on('data', chunk => {
        const parsed = takePTPIPPackets(concatenate([buffered, new Uint8Array(chunk)]))
        buffered = parsed.remainder
        parsed.packets.forEach(handler)
    })
}

interface MockCamera {
    server: Server
    address: string
    port: number
    received: PTPIPPacket[]
    channels: Socket[]
}

async function startMockCamera(
    respond?: (operation: number, transactionId: number, socket: Socket, packet: DataView) => boolean,
    onData?: (data: Uint8Array) => void,
    beforeReply?: (type: PTPIPPacketType) => void
): Promise<MockCamera> {
    const received: PTPIPPacket[] = []
    const channels: Socket[] = []
    const server = createServer(socket => {
        socket.on('error', () => socket.destroy())
        const channel = channels.push(socket) % 2 === 1 ? 1 : 2
        acceptPackets(socket, packet => {
            received.push(packet)
            beforeReply?.(packet.type)
            if (channel === 1 && packet.type === PTPIPPacketType.InitCommandRequest) {
                socket.write(commandAcknowledgement(0x12345678))
                return
            }
            if (channel === 2 && packet.type === PTPIPPacketType.InitEventRequest) {
                socket.write(encodePTPIPPacket(PTPIPPacketType.InitEventAck))
                socket.write(eventPacket(0x4002, 41, [7]))
                return
            }
            if (channel !== 1) return
            if (packet.type === PTPIPPacketType.EndData) {
                const transactionId = new DataView(packet.payload.buffer, packet.payload.byteOffset).getUint32(0, true)
                onData?.(packet.payload.subarray(4))
                socket.write(operationResponse(0x2001, transactionId, uint32(99)))
                return
            }
            if (packet.type !== PTPIPPacketType.OperationRequest) return
            const view = new DataView(packet.payload.buffer, packet.payload.byteOffset, packet.payload.byteLength)
            const operationCode = view.getUint16(4, true)
            const transactionId = view.getUint32(6, true)
            if (respond?.(operationCode, transactionId, socket, view)) return
            if (operationCode === 0x1001) {
                socket.write(encodePTPIPPacket(PTPIPPacketType.Ping))
                socket.write(buildStartData(transactionId, 5))
                socket.write(buildDataPacket(PTPIPPacketType.EndData, transactionId, Uint8Array.of(1, 2, 3, 4, 5)))
                socket.write(operationResponse(0x2001, transactionId))
            }
        })
    })
    await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(0, '127.0.0.1', resolve)
    })
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Mock PTP/IP server has no TCP address')
    return { server, address: address.address, port: address.port, received, channels }
}

describe('PTP/IP transport', () => {
    const servers: Server[] = []

    afterEach(async () => {
        await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => server.close(() => resolve()))))
    })

    it('frames fragmented and coalesced packets', () => {
        const first = buildPong()
        const second = operationResponse(0x2001, 7)
        const joined = concatenate([first, second])

        const incomplete = takePTPIPPackets(joined.slice(0, first.length + 3))
        expect(incomplete.packets.map(packet => packet.type)).toEqual([PTPIPPacketType.Pong])
        expect(incomplete.remainder).toHaveLength(3)

        const completed = takePTPIPPackets(concatenate([incomplete.remainder, joined.slice(first.length + 3)]))
        expect(completed.packets.map(packet => packet.type)).toEqual([PTPIPPacketType.OperationResponse])
        expect(completed.remainder).toHaveLength(0)
    })

    it('pairs both channels and translates input, output, response, event, and ping phases', async () => {
        const mock = await startMockCamera()
        servers.push(mock.server)
        const transport = testTransport({ address: mock.address, port: mock.port, timeout: 2_000 })
        const events: Array<{ code: number; transactionId: number; parameters: number[] }> = []
        transport.on(event => events.push(event))

        await transport.connect()
        await transport.send(buildContainer(ContainerType.COMMAND, 0x1001, 1), 1, 1)
        const data = parseContainer(await transport.receive(1024, 1, 1), ContainerType.DATA)
        const response = parseContainer(
            await transport.receive(512, 1, 1),
            ContainerType.RESPONSE
        )

        expect(data.payload).toEqual(Uint8Array.of(1, 2, 3, 4, 5))
        expect(response.code).toBe(0x2001)

        await transport.send(buildContainer(ContainerType.COMMAND, 0x1016, 2, uint32(0x5001)), 1, 2)
        await transport.send(buildContainer(ContainerType.DATA, 0x1016, 2, Uint8Array.of(9, 8, 7)), 1, 2)
        const setResponse = parseContainer(
            await transport.receive(512, 1, 2),
            ContainerType.RESPONSE
        )

        expect(setResponse.payload).toEqual(uint32(99))
        expect(events).toContainEqual({ code: 0x4002, transactionId: 41, parameters: [7] })
        expect(mock.received.some(packet => packet.type === PTPIPPacketType.Pong)).toBe(true)
        expect(mock.received.some(packet => packet.type === PTPIPPacketType.StartData)).toBe(true)
        expect(mock.received.some(packet => packet.type === PTPIPPacketType.EndData)).toBe(true)

        await transport.disconnect()
        expect(transport.isConnected()).toBe(false)
    })
    it('relays inline events between data packets without losing the frame or the following response', async () => {
        const mock = await startMockCamera((_operation, id, socket) => {
            socket.write(buildStartData(id, 2))
            socket.write(buildDataPacket(PTPIPPacketType.Data, id, Uint8Array.of(7)))
            socket.write(eventPacket(0x4006, id, [0x500f]))
            socket.write(buildDataPacket(PTPIPPacketType.EndData, id, Uint8Array.of(8)))
            socket.write(operationResponse(0x2001, id))
            return true
        })
        servers.push(mock.server)
        const transport = testTransport({ address: mock.address, port: mock.port, timeout: 500 })
        const event = vi.fn()
        transport.on(event)
        try {
            await transport.connect()
            await transport.send(buildContainer(ContainerType.COMMAND, 0x1009, 3), 1, 3)
            expect(parseContainer(await transport.receive(512, 1, 3)).payload).toEqual(Uint8Array.of(7, 8))
            expect(event).toHaveBeenCalledWith({ code: 0x4006, transactionId: 3, parameters: [0x500f] })
            expect(parseContainer(await transport.receive(512, 1, 3)).code).toBe(0x2001)
        } finally {
            await transport.disconnect()
        }
    })

    it('cannot publish a session after disconnect during its handshake', async () => {
        const mock = await startMockCamera()
        servers.push(mock.server)
        const transport = testTransport({ address: mock.address, port: mock.port, timeout: 500 })
        try {
            const connecting = transport.connect()
            await transport.disconnect()
            await expect(connecting).rejects.toBeInstanceOf(PTPDisconnectedError)
            expect(transport.isConnected()).toBe(false)
        } finally {
            await transport.disconnect()
        }
    })

    it.each([
        { name: 'EOS command approval', command: 40_070, event: 0, expected: [0x1002] },
        { name: 'EOS event acknowledgement', command: 0, event: 40_070, expected: [0x1002] },
        { name: 'shared EOS deadline', command: 40_070, event: 25_000, expected: [] },
        { name: 'explicit shorter timeout', timeoutMilliseconds: 250, command: 200, event: 51, expected: [] },
        { name: 'unchanged Nikon default', nikon: true, command: 20_001, event: 0, expected: [] },
    ])('bounds the Wi-Fi handshake for $name', async ({ command, event, expected, timeoutMilliseconds, nikon }) => {
        const endpoint = await startMockCamera((_, id, socket) => {
            socket.write(operationResponse(0x201e, id))
            return true
        }, undefined, type => {
            if (type === PTPIPPacketType.InitCommandRequest) vi.advanceTimersByTime(command)
            if (type === PTPIPPacketType.InitEventRequest) vi.advanceTimersByTime(event)
        })
        servers.push(endpoint.server)
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
        try {
            const connect = nikon ? connectNikonWifiCamera : connectCanonWifiCamera
            const connection = connect({ ...controller, port: endpoint.port, expectedSerialNumber: '123', timeoutMilliseconds })
            if (expected.length) await expect(connection).rejects.toThrow('OpenSession')
            else await expect(connection).rejects.toMatchObject({ cause: expect.any(PTPTimeoutError) })
            expect(commands(endpoint).map(([code]) => code)).toEqual(expected)
        } finally {
            vi.useRealTimers()
        }
    })

    it('can cancel a pending EOS acknowledgement without opening another socket', async () => {
        const endpoint = await startMockCamera(undefined, undefined, () => { void transport.disconnect() })
        servers.push(endpoint.server)
        const transport = testTransport({
            address: endpoint.address, port: endpoint.port, wifi: { initializationTimeoutMilliseconds: 65_000 },
        })
        await expect(transport.connect()).rejects.toBeInstanceOf(PTPDisconnectedError)
        expect(transport.isConnected()).toBe(false)
        expect(endpoint.channels).toHaveLength(1)
    })

    it('does not extend command timeouts after a slow Wi-Fi handshake', async () => {
        const endpoint = await startMockCamera(() => true, undefined, type => {
            if (type === PTPIPPacketType.InitCommandRequest) vi.advanceTimersByTime(40_070)
            if (type === PTPIPPacketType.OperationRequest) vi.advanceTimersByTime(20_001)
        })
        servers.push(endpoint.server)
        const transport = testTransport({
            address: endpoint.address, port: endpoint.port, timeout: 20_000, wifi: { initializationTimeoutMilliseconds: 65_000 },
        })
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
        try {
            await transport.connect()
            await transport.send(buildContainer(ContainerType.COMMAND, 0x1002, 1, uint32(1)), 1, 1)
            await expect(transport.receive(512, 1, 1)).rejects.toMatchObject({ timeoutMilliseconds: 20_000 })
            expect(transport.isConnected()).toBe(false)
        } finally {
            vi.useRealTimers()
            await transport.disconnect()
        }
    })

    it('rejects nonprogressing packet-size and invalid timeout options before opening sockets', () => {
        for (const dataPacketSize of [0, -1, 0.5, Number.NaN, Number.POSITIVE_INFINITY])
            expect(() => testTransport({ address: '127.0.0.1', dataPacketSize })).toThrow('packet size')
        expect(() => testTransport({ address: '127.0.0.1', timeout: 0 })).toThrow('timeout')
        expect(() => testTransport({ address: '127.0.0.1', wifi: { initializationTimeoutMilliseconds: 0 } })).toThrow('timeout')
    })

    it('releases a cancelled transaction without inventing a response or poisoning the next operation', async () => {
        const mock = await startMockCamera((operation, transactionId, socket) => {
            if (operation !== 0x9001) return false
            socket.write(encodePTPIPPacket(PTPIPPacketType.Cancel, uint32(transactionId)))
            return true
        })
        servers.push(mock.server)
        const transport = testTransport({ address: mock.address, port: mock.port, timeout: 500 })
        try {
            await transport.connect()
            await transport.send(buildContainer(ContainerType.COMMAND, 0x9001, 1), 1, 1)
            await expect(transport.receive(512, 1, 1)).rejects.toBeInstanceOf(PTPIPTransactionCancelledError)
            expect(transport.isConnected()).toBe(true)
            await transport.send(buildContainer(ContainerType.COMMAND, 0x1001, 2), 1, 2)
            expect(parseContainer(await transport.receive(512, 1, 2)).type).toBe(
                ContainerType.DATA
            )
            expect(parseContainer(await transport.receive(512, 1, 2)).code).toBe(0x2001)
        } finally {
            await transport.disconnect()
        }
    })

    it('preserves a camera refusal after StartData and keeps the next transaction aligned',async()=>{
        const mock=await startMockCamera((operation,transactionId,socket)=>{
            if(operation!==0x9431)return false
            socket.write(buildStartData(transactionId,0))
            socket.write(operationResponse(0x2013,transactionId))
            return true
        })
        servers.push(mock.server)
        const transport=testTransport({address:mock.address,port:mock.port,timeout:500})
        try{
            await transport.connect()
            await transport.send(buildContainer(ContainerType.COMMAND, 0x9431,1),1,1)
            const rejected=parseContainer(await transport.receive(512,1,1))
            expect(rejected.type).toBe(ContainerType.RESPONSE);expect(rejected.code).toBe(0x2013)
            expect(transport.isConnected()).toBe(true)
            await transport.send(buildContainer(ContainerType.COMMAND, 0x1001,2),1,2)
            expect(parseContainer(await transport.receive(512,1,2)).type).toBe(ContainerType.DATA)
            expect(parseContainer(await transport.receive(512,1,2)).code).toBe(0x2001)
        }finally{await transport.disconnect()}
    })

    it.each([
        [0x9116, 1, 5], [0x9209, 1, 5], [0x943a, 1, 5], [0x1009, 2, 2],
    ])('counts only matching partial data for command %i and keeps the sender through a timeout', async (code, tail, expected) => {
        const mock = await startMockCamera((_operation, id, socket) => {
            socket.write(concatenate([
                buildStartData(id, 8),
                buildDataPacket(PTPIPPacketType.Data, id, new Uint8Array(2)),
                buildDataPacket(PTPIPPacketType.EndData, tail, new Uint8Array(6)).slice(0, -3),
            ]))
            return true
        })
        servers.push(mock.server)
        const entries: DiagnosticEntry[] = []
        let caller = 'frame'
        const source = testTransport({ address: mock.address, port: mock.port, timeout: 250 })
        const { transport } = observeTransport(source, () => true, entry => entries.push(entry), () => 0, undefined, () => caller)
        try {
            await transport.connect()
            await transport.send(buildContainer(ContainerType.COMMAND, code, 1), 1, 1)
            caller = 'stop'
            await expect(transport.receive(512, 1, 1)).rejects.toBeInstanceOf(PTPTimeoutError)
            expect(entries.at(-1)).toMatchObject({ kind: 'unknown', failed: true, bytes: expected, transactionId: 1, callId: 'frame' })
            expect(source.isConnected()).toBe(false)
        } finally {
            await transport.disconnect()
        }
    })

    it.each(['oversized', 'truncated', 'wrong-transaction', 'malformed-packet', 'oversized-packet-header'] as const)(
        'disconnects a %s peer without leaving unread packets for another transaction',
        async scenario => {
            const mock = await startMockCamera((_operation, transactionId, socket) => {
                if (scenario === 'oversized') socket.write(buildStartData(transactionId, 1024))
                if (scenario === 'truncated') {
                    socket.write(buildStartData(transactionId, 5))
                    socket.write(buildDataPacket(PTPIPPacketType.EndData, transactionId, Uint8Array.of(1)))
                }
                if (scenario === 'wrong-transaction') socket.write(operationResponse(0x2001, transactionId + 1))
                if (scenario === 'malformed-packet') socket.write(Uint8Array.of(4, 0, 0, 0, 7, 0, 0, 0))
                if (scenario === 'oversized-packet-header') socket.write(Uint8Array.of(0, 8, 0, 0, 12, 0, 0, 0))
                return true
            })
            servers.push(mock.server)
            const transport = testTransport({ address: mock.address, port: mock.port, timeout: 500 })
            try {
                await transport.connect()
                await transport.send(buildContainer(ContainerType.COMMAND, 0x9002, 1), 1, 1)
                const started = Date.now()
                await expect(transport.receive(32, 1, 1)).rejects.toThrow()
                expect(Date.now() - started).toBeLessThan(400)
                expect(transport.isConnected()).toBe(false)
            } finally {
                await transport.disconnect()
            }
        }
    )

    it('keeps an idle event channel healthy beyond the command packet timeout', async () => {
        const mock = await startMockCamera()
        servers.push(mock.server)
        const transport = testTransport({ address: mock.address, port: mock.port, timeout: 30 })
        try {
            await transport.connect()
            await new Promise(resolve => setTimeout(resolve, 75))
            expect(transport.isConnected()).toBe(true)
            await transport.send(buildContainer(ContainerType.COMMAND, 0x1001, 1), 1, 1)
            await transport.receive(512, 1, 1)
            expect(parseContainer(await transport.receive(512, 1, 1)).code).toBe(0x2001)
        } finally {
            await transport.disconnect()
        }
    })

    it('bounds a transaction even when the peer keeps sending ping packets', async () => {
        const mock = await startMockCamera((_operation, _transactionId, socket) => {
            const timer = setInterval(() => socket.write(encodePTPIPPacket(PTPIPPacketType.Ping)), 2)
            socket.once('close', () => clearInterval(timer))
            return true
        })
        servers.push(mock.server)
        const transport = testTransport({ address: mock.address, port: mock.port, timeout: 50 })
        try {
            await transport.connect()
            await transport.send(buildContainer(ContainerType.COMMAND, 0x9003, 1), 1, 1)
            const started = Date.now()
            await expect(transport.receive(512, 1, 1)).rejects.toBeInstanceOf(PTPTimeoutError)
            expect(Date.now() - started).toBeLessThan(500)
            expect(transport.isConnected()).toBe(false)
        } finally {
            await transport.disconnect()
        }
    })

    it('reports a socket the camera closed, and a command sent after it, as a lost connection', async () => {
        const mock = await startMockCamera((_operation, _transactionId, socket) => {
            socket.destroy()
            return true
        })
        servers.push(mock.server)
        const transport = testTransport({ address: mock.address, port: mock.port, timeout: 500 })
        try {
            await transport.connect()
            await transport.send(buildContainer(ContainerType.COMMAND, 0x9003, 1), 1, 1)
            await expect(transport.receive(512, 1, 1)).rejects.toBeInstanceOf(PTPDisconnectedError)
            expect(transport.isConnected()).toBe(false)
            await expect(transport.send(buildContainer(ContainerType.COMMAND, 0x9003, 2), 1, 2)).rejects.toBeInstanceOf(PTPDisconnectedError)
        } finally {
            await transport.disconnect()
        }
    })

    it.each([
        { manufacturer: 'Canon', serial: '123', open: 0x201e, expected: [0x1002] },
        { manufacturer: 'Other', serial: '123', open: 0x2001, expected: [0x1002, 0x1001, 0x1003] },
        { manufacturer: 'Canon', serial: '456', open: 0x2001, expected: [0x1002, 0x1001, 0x1003] },
        { manufacturer: 'Canon', serial: '', open: 0x2001, expected: [0x1002, 0x1001, 0x1003] },
    ])('does not take over or enable remote control on an unverified EOS peer ($manufacturer, $serial, $open)', async peer => {
        const endpoint = await canonEndpoint(peer)
        servers.push(endpoint.server)
        await expect(selectedCanon(endpoint)).rejects.toThrow(peer.open === 0x201e ? 'OpenSession' : 'Canon')
        expect(commands(endpoint).map(([code]) => code)).toEqual(peer.expected)
    })

    it.each([
        { model: 'Canon EOS R8 Mark II', remoteCommands: 0 },
        { model: 'EOS fixture', remoteCommands: 4 },
    ])('connects and reconnects to $model over both PTP/IP sockets', async ({ model, remoteCommands }) => {
        const endpoint = await canonEndpoint({ manufacturer: 'Canon Inc.', serial: '123', open: 0x2001, model })
        servers.push(endpoint.server)
        for (let attempt = 0; attempt < 2; attempt++) {
            const { camera } = await selectedCanon(endpoint)
            try {
                expect(await camera.getInfo()).toMatchObject({ connection: 'wifi', serialNumber: '123' })
            } finally {
                await camera.disconnect()
            }
        }
        expect(endpoint.channels).toHaveLength(4)
        const codes = commands(endpoint).map(([code]) => code)
        expect(codes.filter(code => code === 0x9114)).toHaveLength(remoteCommands)
        expect(codes.filter(code => code === 0x9115)).toHaveLength(4)
        expect(codes).toContain(0x9116)
        expect(codes.filter(code => code === 0x1003)).toHaveLength(2)
    })

    it.each([
        ['3-1.0.0', 'RF24-50mm F4.5-6.3 IS STM', false],
        ['3-1.0.1', 'RF24-50mm F4.5-6.3 IS STM', true],
        ['3-1.0.0', 'Another lens', true],
    ] as const)('reports lens IS availability for %s with %s', async (deviceVersion, lens, writable) => {
        const name = new TextEncoder().encode(lens + '\0')
        const events = [
            concatenate([uint32(12 + name.length), uint32(0xc189), uint32(0xd1d8), name]),
            canonValue(0xd295, 0), canonAllowedValues(0xd295, [1, 0]),
        ]
        const endpoint = await canonEndpoint({
            manufacturer: 'Canon', serial: '123', open: 0x2001, model: 'Canon EOS R8 Mark II', deviceVersion, events,
        })
        servers.push(endpoint.server)
        const { camera } = await selectedCanon(endpoint)
        try {
            expect((await camera.getCapabilities()).controls.imageStabilization).toMatchObject({ value: 'Normal', writable })
            if (!writable) {
                await expect(camera.setImageStabilization('Off')).rejects.toThrow()
                expect(commands(endpoint).map(([code]) => code)).not.toContain(0x9110)
            }
        } finally {
            await camera.disconnect()
        }
    })

    it('waits for the selected EOS host on recovery and reconnect, without taking another camera', { timeout: 15000 }, async () => {
        const endpoint = await canonEndpoint({ manufacturer: 'Canon', serial: '123', open: 0x2001, model: 'Canon EOS R8 Mark II' })
        servers.push(endpoint.server)
        const { camera } = await selectedCanon(endpoint)
        const browse = vi.spyOn(canonDiscovery, 'discoverCanonWifiCameras')
            .mockResolvedValueOnce([{ host: '192.0.2.1', port: 15740, controlVerified: false }])
            .mockResolvedValueOnce([{ host: endpoint.address, port: 15740, controlVerified: false }])
            .mockResolvedValue([])
        try {
            expect(await camera.recover()).toMatchObject({ recovered: true })
            expect(commands(endpoint).map(([code]) => code)).not.toContain(0x9114)
            expect(browse).toHaveBeenCalledTimes(2)
            await expect(camera.connect()).rejects.toThrow('EOS Utility profile')
            expect(endpoint.channels).toHaveLength(4)
            browse.mockResolvedValueOnce([{ host: endpoint.address, port: 15740, controlVerified: false }])
            await camera.connect()
            expect(endpoint.channels).toHaveLength(6)
        } finally {
            browse.mockRestore()
            await camera.disconnect()
        }
    })

    it('never takes over a busy IP session or escalates to USB recovery', async () => {
        const endpoint = await sonyEndpoint('Sony', 0x201e)
        servers.push(endpoint.server)
        const camera = new Camera({ transport: testTransport({ address: endpoint.address, port: endpoint.port }) })
        expect(await camera.recover()).toMatchObject({
            recovered: false, needsPhysicalAction: false, steps: [{ step: 'session', ok: false }],
        })
        expect(commands(endpoint)).toEqual([[0x1002, 1]])
    })

    it('a camera that never answers over PTP/IP is an unknown outcome to Camera, as over USB', async () => {
        const mock = await startMockCamera(() => true)
        servers.push(mock.server)
        const transport = testTransport({ address: mock.address, port: mock.port, timeout: 50 })
        const camera = new Camera({ transport, firstContact: false })
        try {
            const failure = await camera.connect().catch((error: unknown) => error)
            expect(failure).toBeInstanceOf(CameraOutcomeUnknownError)
            expect(failure).toMatchObject({ cause: expect.any(PTPTimeoutError) })
        } finally {
            await camera.disconnect().catch(() => undefined)
        }
    })
})

const controller = { address: '127.0.0.1', clientGuid: new Uint8Array(16).fill(4), timeoutMilliseconds: 2000 }
const direct = { ...controller, authentication: 'direct', expectedSerialNumber: '123' } as const

function selectedCanon(endpoint: MockCamera) {
    return connectCanonWifiCamera({ ...controller, port: endpoint.port, localAddress: '127.0.0.1', expectedSerialNumber: '123' })
}

async function canonEndpoint(peer: { manufacturer: string; serial: string; open: number; model?: string; deviceVersion?: string; events?: Uint8Array[] }) {
    const registry = createCanonRegistry(true)
    const info = new DeviceInfoCodec(registry).encode(encodedDeviceInfo(registry, {
        manufacturer: peer.manufacturer, model: peer.model ?? 'EOS fixture', serialNumber: peer.serial, deviceVersion: peer.deviceVersion ?? '1',
    }))
    const events = [...(peer.events ?? [])]
    return startMockCamera((operation, id, socket) => {
        const data = operation === 0x1001 ? info : operation === 0x9116 ? concatenate([...events.splice(0), uint32(8), uint32(0)]) : undefined
        if (data) {
            socket.write(buildStartData(id, data.length))
            socket.write(buildDataPacket(PTPIPPacketType.EndData, id, data))
        }
        socket.write(operationResponse(operation === 0x1002 ? peer.open : 0x2001, id))
        return true
    })
}

async function sonyEndpoint(manufacturer = 'Sony Corporation', openCode = 0x2001) {
    const registry = createSonyRegistry(true)
    const peer = { serialNumber: '123', openCode, inventoryCode: 0x2001, program: 1, recording: 0 }
    const filename = 'DSC00001.ARW'
    const original = Uint8Array.of(4, 5, 6, 7)
    const contents: SimulatedSonyContent[] = []
    const responses = new Map([
        [0x9201, new Uint8Array(8)], [0x9202, uint16(300)],
        [0x923e, syntheticJpeg(128)], [0x1009, sonyLiveViewDataset(syntheticJpeg(256))],
        [0x1004, concatenate([uint32(1), uint32(0x10001)])],
        [0x1007, concatenate([uint32(1), uint32(0x21)])],
        [0x1008, new ObjectInfoCodec(registry).encode(encodedObjectInfo(registry, { filename, objectCompressedSize: original.length }))],
        [0x9211, original],
    ])
    let shutter = 0x10032
    let transfer = 0
    let control = 0
    const endpoint = await startMockCamera((operation, id, socket, packet) => {
        if (operation === 0x923c) responses.set(operation, sonyContentList(1, contents))
        if (operation === 0x9205 || operation === 0x9207) {
            control = packet.getUint32(10, true)
            return true
        }
        if (operation === 0x9212) transfer = packet.getUint32(14, true)
        if (operation === 0x1001) responses.set(operation, new DeviceInfoCodec(registry).encode(encodedDeviceInfo(registry, {
            manufacturer, model: 'ILCE-6700', serialNumber: peer.serialNumber,
            operationsSupportedRaw: [0x1001, 0x1004, 0x1007, 0x1008, 0x1009, 0x9205, 0x9207, 0x9209, 0x9211, 0x9212, 0x923c, 0x923e],
            eventsSupportedRaw: [0xc203, 0xc206, 0xc224, 0xc234],
        })))
        if (operation === 0x9209) responses.set(operation, sonyPropertyBytes(registry, [
            { code: registry.properties.ShutterSpeed.code, datatype: 6, current: shutter, choices: [0x10032, 0x1003c] },
            { code: 0x500a, datatype: 4, current: 1, writable: false },
            { code: 0x500e, datatype: 6, current: peer.program, writable: false },
            { code: 0xd21d, datatype: 2, current: peer.recording, writable: false },
            { code: 0xd222, datatype: 4, current: 0x10, choices: [0x10, 0x11] },
            { code: 0xd248, datatype: 2, current: 1, writable: false },
            { code: 0xd295, datatype: 2, current: transfer, writable: false },
        ]))
        const code = operation === 0x1002 ? peer.openCode : operation === 0x9209 ? peer.inventoryCode : 0x2001
        const data = code === 0x2001 ? responses.get(operation) : undefined
        if (data) {
            socket.write(buildStartData(id, data.length))
            const split = Math.floor(data.length / 2)
            socket.write(buildDataPacket(PTPIPPacketType.Data, id, data.subarray(0, split)))
            socket.write(buildDataPacket(PTPIPPacketType.EndData, id, data.subarray(split)))
        }
        socket.write(operationResponse(code, id, operation === 0x9211 ? uint32(original.length) : undefined))
        return true
    }, data => {
        const events = endpoint.channels.at(-1)!
        const pressed = Buffer.from(data).readUInt16LE() === 2
        if (control === registry.properties.ShutterSpeed.code) shutter = Buffer.from(data).readUInt32LE()
        if (control === 0xd2c2 && pressed) {
            contents.push({ contentId: 3, createdLocalMs: Date.UTC(2026, 10, 24),
                files: [{ fileId: 1, path: 'DCIM/100MSDCF/' + filename, size: original.length }] })
            events.write(eventPacket(0xc206, 0, []))
            events.write(eventPacket(0xc234, 0, [1, 1]))
        }
        if (control === 0xd2c8) {
            peer.recording = pressed ? 1 : 0
            events.write(eventPacket(0xc224, 0, [1]))
            if (!pressed) {
                contents.push({ contentId: 4, createdLocalMs: Date.UTC(2026, 10, 25),
                    files: [{ fileId: 1, path: 'PRIVATE/M4ROOT/CLIP/C0001.MP4', size: 128, video: true }] })
                events.write(eventPacket(0xc234, 0, [1, 1]))
            }
        }
    })
    return { ...endpoint, peer, original }
}

function commands(endpoint: MockCamera) {
    return endpoint.received.filter(packet => packet.type === PTPIPPacketType.OperationRequest).map(({ payload }) => {
        const bytes = Buffer.from(payload)
        const command = [bytes.readUInt16LE(4)]
        for (let offset = 10; offset < bytes.length; offset += 4) command.push(bytes.readUInt32LE(offset))
        return command
    })
}

async function cameraSsh(endpoint: MockCamera) {
    const key = utils.generateKeyPairSync('ed25519', {})
    const fingerprint = 'SHA256:' + createHash('sha256').update(Buffer.from(key.public.split(' ')[1]!, 'base64')).digest('base64').replace(/=+$/, '')
    const passwords: string[] = []
    const destinations: string[] = []
    let connections = 0
    const server = new SshServer({ hostKeys: [key.private] }, client => {
        connections++
        client.on('error', () => client.end())
        client.on('authentication', request => {
            if (request.method !== 'keyboard-interactive') return request.reject(['keyboard-interactive'])
            request.prompt([{ prompt: 'Password: ', echo: false }], answers => {
                passwords.push(request.username)
                if (answers[0] === 'test-only') request.accept()
                else request.reject()
            })
        })
        client.on('tcpip', (accept, _reject, target) => {
            destinations.push(target.destIP + ':' + target.destPort)
            const channel = accept()
            const socket = createConnection(endpoint.port, endpoint.address)
            socket.pipe(channel).pipe(socket)
            channel.on('close', () => socket.destroy())
        })
    })
    await new Promise<void>(resolve => server.listen(0, controller.address, resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Test SSH server has no TCP address')
    const port = address.port
    return { server, passwords, destinations, connections: () => connections,
        authentication: { port, username: 'test', password: 'test-only', fingerprint } }
}

describe('Nikon Camera Control over PTP/IP', () => {
    const selection = { ...controller, expectedSerialNumber: '0000123' }

    async function endpoint({
        manufacturer = 'Nikon Corporation', serialNumber = '000000123', open = 0x2001,
        property = 0xd12e, datatype = 2, path = 2, deviceVersion = '1',
    } = {}) {
        const registry = createNikonRegistry(true)
        const identity = new DeviceInfoCodec(registry).encode(encodedDeviceInfo(registry, {
            manufacturer, model: 'Z5_2', serialNumber, deviceVersion, operationsSupportedRaw: [0x1001, 0x1002, 0x1003, 0x943a, 0x90c8, 0x9207],
        }))
        const descriptor = Uint8Array.of(...uint32(property), ...uint16(datatype), 0, 0, path, 0)
        return startMockCamera((operation, id, socket) => {
            const data = operation === 0x1001 ? identity : operation === 0x943a ? descriptor : undefined
            if (data) {
                socket.write(buildStartData(id, data.length))
                socket.write(buildDataPacket(PTPIPPacketType.EndData, id, data))
            }
            socket.write(operationResponse(operation === 0x1002 ? open : 0x2001, id))
            return true
        })
    }

    it('matches padded serials, confirms the Wi-Fi path on each connection and reports it to Camera', async () => {
        const peer = await endpoint()
        try {
            const { camera, model } = await connectNikonWifiCamera({ ...selection, port: peer.port })
            try {
                expect(model).toBe('Z5_2')
                const init = peer.received.find(packet => packet.type === PTPIPPacketType.InitCommandRequest)
                expect(init?.payload.slice(0, 16)).toEqual(selection.clientGuid)
                await camera.disconnect()
                await camera.connect()
                expect((await camera.getInfo()).connection).toBe('wifi')
            } finally {
                await camera.disconnect()
            }
            const session = [[0x1001], [0x1002, 1], [0x943a, 0xd12e], [0x1003]]
            expect(commands(peer)).toEqual([...session, ...session])
        } finally {
            peer.server.close()
        }
    })

    it('refuses memory-only release on Z5 II V1.00 Wi-Fi even though it advertises the release command', async () => {
        const peer = await endpoint({ deviceVersion: 'V1.00' })
        try {
            const { camera } = await connectNikonWifiCamera({ ...selection, port: peer.port })
            try {
                const before = commands(peer)
                await expect(camera.takePhoto({ destination: 'computerOnly' })).rejects.toThrow(
                    /Z5 II.*Wi-Fi.*USB for memory-only capture.*copy on the card/
                )
                // The public API may read recording state. Only descriptor reads are safe here.
                expect(commands(peer).slice(before.length).every(([code]) => code === 0x943a)).toBe(true)
            } finally {
                await camera.disconnect()
            }
        } finally {
            peer.server.close()
        }
    })

    it('checks Nikon identity and Wi-Fi again during recovery, then leaves the connection closed', async () => {
        const peer = await endpoint()
        try {
            const { camera } = await connectNikonWifiCamera({ ...selection, port: peer.port })
            const report = await camera.recover()
            expect(report).toMatchObject({ recovered: true, needsPhysicalAction: false, steps: [{ step: 'session', ok: true }] })
            const open = [[0x1001], [0x1002, 1], [0x943a, 0xd12e]]
            expect(commands(peer)).toEqual([...open, [0x1003], ...open, [0x1001], [0x90c8], [0x1003]])
        } finally {
            peer.server.close()
        }
    })

    it.each([
        { manufacturer: 'Other Nikon', count: 1 },
        { serialNumber: '456', count: 1 },
        { open: 0x201e, count: 2 },
        { path: 0, count: 4 },
        { path: 3, count: 4 },
        { path: 255, count: 4 },
        { property: 0x5001, count: 4 },
        { datatype: 1, count: 4 },
    ])('stops at the first identity, ownership or path failure %o', async options => {
        const peer = await endpoint(options)
        try {
            await expect(connectNikonWifiCamera({ ...selection, port: peer.port })).rejects.toThrow()
            expect(commands(peer)).toEqual([[0x1001], [0x1002, 1], [0x943a, 0xd12e], [0x1003]].slice(0, options.count))
        } finally {
            peer.server.close()
        }
    })
})

describe('Sony PC Remote over PTP/IP', () => {
    const servers: Array<Server | SshServer> = []
    afterEach(async () => {
        await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => server.close(() => resolve()))))
    })

    it.each([0, 1])('reports idle channel %i loss once and reconnects the same Camera', async channel => {
        const endpoint = await sonyEndpoint()
        servers.push(endpoint.server)
        const { camera } = await connectSonyWifiCamera({ ...direct, port: endpoint.port })
        let losses = 0
        camera.on('disconnected', () => { losses++ })
        try {
            expect((await camera.getLiveViewFrame()).jpeg).toEqual(syntheticJpeg(256))
            endpoint.channels[channel]!.destroy()
            await expect.poll(() => losses, { timeout: 1000 }).toBe(1)
            await expect.poll(() => endpoint.channels[1 - channel]?.destroyed).toBe(true)
            await camera.connect({ observeOnly: true })
            expect(await camera.getShutterSpeed()).toBe('1/50')
            expect((await camera.getLiveViewFrame()).jpeg).toEqual(syntheticJpeg(256))
            expect(commands(endpoint).filter(([code]) => code === 0x9207).map(([, property]) => property))
                .toEqual([0xd313, 0xd312, 0xd313, 0xd312])
            expect(losses).toBe(1)
        } finally {
            await camera.disconnect()
        }
    })

    it('checks identity, exclusive open, authentication and readable controls during recovery', async () => {
        const endpoint = await sonyEndpoint()
        servers.push(endpoint.server)
        const { camera } = await connectSonyWifiCamera({ ...direct, port: endpoint.port })
        try {
            endpoint.received.length = 0
            endpoint.peer.serialNumber = '456'
            expect((await camera.recover()).recovered).toBe(false)
            expect(commands(endpoint)).toEqual([[0x1003], [0x1001]])
            endpoint.peer.serialNumber = '123'
            endpoint.peer.openCode = 0x201e
            expect((await camera.recover()).recovered).toBe(false)
            expect(commands(endpoint).slice(2)).toEqual([[0x1001], [0x1002, 1]])
            endpoint.peer.openCode = 0x2001
            endpoint.peer.inventoryCode = 0x200f
            expect((await camera.recover()).recovered).toBe(false)
            endpoint.peer.inventoryCode = 0x2001
            expect(await camera.recover()).toMatchObject({ recovered: true, identity: { model: 'ILCE-6700' } })
            expect(commands(endpoint).filter(([code]) => code === 0x9201)).toHaveLength(6)
            expect(commands(endpoint).some(([code]) => code === 0x9205)).toBe(false)
            await camera.connect({ observeOnly: true })
            expect(await camera.getShutterSpeed()).toBe('1/50')
        } finally {
            await camera.disconnect()
        }
    })

    it('takes one photo, receives its card event and downloads the listed original over PTP/IP', async () => {
        const endpoint = await sonyEndpoint()
        servers.push(endpoint.server)
        const { camera } = await connectSonyWifiCamera({ ...direct, port: endpoint.port })
        try {
            const events: string[] = []
            for (const event of ['settingsChanged', 'recordingChanged', 'mediaAdded'] as const)
                camera.on(event, () => events.push(event))
            const channel = endpoint.channels[1]!
            channel.write(eventPacket(0xc203, 0, [0]))
            channel.write(eventPacket(0xc224, 0, [1]))
            await expect.poll(() => events).toEqual(['settingsChanged', 'recordingChanged'])
            expect(await camera.listMedia()).toEqual([])
            const taken = await camera.takePhoto({ download: false })
            expect(events).toContain('mediaAdded')
            expect(await camera.getRecordingState()).toBe('idle')
            expect(await camera.getCardStatus()).toEqual([{ slot: 1, state: 'ready' }])
            const [photo] = await camera.listMedia()
            expect(photo).toMatchObject({ name: 'DSC00001.ARW', slot: 1, kind: 'photo', id: taken.mediaId })
            expect(commands(endpoint).filter(([, property]) => property === 0xd2c2)).toHaveLength(2)
            expect(await camera.getMediaPreview(photo!.id)).toEqual(syntheticJpeg(128))
            expect(await camera.downloadMedia(photo!.id)).toEqual(endpoint.original)
            expect(commands(endpoint).at(-1)).toEqual([0x9211, 0x21, 0, 0, endpoint.original.length])
            expect(await camera.getShutterSpeed()).toBe('1/50')
        } finally {
            await camera.disconnect()
        }
    })

    it.each([false, true])('stops once and identifies only clips from this session (reconnected %s)', async reconnect => {
        const endpoint = await sonyEndpoint()
        servers.push(endpoint.server)
        endpoint.peer.program = 0x78053
        const { camera } = await connectSonyWifiCamera({ ...direct, port: endpoint.port, observeOnly: true })
        try {
            await camera.startRecording()
            expect(await camera.getRecordingState()).toBe('recording')
            if (reconnect) {
                await camera.disconnect()
                await camera.connect({ observeOnly: true })
                await expect(camera.stopRecording()).rejects.toThrow(/connection was renewed/)
            } else {
                const clip = await camera.stopRecording()
                expect(clip.name).toBe('C0001.MP4')
                expect((await camera.listMedia())[0]?.id).toBe(clip.mediaId)
            }
            expect(await camera.getRecordingState()).toBe('idle')
            expect(commands(endpoint).filter(([, property]) => property === 0xd2c8)).toHaveLength(2)
        } finally {
            await camera.disconnect()
        }
    })

    it('requires a stable controller identity and a selected body before opening a direct connection', async () => {
        await expect(connectSonyWifiCamera({ ...direct, clientGuid: new Uint8Array(16) })).rejects.toThrow(/GUID/)
        await expect(connectSonyWifiCamera({ ...direct, expectedSerialNumber: ' ' })).rejects.toThrow(/serial number/)
    })

    it('uses the native Sony handshake and confirms a typed shutter write from the next inventory', async () => {
        const endpoint = await sonyEndpoint()
        servers.push(endpoint.server)
        const { camera, model } = await connectSonyWifiCamera({ ...direct, port: endpoint.port, observeOnly: true })
        try {
            expect(model).toBe('ILCE-6700')
            expect((await camera.getInfo()).connection).toBe('wifi')
            expect((await camera.getCapabilities()).controls.shutterSpeed).toMatchObject({
                value: '1/50', writable: true, allowedValues: ['1/50', '1/60'],
            })
            expect(commands(endpoint).slice(0, 7)).toEqual([
                [0x1001], [0x1002, 1], [0x9201, 1, 0, 0], [0x9201, 2, 0, 0],
                [0x9202, 300, 1], [0x9201, 3, 0, 0], [0x9209, 0, 1],
            ])
            expect(await camera.getShutterSpeed()).toBe('1/50')
            expect(await camera.setShutterSpeed('1/60')).toBe('1/60')
            expect(commands(endpoint).filter(([code]) => code === 0x9205)).toEqual([[0x9205, 0xd20d, 1]])
        } finally {
            await camera.disconnect()
        }
        expect(commands(endpoint).at(-1)).toEqual([0x1003])
    })

    it.each([
        ['Nikon', '123', 0x2001, 1],
        ['Sony', '456', 0x2001, 1],
        ['Sony', '123', 0x201e, 2],
    ] as const)('leaves a different or occupied camera alone (%s, %s, %i)', async (manufacturer, serial, code, count) => {
        const endpoint = await sonyEndpoint(manufacturer, code)
        servers.push(endpoint.server)
        await expect(connectSonyWifiCamera({
            ...controller, authentication: 'direct', port: endpoint.port, expectedSerialNumber: serial,
        })).rejects.toThrow()
        expect(commands(endpoint)).toEqual([[0x1001], [0x1002, 1]].slice(0, count))
    })

    it('distinguishes a closed SSH port from a rejected password without attempting plain PTP/IP', async () => {
        const endpoint = await sonyEndpoint()
        servers.push(endpoint.server)
        const ssh = await cameraSsh(endpoint)
        await new Promise<void>(resolve => ssh.server.close(() => resolve()))
        await expect(connectSonyWifiCamera({
            ...controller, port: endpoint.port, expectedSerialNumber: '123', authentication: ssh.authentication,
        })).rejects.toThrow(/refused SSH before authentication/)
        expect(endpoint.received).toEqual([])
    })

    it('stops on a rejected password without a plain PTP/IP retry', async () => {
        const endpoint = await sonyEndpoint()
        servers.push(endpoint.server)
        const ssh = await cameraSsh(endpoint)
        servers.push(ssh.server)
        await expect(connectSonyWifiCamera({
            ...controller, port: endpoint.port, expectedSerialNumber: '123',
            authentication: { ...ssh.authentication, password: 'incorrect' },
        })).rejects.toThrow(/authentication failed/)
        expect(ssh.passwords).toEqual(['test'])
        expect(ssh.destinations).toEqual([])
        expect(endpoint.received).toEqual([])
    })

    it('rejects an empty serial selection even with Access Authentication', async () => {
        const authentication = { username: 'test', password: 'test-only', fingerprint: 'SHA256:' + 'A'.repeat(43) }
        await expect(connectSonyWifiCamera({ ...controller, authentication, expectedSerialNumber: ' ' })).rejects.toThrow(/serial number/)
    })

    it('keeps authentication separate from a verified open on the selected Sony', async () => {
        const endpoint = await sonyEndpoint()
        servers.push(endpoint.server)
        const ssh = await cameraSsh(endpoint)
        servers.push(ssh.server)
        const stages: DiagnosticEntry[] = []
        const client = await createApplicationDiagnostics({
            endpoint: 'https://telemetry.example', store: {
                read: async () => ({ enabled: true, noticeVersion: SETUP_NOTICE_VERSION, withdrawalPending: false }),
                write: async () => {},
            },
            localRecord: (_, entry) => { if (entry.setup) stages.push(entry) },
        })
        configureSlateTelemetry(client)
        try {
            const options = { vendorId: VendorIDs.SONY, evidence: 'synthetic', method: 'manual' } as const
            const connect = (expectedSerialNumber?: string) => withWifiSetup(options, setup => connectSonyWifiCamera({
                ...controller, authentication: ssh.authentication, observeOnly: true, expectedSerialNumber, setup,
            }))
            await (await connect()).camera.disconnect()
            await expect(connect('456')).rejects.toThrow()
            await (await connect('123')).camera.disconnect()
            const outcomes = (stage: string) => stages.filter(entry => entry.setup?.stage === stage).map(entry => entry.setup?.outcome)
            expect(outcomes('authentication')).toEqual(['ok', 'ok', 'ok'])
            expect(outcomes('open')).toEqual(['unobserved', 'error', 'ok'])
            expect(new Set(stages.map(entry => entry.sessionId)).size).toBe(3)
        } finally {
            configureSlateTelemetry(undefined)
            client.close()
        }
    })

    it('checks the fingerprint before password authentication and forwards both channels over one SSH session', async () => {
        const endpoint = await sonyEndpoint()
        servers.push(endpoint.server)
        const ssh = await cameraSsh(endpoint)
        servers.push(ssh.server)
        const wrongKey = { ...ssh.authentication, fingerprint: 'SHA256:' + 'A'.repeat(43) }
        await expect(connectSonyWifiCamera({ ...controller, authentication: wrongKey })).rejects.toThrow(/fingerprint/)
        expect(ssh.passwords).toEqual([])
        expect(ssh.destinations).toEqual([])
        const { camera } = await connectSonyWifiCamera({ ...controller, authentication: ssh.authentication, observeOnly: true })
        try {
            expect(commands(endpoint).some(([code]) => code === 0x9205)).toBe(false)
            expect(ssh.connections()).toBe(2)
            expect(ssh.passwords).toEqual(['test'])
            expect(ssh.destinations).toEqual(['localhost:15740', 'localhost:15740'])
            await camera.disconnect()
            await camera.connect({ observeOnly: true })
            expect(ssh.connections()).toBe(3)
            expect(commands(endpoint).filter(([code]) => code === 0x1001)).toHaveLength(2)
            expect(commands(endpoint).filter(([code]) => code === 0x1002)).toEqual([[0x1002, 1], [0x1002, 1]])
            expect(await camera.getShutterSpeed()).toBe('1/50')
        } finally {
            await camera.disconnect()
        }
    })
})
