import { usbCameraProfile } from '@darkgrade/slate/protocol'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { usb, type Device } from 'usb'
import { spawnDisclaimed } from './disclaimed.ts'
import {
    hasPicture,
    hex,
    normalizeMac,
    parseCaptureAdapters,
    parseUsbDevices,
    portStatus,
    type UsbDevice,
} from './parsing.ts'
import { assertIndividualPort, type Socket } from './replug-guards.ts'
import { startOnExternalPower } from './startup.ts'

/*
 * The bench's hardware: cameras, the hub sockets they sit in, their Shelly plugs and HDMI capture adapters, and what
 * belongs to what. Everything is named by a serial number or a MAC address; ports and IP addresses are looked up
 * fresh, so moving a cable or a new DHCP lease changes nothing.
 */

const sleep = (milliseconds: number) => new Promise<void>(resolve => setTimeout(resolve, milliseconds))

/** Polls `done` until it holds or the time is up. */
export async function waitUntil(
    timeoutMilliseconds: number,
    done: () => boolean | Promise<boolean>,
    everyMilliseconds = 200
) {
    for (const started = Date.now(); Date.now() - started < timeoutMilliseconds; await sleep(everyMilliseconds))
        if (await done()) return true
    return false
}

export const waitUntilThere = (timeoutMilliseconds: number, isThere: () => Promise<boolean>) =>
    waitUntil(timeoutMilliseconds, isThere)
export const waitUntilGone = (timeoutMilliseconds: number, isThere: () => Promise<boolean>) =>
    waitUntil(timeoutMilliseconds, async () => !(await isThere()))

async function commandOutput(command: string[], timeoutMilliseconds = 5000) {
    const child = Bun.spawn(command, { stdout: 'pipe', stderr: 'pipe' })
    const timer = setTimeout(() => child.kill(), timeoutMilliseconds)
    const [output, errors] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()])
    clearTimeout(timer)
    return output + errors
}

/** Runs a command that never ends by itself until its output matches. */
async function firstMatch(command: string[], pattern: RegExp, timeoutMilliseconds: number) {
    const child = Bun.spawn(command, { stdout: 'pipe', stderr: 'ignore' })
    const timer = setTimeout(() => child.kill(), timeoutMilliseconds)
    let output = ''
    for await (const chunk of child.stdout) if (pattern.test((output += new TextDecoder().decode(chunk)))) break
    clearTimeout(timer)
    child.kill()
    return output.match(pattern)
}

// Saved state: only what cannot be read back from the hardware.

interface SavedPlug {
    address?: string
    /** Only the bench's own plugs are ever switched. */
    bench?: boolean
    name?: string
}
interface SavedCamera {
    usbMatch?: string
    name: string
    bus?: number
    path?: number[]
    plug?: string
    capture?: string
    /** What the camera said of itself the last time Slate opened it. */
    info?: CameraInfo
}
export interface CameraInfo {
    model: string
    firmware: string
    bodySerial: string
}
export const stateFolder = process.env.BENCH_HOME ?? `${homedir()}/.darkgrade/bench`
const stateFile = `${stateFolder}/state.json`
mkdirSync(`${stateFolder}/snapshots`, { recursive: true })
const saved: { plugs: Record<string, SavedPlug>; cameras: Record<string, SavedCamera> } = existsSync(stateFile)
    ? JSON.parse(readFileSync(stateFile, 'utf8'))
    : { plugs: {}, cameras: {} }
const save = () => writeFileSync(stateFile, JSON.stringify(saved, null, 2))

// Cameras on USB, read from the Mac's device registry: no device is opened.

const isCamera = (device: UsbDevice) => !device.isHub && usbCameraProfile(device)?.charging === false

export const usbDevices = async () => parseUsbDevices(await commandOutput(['ioreg', '-p', 'IOUSB', '-l', '-w0']))

/** A camera's name on the bench: its USB serial, or vendor:product when it reports none. */
export const cameraId = (device: UsbDevice) => device.serial ?? `${hex(device.vendorId)}:${hex(device.productId)}`

export const cameraOnUsb = async (id: string) =>
    (await usbDevices()).find(device => isCamera(device) && cameraId(device) === id)

