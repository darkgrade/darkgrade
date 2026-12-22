import { createServer, type Server, type Socket } from 'node:net'
import { ObjectInfoCodec } from '@ptp/datasets/object-info-dataset'
import { createFujifilmRegistry } from '@vendors/registry'

/*
 * An X100VI in Wi-Fi remote shooting, as far as Slate's driver talks to it: the three TCP sockets,
 * the registration answer, the 0xD212 state list and the answers measured on firmware 1.32 on
 * 2026-12-10. It keeps that body's habits the driver has to live with: GetDeviceInfo answers with
 * no dataset, a step on a dial the exposure mode does not own is acknowledged and does nothing, a
 * write of a value the body does not list is acknowledged and discarded, and TerminateOpenCapture
 * is dropped without an answer while a photo is still being saved, the session opens in stills
 * whatever the drive dial shows, and 0x9020 takes a photo there without answering. Started for image viewing it
 * answers the card through 0xD621, GetObjectInfo, GetThumb and GetPartialObject, and none of
 * GetStorageIDs, GetObjectHandles or GetStorageInfo.
 */

/** The body's 485-byte answer to 0x902B, as captured: eleven remote-shooting descriptors. */
export const X100VI_REMOTE_DESCRIPTORS =
    '0b00000016000000125004000100000000020300000002000400140000000c500400010200098002020009800a80280000000550040001' +
    '02000200020c0002000400068001800280038006000a800b800c800d800e804e000000105003000100000000021f0048f495f5e3f630f8' +
    '7df9cbfa18fc65fdb3fe00004d019b02e80335058306d0071d096b0ab80b00000000000000000000a0f660091900000005500400010038' +
    '00000001d0040001010001000214000100020003000400050006000700080009000a000b000c000d000e000f0010001100120013001400' +
    '940000002ad0060001ffffffffffffffff022000900100802003008040060080800c008000190080003200804000004050000040640000' +
    '407d000000a0000000c8000000fa0000004001000090010000f40100008002000020030000e8030000e204000040060000d0070000c409' +
    '0000800c0000a00f00008813000000190000401f000010270000003200000064004000c800401e0000007cd10600010000000005070203' +
    '0100000000090d0910010000001500000045d20200010006020700000102030405061e00000007500400015e01c8000207005e011202c6' +
    '02e8034c044006ffff1400000019d004000100000100020200000001001000000046d202000100000202000000'

/** Its 327-byte answer in movie mode (X100VI, 2026-12-10): eight descriptors, the movie sensitivity 0xD02B among them and no 0xD02A. */
export const X100VI_MOVIE_DESCRIPTORS =
    '0800000028000000055004000102000200020c0002000400068001800280038006000a800b800c800d800e803800000001d00400010100' +
    '01000214000100020003000400050006000700080009000a000b000c000d000e000f0010001100120013001400700000002bd0060001ff' +
    'ffffffffffffff021700ffffffff7d000000a0000000c8000000fa0000004001000090010000f40100008002000020030000e8030000e2' +
    '04000040060000d0070000c4090000800c0000a00f00008813000000190000401f00001027000000320000006400401500000045d20200' +
    '010006020700000102030405061e00000007500400015e0118010207005e011202c602e8034c044006ffff1c00000040d2060001ffffff' +
    'ff60ea008002020000000000ffffffff1400000019d004000100000100020200000001001000000046d202000100010202000000'

export const hexBytes = (hex: string) => Uint8Array.from(hex.match(/../g) ?? [], byte => Number.parseInt(byte, 16))

const OK = 0x2001
const u16 = (value: number) => [value & 0xff, (value >>> 8) & 0xff]
const u32 = (value: number) => [...u16(value & 0xffff), ...u16(value >>> 16)]
const container = (type: number, code: number, transaction: number, payload: readonly number[] | Uint8Array = []) =>
    Uint8Array.from([...u32(12 + payload.length), ...u16(type), ...u16(code), ...u32(transaction), ...payload])

