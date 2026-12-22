import { Logger } from '@core/logger'
import { PTPDisconnectedError, PTPError, PTPTimeoutError } from '@core/ptp-errors'
import { concatenateBytes } from '@ptp/datasets/codecs/byte-sequence'
import { DeviceDescriptor } from '@transport/interfaces/device.interface'
import { networkEvidence, TransportType } from '@transport/interfaces/transport-types'
import { PTPEvent, TransportInterface } from '@transport/interfaces/transport.interface'
import {
    buildDataPacket,
    buildInitCommandRequest,
    buildInitEventRequest,
    buildOperationRequest,
    buildPong,
    buildStartData,
    parseEvent,
    parseInitCommandAck,
    parseResponse,
    parseStartData,
    parseTransactionPayload,
    PTPIPPacket,
    PTPIPPacketType,
    takePTPIPPackets,
} from '@transport/ip/ptpip-packet'
import { OK } from '@ptp/definitions/response-definitions'
import { buildContainer, ContainerType, isParameterBlock, parseContainer, type ParsedContainer } from '@ptp/container'
import type { Duplex } from 'node:stream'

/** @internal Both PTP/IP connections share one authenticated session. */
export interface IPTunnel {
    open(port: number): Promise<Duplex>
    close(): void
}

export interface IPTransportOptions {
    /** @internal Wireless connectors provide the tunnel and body selection. */
    wifi?: { tunnel?: IPTunnel; expectedSerialNumber?: string; initializationTimeoutMilliseconds?: number }
    telemetryEvidence?: 'hardware' | 'synthetic'
    address: string
    port?: number
    localAddress?: string
    timeout?: number
    clientName?: string
    clientGuid?: Uint8Array
    dataPacketSize?: number
}

interface PacketWaiter {
    resolve: (packet: PTPIPPacket) => void
    reject: (error: Error) => void
    timer?: ReturnType<typeof setTimeout>
}

const DEFAULT_PORT = 15740
const DEFAULT_TIMEOUT_MILLISECONDS = 15_000
const DEFAULT_DATA_PACKET_SIZE = 1024 * 1024
type Bytes = Uint8Array<ArrayBufferLike>

/** A wire Cancel is a cancelled transaction, never an invented PTP response code. */
export class PTPIPTransactionCancelledError extends Error {
    constructor(readonly transactionId: number) {
        super(`PTP/IP peer cancelled transaction ${transactionId}`)
        this.name = 'PTPIPTransactionCancelledError'
    }
}

function stableClientGuid(clientName: string): Uint8Array {
    const guid = new Uint8Array(16)
    const name = new TextEncoder().encode(clientName)
    for (let index = 0; index < guid.length; index += 1) {
        let hash = (0x811c9dc5 ^ index) >>> 0
        for (const byte of name) hash = Math.imul(hash ^ byte, 0x01000193) >>> 0
        guid[index] = hash & 0xff
    }
    guid[6] = ((guid[6] ?? 0) & 0x0f) | 0x40
    guid[8] = ((guid[8] ?? 0) & 0x3f) | 0x80
    return guid
}

/**
 * The typed timeout the USB path raises, so callers map both the same way (a timeout is an unknown
 * outcome, never a refusal); the PTP/IP wording stays as its cause.
 */
const packetTimeout = (milliseconds: number, detail: string, phase: 'send' | 'response' = 'response'): PTPError =>
    new PTPTimeoutError(phase, milliseconds, { cause: new Error(detail) })

class PTPIPConnection {
    private bufferedBytes: Bytes = new Uint8Array()
    private packets: PTPIPPacket[] = []
    private waiters: PacketWaiter[] = []
    private failure?: Error
    private interrupted?: { transactionId: number; bytes: number }

    /** Only the matching payload counts. Exclude packet headers, pings and other transactions. */
    private incompleteData() {
        if (this.bufferedBytes.length <= 12) return
        const view = new DataView(this.bufferedBytes.buffer, this.bufferedBytes.byteOffset, this.bufferedBytes.length)
        const type = view.getUint32(4, true)
        if (type === PTPIPPacketType.Data || type === PTPIPPacketType.EndData)
            return { transactionId: view.getUint32(8, true), bytes: view.byteLength - 12 }
    }