/** Every camera the bench has seen, with where it last sat and whether it is attached now. */
export async function cameras() {
    const attached = (await usbDevices()).filter(isCamera)
    for (const device of attached)
        saved.cameras[cameraId(device)] = {
            ...saved.cameras[cameraId(device)],
            usbMatch: `${hex(device.vendorId)}:${hex(device.productId)}`,
            name: device.name,
            bus: device.bus,
            path: device.path,
        }
    save()
    return Object.entries(saved.cameras).map(([id, camera]) => {
        const device = attached.find(candidate => cameraId(candidate) === id)
        return { id, ...camera, connected: !!device, linkSpeedBitsPerSecond: device?.linkSpeedBitsPerSecond }
    })
}

export function rememberCameraInfo(id: string, info: CameraInfo) {
    if (!saved.cameras[id]) return
    saved.cameras[id].info = info
    save()
}

export async function findCamera(query: string) {
    const all = await cameras()
    const wanted = query.toLowerCase()
    const exact = all.filter(camera => camera.id.toLowerCase() === wanted)
    const texts = (camera: (typeof all)[number]) => [camera.name, camera.info?.model, camera.info?.bodySerial]
    const matches = exact.length
        ? exact
        : all.filter(camera => texts(camera).some(text => text?.toLowerCase().includes(wanted)))
    if (matches.length === 1) return matches[0]
    const known = all.map(camera => `${camera.id} (${camera.info?.model ?? camera.name})`).join(', ')
    throw new Error(`"${query}" matches ${matches.length} cameras; known: ${known}`)
}

// Hub sockets. Standard port power on both halves of the hub, plus the VIA VT3599's own driver bit: its standard
// "off" leaves 5 V on the socket, and a camera only sees the cable pulled once that bit is cleared too.

const VIA_VENDOR_ID = 0x2109
const VT3599_C1_SILICON = '153,53,193'
const PORT_POWER_FEATURE = 8

function hubTransfer(hub: Device, requestType: number, request: number, value: number, index: number, length = 0) {
    return new Promise<Buffer>((resolve, reject) =>
        hub.controlTransfer(requestType, request, value, index, length || Buffer.alloc(0), (error, data) =>
            error
                ? reject(new Error(`USB hub request failed: ${error.message}`))
                : resolve((data as Buffer) ?? Buffer.alloc(0))
        )
    )
}
const viaRegister = async (hub: Device, address: number) =>
    (await hubTransfer(hub, 0xc0, 0xf0 | (address >> 12), address & 0xfff, 0, 1))[0]

/** Both halves (USB 2, then USB 3) of the hub a device at `path` hangs from: they share all but the root port. */
function hubHalves(bus: number, path: number[]) {
    const sharedPath = path.slice(1, -1)
    return usb
        .getDeviceList()
        .filter(
            device =>
                device.deviceDescriptor.bDeviceClass === 9 &&
                device.busNumber === bus &&
                device.portNumbers?.length === sharedPath.length + 1 &&
                sharedPath.every((port, position) => device.portNumbers[position + 1] === port)
        )
        .sort((first, second) => first.deviceDescriptor.bcdUSB - second.deviceDescriptor.bcdUSB)
}

// libusb shares device handles. A concurrent status request must not close the hub during a switch.
let hubQueue = Promise.resolve()
function withHubs<T>(hubs: Device[], run: () => Promise<T>) {
    const result = hubQueue.then(async () => {
        const opened: Device[] = []
        try {
            for (const hub of hubs) {
                hub.open()
                opened.push(hub)
            }
            return await run()
        } finally {
            for (const hub of opened) hub.close()
        }
    })
    hubQueue = result.then(
        () => {},
        () => {}
    )
    return result
}

async function readPort(hub: Device, port: number) {
    return portStatus((await hubTransfer(hub, 0xa3, 0, 0, port, 4)).readUInt16LE(0), hub.deviceDescriptor.bcdUSB)
}

