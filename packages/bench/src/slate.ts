import { Camera, type DiscoveredCamera } from '@darkgrade/slate'
import { protocolSession } from '@darkgrade/slate/protocol'
import { CameraRuntime, HardwareBusyError, type CameraClient, type CameraProvider } from '@darkgrade/slate/runtime'
import { FileOwnershipStore, HardwareCoordinator } from '@darkgrade/slate/runtime/ownership'
import { mkdir, writeFile } from 'node:fs/promises'
import * as bench from './bench.ts'
import { cameraBusy, type CameraCheck } from './camera-safety.ts'
import { hex } from './parsing.ts'

/*
 * Slate's cameras for the bench: several at once, each opened when a tool first names it and closed a few seconds
 * after its last operation, so Studio or a test run can take it. While one is open the bench holds the same lease
 * `camera:lease` takes (~/.darkgrade/leases), so two processes never drive one camera.
 */

const IDLE_CLOSE_MILLISECONDS = 5000

interface OpenCamera {
    camera: Camera
    lease: { release(): void }
    recording: boolean
    displayEntry?: string
    idleTimer?: ReturnType<typeof setTimeout>
}
const openCameras = new Map<string, OpenCamera>()
/** Operations in flight per camera, counted from before the camera is opened. */
const operationsRunning = new Map<string, number>()
const coordinator = new HardwareCoordinator(new FileOwnershipStore())

/** The lease name `camera:lease` uses: `usb-camera:vvvv:pppp[:SERIAL]`. */
const leaseResource = (device: DiscoveredCamera) =>
    `usb-camera:${hex(device.vendorId)}:${hex(device.productId)}${device.serialNumber ? `:${device.serialNumber}` : ''}`

const benchId = (device: DiscoveredCamera) => device.serialNumber ?? `${hex(device.vendorId)}:${hex(device.productId)}`

async function openCamera(id: string, name: string): Promise<OpenCamera> {
    const device = (await Camera.discover()).find(candidate => benchId(candidate) === id)
    if (!device) throw new Error(`${name} is not attached over USB`)
    const lease = coordinator.claim(leaseResource(device), 'bench')
    const { vendorId, productId, serialNumber } = device
    const camera = new Camera({
        device: { usb: { filters: [{ vendorId, productId, ...(serialNumber && { serialNumber }) }] } },
    })
    try {
        await camera.connect()
    } catch (error) {
        lease.release()
        if (cameraBusy(error))
            throw new HardwareBusyError(`${name} is open in another program (Studio?); nothing was sent to it`)
        throw error
    }
    const info = await camera.getInfo().catch(() => undefined)
    if (info)
        bench.rememberCameraInfo(id, { model: info.name, firmware: info.firmware, bodySerial: info.serialNumber ?? '' })
    return { camera, lease, recording: false }
}

/** Closes the bench's session with a camera and frees its lease. Call before cutting its power or its socket. */
export async function releaseCamera(id: string) {
    const open = openCameras.get(id)
    if (!open) return
    openCameras.delete(id)
    clearTimeout(open.idleTimer)
    await open.camera.disconnect().catch(() => {})
    open.lease.release()
}

export const releaseAllCameras = () => Promise.all([...openCameras.keys()].map(releaseCamera))

const provider: CameraProvider = {
    discover: () => Camera.discover(),
    async camera(id) {
        const existing = openCameras.get(id)
        if (existing) return existing.camera
        const opened = await openCamera(id, (await bench.findCamera(id)).name)
        openCameras.set(id, opened)
        return opened.camera
    },
    assertAllowed() {},
    async saveFile(id, file) {
        const folder = `${bench.stateFolder}/files/${id.replace(':', '-')}`
        await mkdir(folder, { recursive: true })
        // A continuous USB preview should not archive every frame.
        const path = file.role === 'frame' ? `${folder}/latest-frame.jpg` : `${folder}/${Date.now()}-${file.name}`
        await writeFile(path, file.data)
        return path
    },
}
const runtime = new CameraRuntime(provider)

