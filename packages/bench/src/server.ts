import { createMcpHandler, McpServer } from '@modelcontextprotocol/server'
import * as z from 'zod/v4'
import * as bench from './bench.ts'

/* The bench as an MCP server on http://127.0.0.1:8790/mcp. Tool names are the Linux test bench's. */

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
            name: camera.name,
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

async function cameraPower(query: string, on: boolean) {
    const camera = await bench.findCamera(query)
    if (!camera.plug) throw new Error(`${camera.name} has no plug assigned; run identify_camera_wiring`)
    const wasOnUsb = !!(await bench.cameraOnUsb(camera.id))
    await bench.plugPower(camera.plug, on)
    const onUsb = async () => !!(await bench.cameraOnUsb(camera.id))
    // leftUsb false: the camera is still running, from USB power or a battery.
    if (!on) return { camera: camera.id, on, leftUsb: await bench.waitUntilGone(8000, onUsb) }
    if (wasOnUsb || (await bench.waitUntilThere(5000, onUsb))) return { camera: camera.id, on, connected: true }
    const connected = await bench.reconnect(camera.bus!, camera.path!, () => bench.cameraOnUsb(camera.id))
    return { camera: camera.id, on, socketCycled: true, connected }
}

async function recoverCamera(query: string) {
    const off = await cameraPower(query, false)
    if (!off.leftUsb) {
        await cameraPower(query, true)
        throw new Error('The camera stayed on with its plug off (USB power or a battery?); plug switched back on')
    }
    await sleep(2000)
    return cameraPower(query, true)
}

async function usbReconnect(query: string) {
    const camera = await bench.findCamera(query)
    if (!camera.path) throw new Error(`${camera.name} has never been seen on USB`)
    return {
        camera: camera.id,
        connected: await bench.reconnect(camera.bus!, camera.path, () => bench.cameraOnUsb(camera.id)),
    }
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

function createServer() {
    const server = new McpServer(
        { name: 'darkgrade-bench', version: '0.1.0' },
        {
            capabilities: { tools: {} },
            instructions:
                'Cameras are named by USB serial (or vendor:product, or part of the name), plugs by MAC, capture adapters by serial. Run identify_camera_wiring after anything is added, removed or moved.',
        }
    )
    const camera = z.string().describe('Camera serial, vendor:product, or part of its name')
    const plug = z.string().describe('Shelly MAC address')
    const capture = z.string().describe('Capture adapter serial')
    const tool = (
        name: string,
        description: string,
        shape: z.ZodRawShape,
        physical: boolean,
        work: (input: any) => Promise<unknown>
    ) =>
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
                    return {
                        isError: true,
                        content: [
                            { type: 'text' as const, text: error instanceof Error ? error.message : String(error) },
                        ],
                    }
                }
            }
        )
    tool(
        'bench_status',
        'Every camera with its hub socket, Shelly plug and HDMI capture adapter, plus anything unassigned. Reads only.',
        {},
        false,
        status
    )
    tool(
        'shelly_discover',
        'Every Shelly on the network with MAC, address, relay state and watts. Reads only.',
        {},
        false,
        bench.discoverPlugs
    )
    tool(
        'configure_plug',
        "Mark a Shelly as one of the bench's plugs (only those are ever switched). With no plug given, adopts the plug whose button is pressed in the next 10 seconds.",
        { plug: plug.optional(), displayName: z.string().optional() },
        true,
        input => (input.plug ? bench.configurePlug(input.plug, true, input.displayName) : bench.adoptPressedPlug())
    )
    tool('remove_plug', 'Stop treating a Shelly as a bench plug. Does not switch it.', { plug }, true, input =>
        bench.configurePlug(input.plug, false)
    )
    tool('plug_power', 'Switch a bench plug and confirm the relay state.', { plug, on: z.boolean() }, true, input =>
        bench.plugPower(input.plug, input.on)
    )
    tool('plug_identify', "Flash a Shelly's light without switching its relay.", { plug }, true, input =>
        identifyPlug(input.plug)
    )
    tool(
        'camera_power',
        "Switch a camera's dummy-battery plug. Power-off reports whether the camera left USB; power-on waits for it and cycles its hub socket if it does not start.",
        { camera, on: z.boolean() },
        true,
        input => cameraPower(input.camera, input.on)
    )
    tool(
        'camera_usb_reconnect',
        "Cut and restore the camera's hub socket (a real unplug on the VIA hub) and wait for it to enumerate again.",
        { camera },
        true,
        input => usbReconnect(input.camera)
    )
    tool(
        'bench_recover_camera',
        'Power the camera off for two seconds and on again, then make sure it is back on USB.',
        { camera },
        true,
        input => recoverCamera(input.camera)
    )
    tool(
        'camera_usb_topology',
        'Where a camera sits: bus, hub path, socket and link speed. Reads only.',
        { camera },
        false,
        input => bench.findCamera(input.camera)
    )
    tool(
        'identify_camera_wiring',
        'The wiring test: cuts each bench plug in turn (all of them, or one), sees which camera leaves USB and which HDMI picture goes dark, restores power and saves the mapping. About two seconds a camera.',
        { plug: plug.optional() },
        true,
        input => bench.identifyWiring(input.plug)
    )
    tool(
        'video_capture_list',
        'HDMI capture adapters by serial, with their paired cameras. Reads only.',
        {},
        false,
        captureList
    )
    tool(
        'video_capture_snapshot',
        'Save one frame from a capture adapter and return its path.',
        { capture },
        false,
        input => bench.snapshot(input.capture)
    )
    tool(
        'video_capture_reconnect',
        "Cut and restore a capture adapter's hub socket and wait for it to enumerate again.",
        { capture },
        true,
        input => captureReconnect(input.capture)
    )
    return server
}

const handler = createMcpHandler(createServer, { onerror: error => console.error(error) })
const server = Bun.serve({
    hostname: process.env.MCP_HTTP_HOST ?? '127.0.0.1',
    port: Number(process.env.MCP_HTTP_PORT ?? 8790),
    idleTimeout: 255,
    fetch: request =>
        new URL(request.url).pathname === '/mcp' ? handler.fetch(request) : new Response('POST /mcp', { status: 404 }),
})
console.error(`bench MCP on http://${server.hostname}:${server.port}/mcp`)