/** Switches the hub socket a device sits in; `path` is the device's own port path. */
export async function socketPower(bus: number, path: number[], on: boolean) {
    if (path.length < 2)
        throw new Error('This device is plugged straight into the Mac; only a hub socket can be switched')
    const port = path.at(-1)!
    const hubs = hubHalves(bus, path)
    if (!hubs.length) throw new Error('The hub for this socket is not attached')
    return withHubs(hubs, async () => {
        const viaHub = await viaDriverHub(hubs)
        await switchOpenedSocket(hubs, viaHub, port, on)
        return { socket: `bus ${bus} hub ${path.slice(0, -1).join('.')} port ${port}`, on, electricalCutoff: !!viaHub }
    })
}

async function viaDriverHub(hubs: Device[]) {
    const superSpeedHub = hubs.find(hub => hub.deviceDescriptor.bcdUSB >= 0x300)
    const silicon = async (hub: Device) =>
        (await Promise.all([0x808e, 0x808f, 0x808c].map(address => viaRegister(hub, address)))).join()
    return superSpeedHub?.deviceDescriptor.idVendor === VIA_VENDOR_ID &&
        (await silicon(superSpeedHub).catch(() => '')) === VT3599_C1_SILICON
        ? superSpeedHub
        : undefined
}

async function switchOpenedSocket(hubs: Device[], viaHub: Device | undefined, port: number, on: boolean) {
    const standardPower = async () => {
        for (const hub of hubs) await hubTransfer(hub, 0x23, on ? 3 : 1, PORT_POWER_FEATURE, port)
    }
    if (!on) await standardPower()
    if (viaHub) await setViaDriver(viaHub, port, on)
    if (on) await standardPower()
    await sleep(200)
    for (const hub of hubs) {
        const { powered } = await readPort(hub, port)
        if (powered !== on) throw new Error(`The hub still reports the socket ${powered ? 'on' : 'off'}`)
    }
}

/** Pin both verified hub handles across the cut AND restoration. Never look up a replacement by path. */
export async function reconnectSingleSocket(
    socket: Socket,
    finalCheck: () => void | Promise<void>,
    whileOff = () => sleep(1500)
) {
    const live = usb.getDeviceList()
    const matches = (d: Device, expected: UsbDevice) =>
        d.busNumber === expected.bus &&
        d.deviceAddress === expected.address &&
        d.portNumbers?.join('.') === expected.path.join('.') &&
        d.deviceDescriptor.idVendor === expected.vendorId &&
        d.deviceDescriptor.idProduct === expected.productId
    const attached = live.filter(d => socket.belowSocket(d.busNumber, d.portNumbers ?? []))
    if (
        attached.length !== 1 ||
        !matches(attached[0], socket.camera) ||
        attached[0].deviceDescriptor.bDeviceClass === 9
    )
        throw new Error('libusb does not confirm exactly one target on this socket')
    const opened: Device[] = []
    try {
        for (const expected of socket.hubs) {
            const hubs = live.filter(d => matches(d, expected) && d.deviceDescriptor.bDeviceClass === 9)
            if (hubs.length !== 1) throw new Error('Hub handle differs from the registry')
            const hub = hubs[0]
            hub.open(false)
            opened.push(hub)
            hub.timeout = 1000
            const status = (await hubTransfer(hub, 0xa3, 0, 0, socket.port, 4)).readUInt16LE(0)
            const onCameraPath = expected.path[0] === socket.camera.path[0]
            if (!!(status & 1) !== onCameraPath || !(status & (hub.deviceDescriptor.bcdUSB >= 0x300 ? 0x200 : 0x100)))
                throw new Error('Port status does not confirm one attached device and powered socket halves')
            const type = hub.deviceDescriptor.bcdUSB >= 0x300 ? 0x2a : 0x29
            assertIndividualPort(
                await hubTransfer(hub, 0xa0, 6, type << 8, 0, type === 0x2a ? 12 : 9),
                type,
                socket.port
            )
        }
        const viaHub = await viaDriverHub(opened)
        if (!viaHub) throw new Error('Unverified VIA driver: no socket write')
        await finalCheck()
        try {
            await switchOpenedSocket(opened, viaHub, socket.port, false)
            await whileOff()
        } finally {
            await switchOpenedSocket(opened, viaHub, socket.port, true)
        }
    } finally {
        opened.reverse().forEach(hub => hub.close())
    }
}

