import type { Socket } from 'node:net'
import { PTPDisconnectedError, PTPError, PTPTimeoutError } from '@core/ptp-errors'
import { concatenateBytes } from '@ptp/datasets/codecs/byte-sequence'
import { DeviceDescriptor } from '@transport/interfaces/device.interface'
import { networkEvidence, TransportType } from '@transport/interfaces/transport-types'
import { PTPEvent, TransportInterface } from '@transport/interfaces/transport.interface'

/*
 * Fujifilm's camera-hosted Wi-Fi link (the one its phone app uses): PTP, but not ISO 15740 PTP/IP.
 * One TCP socket carries USB-style containers after a Fujifilm registration packet; a second socket
 * carries events and a third the live-view JPEG stream, both opened only once the body is in remote
 * mode. Framing measured on an X100VI (firmware 1.32) and cited from petabyt/libfuji lib/fuji.c at
 * 59034fb7aa26a7a62f9c20e2f5f9442454753c1f.
 */

export const FUJIFILM_WIFI_ADDRESS = '192.168.0.1'
export const FUJIFILM_WIFI_COMMAND_PORT = 55740

const REGISTRATION_BYTES = 82
const REGISTRATION_ACCEPTED = 2
const LIVE_VIEW_HEADER_BYTES = 18
const MAXIMUM_EVENT_BYTES = 64 * 1024
const MAXIMUM_LIVE_VIEW_FRAME_BYTES = 4 * 1024 * 1024
/** The largest container the command socket carries: a 1 MB download chunk and its header, with room to spare. */
const MAXIMUM_COMMAND_BYTES = 4 * 1024 * 1024
/** The client identifier libfuji and Fujifilm's app send; the body pairs by name, not by this value. */
const CLIENT_GUID = [0xad, 0xa5, 0x48, 0x5d, 0x87, 0xb2, 0x7f, 0x0b, 0xd3, 0xd5, 0xde, 0xd0]

export interface FujifilmWifiTransportOptions {
    /** The camera's address on its own access point. */
    address?: string
    /** The command port, 55740 on a camera; events and live view are the two after it. */
    port?: number
    /** The controller's address on the camera's network, when it has more than one route. */
    localAddress?: string
    /** Shown on the camera; at most 26 characters. */
    clientName?: string
    timeout?: number
    /** What the body started its Wi-Fi for; the two differ in every step after OpenSession. */
    purpose?: 'shooting' | 'viewing'
    telemetryEvidence?: 'hardware' | 'synthetic'
}

type Waiter = { resolve: () => void; timer?: ReturnType<typeof setTimeout> }

/** A socket read as exact byte counts, with a deadline per read. */
class ByteStream {
    private buffered: Uint8Array = new Uint8Array()
    private waiters: Waiter[] = []
    private failure?: Error

    constructor(readonly socket: Socket, private readonly label: string) {
        socket.on('data', data => {
            this.buffered = concatenateBytes([this.buffered, new Uint8Array(data)])
            this.wake()
        })
        socket.on('error', error => this.fail(new PTPDisconnectedError(`${label} failed: ${error.message}`, { cause: error })))
        socket.on('close', () => this.fail(new PTPDisconnectedError(`${label} closed`)))
    }

    /** Why the socket ended, once it has: bytes already received say nothing about the camera now. */
    get ended(): Error | undefined {
        return this.failure
    }

    private wake(): void {
        for (const waiter of this.waiters.splice(0)) {
            clearTimeout(waiter.timer)
            waiter.resolve()
        }
    }

    private fail(error: Error): void {
        this.failure ??= error
        this.wake()
    }

    get available(): number {
        return this.buffered.length
    }

    /** The first bytes that have arrived, left in place. */
    peek(length: number): Uint8Array {
        return this.buffered.subarray(0, length)
    }

    /** Takes bytes that have already arrived. */
    take(length: number): Uint8Array {
        const bytes = this.buffered.slice(0, length)
        this.buffered = this.buffered.slice(length)
        return bytes
    }

