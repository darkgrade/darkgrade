import { registerCameraTools, toolError } from '@darkgrade/slate/runtime/mcp'
import { McpServer } from '@modelcontextprotocol/server'
import * as z from 'zod/v4'
import * as bench from './bench.ts'
import {
    assertSafeToCut,
    cameraClient,
    checkCamera,
    coldStartCamera,
    maintainDisplay,
    releaseAllCameras,
} from './slate.ts'

/*
 * The bench's MCP server: Slate's camera tools for every attached camera, plus the bench's own for the hardware
 * around them. Bench tool names are the Linux test bench's.
 */

const sleep = (milliseconds: number) => new Promise(resolve => setTimeout(resolve, milliseconds))

let lastAction: Promise<unknown> = Promise.resolve()
/** Hardware actions run one at a time, in the order they were asked for. */
function inOrder<Result>(action: () => Promise<Result>) {
    const next = lastAction.then(action, action)
    lastAction = next.catch(() => {})
    return next
}

async function status() {
    const [cameras, plugs, captures] = await Promise.all([bench.cameras(), bench.knownPlugs(), bench.captures()])
    return {
        cameras: cameras.map(camera => ({
            id: camera.id,
            name: camera.info?.model ?? camera.name,
            firmware: camera.info?.firmware,
            bodySerial: camera.info?.bodySerial,
            connected: camera.connected,
            linkSpeedBitsPerSecond: camera.linkSpeedBitsPerSecond,
            socket:
                camera.path &&
                `bus ${camera.bus} hub ${camera.path.slice(0, -1).join('.') || '(none)'} port ${camera.path.at(-1)}`,
            plug: camera.plug
                ? (plugs.find(plug => plug.mac === camera.plug) ?? { mac: camera.plug, unreachable: true })
                : null,
            capture: camera.capture
                ? { serial: camera.capture, connected: captures.some(adapter => adapter.serial === camera.capture) }
                : null,
        })),
        unassignedBenchPlugs: plugs.filter(plug => plug.bench && !cameras.some(camera => camera.plug === plug.mac)),
        unpairedCaptures: captures
            .filter(adapter => !cameras.some(camera => camera.capture === adapter.serial))
            .map(adapter => adapter.serial),
        otherShellys: plugs
            .filter(plug => !plug.bench)
            .map(plug => ({ mac: plug.mac, on: plug.on, watts: plug.watts })),
    }
}

async function cameraPower(query: string, on: boolean, force = false) {
    const camera = await bench.findCamera(query)
    if (!camera.plug) throw new Error(`${camera.name} has no plug assigned; run identify_camera_wiring`)
    if (!on) await assertSafeToCut(camera.id, force)
    const wasOnUsb = !!(await bench.cameraOnUsb(camera.id))
    await bench.plugPower(camera.plug, on)
    const onUsb = async () => !!(await bench.cameraOnUsb(camera.id))
    // leftUsb false: the camera is still running, from USB power or a battery.
    if (!on) return { camera: camera.id, on, leftUsb: await bench.waitUntilGone(8000, onUsb) }
    if (wasOnUsb || (await bench.waitUntilThere(5000, onUsb))) return { camera: camera.id, on, connected: true }
    if (camera.capture && (await coldStartCamera(camera.id)))
        return { camera: camera.id, on, socketCycled: true, connected: true }
    const connected = await bench.reconnect(camera.bus!, camera.path!, () => bench.cameraOnUsb(camera.id))
    return { camera: camera.id, on, socketCycled: true, connected }
}

async function powerCycle(id: string) {
    const off = await cameraPower(id, false, true)
    if (!off.leftUsb) {
        await cameraPower(id, true)
        throw new Error('The camera stayed on with its plug off (USB power or a battery?); plug switched back on')
    }
    await sleep(2000)
    return cameraPower(id, true)
}