async function setViaDriver(hub: Device, port: number, on: boolean) {
    const driverRegister = 0x8100 + 16 * port
    const overcurrentFaults = await viaRegister(hub, 0x704d)
    if (on && overcurrentFaults & (1 << (3 + port)))
        throw new Error('The hub reports an overcurrent fault on this socket')
    const current = await viaRegister(hub, driverRegister)
    const wanted = on ? current | 2 : current & ~2
    if (wanted !== current) await hubTransfer(hub, 0x40, 0xf8, 0x100 + 16 * port, wanted)
    if (!!((await viaRegister(hub, driverRegister)) & 2) !== on)
        throw new Error('The hub did not take the power change')
}

/**
 * Unplugs and replugs a device at its hub socket, then waits for it to enumerate afresh. While a socket is off the
 * Mac is not told the device left, so "back" means a new registry entry, not merely an entry.
 */
export async function reconnect(bus: number, path: number[], find: () => Promise<UsbDevice | undefined>) {
    const entryBefore = (await find())?.entry
    try {
        await socketPower(bus, path, false)
        await sleep(1500)
    } finally {
        await socketPower(bus, path, true)
    }
    return waitUntil(12000, async () => {
        const device = await find()
        return !!device && device.entry !== entryBefore
    })
}

// Shelly plugs, by MAC.

async function shellyCall(address: string, method: string, parameters?: object) {
    const response = await fetch(`http://${address}/rpc/${method}`, {
        method: parameters ? 'POST' : 'GET',
        body: parameters && JSON.stringify(parameters),
        signal: AbortSignal.timeout(2500),
    })
    return (await response.json()) as Record<string, any>
}

async function readPlug(address: string) {
    const status = await shellyCall(address, 'Shelly.GetStatus')
    const relay = status['switch:0']
    if (!relay) throw new Error('This Shelly has no relay')
    const mac = normalizeMac(status.sys.mac)
    return {
        mac,
        address,
        on: !!relay.output,
        watts: relay.apower as number,
        switchedBy: relay.source as string,
        bench: !!saved.plugs[mac]?.bench,
        name: saved.plugs[mac]?.name,
    }
}
type Plug = Awaited<ReturnType<typeof readPlug>>

/** Finds every Shelly on the network (they announce themselves) and remembers where each MAC lives now. */
export async function discoverPlugs(): Promise<Plug[]> {
    const announcements = await commandOutput(['dns-sd', '-B', '_http._tcp', 'local.'], 1500)
    const names = [...new Set(announcements.match(/shelly[\w-]+/gi) ?? [])]
    const found = await Promise.all(
        names.map(async name => {
            const lookup = ['dns-sd', '-G', 'v4', `${name}.local`]
            const address = (await firstMatch(lookup, /\s(\d+\.\d+\.\d+\.\d+)\s/, 1500))?.[1]
            return address ? readPlug(address).catch(() => undefined) : undefined
        })
    )
    const plugs = found.filter(plug => plug !== undefined)
    for (const plug of plugs) saved.plugs[plug.mac] = { ...saved.plugs[plug.mac], address: plug.address }
    save()
    return plugs
}

/** The plugs already known, read at their last addresses: fast, with a network search only when a bench plug moved. */
export async function knownPlugs(): Promise<Plug[]> {
    const known = Object.entries(saved.plugs).filter(([, plug]) => plug.address)
    if (!known.length) return discoverPlugs()
    const read = await Promise.all(
        known.map(([mac, plug]) =>
            readPlug(plug.address!).then(
                found => (found.mac === mac ? found : undefined),
                () => undefined
            )
        )
    )
    if (known.some(([, plug], position) => plug.bench && !read[position])) return discoverPlugs()
    return read.filter(plug => plug !== undefined)
}

export async function plug(macText: string): Promise<Plug> {
    const mac = normalizeMac(macText)
    const lastAddress = saved.plugs[mac]?.address
    const atLastAddress = lastAddress ? await readPlug(lastAddress).catch(() => undefined) : undefined
    let found = atLastAddress?.mac === mac ? atLastAddress : undefined
    for (let searches = 0; !found && searches < 3; searches++)
        found = (await discoverPlugs()).find(candidate => candidate.mac === mac)
    if (!found) throw new Error(`Shelly ${mac} is not reachable`)
    return found
}