    /** Waits until that many bytes have arrived, consuming none, so a timeout leaves the stream whole. */
    async need(length: number, deadline: number, timeoutMilliseconds: number): Promise<void> {
        while (this.buffered.length < length) {
            if (this.failure) throw this.failure
            const remaining = deadline - Date.now()
            if (remaining <= 0)
                throw new PTPTimeoutError('response', timeoutMilliseconds, {
                    cause: new Error(`Timed out reading ${this.label} (${this.buffered.length}/${length} bytes)`),
                })
            await new Promise<void>(resolve => {
                const waiter: Waiter = { resolve }
                waiter.timer = setTimeout(() => {
                    const index = this.waiters.indexOf(waiter)
                    if (index >= 0) this.waiters.splice(index, 1)
                    resolve()
                }, remaining)
                this.waiters.push(waiter)
            })
        }
    }

    async read(length: number, deadline: number, timeoutMilliseconds: number): Promise<Uint8Array> {
        await this.need(length, deadline, timeoutMilliseconds)
        return this.take(length)
    }

    async write(bytes: Uint8Array): Promise<void> {
        if (this.failure) throw this.failure
        await new Promise<void>((resolve, reject) => this.socket.write(bytes, error => (error ? reject(error) : resolve())))
    }

    close(): void {
        this.socket.destroy()
        this.fail(new PTPDisconnectedError(`${this.label} closed`))
    }
}

const uint32At = (bytes: Uint8Array, offset: number) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(offset, true)
const uint16At = (bytes: Uint8Array, offset: number) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint16(offset, true)

/**
 * The registration packet: length, type 1, Fujifilm's marker, a client id, the client's IPv4
 * address (last octet first) and its UTF-16 name.
 */
export function buildFujifilmRegistration(clientName: string, clientAddress = ''): Uint8Array {
    if (!clientName || clientName.length > 26) throw new Error('Fujifilm Wi-Fi client name must be 1–26 characters')
    const packet = new Uint8Array(REGISTRATION_BYTES)
    const view = new DataView(packet.buffer)
    view.setUint32(0, REGISTRATION_BYTES, true)
    view.setUint32(4, 1, true)
    view.setUint32(8, 0x8f53e4f2, true)
    packet.set(CLIENT_GUID, 12)
    const octets = clientAddress.split('.').map(Number)
    if (octets.length === 4 && octets.every(octet => Number.isInteger(octet) && octet >= 0 && octet <= 255)) packet.set(octets.reverse(), 24)
    for (let index = 0; index < clientName.length; index += 1) view.setUint16(28 + index * 2, clientName.charCodeAt(index), true)
    return packet
}

/** One event-socket packet as a PTP event; undefined for anything that is not an event container. */
export function parseFujifilmEvent(packet: Uint8Array): PTPEvent | undefined {
    if (packet.length < 12 || uint16At(packet, 4) !== 4) return undefined
    const parameters: number[] = []
    for (let offset = 12; offset + 4 <= packet.length; offset += 4) parameters.push(uint32At(packet, offset))
    return { code: uint16At(packet, 6), transactionId: uint32At(packet, 8), parameters }
}

export class FujifilmWifiTransport implements TransportInterface {
    readonly telemetryEvidence: 'hardware' | 'synthetic'
    /** The model the camera named itself in its registration answer. */
    model = ''
    /** The transaction id of the last command sent; TerminateOpenCapture names the open capture by it. */
    lastTransactionId = 0
    private eventsEnded = false
    /** Set by a pause: the bytes that follow may begin inside a frame, so the next read finds a header first. */
    private liveViewOutOfStep = false
    private command?: ByteStream
    private replyDeadline?: number
    private events?: ByteStream
    private liveView?: ByteStream
    private eventTask?: Promise<void>
    private eventHandler?: (event: PTPEvent) => void
    private readonly options: Required<Omit<FujifilmWifiTransportOptions, 'localAddress' | 'telemetryEvidence'>> &
        Pick<FujifilmWifiTransportOptions, 'localAddress'>

    /** What the body started its Wi-Fi for, as the caller asked it to over Bluetooth. */
    get purpose(): 'shooting' | 'viewing' {
        return this.options.purpose
    }