/** Third-stop shutter speeds as the body reports them: thousandths of the denominator, bit 31 set. */
const SHUTTER_LADDER = [1.3, 1.6, 2, 4, 8, 15, 30, 40, 50, 60, 80, 100, 125, 160, 200, 250, 320, 400, 500].map(speed => (0x80000000 + speed * 1000) >>> 0)
const APERTURE_LADDER = [200, 220, 250, 280, 320, 360, 400, 450, 500, 560]
/** Third stops in thousandths of an EV, as the body's descriptor lists them; negative ones as 16-bit two's complement. */
const BIAS_LADDER = Array.from({ length: 19 }, (_, index) => Math.round(((index - 9) * 1000) / 3) & 0xffff)
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xc4, 1, 2, 3, 0xff, 0xd9])
/** How long the body keeps saving after it has handed over the preview; three seconds on the X100VI. */
const SAVE_MS = 150

export interface SimulatedFujifilmBody {
    port: number
    /** Every command the driver sent: operation code and parameters, in order. */
    commands: Array<{ code: number; parameters: number[] }>
    /** The body's current value of a property, as 0xD212 reports it. */
    value(code: number): number | undefined
    /** Turn the body's dials: values the next state read reports. */
    dial(values: Record<number, number>): void
    photos: number
    /** Clips the body has finished recording. */
    clips: number
    /** Set to stop the live view stream part-way through its next frame; cleared, the stream goes on with a new frame. */
    liveViewPaused: boolean
    /** Whole live view frames sent so far; each frame's JPEG carries its number in a comment segment. */
    wholeFrames: number
    /** Operations the body acts on and never answers. */
    unanswered: Set<number>
    /** Property codes whose value read (0x1015) gets no answer at all. */
    silentProperties: Set<number>
    /** Reply delay in milliseconds, fixed or one per successive request. */
    late: Map<number, number | number[]>
    /** Operations the body refuses with this response code, doing nothing. */
    refused: Map<number, number>
    /** True: the state list holds only what changed since it was last read. */
    changesOnly: boolean
    /** True: the body never reports a photo saved, and keeps ignoring the end of open capture. */
    neverSaves: boolean
    /** Closes the event socket, as a body that has stopped reporting does. */
    endEvents(): void
    /** Bytes the body appends after each live view JPEG's end marker. */
    liveViewPadding: number
    /** Sends one event carrying this many parameters, as a body reporting a long list does. */
    longEvent(parameters: number): void
    /** True: a photo taken from now on is counted and never appears in the card listing. */
    hidesNewFiles: boolean
    /** Shooting operations that arrived while the session was viewing the card, or the reverse. */
    misdirected: number[]
    /** Drops every socket at once, as the body does when it is switched off; it accepts new ones after. */
    powerOff(): void
    close(): Promise<void>
}

/** A file on the simulated card. */
export interface SimulatedFujifilmFile {
    handle: number
    name: string
    /** 0x3801 a JPEG, 0x300d a QuickTime movie. */
    format: number
    bytes: Uint8Array
}

export interface SimulatedFujifilmBodyOptions {
    /** What the body started its Wi-Fi for; 6 is remote shooting. */
    state?: number
    /** False: the registration is refused, as an unpaired controller's is. */
    paired?: boolean
    /** Stop partway through a matching data reply, after its header and these payload bytes. */
    partial?: { code: number; bytes: number }
    /** What the card holds before anything is shot; the session reads it only while it asked for image viewing. */
    files?: SimulatedFujifilmFile[]
}