    partialBytes(transactionId: number): number {
        const partial = this.interrupted ?? this.incompleteData()
        return partial?.transactionId === transactionId ? partial.bytes : 0
    }
    onFailure?: () => void

    constructor(
        private socket: Duplex,
        private timeoutMilliseconds: number,
        private maximumPacketBytes = 1024
    ) {
        socket.on('data', data => this.accept(new Uint8Array(data)))
        socket.on('error', error => this.fail(new PTPDisconnectedError(`PTP/IP connection failed: ${error.message}`, { cause: error })))
        socket.on('close', () => this.fail(new PTPDisconnectedError('PTP/IP connection closed')))
    }

    private accept(bytes: Bytes): void {
        if (this.failure) return
        try {
            const input = concatenateBytes([this.bufferedBytes, bytes])
            this.checkPacketLengths(input)
            const parsed = takePTPIPPackets(input)
            this.bufferedBytes = parsed.remainder
            for (const packet of parsed.packets) {
                const waiter = this.waiters.shift()
                if (!waiter) this.packets.push(packet)
                else {
                    clearTimeout(waiter.timer)
                    waiter.resolve(packet)
                }
            }
        } catch (error) {
            this.fail(error instanceof Error ? error : new Error(String(error)))
        }
    }

    setMaximumPacketBytes(maximum: number): void {
        this.maximumPacketBytes = maximum
        this.checkPacketLengths(this.bufferedBytes)
    }

    private checkPacketLengths(bytes: Bytes): void {
        let offset = 0
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
        while (offset + 4 <= bytes.length) {
            const length = view.getUint32(offset, true)
            if (length < 8 || length > this.maximumPacketBytes)
                throw new Error(`PTP/IP packet exceeds receive limit or has invalid length ${length}`)
            if (length > bytes.length - offset) return
            offset += length
        }
    }

    private fail(error: Error): void {
        if (this.failure) return
        this.failure = error
        this.interrupted = this.incompleteData()
        this.packets = []
        this.bufferedBytes = new Uint8Array()
        this.socket.destroy()
        for (const waiter of this.waiters.splice(0)) {
            clearTimeout(waiter.timer)
            waiter.reject(error)
        }
        this.onFailure?.()
    }

    async write(bytes: Uint8Array): Promise<void> {
        if (this.failure) throw this.failure
        await new Promise<void>((resolve, reject) =>
            this.socket.write(bytes, error => (error ? reject(error) : resolve()))
        )
    }

    async nextPacket(timeoutMilliseconds = this.timeoutMilliseconds): Promise<PTPIPPacket> {
        if (this.failure) throw this.failure
        const packet = this.packets.shift()
        if (packet) return packet
        if (this.failure) throw this.failure
        return await new Promise<PTPIPPacket>((resolve, reject) => {
            const waiter: PacketWaiter = {
                resolve,
                reject,
                timer:
                    timeoutMilliseconds > 0
                        ? setTimeout(() => {
                              const index = this.waiters.indexOf(waiter)
                              if (index >= 0) this.waiters.splice(index, 1)
                              reject(packetTimeout(timeoutMilliseconds, `Timed out waiting ${timeoutMilliseconds} ms for a PTP/IP packet`))
                          }, timeoutMilliseconds)
                        : undefined,
            }
            this.waiters.push(waiter)
        })
    }

    close(): void {
        this.socket.destroy()
        this.fail(new PTPDisconnectedError('PTP/IP connection closed'))
    }
}

export class IPTransport implements TransportInterface {
    readonly telemetryEvidence: 'hardware' | 'synthetic'
    private connected = false
    private cancelOpening?: () => void
    readonly #tunnel?: IPTunnel
    readonly #initializationTimeoutMilliseconds?: number
    /** @internal */
    readonly remoteSession: { expectedSerialNumber?: string }
    private readonly wireless: boolean
    private commandConnection?: PTPIPConnection
    private eventConnection?: PTPIPConnection
    private onDeviceLoss?: () => void
    private eventHandler?: (event: PTPEvent) => void
    private eventTask?: Promise<void>
    private pendingCommand?: ParsedContainer
    private operationCodes = new Map<number, number>()
    private options: Required<Omit<IPTransportOptions, 'localAddress' | 'clientGuid' | 'telemetryEvidence' | 'wifi'>> &
        Pick<IPTransportOptions, 'localAddress' | 'clientGuid'>