export async function plugPower(macText: string, on: boolean) {
    const target = await plug(macText)
    if (!target.bench)
        throw new Error(`Shelly ${target.mac} is not one of the bench's plugs; adopt it with configure_plug first`)
    await shellyCall(target.address, 'Switch.Set', { id: 0, on })
    let confirmed: Plug | undefined
    await waitUntil(1500, async () => (confirmed = await readPlug(target.address)).on === on, 250)
    if (confirmed?.on !== on) throw new Error(`Shelly ${target.mac} did not confirm ${on ? 'on' : 'off'}`)
    return confirmed
}

export async function configurePlug(macText: string, bench: boolean, name?: string) {
    const target = await plug(macText)
    saved.plugs[target.mac] = { ...saved.plugs[target.mac], bench, ...(name ? { name } : {}) }
    if (!bench) for (const camera of Object.values(saved.cameras)) if (camera.plug === target.mac) delete camera.plug
    save()
    return plug(target.mac)
}

/** Adopts whichever plug has its button pressed in the next seconds: adding a plug without knowing its MAC. */
export async function adoptPressedPlug(seconds = 10) {
    const before = await discoverPlugs()
    let pressed: Plug | undefined
    await waitUntil(
        seconds * 1000,
        async () => {
            const now = await Promise.all(before.map(old => readPlug(old.address).catch(() => undefined)))
            pressed = now.find(
                (plug, position) => plug && plug.on !== before[position].on && plug.switchedBy === 'button'
            )
            return !!pressed
        },
        500
    )
    if (!pressed) throw new Error('No plug button was pressed in time')
    return configurePlug(pressed.mac, true)
}

// HDMI capture adapters, by USB serial. ffmpeg is started with responsibility disclaimed (see disclaimed.ts).

/** launchd starts the server with a bare PATH; ffmpeg usually comes from Homebrew. */
const ffmpegPath = Bun.which('ffmpeg', { PATH: `${process.env.PATH}:/opt/homebrew/bin:/usr/local/bin` }) ?? 'ffmpeg'

const captureInput = (selector: string) => [
    ...[ffmpegPath, '-hide_banner', '-loglevel', 'error', '-f', 'avfoundation'],
    ...['-pixel_format', 'uyvy422', '-framerate', '30', '-video_device_id', selector, '-i', ':none'],
]

/** Camera inventory and plug discovery still work on a USB-only host without ffmpeg. */
export async function captures() {
    try {
        const listed = parseCaptureAdapters(
            await commandOutput([ffmpegPath, '-hide_banner', '-f', 'avfoundation', '-list_devices', 'true', '-i', ''])
        )
        if (!listed.length) return []
        // Both AVFoundation and ioreg can retain a Cam Link after its hub socket loses power.
        // Only override discovery when the paired hub confirms the disconnect.
        const devices = await usbDevices().catch(() => [])
        const detached = new Set<string>()
        for (const { serial } of listed) {
            const device = devices.find(d => d.vendorId === 0x0fd9 && d.serial === serial)
            if (!device || !isViaPair(device.bus, device.path)) continue
            const hubs = hubHalves(device.bus, device.path)
            const port = device.path[device.path.length - 1]
            const connected = await withHubs(hubs, async () => {
                for (const hub of hubs) if ((await readPort(hub, port)).connected) return true
                return false
            }).catch(() => true)
            if (!connected) detached.add(serial)
        }
        return listed.filter(adapter => !detached.has(adapter.serial))
    } catch (error) {
        console.error('Capture adapter discovery unavailable:', String(error))
        return []
    }
}

async function capture(serial: string) {
    const found = (await captures()).find(adapter => adapter.serial.toLowerCase() === serial.toLowerCase())
    if (!found) throw new Error(`Capture adapter ${serial} is not attached`)
    return found
}

