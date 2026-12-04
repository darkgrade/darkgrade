import type { Camera } from '@camera/index'
import { cameraForDevice, describeDevice, onProcessStopRequest, usbId } from '@cli/camera-selection'
import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { createCameraMcpServer } from '@runtime/mcp'
import type { OperationFile } from '@runtime/operations'
import { CameraRuntime, type CameraProvider } from '@runtime/runtime'
import { killMacCameraDaemons } from '@transport/usb/macos-camera-daemons'
import { mkdir, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { extname, join } from 'node:path'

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
    /** `--camera VID:PID`: which device to open when several are attached. */
    camera?: { vendorId: number; productId: number }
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
export function heldCameraProvider(options: McpCommandOptions = {}): CameraProvider & { close(): Promise<void> } {
    const folder = options.folder ?? defaultMcpFolder()
    let held: Camera | undefined
    let connected = false
    let service: ReturnType<typeof setInterval> | undefined

    const discover = async () => {
        const { Camera } = await import('@camera/index')
        return Camera.discover()
    }
    const open = async (): Promise<Camera> => {
        if (held && connected) return held
        if (!held) {
            const devices = (await discover()).filter(
                device =>
                    !options.camera ||
                    (device.vendorId === options.camera.vendorId && device.productId === options.camera.productId)
            )
            if (!devices.length)
                throw new Error(
                    options.camera
                        ? `No camera ${usbId(options.camera)} is attached over USB.`
                        : 'No camera is attached over USB. Connect one, switch it on and set it for computer control.'
                )
            if (devices.length > 1)
                throw new Error(
                    `Several cameras are attached: ${devices.map(describeDevice).join(', ')}. Start the server with --camera VID:PID to choose one.`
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

    return {
        discover,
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

/** Serves the camera tools on stdio until the AI app closes the pipe or the process is told to stop. */
export async function runMcpCommand(options: McpCommandOptions = {}): Promise<number> {
    const provider = heldCameraProvider(options)
    const runtime = new CameraRuntime(provider)
    const handle = serveStdio(() => createCameraMcpServer(runtime, { camera: HELD_CAMERA }), {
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