    constructor(options: FujifilmWifiTransportOptions = {}) {
        this.options = {
            address: options.address ?? FUJIFILM_WIFI_ADDRESS,
            port: options.port ?? FUJIFILM_WIFI_COMMAND_PORT,
            localAddress: options.localAddress,
            clientName: options.clientName ?? 'Darkgrade',
            timeout: options.timeout ?? 10_000,
            purpose: options.purpose ?? 'shooting',
        }
        this.telemetryEvidence = options.telemetryEvidence ?? networkEvidence(this.options.address)
    }

    private async open(port: number, label: string): Promise<ByteStream> {
        const { createConnection } = await import('node:net')
        const socket = createConnection({ host: this.options.address, port, localAddress: this.options.localAddress })
        await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => {
                socket.destroy()
                reject(new PTPTimeoutError('send', this.options.timeout, { cause: new Error(`Timed out connecting to ${label}`) }))
            }, this.options.timeout)
            socket.once('connect', () => {
                clearTimeout(timer)
                resolve()
            })
            socket.once('error', error => {
                clearTimeout(timer)
                socket.destroy()
                reject(new PTPDisconnectedError(`${label} refused: ${error.message}`, { cause: error }))
            })
        })
        socket.setNoDelay(true)
        socket.setKeepAlive(true, 5_000)
        return new ByteStream(socket, label)
    }

    private async packet(
        stream: ByteStream,
        maximumBytes: number,
        timeoutMilliseconds = this.options.timeout,
        deadline = Date.now() + timeoutMilliseconds
    ): Promise<Uint8Array> {
        // Taken whole or not at all, so a read that times out leaves the stream in step.
        await stream.need(4, deadline, timeoutMilliseconds)
        const length = uint32At(stream.peek(4), 0)
        if (length < 8 || length > maximumBytes) throw new Error(`Fujifilm Wi-Fi packet has invalid length ${length}`)
        await stream.need(length, deadline, timeoutMilliseconds)
        return stream.take(length)
    }

    /** Registers on the command socket. A body that is still starting its server answers with a refusal: retried briefly. */
    async connect(_device?: DeviceDescriptor): Promise<void> {
        if (this.isConnected()) return
        // What is left of a session the body dropped is cleared before a new one is opened.
        if (this.command) {
            // The telemetry observer registers its event tap just before it calls connect, and hands the
            // driver's later handlers to that tap: dropping the handler here would leave the new session deaf.
            const handler = this.eventHandler
            await this.disconnect()
            this.eventHandler = handler
        }
        let refusal = 0
        for (let attempt = 0; attempt < 6; attempt += 1) {
            const stream = await this.open(this.options.port, 'Fujifilm Wi-Fi command channel')
            try {
                await stream.write(buildFujifilmRegistration(this.options.clientName, stream.socket.localAddress))
                const answer = await this.packet(stream, 1024, Math.max(this.options.timeout, 15_000))
                if (uint32At(answer, 4) === REGISTRATION_ACCEPTED) {
                    this.model = answer.length >= 30 ? new TextDecoder('utf-16le').decode(answer.slice(28)).replace(/\0[\s\S]*$/, '') : ''
                    this.command = stream
                    return
                }
                refusal = answer.length >= 12 ? uint32At(answer, 8) : 0
            } catch (error) {
                stream.close()
                throw error
            }
            stream.close()
            await new Promise(resolve => setTimeout(resolve, 600))
        }
        throw new PTPDisconnectedError(`Fujifilm camera refused the Wi-Fi registration (0x${refusal.toString(16)}); pair it first`)
    }

    /** The event socket; the body accepts it only once remote mode is open. */
    async openEventChannel(): Promise<void> {
        if (this.events && !this.eventsEnded) return
        // One that ended is replaced: a connect starts with a channel that can report again.
        this.events?.close()
        this.events = undefined
        const stream = (this.events = await this.open(this.options.port + 1, 'Fujifilm Wi-Fi event channel'))
        this.eventsEnded = false
        this.eventTask = (async () => {
            for (;;) {
                let packet: Uint8Array
                try {
                    // A quiet event channel is healthy; a closed socket or a packet that is no event ends it.
                    packet = await this.packet(stream, MAXIMUM_EVENT_BYTES, 0x7fffffff)
                } catch {
                    this.eventsEnded = true
                    return
                }
                const event = parseFujifilmEvent(packet)
                if (event) this.eventHandler?.(event)
            }
        })()
    }

    /** False once the event socket has closed or sent what is no event: nothing the body reports arrives after that. */
    get eventChannelOpen(): boolean {
        return this.events !== undefined && !this.eventsEnded
    }

    /** The live-view socket; frames queue in the kernel until read, so each read drops what is stale. */
    async openLiveViewChannel(): Promise<void> {
        this.liveView ??= await this.open(this.options.port + 2, 'Fujifilm Wi-Fi live view channel')
    }

    get liveViewOpen(): boolean {
        return this.liveView !== undefined
    }

    /** The next whole live-view frame as a JPEG: an 18-byte header (length, zero, frame counter) precedes each. */
    async readLiveViewFrame(timeoutMilliseconds = this.options.timeout): Promise<{ jpeg: Uint8Array; frameNumber: number }> {
        const stream = this.liveView
        if (!stream) throw new PTPDisconnectedError('Fujifilm live view channel is not open')
        // A frame left over from a socket that has closed is not the camera's picture any more.
        if (stream.ended) throw stream.ended
        const deadline = Date.now() + timeoutMilliseconds
        for (;;) {
            if (this.liveViewOutOfStep) await this.findLiveViewHeader(stream, deadline, timeoutMilliseconds)
            // A frame is taken whole or not at all: a read that times out part-way would lose the framing.
            await stream.need(LIVE_VIEW_HEADER_BYTES, deadline, timeoutMilliseconds)
            const length = uint32At(stream.peek(LIVE_VIEW_HEADER_BYTES), 0)
            if (length <= LIVE_VIEW_HEADER_BYTES || length > MAXIMUM_LIVE_VIEW_FRAME_BYTES) {
                // The stream resumed inside a frame after a pause (the body pauses it while it saves a
                // clip). This is the only live view socket the body gives a session, so it is kept and
                // the next header is looked for.
                this.liveViewOutOfStep = true
                continue
            }
            await stream.need(length, deadline, timeoutMilliseconds)
            const header = stream.take(LIVE_VIEW_HEADER_BYTES)
            const body = stream.take(length - LIVE_VIEW_HEADER_BYTES)
            // Skip to the newest whole frame, and never past it: a frame still arriving may never finish
            // (the body pauses the stream while it saves a clip), and waiting for it would lose this one.
            if (stream.available >= LIVE_VIEW_HEADER_BYTES) {
                const next = uint32At(stream.peek(LIVE_VIEW_HEADER_BYTES), 0)
                if (next > LIVE_VIEW_HEADER_BYTES && stream.available >= next) continue
            }
            if (body[0] !== 0xff || body[1] !== 0xd8) {
                // Not a frame, so the framing is lost: find the next header instead of reading one from a wrong offset.
                this.liveViewOutOfStep = true
                continue
            }
            return { jpeg: body, frameNumber: uint32At(header, 8) }
        }
    }

    /**
     * Drops what was queued before a pause. The body keeps one live view socket for the session and
     * refuses a second, so a switch to image viewing and back reuses it (X100VI, 2026-12-10). The
     * stream stops part-way through a frame, so what arrives next need not begin with a header.
     */
    discardLiveView(): void {
        const stream = this.liveView
        if (!stream) return
        stream.take(stream.available)
        this.liveViewOutOfStep = true
    }

    /** Drops bytes until a frame header leads: a plausible length, the zero word, and a JPEG start after it. */
    private async findLiveViewHeader(stream: ByteStream, deadline: number, timeoutMilliseconds: number): Promise<void> {
        const probe = LIVE_VIEW_HEADER_BYTES + 2
        for (;;) {
            await stream.need(probe, deadline, timeoutMilliseconds)
            const bytes = stream.peek(stream.available)
            for (let at = 0; at + probe <= bytes.length; at += 1) {
                const length = uint32At(bytes, at)
                if (length <= LIVE_VIEW_HEADER_BYTES || length > MAXIMUM_LIVE_VIEW_FRAME_BYTES) continue
                if (uint32At(bytes, at + 4) !== 0 || bytes[at + LIVE_VIEW_HEADER_BYTES] !== 0xff || bytes[at + LIVE_VIEW_HEADER_BYTES + 1] !== 0xd8) continue
                stream.take(at)
                this.liveViewOutOfStep = false
                return
            }
            // No header in what has arrived: keep only the tail one could still begin in.
            stream.take(bytes.length - probe + 1)
            await stream.need(probe, deadline, timeoutMilliseconds)
        }
    }

    /** Marks the stream out of step, keeping what is buffered: the next read looks for a header in it. */
    resyncLiveView(): void {
        this.liveViewOutOfStep = true
    }

    closeLiveViewChannel(): void {
        this.liveView?.close()
        this.liveView = undefined
    }

    async disconnect(): Promise<void> {
        const command = this.command
        this.command = undefined
        // Fujifilm's own goodbye; without it the body keeps the session until its Wi-Fi times out.
        await command?.write(new Uint8Array([8, 0, 0, 0, 0xff, 0xff, 0xff, 0xff])).catch(() => undefined)
        command?.close()
        this.events?.close()
        this.closeLiveViewChannel()
        await this.eventTask
        this.events = undefined
        this.eventTask = undefined
        this.eventHandler = undefined
    }

    async send(data: Uint8Array, _sessionId: number, transactionId: number): Promise<void> {
        if (!this.command) throw new PTPDisconnectedError('Fujifilm Wi-Fi transport is not connected')
        this.lastTransactionId = transactionId
        this.replyDeadline = undefined
        await this.command.write(data)
    }

    async receive(maxLength: number, _sessionId: number, transactionId: number): Promise<Uint8Array> {
        if (!this.command) throw new PTPDisconnectedError('Fujifilm Wi-Fi transport is not connected')
        const command = this.command
        try {
            // The ceiling is the transport's own, not this phase's: an answer that comes after its
            // timeout is read as the next transaction's packet, and the transaction layer drops it by
            // its id. Held to the next phase's smaller limit it would end the session instead.
            // Discarding a late packet must not buy another full timeout. Only the expected
            // transaction moves us on to a new phase with a fresh deadline.
            this.replyDeadline ??= Date.now() + this.options.timeout
            const packet = await this.packet(command, Math.max(maxLength, MAXIMUM_COMMAND_BYTES), this.options.timeout, this.replyDeadline)
            if (packet.length >= 12 && uint32At(packet, 8) === transactionId) this.replyDeadline = undefined
            return packet
        } catch (error) {
            this.replyDeadline = undefined
            if (error instanceof PTPError && command.available >= 12) {
                const header = command.peek(12)
                if (uint16At(header, 4) === 2 && uint32At(header, 8) === transactionId && uint32At(header, 0) > command.available)
                    error.receivedBytes = command.available - 12
            }
            // A timeout consumed nothing, so the stream is still in step and the session stands: a clip
            // may be recording, and Stop has to stay sendable. The transaction layer drops the answer if
            // it comes late. Anything else has lost the framing.
            if (!(error instanceof PTPTimeoutError)) await this.disconnect()
            throw error
        }
    }

    /** False once the body has dropped the command socket, as it does when it is switched off. */
    isConnected(): boolean {
        return this.command !== undefined && !this.command.ended
    }

    getType(): TransportType {
        return TransportType.IP
    }

    connectionKind(): 'wifi' {
        return 'wifi'
    }

    isLittleEndian(): boolean {
        return true
    }

    async classRequestReset(): Promise<void> {
        throw new Error('USB class reset is unavailable over Fujifilm Wi-Fi')
    }

    on(handler: (event: PTPEvent) => void): void {
        this.eventHandler = handler
    }

    off(handler: (event: PTPEvent) => void): void {
        if (this.eventHandler === handler) this.eventHandler = undefined
    }
}