export async function simulateFujifilmBody(options: SimulatedFujifilmBodyOptions = {}): Promise<SimulatedFujifilmBody> {
    const sockets = new Set<Socket>()
    const eventSockets = new Set<Socket>()
    const timers = new Set<ReturnType<typeof setTimeout>>()
    const commands: SimulatedFujifilmBody['commands'] = []
    // Manual exposure with the dials on f/2, 1/125 and ISO 6400, as the X100VI stood on 2026-12-10.
    const values = new Map<number, number>([
        [0xdf00, options.state ?? 6],
        [0x500e, 1],
        [0xd240, SHUTTER_LADDER[12]],
        [0x5007, 200],
        [0xd02a, 6400],
        [0xd02b, 6400],
        [0x5010, 0],
        [0x5005, 2],
        [0xd001, 1],
        [0x500a, 0x8001],
        [0xd17c, 0x03020706],
        [0xd209, 0],
        [0xd242, 8],
        [0x500c, 0x800a],
        [0x5012, 0],
        [0xd018, 4],
        [0xd21b, 0],
        [0xd241, 10],
        // The shutter in use: answered to a direct read, absent from the state list (X100VI, 2026-12-10).
        [0xd243, 0],
        [0xd229, 283],
        [0xd22a, 1218],
        [0xd246, 0],
        [0xdf28, 2],
        [0xd22b, 2],
    ])
    const sizes = new Map<number, number>([[0xdf00, 2], [0xdf01, 2], [0xdf2a, 4], [0xd02a, 4], [0xd02b, 4], [0x5005, 2], [0xd001, 2], [0xd246, 1], [0xd243, 1], [0xdf28, 4], [0xd22b, 4]])
    // The newest file heads the list, as on the body. Handles are the body's own, not an order.
    const files = [...(options.files ?? [])]
    const viewing = () => values.get(0xdf01) === 20
    const savePhoto = () => {
        body.photos += 1
        values.set(0xd229, (values.get(0xd229) ?? 0) - 1)
        if (body.hidesNewFiles) return
        const handle = Math.max(0, ...files.map(file => file.handle)) + 1
        files.unshift({ handle, name: `DSCF${String(1000 + handle)}.JPG`, format: 0x3801, bytes: Uint8Array.from([0xff, 0xd8, handle, 0xff, 0xd9]) })
    }
    const objectInfo = new ObjectInfoCodec(createFujifilmRegistry(true))
    values.set(0xdf2a, 2)
    const listed = new Map<number, number[]>([
        [0xd02a, [0x80003200, 125, 160, 200, 400, 800, 1600, 3200, 6400, 12800]],
        [0x5005, [2, 4, 0x8006, 0x8001, 0x8002, 0x8003, 6, 0x800a, 0x800b, 0x800c, 0x800d, 0x800e]],
        [0xd001, Array.from({ length: 20 }, (_, index) => index + 1)],
    ])
    let saving = false
    let recording = false
    /** Movie mode's own sensitivity: Auto until one is written there. Both ISO codes read it in movie mode. */
    let movieIso = 0xffffffff
    const movieIsoChoices = [0xffffffff, 125, 160, 200, 250, 320, 400, 500, 640, 800, 1000, 1250, 1600, 2000, 2500, 3200, 4000, 5000, 6400, 8000, 10000, 12800, 0x40006400]
    /** The command socket whose session is open, and those whose session was closed: the body's Wi-Fi ends with the session. */
    let session: Socket | undefined
    const closed = new WeakSet<Socket>()
    const body: SimulatedFujifilmBody = {
        port: 0,
        commands,
        value: code => values.get(code),
        dial: changed => {
            for (const [code, value] of Object.entries(changed)) values.set(Number(code), value)
        },
        photos: 0,
        clips: 0,
        liveViewPaused: false,
        liveViewPadding: 0,
        longEvent: parameters => event(0xc0ff, Array.from({ length: parameters }, () => 0)),
        wholeFrames: 0,
        unanswered: new Set(),
        silentProperties: new Set(),
        late: new Map(),
        refused: new Map(),
        changesOnly: false,
        neverSaves: false,
        hidesNewFiles: false,
        endEvents: () => {
            for (const socket of eventSockets) socket.destroy()
        },
        misdirected: [],
        powerOff() {
            for (const socket of sockets) socket.destroy()
            sockets.clear()
            eventSockets.clear()
        },
        close: async () => {
            for (const timer of timers) clearTimeout(timer)
            for (const socket of sockets) socket.destroy()
            await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))))
        },
    }
    const later = (milliseconds: number, action: () => void) => {
        const timer = setTimeout(() => {
            timers.delete(timer)
            action()
        }, milliseconds)
        timers.add(timer)
    }
    const event = (code: number, parameters: number[]) => {
        const packet = container(4, code, 1, parameters.flatMap(u32)) // The X100VI's events carry transaction 1.
        for (const socket of eventSockets) socket.write(packet)
    }
    const step = (code: number, ladder: readonly number[], up: boolean) => {
        const index = ladder.indexOf(values.get(code) ?? -1)
        const next = ladder[index + (up ? 1 : -1)]
        if (index >= 0 && next !== undefined) values.set(code, next)
    }
    let driveEcho = 0
    const reported = new Map<number, number>()
    // What only a shooting session takes, and what only a viewing one does.
    const shootingOnly = new Set([0x100e, 0x9020, 0x9021, 0x9022, 0x9026, 0x9027, 0x902b, 0x902c, 0x902d, 0x902e])
    const stateList = () => {
        // The body lists neither the versions nor the drive mode it answers to a direct read.
        const unlisted = new Set([0xdf2a, 0xdf28, 0xd22b, 0xd246, 0xd226, 0xd227, 0xdf01, 0xd243])
        const entries = [...values].filter(([code]) => !unlisted.has(code) && (code !== 0x5010 || values.get(0x500e) !== 1))
        // In movie mode an X100VI holding 283 shots and 1,218 s read program 0 and counts of 293 and 0.
        const movie = new Map([[0x500e, 0], [0xd229, 293], [0xd22a, 0], [0xd241, 0]])
        const inMovie = values.get(0xd246) === 1
        const shown = (code: number, value: number) => {
            // Stills shows one sensitivity under both codes; movie mode shows its own under both.
            if (code === 0xd02a || code === 0xd02b) return (inMovie ? movieIso : (values.get(0xd02a) ?? 0)) >>> 0
            return (inMovie ? (movie.get(code) ?? value) : value) >>> 0
        }
        const reading = entries.map(([code, value]) => [code, shown(code, value)] as const)
        const sent = body.changesOnly ? reading.filter(([code, value]) => reported.get(code) !== value) : reading
        for (const [code, value] of reading) reported.set(code, value)
        return [...u16(sent.length), ...sent.flatMap(([code, value]) => [...u16(code), ...u32(value)])]
    }

    const answer = (socket: Socket, code: number, transaction: number, parameters: number[], data?: Uint8Array) => {
        const respond = (response = OK, payload?: readonly number[] | Uint8Array) => {
            if (body.unanswered.has(code)) return
            if (code === 0x1015 && body.silentProperties.has(parameters[0])) return
            const write = () => {
                if (payload && options.partial?.code === code) {
                    socket.write(container(2, code, transaction, payload).slice(0, 12 + options.partial.bytes))
                    return
                }
                if (payload) socket.write(container(2, code, transaction, payload))
                socket.write(container(3, response, transaction))
            }
            const timing = body.late.get(code)
            const delay = Array.isArray(timing) ? timing.shift() : timing
            if (delay) later(delay, write)
            else write()
        }
        if (viewing() && shootingOnly.has(code)) body.misdirected.push(code)
        const refusal = body.refused.get(code)
        if (refusal !== undefined) return respond(refusal)
        const mode = values.get(0x500e)
        // Once the session is closed every command answers SessionNotOpen and the socket goes (X100VI, 2026-12-10).
        if (closed.has(socket)) return respond(0x2003)
        switch (code) {
            case 0x1002: // OpenSession: the body takes session 1 only, and says so when one is open.
                if (session === socket) return respond(0x201e)
                if (parameters[0] !== 1) return respond(0x201d)
                session = socket
                return respond()
            case 0x1003:
                session = undefined
                closed.add(socket)
                later(60, () => socket.destroy())
                return respond()
            case 0x1001: // GetDeviceInfo: OK and no dataset.
            case 0x101c:
                return respond()
            case 0x1015: {
                const property = parameters[0] ?? 0
                if (property === 0xd212) {
                    driveEcho = 0
                    return respond(OK, stateList())
                }
                // The switch echoes its last write until the next state read, then reads 0 in either mode.
                if (property === 0xd246) return respond(OK, [driveEcho])
                if (property === 0xd621)
                    return viewing() ? respond(OK, [...u32(files.length), ...files.flatMap(file => u32(file.handle))]) : respond(0x200a)
                const value = values.get(property)
                if (value === undefined) return respond(0x200a)
                const size = sizes.get(property)
                return respond(OK, size === 4 ? u32(value) : size === 1 ? [value & 0xff] : u16(value))
            }
            case 0x1016: {
                const property = parameters[0] ?? 0
                const bytes = data ?? new Uint8Array()
                const value = bytes.length >= 4 ? new DataView(bytes.buffer, bytes.byteOffset).getUint32(0, true) : (bytes[0] ?? 0) | ((bytes[1] ?? 0) << 8)
                const choices = listed.get(property)
                // The movie sensitivity is taken in movie mode only, from its own list.
                if (property === 0xd02b) {
                    if (values.get(0xd246) === 1 && movieIsoChoices.includes(value >>> 0)) movieIso = value >>> 0
                } else if (!choices || choices.includes(value)) values.set(property, value)
                if (property === 0xd246) driveEcho = value & 0xff
                return respond()
            }
            case 0x1018: // Dropped while the photo is still being written.
                return saving ? undefined : respond()
            case 0x902b: // Never answered while the session is viewing the card (X100VI, 2026-12-10).
                return viewing() ? undefined : respond(OK, hexBytes(values.get(0xd246) === 1 ? X100VI_MOVIE_DESCRIPTORS : X100VI_REMOTE_DESCRIPTORS))
            case 0x902c:
                if (mode === 1 || mode === 4) step(0xd240, SHUTTER_LADDER, parameters[0] === 1)
                return respond()
            case 0x902d:
                if (mode === 1 || mode === 3) step(0x5007, APERTURE_LADDER, parameters[0] === 1)
                return respond()
            case 0x902e:
                if (mode !== 1) step(0x5010, BIAS_LADDER, parameters[0] === 1)
                return respond()
            case 0x100e:
                saving = true
                savePhoto()
                respond()
                later(10, () => event(0xc004, [0x33, 0x33]))
                return later(20, () => event(0xc001, [0x34, 0x34, JPEG.length]))
            case 0x9022:
                respond(OK, JPEG)
                return later(SAVE_MS, () => {
                    if (body.neverSaves) return
                    saving = false
                    event(0x400d, [0x48, 0x48])
                })
            case 0x9020:
                // As measured: no parameter answers OK and does nothing; in stills the start is never
                // answered and takes a photo; in movie mode it answers at once and records.
                if (!parameters.length) return respond()
                if (values.get(0xd246) !== 1) {
                    saving = true
                    savePhoto()
                    later(10, () => event(0xc004, [0x33, 0x33]))
                    return later(20, () => event(0xc001, [0x34, 0x34, JPEG.length]))
                }
                recording = true
                return respond()
            case 0x9021:
                if (recording) body.clips += 1
                recording = false
                return respond()
            case 0x9054:
            case 0x9055:
            case 0x9050:
            case 0x9053:
                return respond(OK, [1, 0, 0, 0])
            case 0x1008: {
                // Remote shooting answers no object operation; the X100VI said InvalidObjectHandle.
                const file = viewing() ? files.find(candidate => candidate.handle === parameters[0]) : undefined
                if (!file) return respond(0x2009)
                return respond(
                    OK,
                    objectInfo.encode({
                        storageID: 0x10000001,
                        objectFormat: file.format,
                        objectFormatDecoded: '',
                        protectionStatus: 0,
                        objectCompressedSize: file.bytes.length,
                        thumbFormat: 0x3808,
                        thumbFormatDecoded: '',
                        thumbCompressedSize: JPEG.length,
                        thumbPixWidth: 160,
                        thumbPixHeight: 120,
                        imagePixWidth: 0,
                        imagePixHeight: 0,
                        imageBitDepth: 0,
                        parentObject: 0,
                        associationType: 0,
                        associationDesc: 0,
                        sequenceNumber: 0,
                        filename: file.name,
                        captureDate: '20261210T150912',
                        modificationDate: '20261210T150912',
                        keywords: '',
                    })
                )
            }
            case 0x100a:
                return viewing() && files.some(file => file.handle === parameters[0]) ? respond(OK, JPEG) : respond(0x2009)
            case 0x101b: {
                const file = viewing() ? files.find(candidate => candidate.handle === parameters[0]) : undefined
                if (!file) return respond(0x2009)
                const offset = parameters[1] ?? 0
                return respond(OK, file.bytes.slice(offset, offset + (parameters[2] ?? 0)))
            }
            case 0x9026:
                values.set(0xd17c, parameters[0] ?? 0)
                values.set(0xd209, 1)
                return respond()
            case 0x9027:
                values.set(0xd209, 0)
                return respond()
            default:
                return respond(0x2005)
        }
    }

    const command = createServer(socket => {
        sockets.add(socket)
        let buffered = new Uint8Array()
        let registered = false
        let pending: { code: number; transaction: number; parameters: number[] } | undefined
        socket.on('error', () => undefined)
        socket.on('data', chunk => {
            buffered = Uint8Array.from([...buffered, ...chunk])
            for (;;) {
                if (buffered.length < 4) return
                const view = new DataView(buffered.buffer)
                const length = view.getUint32(0, true)
                if (buffered.length < length) return
                const packet = buffered.slice(0, length)
                buffered = buffered.slice(length)
                const fields = new DataView(packet.buffer)
                if (!registered) {
                    registered = options.paired !== false
                    const name = [...'X100VI'].flatMap(letter => u16(letter.charCodeAt(0)))
                    socket.write(
                        registered
                            ? Uint8Array.from([...u32(28 + name.length + 2), ...u32(2), ...new Array<number>(20).fill(0), ...name, 0, 0])
                            : Uint8Array.from([...u32(12), ...u32(5), ...u32(0x2019)])
                    )
                    continue
                }
                if (length === 8) return socket.end() // Fujifilm's goodbye.
                const type = fields.getUint16(4, true)
                const code = fields.getUint16(6, true)
                const transaction = fields.getUint32(8, true)
                if (type === 2 && pending) {
                    const { parameters } = pending
                    pending = undefined
                    answer(socket, code, transaction, parameters, packet.slice(12))
                    continue
                }
                const parameters: number[] = []
                for (let offset = 12; offset + 4 <= length; offset += 4) parameters.push(fields.getUint32(offset, true))
                commands.push({ code, parameters })
                if (code === 0x1016) pending = { code, transaction, parameters }
                else answer(socket, code, transaction, parameters)
            }
        })
    })
    const events = createServer(socket => {
        sockets.add(socket)
        eventSockets.add(socket)
        socket.on('error', () => undefined)
    })
    const liveView = createServer(socket => {
        sockets.add(socket)
        socket.on('error', () => undefined)
        let frame = 0
        let cut = false
        const send = () => {
            if (socket.destroyed) return
            later(15, send)
            // A paused stream stops part-way through a frame, as the body does when it saves a clip.
            if (body.liveViewPaused && cut) return
            frame += 1
            const jpeg = [0xff, 0xd8, 0xff, 0xfe, 0, 6, ...u32(frame).reverse(), 0xff, 0xd9, ...Array.from({ length: body.liveViewPadding }, () => 0)]
            const whole = Uint8Array.from([...u32(18 + jpeg.length), ...u32(0), ...u32(frame), 0, 0, 0, 0, 0, 0, ...jpeg])
            cut = body.liveViewPaused
            if (cut) return void socket.write(whole.subarray(0, 22))
            body.wholeFrames = frame
            socket.write(whole)
        }
        send()
    })
    const servers: Server[] = [command, events, liveView]
    const listen = (server: Server, port: number) =>
        new Promise<boolean>(resolve => {
            server.once('error', () => resolve(false))
            server.listen(port, '127.0.0.1', () => resolve(true))
        })
    // The driver takes one port and uses the two after it, so three in a row have to be free.
    for (let attempt = 0; attempt < 50; attempt += 1) {
        const port = 20_000 + Math.floor(Math.random() * 30_000)
        const bound = [await listen(command, port), await listen(events, port + 1), await listen(liveView, port + 2)]
        if (bound.every(Boolean)) {
            body.port = port
            return body
        }
        await Promise.all(servers.filter((_, index) => bound[index]).map(server => new Promise(resolve => server.close(resolve))))
    }
    throw new Error('No three free ports in a row for the simulated Fujifilm body')
}
