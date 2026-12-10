import type { DiscoveredCamera } from '@camera/driver'
import { cameraDisplayName } from '@camera/identification/display-name'
import type { Camera } from '@camera/index'
import {
    cameraForDevice,
    connectionHelp,
    describeDevice,
    isNamedCamera,
    onProcessStopRequest,
} from '@cli/camera-selection'
import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { createCameraMcpServer, protect } from '@runtime/mcp'
import type { OperationFile } from '@runtime/operations'
import { CameraRuntime, type CameraProvider } from '@runtime/runtime'
import { killMacCameraDaemons } from '@transport/usb/macos-camera-daemons'
import { formatUsbDeviceId, parseUsbDeviceId, type UsbDeviceId } from '@transport/usb/usb-device-id'
import { mkdir, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { extname, join } from 'node:path'
import * as z from 'zod/v4'

/*
 * `darkgrade mcp`: the camera tools for an AI app, served over stdio by this process, which holds the one
 * attached camera itself. No Studio and no code: `claude mcp add darkgrade -- npx -y darkgrade mcp`.
 * Standard output carries the protocol only, so nothing here prints to it.
 */

/** The identity the runtime queues this process's one camera under. */
const HELD_CAMERA = 'camera'

/** How often the macOS camera service is stopped again while the camera is open: launchd restarts it. */
const MAC_SERVICE_INTERVAL_MS = 1000

export interface McpCommandOptions {
    /** `--camera VID:PID` or `VID:PID:SERIAL`: which device to open when several are attached. */
    camera?: UsbDeviceId
    /** `--output`: the folder photos and downloads are saved in. */
    folder?: string
}

export const defaultMcpFolder = () => join(homedir(), 'Pictures', 'Darkgrade')

/** A path in `folder` for `name` that replaces nothing: `photo.jpg`, then `photo-1.jpg`, `photo-2.jpg`. */
async function freePath(folder: string, name: string): Promise<string> {
    const extension = extname(name)
    const stem = name.slice(0, name.length - extension.length)
    for (let count = 0; ; count++) {
        const path = join(folder, count ? `${stem}-${count}${extension}` : name)
        if (!(await stat(path).catch(() => undefined))) return path
    }
}

/** The provider for one camera this process opens on first use and reopens after a recovery. */
export function heldCameraProvider(options: McpCommandOptions = {}): CameraProvider & { choose(text: string): Promise<string>; close(): Promise<void> } {
    const folder = options.folder ?? defaultMcpFolder()
    let held: Camera | undefined
    let connected = false
    let service: ReturnType<typeof setInterval> | undefined

    const discover = async () => {
        const { Camera } = await import('@camera/index')
        return Camera.discover()
    }
    let chosen: DiscoveredCamera | undefined
    const open = async (): Promise<Camera> => {
        if (held && connected) return held
        if (!held && chosen) held = await cameraForDevice(chosen)
        if (!held) {
            const named = options.camera
            const devices = (await discover()).filter(device => !named || isNamedCamera(device, named))
            if (!devices.length)
                throw new Error(
                    options.camera
                        ? `No camera ${formatUsbDeviceId(options.camera, true)} is attached over USB.`
                        : `No camera is attached over USB.\n${connectionHelp}`
                )
            if (devices.length > 1)
                throw new Error(
                    `Several cameras are attached: ${devices.map(describeDevice).join(', ')}. Call ${CHOOSE_TOOL} with the one to use, or start the server with --camera VID:PID.`
                )
            held = await cameraForDevice(devices[0]!)
        }
        await killMacCameraDaemons()
        if (process.platform === 'darwin' && !service) {
            service = setInterval(() => void killMacCameraDaemons(), MAC_SERVICE_INTERVAL_MS)
            service.unref()
        }
        await held.connect()
        connected = true
        return held
    }

    /** Switches the tools to the attached camera `text` names: a USB id, or words from its name. */
    const choose = async (text: string): Promise<string> => {
        const devices = await discover()
        const matches = devices.filter(device => cameraMatches(device, text))
        const listed = devices.map(describeDevice).join(', ') || 'none'
        if (matches.length !== 1)
            throw new Error(
                matches.length
                    ? `"${text}" matches several cameras: ${matches.map(describeDevice).join(', ')}. Name one by its USB id.`
                    : `No attached camera matches "${text}". Attached: ${listed}.`
            )
        const device = matches[0]!
        if (held && connected) await held.disconnect().catch(() => {})
        held = undefined
        connected = false
        chosen = device
        await open()
        return `Now using ${describeDevice(device)}. Every camera tool works on it until another is chosen.`
    }

    return {
        discover,
        choose,
        camera: open,
        assertAllowed: (_camera, operation) => {
            // recover() closes the connection; the next call opens it again.
            if (operation === 'recover') connected = false
        },
        async saveFile(_camera, file: OperationFile) {
            await mkdir(folder, { recursive: true })
            const path = await freePath(folder, file.name)
            await writeFile(path, file.data)
            return path
        },
        async close() {
            if (service) clearInterval(service)
            if (held && connected) await held.disconnect().catch(() => {})
            connected = false
        },
    }
}

/** The tool an AI app picks one of several attached cameras with. */
export const CHOOSE_TOOL = 'camera_choose'

/** Whether `text` names this device: its USB id (`054c:0f4a`, with or without serial) or words of its name. */
export function cameraMatches(device: DiscoveredCamera, text: string): boolean {
    const id = parseUsbDeviceId(text.trim(), true)
    if (id) return isNamedCamera(device, id)
    const name = [cameraDisplayName(device), device.manufacturer, device.model].join(' ').toLowerCase()
    const words = text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)
    return words.length > 0 && words.every(word => name.includes(word))
}

/** Serves the camera tools on stdio until the AI app closes the pipe or the process is told to stop. */
export async function runMcpCommand(options: McpCommandOptions = {}): Promise<number> {
    const provider = heldCameraProvider(options)
    const runtime = new CameraRuntime(provider)
    const serve = () => {
        const server = createCameraMcpServer(runtime, { camera: HELD_CAMERA })
        server.registerTool(
            CHOOSE_TOOL,
            {
                title: 'Choose which attached camera to use',
                description:
                    'When several cameras are attached, picks the one every other camera tool works on. camera: a USB id from camera_discover (054c:0f4a, or 054c:0f4a:SERIAL for two of one model) or words from its name ("Sony FX2", "Nikon"). Also called: select camera, switch camera, use the other camera.',
                inputSchema: z.object({ camera: z.string().min(1) }).strict(),
                annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
            },
            protect(async ({ camera }: Record<string, unknown>) => provider.choose(String(camera)))
        )
        return server
    }
    const handle = serveStdio(serve, {
        onerror: error => void process.stderr.write(`darkgrade mcp: ${error.message}\n`),
    })
    await new Promise<void>(resolve => {
        const stop = onProcessStopRequest(() => {
            stop()
            resolve()
        })
        process.stdin.once('end', resolve)
        process.stdin.once('close', resolve)
    })
    await provider.close()
    await handle.close().catch(() => {})
    return 0
}