/** A camera that answers is left alone; a silent one gets Slate's software recovery, and a power cycle only if that fails. */
async function recoverCamera(query: string, force = false) {
    const camera = await bench.findCamera(query)
    const before = camera.connected ? await checkCamera(camera.id) : 'silent'
    if (before === 'answers') return { camera: camera.id, status: 'already-ready' }
    if (before !== 'silent') await assertSafeToCut(camera.id, force)
    if (camera.connected && before === 'silent') {
        const software = await cameraClient.operation(camera.id, 'recover').catch(() => undefined)
        const report = software?.result as { recovered?: boolean } | undefined
        if (report?.recovered && (await checkCamera(camera.id)) === 'answers')
            return { camera: camera.id, status: 'recovered', by: 'software', report }
        await assertSafeToCut(camera.id, force)
    }
    const power = await powerCycle(camera.id)
    const after = 'connected' in power && power.connected ? await checkCamera(camera.id) : 'silent'
    return { ...power, status: after === 'answers' ? 'recovered' : 'failed', by: 'power' }
}

async function usbReconnect(query: string, force = false) {
    const camera = await bench.findCamera(query)
    if (!camera.path) throw new Error(`${camera.name} has never been seen on USB`)
    await assertSafeToCut(camera.id, force)
    const connected = await bench.reconnect(camera.bus!, camera.path, () => bench.cameraOnUsb(camera.id))
    return { camera: camera.id, connected }
}

async function plugPower(mac: string, on: boolean, force = false) {
    const plug = await bench.plug(mac)
    const powered = (await bench.cameras()).find(camera => camera.plug === plug.mac)
    if (!on && powered) await assertSafeToCut(powered.id, force)
    return bench.plugPower(plug.mac, on)
}

async function identifyWiring(mac?: string, force = false) {
    const attached = (await bench.cameras()).filter(camera => camera.connected)
    if (!force) for (const camera of attached) await assertSafeToCut(camera.id)
    await releaseAllCameras()
    return bench.identifyWiring(mac)
}

async function captureReconnect(serial: string) {
    const find = async () => (await bench.usbDevices()).find(device => device.serial === serial)
    const device = await find()
    if (!device) throw new Error(`Capture adapter ${serial} is not on USB`)
    return { capture: serial, connected: await bench.reconnect(device.bus, device.path, find) }
}

async function identifyPlug(mac: string) {
    const plug = await bench.plug(mac)
    await fetch(`http://${plug.address}/rpc/Shelly.Identify`, {
        method: 'POST',
        body: '{}',
        signal: AbortSignal.timeout(3000),
    })
    return { identified: plug.mac }
}

async function captureList() {
    const cameras = await bench.cameras()
    return (await bench.captures()).map(adapter => ({
        ...adapter,
        camera: cameras.find(camera => camera.capture === adapter.serial)?.id ?? null,
    }))
}