    /**
     * The default logger stays out of the terminal: a transport is a library object, and a
     * rendering logger would take over the console and install process-wide exception handlers.
     */
    constructor(options: IPTransportOptions, _logger?: Logger) {
        this.#tunnel = options.wifi?.tunnel
        const initialization = options.wifi?.initializationTimeoutMilliseconds
        if (initialization !== undefined && (!Number.isSafeInteger(initialization) || initialization < 1 || initialization > 0x7fffffff))
            throw new Error('Invalid PTP/IP initialization timeout')
        this.#initializationTimeoutMilliseconds = initialization
        this.wireless = options.wifi !== undefined
        this.remoteSession = { expectedSerialNumber: options.wifi?.expectedSerialNumber }
        this.telemetryEvidence = options.telemetryEvidence ?? networkEvidence(options.address)
        this.options = {
            address: options.address,
            port: options.port ?? DEFAULT_PORT,
            localAddress: options.localAddress,
            timeout: options.timeout ?? DEFAULT_TIMEOUT_MILLISECONDS,
            clientName: options.clientName ?? 'Darkgrade',
            clientGuid: options.clientGuid,
            dataPacketSize: options.dataPacketSize ?? DEFAULT_DATA_PACKET_SIZE,
        }
        const { dataPacketSize } = this.options
        if (!Number.isSafeInteger(dataPacketSize) || dataPacketSize < 1 || dataPacketSize > 1024 * 1024 * 1024 - 12)
            throw new Error('PTP/IP data packet size must be a positive bounded integer')
        if (!Number.isSafeInteger(this.options.timeout) || this.options.timeout < 1)
            throw new Error('PTP/IP timeout must be a positive integer')
    }

    isConnected(): boolean {
        return this.connected
    }

    connectionKind(): 'wifi' | 'ip' {
        return this.wireless ? 'wifi' : 'ip'
    }

    getType(): TransportType {
        return TransportType.IP
    }

    isLittleEndian(): boolean {
        return true
    }

    async connect(device?: DeviceDescriptor): Promise<void> {
        if (this.connected || this.cancelOpening) throw new Error('Already connected or connecting')
        const address = device?.ip?.host ?? this.options.address
        const port = device?.ip?.port ?? this.options.port
        const localAddress = device?.ip?.localAddress ?? this.options.localAddress
        let command: PTPIPConnection | undefined
        let events: PTPIPConnection | undefined
        let cancelled = false
        const initialization = this.#initializationTimeoutMilliseconds
        const started = Date.now()
        const remaining = () => {
            if (initialization === undefined) return this.options.timeout
            const milliseconds = initialization - (Date.now() - started)
            if (milliseconds <= 0) throw packetTimeout(initialization, 'PTP/IP initialization exceeded its time limit')
            return milliseconds
        }
        this.cancelOpening = () => {
            cancelled = true
            command?.close()
            events?.close()
        }
        try {
            command = await this.openConnection(address, port, localAddress, remaining())
            if (cancelled) throw new PTPDisconnectedError('PTP/IP connection cancelled')
            command.onFailure = this.cancelOpening
            await command.write(
                buildInitCommandRequest(
                    this.options.clientGuid ?? stableClientGuid(this.options.clientName),
                    this.options.clientName
                )
            )
            const acknowledgement = parseInitCommandAck(await command.nextPacket(remaining()))
            events = await this.openConnection(address, port, localAddress, remaining())
            if (cancelled) throw new PTPDisconnectedError('PTP/IP command connection closed during setup')
            events.setMaximumPacketBytes(32)
            await events.write(buildInitEventRequest(acknowledgement.connectionNumber))
            const reply = await events.nextPacket(remaining())
            if (reply.type !== PTPIPPacketType.InitEventAck)
                throw new Error(`Expected PTP/IP event acknowledgement, received packet type ${reply.type}`)
            if (cancelled) throw new PTPDisconnectedError('PTP/IP connection cancelled')
            this.commandConnection = command
            this.eventConnection = events
            this.connected = true
            command.onFailure = () => this.connectionLost()
            this.eventTask = this.readEvents(events)
        } catch (error) {
            this.cancelOpening()
            this.#tunnel?.close()
            throw error
        } finally {
            this.cancelOpening = undefined
        }
    }