export async function snapshot(serial: string, includeJpeg = false) {
    const adapter = await capture(serial)
    const path = `${stateFolder}/snapshots/${adapter.serial}${includeJpeg ? '.preview' : ''}.jpg`
    const requested = Date.now()
    const filter = includeJpeg ? ['-vf', 'scale=960:-2'] : []
    const ffmpeg = spawnDisclaimed([
        ...captureInput(adapter.selector),
        ...filter,
        '-frames:v',
        '1',
        '-atomic_writing',
        '1',
        '-y',
        path,
    ])
    const finished = await waitUntil(8000, () => ffmpeg.exited(), 50)
    await ffmpeg.stop()
    if (!finished || !existsSync(path) || statSync(path).mtimeMs < requested)
        throw new Error(`No picture from ${adapter.serial}: no HDMI signal, or ffmpeg has no camera permission`)
    if (includeJpeg) return { capture: adapter.serial, jpeg: readFileSync(path).toString('base64') }
    return { capture: adapter.serial, path }
}

/** Keeps a 16x9 greyscale thumbnail of every adapter's picture fresh, so a feed that goes dark or stops is seen within a second. */
async function watchCaptures() {
    const adapters = await captures()
    const thumbnail = (serial: string) => `${stateFolder}/snapshots/${serial}.watch.pgm`
    const watchers = adapters.map(adapter =>
        spawnDisclaimed([
            ...captureInput(adapter.selector),
            ...[
                '-vf',
                'fps=5,scale=16:9,format=gray',
                '-update',
                '1',
                '-atomic_writing',
                '1',
                '-y',
                thumbnail(adapter.serial),
            ],
        ])
    )
    const started = Date.now()
    const isLive = (serial: string) => {
        const path = thumbnail(serial)
        if (!existsSync(path)) return false
        const writtenAt = statSync(path).mtimeMs
        if (writtenAt < started || Date.now() - writtenAt > 1200) return false
        const pixels = readFileSync(path).subarray(-144)
        return hasPicture(pixels)
    }
    return {
        serials: adapters.map(adapter => adapter.serial),
        isLive,
        stop: () => Promise.all(watchers.map(watcher => watcher.stop())),
    }
}

// What belongs to what: cut each bench plug in turn and see which camera and which picture go away.

/** Cuts one plug, reports the camera that left USB and the picture that went dark, and restores power. */
async function cutAndObserve(mac: string, watch: Awaited<ReturnType<typeof watchCaptures>>) {
    const attachedBefore = (await cameras()).filter(camera => camera.connected).map(camera => camera.id)
    const liveBefore = watch.serials.filter(watch.isLive)
    let camera: string | undefined
    let cameraLeftAt = 0
    let picture: string | undefined
    try {
        await plugPower(mac, false)
        await waitUntil(
            5000,
            async () => {
                if (!camera) {
                    const attachedNow = (await cameras()).filter(known => known.connected).map(known => known.id)
                    camera = attachedBefore.find(id => !attachedNow.includes(id))
                    if (camera) cameraLeftAt = Date.now()
                }
                picture ??= liveBefore.find(serial => !watch.isLive(serial))
                return !!camera && (!liveBefore.length || !!picture || Date.now() - cameraLeftAt > 1500)
            },
            100
        )
    } finally {
        await plugPower(mac, true)
    }
    return { camera, picture }
}