export function createServer() {
    const server = new McpServer(
        { name: 'darkgrade-bench', version: '0.2.0' },
        {
            capabilities: { tools: {} },
            instructions:
                'Every camera_ tool from Slate takes a camera: its USB serial (or vendor:product, or part of its name or model). Plugs are named by MAC, capture adapters by serial. A camera is opened when a tool first names it and closed a few seconds after its last operation. Tools that cut power or USB refuse while the camera records or another program holds it, unless force is set. Run identify_camera_wiring after anything is added, removed or moved.',
        }
    )
    const camera = z.string().describe('Camera serial, vendor:product, or part of its name or model')
    const plug = z.string().describe('Shelly MAC address')
    const capture = z.string().describe('Capture adapter serial')
    const force = z.boolean().optional().describe('Cut even if the camera is recording or open in another program')
    const on = z.boolean()
    type Work = (input: any) => Promise<unknown>
    const tool = (name: string, description: string, shape: z.ZodRawShape, physical: boolean, work: Work) =>
        server.registerTool(
            name,
            {
                description,
                inputSchema: z.object(shape),
                annotations: { readOnlyHint: !physical, destructiveHint: physical },
            },
            async (input: unknown) => {
                try {
                    const result = await (physical ? inOrder(() => work(input)) : work(input))
                    return { content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }] }
                } catch (error) {
                    return toolError(error)
                }
            }
        )
    const reads = false
    const acts = true
    tool(
        'bench_status',
        'Every camera with its hub socket, Shelly plug and HDMI capture adapter, plus anything unassigned. Opens no camera.',
        {},
        reads,
        status
    )
    tool(
        'shelly_discover',
        'Every Shelly on the network with MAC, address, relay state and watts.',
        {},
        reads,
        bench.discoverPlugs
    )
    tool(
        'configure_plug',
        "Mark a Shelly as one of the bench's plugs (only those are ever switched). With no plug given, adopts the plug whose button is pressed in the next 10 seconds.",
        { plug: plug.optional(), displayName: z.string().optional() },
        acts,
        input => (input.plug ? bench.configurePlug(input.plug, true, input.displayName) : bench.adoptPressedPlug())
    )
    tool('remove_plug', 'Stop treating a Shelly as a bench plug. Does not switch it.', { plug }, acts, input =>
        bench.configurePlug(input.plug, false)
    )
    tool('plug_power', 'Switch a bench plug and confirm the relay state.', { plug, on, force }, acts, input =>
        plugPower(input.plug, input.on, input.force)
    )
    tool('plug_identify', "Flash a Shelly's light without switching its relay.", { plug }, acts, input =>
        identifyPlug(input.plug)
    )
    tool(
        'camera_power',
        "Switch a camera's dummy-battery plug. Power-off reports whether the camera left USB; power-on waits for it and cycles its hub socket if it does not start.",
        { camera, on, force },
        acts,
        input => cameraPower(input.camera, input.on, input.force)
    )
    tool(
        'camera_usb_reconnect',
        "Cut and restore the camera's hub socket (a real unplug on the VIA hub) and wait for it to enumerate again.",
        { camera, force },
        acts,
        input => usbReconnect(input.camera, input.force)
    )
    tool(
        'bench_recover_camera',
        "Bring a camera back. One that answers is left alone; a silent one gets Slate's software recovery (camera_recover), and only if that fails is its power cycled and its hub socket reset.",
        { camera, force },
        acts,
        input => recoverCamera(input.camera, input.force)
    )
    tool(
        'camera_usb_topology',
        'Where a camera sits: bus, hub path, socket and link speed. Opens no camera.',
        { camera },
        reads,
        input => bench.findCamera(input.camera)
    )
    tool(
        'identify_camera_wiring',
        'The wiring test: cuts each bench plug in turn (all of them, or one), sees which camera leaves USB and which HDMI picture goes dark, restores power and saves the mapping. About two seconds a camera.',
        { plug: plug.optional(), force },
        acts,
        input => identifyWiring(input.plug, input.force)
    )
    tool('video_capture_list', 'HDMI capture adapters by serial, with their paired cameras.', {}, reads, captureList)
    tool(
        'video_capture_snapshot',
        'Save one frame and return its path, or request a base64 JPEG preview with includeJpeg.',
        { capture, includeJpeg: z.boolean().optional() },
        reads,
        input => bench.snapshot(input.capture, input.includeJpeg)
    )
    tool(
        'video_capture_reconnect',
        "Cut and restore a capture adapter's hub socket and wait for it to enumerate again.",
        { capture },
        acts,
        input => captureReconnect(input.capture)
    )
    registerCameraTools(server, cameraClient)
    return server
}

/** Opt-in for powered, unattended benches. Check for a new USB attachment after a disconnect. */
export function scheduleDisplay(id: string, enqueue: (work: () => Promise<void>) => Promise<void> = inOrder) {
    let pending = false
    setInterval(() => {
        if (pending) return
        pending = true
        void enqueue(() => maintainDisplay(id))
            .catch(error => console.error('External display:', String(error)))
            .finally(() => {
                pending = false
            })
    }, 8000).unref()
}