/** After an operation: what it changed about the session, and when the camera may be closed. */
function settle(id: string, operation?: string) {
    const open = openCameras.get(id)
    if (!open) return
    if (operation === 'startRecording') open.recording = true
    if (operation === 'stopRecording') open.recording = false
    // recover() and disconnect() leave the session closed; the next call opens a fresh one.
    if (operation === 'recover' || operation === 'disconnect') return void releaseCamera(id)
    if (operationsRunning.get(id) || open.recording || open.displayEntry) return
    open.idleTimer = setTimeout(() => void releaseCamera(id), IDLE_CLOSE_MILLISECONDS)
}

/** Slate's operations for the bench's cameras, named the way every bench tool names a camera. */
export const cameraClient: CameraClient = {
    discover: () => runtime.discover(),
    async operation(query, operation, input) {
        const { id } = await bench.findCamera(query)
        clearTimeout(openCameras.get(id)?.idleTimer)
        operationsRunning.set(id, (operationsRunning.get(id) ?? 0) + 1)
        try {
            return await runtime.operation(id, operation, input)
        } finally {
            const remaining = operationsRunning.get(id)! - 1
            if (remaining) operationsRunning.set(id, remaining)
            else operationsRunning.delete(id)
            settle(id, operation)
        }
    },
}

export type { CameraCheck } from './camera-safety.ts'

/** Asks the camera, through Slate, how it is: answering, recording, not answering, or held by another program. */
export async function checkCamera(id: string): Promise<CameraCheck> {
    try {
        await cameraClient.operation(id, 'getInfo')
    } catch (error) {
        return error instanceof HardwareBusyError ? 'busy' : 'silent'
    }
    const open = openCameras.get(id)
    if (!open) return 'unverified'
    clearTimeout(open.idleTimer)
    try {
        const state = await protocolSession(open.camera)
            .getShutdownState()
            .catch(() => 'unknown')
        if (state === 'unknown') return 'unverified'
        return state === 'idle' ? 'answers' : 'recording'
    } finally {
        settle(id)
    }
}

/** Refuses to cut power or USB under a recording, or under another program's session. Closes the bench's own session. */
export async function assertSafeToCut(id: string, force = false) {
    const connected = !!(await bench.cameraOnUsb(id))
    const check = connected && !force ? await checkCamera(id) : undefined
    if (check === 'silent' || check === 'unverified')
        throw new Error('Recording state unavailable. Verify the body is idle before using force.')
    if (check === 'recording') throw new Error('The camera is recording or writing to its card. Wait for it to finish.')
    if (check === 'busy')
        throw new HardwareBusyError('The camera is open in another program (Studio?); close it there, or pass force')
    await releaseCamera(id)
}

/** Reserve the missing camera under its last USB identity through the entire startup. */
export async function coldStartCamera(id: string) {
    const camera = await bench.findCamera(id)
    if (camera.connected) return true
    if (!camera.usbMatch) throw new Error('Missing USB identity for startup')
    const suffix = id === camera.usbMatch ? '' : ':' + id
    const lease = coordinator.claim('usb-camera:' + camera.usbMatch + suffix, 'bench startup')
    try {
        return await bench.coldStart(id)
    } finally {
        lease.release()
    }
}

/** Share the selected camera's display session and lease with the normal camera tools. */
export async function maintainDisplay(id: string) {
    if (operationsRunning.has(id)) return
    const { capture } = await bench.findCamera(id)
    const device =
        capture && (await bench.captures()).some(adapter => adapter.serial === capture)
            ? await bench.cameraOnUsb(id)
            : undefined
    if (operationsRunning.has(id)) return
    const current = openCameras.get(id)
    if (current?.displayEntry) {
        if (current.recording || current.displayEntry === device?.entry) return
        // Losing HDMI must not interrupt an active camera operation. Resume ordinary idle close.
        delete current.displayEntry
        settle(id)
        return
    }
    if (!device || (await checkCamera(id)) !== 'answers') return
    const open = openCameras.get(id)
    if (!open || open.recording || operationsRunning.has(id)) return
    clearTimeout(open.idleTimer)
    try {
        // One live frame starts the picture. Slate already handles session heartbeats.
        await open.camera.getLiveViewFrame({ overlay: false })
        open.displayEntry = device.entry
    } catch (error) {
        if (!operationsRunning.has(id) && !open.recording) await releaseCamera(id)
        throw error
    }
}
