import { CameraOutcomeUnknownError } from '@camera/errors'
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
import { createServer, Server, Socket } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

function testTransport(options: ConstructorParameters<typeof IPTransport>[0]): IPTransport {
    return new IPTransport(options, new Logger({ captureConsole: false, renderInTerminal: false }))
}

function concatenate(parts: Uint8Array<ArrayBufferLike>[]) {
    const output = new Uint8Array(parts.reduce((total, part) => total + part.length, 0))
    let offset = 0
    for (const part of parts) {
        output.set(part, offset)
        offset += part.length
    }
    return output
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
}

async function startMockCamera(
    respond?: (operation: number, transactionId: number, socket: Socket) => boolean
): Promise<MockCamera> {
    const received: PTPIPPacket[] = []
    let connectionCount = 0
    const server = createServer(socket => {
        socket.on('error', () => socket.destroy())
        connectionCount += 1
        const channel = connectionCount
        acceptPackets(socket, packet => {
            received.push(packet)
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
                socket.write(operationResponse(0x2001, transactionId, uint32(99)))
                return
            }
            if (packet.type !== PTPIPPacketType.OperationRequest) return
            const view = new DataView(packet.payload.buffer, packet.payload.byteOffset, packet.payload.byteLength)
            const operationCode = view.getUint16(4, true)
            const transactionId = view.getUint32(6, true)
            if (respond?.(operationCode, transactionId, socket)) return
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
    return { server, address: address.address, port: address.port, received }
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
    it('rejects nonprogressing packet-size and invalid timeout options before opening sockets', () => {
        for (const dataPacketSize of [0, -1, 0.5, Number.NaN, Number.POSITIVE_INFINITY])
            expect(() => testTransport({ address: '127.0.0.1', dataPacketSize })).toThrow('packet size')
        expect(() => testTransport({ address: '127.0.0.1', timeout: 0 })).toThrow('timeout')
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

    it('a camera that never answers over PTP/IP is an unknown outcome to Camera, as over USB', async () => {
        const mock = await startMockCamera(() => true)
        servers.push(mock.server)
        const transport = testTransport({ address: mock.address, port: mock.port, timeout: 50 })
        const camera = new Camera({ transport, logger: { captureConsole: false, renderInTerminal: false }, firstContact: false })
        try {
            const failure = await camera.connect().catch((error: unknown) => error)
            expect(failure).toBeInstanceOf(CameraOutcomeUnknownError)
            expect(failure).toMatchObject({ cause: expect.any(PTPTimeoutError) })
        } finally {
            await camera.disconnect().catch(() => undefined)
        }
    })
})