    private async openConnection(address: string, port: number, localAddress: string | undefined, remaining: number): Promise<PTPIPConnection> {
        if (this.#tunnel) return new PTPIPConnection(await this.#tunnel.open(port), this.options.timeout)
        const timeout = Math.min(remaining, this.options.timeout)
        const { createConnection } = await import('node:net')
        const socket = createConnection({ host: address, port, localAddress })
        await new Promise<void>((resolve, reject) => {
            const cleanup = () => {
                clearTimeout(timer)
                socket.off('connect', onConnect)
                socket.off('error', onError)
            }
            const timer = setTimeout(() => {
                cleanup()
                socket.destroy()
                reject(packetTimeout(timeout, `Timed out connecting to PTP/IP endpoint ${address}:${port}`, 'send'))
            }, timeout)
            const onConnect = () => {
                cleanup()
                resolve()
            }
            const onError = (error: NodeJS.ErrnoException) => {
                cleanup()
                socket.destroy()
                const reason = error.code ? ` (${error.code})` : ''
                reject(new PTPDisconnectedError(`PTP/IP connection failed${reason}`, { cause: error }))
            }
            socket.once('connect', onConnect)
            socket.once('error', onError)
        })
        socket.setKeepAlive(true, 5_000)
        socket.setNoDelay(true)
        return new PTPIPConnection(socket, this.options.timeout)
    }

    onDisconnect(handler: () => void): void {
        this.onDeviceLoss = handler
    }

    private connectionLost(): void {
        if (!this.connected) return
        void this.disconnect()
        this.onDeviceLoss?.()
    }

    async disconnect(): Promise<void> {
        this.cancelOpening?.()
        if (!this.connected && !this.commandConnection && !this.eventConnection) return
        this.connected = false
        this.commandConnection?.close()
        this.eventConnection?.close()
        this.#tunnel?.close()
        const events = this.eventTask
        this.commandConnection = undefined
        this.eventConnection = undefined
        this.eventTask = undefined
        this.pendingCommand = undefined
        this.eventHandler = undefined
        this.operationCodes.clear()
        await events?.catch(() => undefined)
    }

    async send(data: Uint8Array, _sessionId: number, transactionId: number): Promise<void> {
        const connection = this.requireCommandConnection()
        const container = parseContainer(data)
        if (container.length !== data.length) throw new Error('PTP/IP USB container length does not match its bytes')
        if (container.transactionId !== transactionId)
            throw new Error('PTP/IP transaction ID does not match its container')

        if (container.type === ContainerType.COMMAND) {
            if (this.pendingCommand || this.operationCodes.size)
                throw new Error('Previous PTP/IP transaction has not finished')
            if (!isParameterBlock(container.payload))
                throw new Error('PTP/IP commands accept at most five UINT32 parameters')
            this.pendingCommand = container
            this.operationCodes.set(transactionId, container.code)
            return
        }
        if (container.type !== ContainerType.DATA)
            throw new Error(`Cannot send USB container type ${container.type} over PTP/IP`)
        const command = this.requirePendingCommand(transactionId, container.code)
        try {
            await connection.write(buildOperationRequest(command.code, transactionId, command.payload, true))
            this.pendingCommand = undefined
            await connection.write(buildStartData(transactionId, container.payload.length))
            await this.writeData(connection, transactionId, container.payload)
        } catch (error) {
            await this.disconnect()
            throw error
        }
    }

    private async writeData(connection: PTPIPConnection, transactionId: number, payload: Uint8Array): Promise<void> {
        let offset = 0
        while (payload.length - offset > this.options.dataPacketSize) {
            const chunk = payload.slice(offset, offset + this.options.dataPacketSize)
            await connection.write(buildDataPacket(PTPIPPacketType.Data, transactionId, chunk))
            offset += chunk.length
        }
        await connection.write(buildDataPacket(PTPIPPacketType.EndData, transactionId, payload.slice(offset)))
    }

    /**
     * Reassembles one complete USB-style container within the caller's receive limit, including its
     * 12-byte header. Framing/timeout failures close both channels to prevent stale packets crossing
     * transactions; a matching Cancel only terminates that transaction. Idle event channels have no
     * command deadline, but every command/data receive phase has a total deadline, including pings.
     */
    async receive(maxLength: number, _sessionId: number, transactionId: number): Promise<Uint8Array> {
        if (!Number.isSafeInteger(maxLength) || maxLength < 12)
            throw new Error('PTP/IP receive length must include the 12-byte USB container header')
        try {
            return await this.receiveContainer(maxLength, transactionId)
        } catch (error) {
            this.operationCodes.delete(transactionId)
            if (!(error instanceof PTPIPTransactionCancelledError)) await this.disconnect()
            throw error
        }
    }

    private async receiveContainer(maxLength: number, transactionId: number): Promise<Uint8Array> {
        const connection = this.requireCommandConnection()
        const deadline = Date.now() + this.options.timeout
        connection.setMaximumPacketBytes(Math.max(maxLength, 32))
        if (this.pendingCommand) {
            const command = this.requirePendingCommand(transactionId)
            await connection.write(buildOperationRequest(command.code, transactionId, command.payload, false))
            this.pendingCommand = undefined
        }

        for (;;) {
            const packet = await this.nextTransactionPacket(connection, deadline)
            if (packet.type === PTPIPPacketType.StartData) {
                const data = await this.readData(connection, packet, transactionId, maxLength - 12, deadline)
                if (!(data instanceof Uint8Array)) return this.responseContainer(data, transactionId, maxLength)
                const code = this.operationCodes.get(transactionId)
                if (code === undefined)
                    throw new Error(`No operation is registered for PTP/IP transaction ${transactionId}`)
                return buildContainer(ContainerType.DATA, code, transactionId, data)
            }
            if (packet.type === PTPIPPacketType.OperationResponse) {
                const response = parseResponse(packet)
                if (response.transactionId !== transactionId)
                    throw new Error(
                        `Received response for PTP/IP transaction ${response.transactionId}, expected ${transactionId}`
                    )
                return this.responseContainer(packet, transactionId, maxLength)
            }
            if (packet.type === PTPIPPacketType.Cancel) return this.cancelledTransaction(packet, transactionId)
            throw new Error(`Unexpected PTP/IP command packet type ${packet.type}`)
        }
    }

    /** A response packet as a USB-style container; its parameters are validated in readData or here. */
    private responseContainer(packet: PTPIPPacket, transactionId: number, maxLength: number): Uint8Array {
        const response = parseResponse(packet)
        this.operationCodes.delete(transactionId)
        if (12 + response.parameters.length > maxLength || response.parameters.length > 20)
            throw new Error('Invalid or oversized PTP/IP response parameters')
        return buildContainer(
            ContainerType.RESPONSE,
            response.code,
            response.transactionId,
            response.parameters
        )
    }

    private async nextTransactionPacket(connection: PTPIPConnection, deadline: number): Promise<PTPIPPacket> {
        for (;;) {
            const remaining = deadline - Date.now()
            if (remaining <= 0) throw packetTimeout(this.options.timeout, 'PTP/IP transaction exceeded its time limit')
            const packet = await connection.nextPacket(remaining)
            if (packet.type === PTPIPPacketType.Ping) await connection.write(buildPong())
            else if (packet.type === PTPIPPacketType.Event) this.receiveEvent(packet)
            else return packet
        }
    }

    private cancelledTransaction(packet: PTPIPPacket, transactionId: number): never {
        const cancelled = parseTransactionPayload(packet)
        if (packet.payload.length !== 4 || cancelled.transactionId !== transactionId)
            throw new Error('PTP/IP cancellation does not match the active transaction')
        throw new PTPIPTransactionCancelledError(transactionId)
    }

    private receiveEvent(packet: PTPIPPacket): void {
        if (packet.payload.length < 6 || packet.payload.length > 18 || (packet.payload.length - 6) % 4)
            throw new Error('Invalid PTP/IP event parameter framing')
        this.eventHandler?.(parseEvent(packet))
    }

    private async readData(
        connection: PTPIPConnection,
        startPacket: PTPIPPacket,
        expectedTransactionId: number,
        maximumBytes: number,
        deadline: number
    ) {
        const start = parseStartData(startPacket)
        if (startPacket.payload.length !== 12 || start.totalLength > maximumBytes)
            throw new Error(`PTP/IP data exceeds receive limit ${maximumBytes} bytes or has an invalid declaration`)
        if (start.transactionId !== expectedTransactionId)
            throw new Error(
                `Received data for PTP/IP transaction ${start.transactionId}, expected ${expectedTransactionId}`
            )
        const chunks: Uint8Array[] = []
        let receivedLength = 0
        for (;;) {
            let packet: PTPIPPacket
            try {
                packet = await this.nextTransactionPacket(connection, deadline)
            } catch (error) {
                if (error instanceof PTPError)
                    error.receivedBytes = receivedLength + connection.partialBytes(expectedTransactionId)
                throw error
            }
            if (packet.type === PTPIPPacketType.Cancel) return this.cancelledTransaction(packet, expectedTransactionId)
            if (packet.type === PTPIPPacketType.OperationResponse) {
                const response = parseResponse(packet)
                if (
                    response.transactionId !== expectedTransactionId ||
                    !isParameterBlock(response.parameters)
                )
                    throw new Error('Invalid PTP/IP data-phase rejection')
                // A camera may reject card access after opening an empty data phase.
                // Deliver its actual refusal without treating it as a broken connection.
                if (response.code !== OK.code) return packet
            }
            if (packet.type !== PTPIPPacketType.Data && packet.type !== PTPIPPacketType.EndData) {
                throw new Error(
                    `Expected PTP/IP data packet, received type ${packet.type} after ${receivedLength}/${start.totalLength} bytes${packet.type === PTPIPPacketType.OperationResponse ? '; response=0x' + parseResponse(packet).code.toString(16) : ''}`
                )
            }
            const part = parseTransactionPayload(packet)
            if (part.transactionId !== expectedTransactionId)
                throw new Error(
                    `Received data for PTP/IP transaction ${part.transactionId}, expected ${expectedTransactionId}`
                )
            chunks.push(part.data)
            receivedLength += part.data.length
            if (receivedLength > start.totalLength) throw new Error('PTP/IP camera sent more data than declared')
            if (packet.type === PTPIPPacketType.EndData) break
        }
        if (receivedLength !== start.totalLength)
            throw new Error(`PTP/IP data ended after ${receivedLength} bytes; camera declared ${start.totalLength}`)
        return concatenateBytes(chunks)
    }

    private async readEvents(connection: PTPIPConnection): Promise<void> {
        while (this.eventConnection === connection) {
            try {
                // A quiet event channel is healthy; socket close still rejects the waiter immediately.
                const packet = await connection.nextPacket(0)
                if (packet.type === PTPIPPacketType.Ping) await connection.write(buildPong())
                else if (packet.type === PTPIPPacketType.Event) this.receiveEvent(packet)
            } catch {
                if (this.eventConnection === connection) this.connectionLost()
                return
            }
        }
    }

    private requireCommandConnection(): PTPIPConnection {
        if (!this.connected || !this.commandConnection) throw new PTPDisconnectedError('PTP/IP transport is not connected')
        return this.commandConnection
    }

    private requirePendingCommand(transactionId: number, operationCode?: number) {
        const command = this.pendingCommand
        if (!command) throw new Error('PTP/IP data phase has no pending command')
        if (command.transactionId !== transactionId)
            throw new Error('PTP/IP data phase transaction does not match its command')
        if (operationCode !== undefined && command.code !== operationCode)
            throw new Error('PTP/IP data phase operation does not match its command')
        return command
    }

    async classRequestReset(): Promise<void> {
        throw new Error('USB class reset is unavailable over PTP/IP')
    }

    on(handler: (event: PTPEvent) => void): void {
        this.eventHandler = handler
    }

    off(handler: (event: PTPEvent) => void): void {
        if (this.eventHandler === handler) this.eventHandler = undefined
    }
}