/** The wiring test, for every bench plug that is on, or for one. Saves each plug's camera and that camera's picture. */
export async function identifyWiring(onlyMac?: string) {
    const started = Date.now()
    const log: string[] = []
    const note = (text: string) => log.push(`${((Date.now() - started) / 1000).toFixed(1)}s ${text}`)
    const tested = new Set<string>()
    const [watch, plugs] = await Promise.all([watchCaptures(), discoverPlugs()])
    try {
        const targets = plugs.filter(plug => plug.bench && plug.on && (!onlyMac || plug.mac === normalizeMac(onlyMac)))
        await waitUntil(7000, () => watch.serials.every(watch.isLive), 100)
        note(
            `${watch.serials.filter(watch.isLive).length} of ${watch.serials.length} pictures live; ${targets.length} plugs to test`
        )
        for (const target of targets) {
            const { camera, picture } = await cutAndObserve(target.mac, watch)
            if (!camera) {
                note(`plug ${target.mac}: no camera left USB`)
                continue
            }
            tested.add(camera)
            for (const known of Object.values(saved.cameras)) {
                if (known.plug === target.mac) delete known.plug
                if (picture && known.capture === picture) delete known.capture
            }
            // USB proves the plug mapping. Losing an adapter does not erase its saved pairing.
            saved.cameras[camera].plug = target.mac
            if (picture) saved.cameras[camera].capture = picture
            note(
                `plug ${target.mac}: camera ${camera ? `${camera} (${saved.cameras[camera].name})` : 'none'}, picture ${picture ?? 'none'}`
            )
        }
        save()
    } finally {
        await watch.stop()
    }
    const testSeconds = (Date.now() - started) / 1000
    const stillAway = async () =>
        (await cameras()).filter(camera => !camera.connected && camera.plug && camera.path && tested.has(camera.id))
    await waitUntil(5000, async () => !(await stillAway()).length, 250)
    await Promise.all(
        (await stillAway()).map(async camera => {
            const back = await reconnect(camera.bus!, camera.path!, () => cameraOnUsb(camera.id)).catch(String)
            note(
                `${camera.name} did not restart by itself; socket cycled: ${back === true ? 'back' : back || 'still away'}`
            )
        })
    )
    return { testSeconds, totalSeconds: (Date.now() - started) / 1000, log, cameras: await cameras() }
}

/** Only an absent camera with confirmed wiring and empty (or charging-only) socket may use this fallback. */
export async function coldStart(id: string) {
    const camera = saved.cameras[id]
    if (!camera?.plug || !camera.path || camera.bus === undefined) return false
    const { plug: mac, capture: serial, path, bus } = camera
    const present = async () => !!(await cameraOnUsb(id))
    if (!camera.usbMatch) return false
    const [vendorId, productId] = camera.usbMatch.split(':').map(part => Number.parseInt(part, 16))
    const profile = usbCameraProfile({ vendorId, productId })
    if (!profile || profile.charging) return false
    const startup = profile.externalPower
    for (const hold of [startup?.dischargeMs ?? 2000, 60000]) {
        const supply = await plug(mac)
        if (!supply.bench || !supply.on || !(supply.watts < 0.5)) return false
        const devices = await usbDevices()
        if (devices.some(device => isCamera(device) && cameraId(device) === id)) return true
        // Only cycle a mapped capture on its own confirmed switchable socket. A stale registry
        // entry, a missing adapter or a direct Mac connection must not block the camera's startup.
        const adapter =
            serial && !startup?.keepHdmi && (await captures()).some(item => item.serial === serial)
                ? devices.find(
                      device =>
                          device.serial === serial && device.vendorId === 0x0fd9 && isViaPair(device.bus, device.path)
                  )
                : undefined
        const occupied = devices.filter(
            device =>
                device.bus === bus &&
                device.path.length === path.length &&
                path.slice(1).every((port, index) => device.path[index + 1] === port)
        )
        if (occupied.some(device => device.vendorId !== vendorId || !usbCameraProfile(device)?.charging))
            throw new Error('Camera socket is occupied')
        if (!isViaPair(bus, path)) throw new Error('Expected a paired VIA hub with an external socket')
        await startOnExternalPower(
            {
                usb: on => socketPower(bus, path, on),
                hdmi: adapter ? on => socketPower(adapter.bus, adapter.path, on) : undefined,
                supply: on => plugPower(mac, on),
            },
            sleep,
            hold,
            startup
        )
        if (await waitUntilThere(12000, present)) return true
    }
    return false
}

function isViaPair(bus: number, path: number[]) {
    const hubs = hubHalves(bus, path)
    return !(
        path.length < 2 ||
        path[path.length - 1] < 1 ||
        path[path.length - 1] > 4 ||
        hubs.length !== 2 ||
        hubs.some(
            hub => hub.deviceDescriptor.idVendor !== VIA_VENDOR_ID || hub.deviceDescriptor.bcdDevice !== 0x0134
        ) ||
        hubs[0].deviceDescriptor.idProduct !== 0x2822 ||
        hubs[1].deviceDescriptor.idProduct !== 0x0822
    )
}
