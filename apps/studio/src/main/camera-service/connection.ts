import { Camera, identifyCamera, type CameraInfo, type DiscoveredCamera } from '@darkgrade/slate'
import type { CameraService } from '@main/camera-service'
import {
    ConnectionProblemError,
    connectionFailureNotice,
    recoveredNotice,
    recoveringNotice,
    recoveryFailedNotice,
    unpluggedNotice,
    type ConnectionFailureContext,
    type NoticeText,
} from '@main/camera-service/connection-notices'
import {
    CONNECT_RETRY_DELAY_MS,
    DISCOVERY_ATTEMPTS,
    DISCOVERY_RETRY_DELAY_MS,
    DeviceDescriptor,
    FILES_REFRESH_DELAY_MS,
    HOTPLUG_CONNECT_DELAY_MS,
    KNOWN_CAMERA_VENDOR_IDS,
    STILL_IMAGE_CLASS,
    TRANSACTION_POLICY,
    VENDOR_NAMES,
    delay,
    errorMessage,
    requestedCamera,
    requiresReconnect,
    vendorIdForMake,
} from '@main/camera-service/shared'
import { killMacCameraDaemons } from '@main/macos-camera-daemon'
import { preferences } from '@main/preferences'
import { experimentalCameraOptions } from '@main/usb-experiments'
import type { AttachedCamera, CameraState, ConnectRequest } from '@shared/ipc'

const USB_MASS_STORAGE_CLASS = 0x08

/** A connection the window or Studio itself asks for: any attached camera, or one body and no other. */
export interface CameraConnectRequest extends ConnectRequest {
    /** Open exactly this attached body (`cameraId`); the connection fails rather than open another. */
    cameraId?: string
    /** What the window calls that body, for the notice when it is gone. */
    cameraName?: string
}

/**
 * One physical body's identity while it reports a USB serial number: `vid:pid:serial`. A body that
 * reports none is `vid:pid`, which a second body of the same model shares.
 */
export function cameraId(camera: Pick<DiscoveredCamera, 'vendorId' | 'productId' | 'serialNumber'>): string {
    const hex = (value: number): string => value.toString(16).padStart(4, '0')
    const id = `${hex(camera.vendorId)}:${hex(camera.productId)}`
    return camera.serialNumber ? `${id}:${camera.serialNumber}` : id
}

/** False when another attached body has the same id: the same model, and no serial number to tell them apart. */
export function isDistinctCamera(camera: DiscoveredCamera, cameras: readonly DiscoveredCamera[]): boolean {
    return cameras.filter(other => cameraId(other) === cameraId(camera)).length === 1
}

/**
 * The body to open: the wanted one when it is attached; otherwise, unless only that body will do,
 * a Sony, Canon or Nikon before any other still-image device, as discovery lists them.
 */
export function chooseCamera(
    cameras: readonly DiscoveredCamera[],
    wantedId: string | null,
    onlyWanted: boolean
): DiscoveredCamera | null {
    const wanted = wantedId ? cameras.find(camera => cameraId(camera) === wantedId) : undefined
    if (wanted || onlyWanted) return wanted ?? null
    return cameras.find(camera => KNOWN_CAMERA_VENDOR_IDS.has(camera.vendorId)) ?? cameras[0] ?? null
}

/** The name Slate's USB identity table gives a body, when it gives exactly one: "Sony Alpha-A7 IV". */
function commonCameraName(vendorId: number, productId: number, reportedModel: string | undefined): string | null {
    // Only for the makes Studio drives: other makers reuse one USB id across models, and the table would name the wrong one.
    if (!KNOWN_CAMERA_VENDOR_IDS.has(vendorId)) return null
    let identification = identifyCamera({ vendorId, productId })
    // A USB id several models share is settled only by the model the camera reports, never guessed.
    if (identification.status === 'ambiguous' && reportedModel)
        identification = identifyCamera({ vendorId, productId, ptpModel: reportedModel })
    if (identification.status !== 'matched') return null
    return identification.candidates[0]?.models[0]?.replace(/\s*\([^)]*\)\s*$/, '') || null
}

const comparable = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]/g, '')

/**
 * What the window calls a body: the make and model it reports itself (over PTP once connected, its
 * USB strings before), led by its common name where Slate's identity table has one and it adds
 * something: "Sony Alpha-A7 IV (ILCE-7M4)", "Canon EOS 80D", "Nikon Z30".
 */
export function cameraDisplayName(
    camera: Pick<DiscoveredCamera, 'vendorId' | 'productId' | 'manufacturer' | 'model'>,
    info?: Pick<CameraInfo, 'manufacturer' | 'model'> | null
): string {
    const make = VENDOR_NAMES[camera.vendorId] ?? info?.manufacturer.trim() ?? camera.manufacturer?.trim() ?? ''
    const reported = (info?.model ?? camera.model)?.trim()
    const common = commonCameraName(camera.vendorId, camera.productId, reported)
    if (!reported) return common ?? (make ? `${make} camera` : 'Camera')
    const reportedWithMake = comparable(reported).startsWith(comparable(make)) ? reported : `${make} ${reported}`.trim()
    if (!common || comparable(reportedWithMake).includes(comparable(common))) return reportedWithMake
    return comparable(common).includes(comparable(reported)) ? common : `${common} (${reported})`
}

/**
 * Makes of attached Sony, Canon or Nikon devices that show up as a disk and offer no camera
 * interface: a Sony left in Mass Storage mode. Read from USB descriptors; nothing is opened.
 */
export async function attachedAsDisks(): Promise<string[]> {
    try {
        const { usb } = await import('usb')
        const makes = usb.getDeviceList().flatMap(device => {
            const make = VENDOR_NAMES[device.deviceDescriptor.idVendor]
            const classes = device.configDescriptor?.interfaces.flat().map(alternate => alternate.bInterfaceClass) ?? []
            return make && classes.includes(USB_MASS_STORAGE_CLASS) && !classes.includes(STILL_IMAGE_CLASS) ? [make] : []
        })
        return [...new Set(makes)]
    } catch {
        return []
    }
}

/** Whether a device node-usb announced offers a still-image (PTP) interface; true when its descriptors cannot be read. */
function mayBeCamera(device: { configDescriptor?: { interfaces: { bInterfaceClass: number }[][] } }): boolean {
    try {
        const interfaces = device.configDescriptor?.interfaces
        return !interfaces || interfaces.flat().some(alternate => alternate.bInterfaceClass === STILL_IMAGE_CLASS)
    } catch {
        return true
    }
}

/** The camera service's connecting, discovery, hotplug, disconnect and recovery. Installed on CameraService in camera-service.ts. */
export interface ConnectionOperations {
    /** Serialized: concurrent calls (auto-connect, hotplug, user click) share one attempt. */
    connect(request?: CameraConnectRequest): Promise<CameraState>
    /**
     * Discovery races the macOS camera daemon: while ptpcamerad holds the
     * device, node-usb cannot open it and it is invisible to enumeration.
     * Kill, wait, retry — the 1s killer loop guarantees a clear window.
     * With `wantedId`, it retries until that body is listed.
     */
    discoverWithRetry(
        attempts: number,
        wantedId?: string | null
    ): Promise<{ cameras: DiscoveredCamera[]; listed: boolean }>
    connectInternal(request?: CameraConnectRequest): Promise<CameraState>
    /**
     * Controls another attached body. The one held is released first, and only the chosen body is
     * opened: when it is gone the connection fails and nothing else is controlled in its place.
     */
    selectCamera(id: string): Promise<CameraState>
    // ------------------------------------------------------ attached cameras

    /** Lists every attached body Studio could control (DARKGRADE_CAMERA narrows it); `listed` says the listing worked. */
    refreshAttachedCameras(): Promise<{ cameras: DiscoveredCamera[]; listed: boolean }>
    /** The attached bodies as the camera pill lists them. */
    attachedCameraList(): AttachedCamera[]
    /** The connected body's serial number: its USB one, which also tells two alike apart, else the one it reports over PTP. */
    cameraSerial(): string | null
    // ---------------------------------------------------------------- notices

    /** Shows what happened to the connection under the camera pill, or clears it with null. */
    showNotice(notice: NoticeText | null): void
    dismissNotice(id: number): CameraState
    /** What Studio knew about the body it tried to open, for the notice that explains a failure. */
    connectionFailureContext(): ConnectionFailureContext
    /** A session was lost and Studio is about to reconnect: said in the window, not only the log. */
    recoveryStarted(): void
    recoverySucceeded(): void
    recoveryFailed(error: unknown): void
    // --------------------------------------------------------------- hotplug

    /** Auto-connect when a known camera is plugged in; clean up when unplugged. */
    startAutoDetect(): void
    /** A USB device was plugged in: list it, and open it when it is a camera and none is held. */
    cameraPluggedIn(vendorId: number, productId: number): Promise<void>
    /** A USB device left: the held camera is closed only when it is the body that left. */
    cameraUnplugged(vendorId: number, productId: number): Promise<void>
    /**
     * While the camera is still reachable, an unconfirmed Stop keeps the connection so Stop stays
     * available. Once the transport is gone (unplugged, or Slate reports the session lost) there is
     * nothing left to stop or restore, so the session is torn down and a replug can reconnect.
     */
    disconnect(options?: { transportLost?: boolean }): Promise<CameraState>
    disconnectSession(transportLost: boolean): Promise<void>
    dispose(): Promise<void>
}

export const connectionOperations: ConnectionOperations & ThisType<CameraService> = {
    /** Serialized: concurrent calls (auto-connect, hotplug, user click) share one attempt. */
    async connect(request: CameraConnectRequest = {}): Promise<CameraState> {
        if (this.connected) return this.getState()
        if (this.connectPromise) return this.connectPromise
        if (this.disposing) throw new Error('Studio is quitting')
        if (!this.recoveryInProgress) {
            this.phase = 'connecting'
            // Whatever the last attempt said is out of date once another begins.
            this.connectionNotice = null
        }
        this.broadcastState()
        this.connectPromise = this.connectInternal(request)
            .catch(async error => {
                if (!this.recoveryInProgress) {
                    this.phase = 'idle'
                    const disks = request.asked ? await attachedAsDisks() : []
                    this.showNotice(
                        connectionFailureNotice(error, { ...this.connectionFailureContext(), disks, asked: request.asked })
                    )
                }
                this.broadcastState()
                throw error
            })
            .finally(() => {
                this.connectPromise = null
            })
        return this.connectPromise
    },

    /**
     * Discovery races the macOS camera daemon: while ptpcamerad holds the
     * device, node-usb cannot open it and it is invisible to enumeration.
     * Kill, wait, retry — the 1s killer loop guarantees a clear window.
     */
    async discoverWithRetry(
        attempts: number,
        wantedId: string | null = null
    ): Promise<{ cameras: DiscoveredCamera[]; listed: boolean }> {
        let listed = false
        let cameras: DiscoveredCamera[] = []
        for (let attempt = 0; attempt < attempts && !this.disposing; attempt++) {
            await killMacCameraDaemons()
            const discovery = await this.refreshAttachedCameras()
            listed ||= discovery.listed
            cameras = discovery.cameras
            const found = wantedId ? cameras.some(camera => cameraId(camera) === wantedId) : cameras.length > 0
            if (found) break
            await delay(DISCOVERY_RETRY_DELAY_MS)
        }
        return { cameras, listed }
    },

    async connectInternal(request: CameraConnectRequest = {}): Promise<CameraState> {
        // Discover first so Camera opens one exact body; DARKGRADE_CAMERA=VID:PID[:SERIAL] narrows the choice.
        const requested = requestedCamera()
        // A recovery returns to the body it lost, and a chosen camera is that camera: never another in its place.
        const onlyId = request.cameraId ?? (this.recoveryInProgress ? this.lastCameraId : null)
        this.connectTarget = null
        const discovery = await this.discoverWithRetry(DISCOVERY_ATTEMPTS, onlyId)
        if (this.disposing) throw new Error('Studio is quitting')
        const discovered = chooseCamera(discovery.cameras, onlyId ?? this.preferredCameraId, onlyId !== null)
        this.connectTarget = discovered
        if (discovered) {
            const name = cameraDisplayName(discovered)
            if (!isDistinctCamera(discovered, discovery.cameras))
                throw new ConnectionProblemError(
                    'indistinguishable',
                    `Two ${name} cameras are attached and neither reports a serial number, so Studio cannot tell them apart`,
                    name
                )
            this.log('system', `Found ${name} (${cameraId(discovered)})`)
        } else if (onlyId) {
            const name = request.cameraName ?? this.lastCameraName ?? 'The camera'
            throw new ConnectionProblemError('not-attached', `${name} is no longer attached`, name)
        } else {
            // Discovery lists every make's PTP interface, as a connect without a device searches: when it
            // listed and found none, a generic connect would only fail twice and record two failed sessions.
            if (!requested && discovery.listed) throw new ConnectionProblemError('none-found', 'No camera is connected')
            this.log('system', 'No camera found via USB discovery — trying generic PTP connect', 'error')
        }

        // The serial number joins the filter only where a second body of the model is attached, so one camera opens as it always has.
        const alike = discovered
            ? discovery.cameras.some(
                  other =>
                      other !== discovered &&
                      other.vendorId === discovered.vendorId &&
                      other.productId === discovered.productId
              )
            : false
        const filter = discovered
            ? {
                  vendorId: discovered.vendorId,
                  productId: discovered.productId,
                  ...(alike && discovered.serialNumber && { serialNumber: discovered.serialNumber }),
              }
            : requested
        const device: DeviceDescriptor = filter ? { usb: { filters: [filter] } } : undefined

        const camera = new Camera({
            logger: { expanded: false, renderInTerminal: false, captureConsole: false },
            device,
            transactionPolicy: TRANSACTION_POLICY,
            // EXPERIMENT(usb-transport): the chosen transport's options; none by default.
            ...experimentalCameraOptions(filter?.vendorId, message => this.log('system', message)),
        })
        try {
            await camera.connect()
        } catch (firstError) {
            if (this.disposing) throw firstError
            // The daemon may have re-claimed the device between kill and claim
            // (launchd respawns it on USB activity). Kill again and retry once.
            this.log(
                'system',
                `First connect attempt failed (${errorMessage(firstError)}), killing daemons and retrying…`
            )
            await killMacCameraDaemons()
            await delay(CONNECT_RETRY_DELAY_MS)
            await camera.connect()
        }
        if (this.disposing) {
            // Studio began quitting while the camera opened: close it again, so no USB handle outlives the quit.
            await camera.disconnect().catch(error => this.log('system', `Disconnect error: ${errorMessage(error)}`, 'error'))
            throw new Error('Studio is quitting')
        }

        // Slate selects the actual opened USB body's driver, including when discovery missed it.
        this.cameraInfo = await camera.getInfo().catch(error => {
            this.log('system', `Camera identity read failed: ${errorMessage(error)}`, 'error')
            return null
        })
        this.connectedCamera = discovered
        if (discovered) this.preferredCameraId = cameraId(discovered)
        this.detectedVendorId = discovered?.vendorId ?? vendorIdForMake(this.cameraInfo?.manufacturer)
        this.detectedName = discovered
            ? [discovered.manufacturer, discovered.model].filter(Boolean).join(' ') || null
            : null
        // The name the window shows is the model the opened body reports, not only what its USB id suggests.
        if (discovered) this.detectedModel = cameraDisplayName(discovered, this.cameraInfo)
        else if (this.cameraInfo && this.detectedVendorId)
            this.detectedModel = cameraDisplayName({ vendorId: this.detectedVendorId, productId: 0 }, this.cameraInfo)
        else this.detectedModel = this.cameraInfo?.model ?? null

        this.camera = camera
        this.connected = true
        this.phase = 'connected'
        if (!this.recoveryInProgress) this.connectionNotice = null
        this.subscribeToCameraEvents()
        this.startBatteryPolling()
        this.startClockSync()
        this.previewCache.clear()
        this.mediaNames.clear()
        this.scheduleFilesRefresh(FILES_REFRESH_DELAY_MS * 2)
        const serial = this.cameraSerial()
        this.log('system', `Connected to ${this.detectedModel ?? this.vendorName()}${serial ? ` (serial ${serial})` : ''}`)

        // Broadcast connected state immediately — settings reads can be slow
        // (or unsupported) and must never keep the UI stuck on "disconnected".
        this.broadcastState()
        void this.refreshSettings().catch(error =>
            this.log('system', `Settings read failed: ${errorMessage(error)}`, 'error')
        )
        // Live view starts automatically; the loop stops itself if unsupported.
        void this.startLiveView().catch(error =>
            this.log('system', `Live view auto-start failed: ${errorMessage(error)}`, 'error')
        )
        // A camera that is already recording shows REC from the first moment, and stays followed.
        this.startRecordingWatch()
        return this.getState()
    },

    async selectCamera(id: string): Promise<CameraState> {
        if (this.disposing) throw new Error('Studio is quitting')
        // A connection still opening settles first, so the body it opened is the one released.
        await this.connectPromise?.catch(() => {})
        if (this.connected && this.connectedCamera && cameraId(this.connectedCamera) === id) return this.getState()
        const cameraName = this.attachedCameraList().find(camera => camera.id === id)?.name
        try {
            if (this.recording)
                throw new ConnectionProblemError('recording', 'Stop the recording before switching cameras')
            this.preferredCameraId = id
            // The choice outlives the session: the next launch returns to this body when it is attached.
            preferences.set({ chosenCameraId: id })
            if (this.connected) await this.disconnect()
        } catch (error) {
            this.showNotice(connectionFailureNotice(error, { asked: true }))
            throw error
        }
        return this.connect({ asked: true, cameraId: id, cameraName })
    },

    // ------------------------------------------------------ attached cameras

    async refreshAttachedCameras(): Promise<{ cameras: DiscoveredCamera[]; listed: boolean }> {
        let listed = true
        const devices = await Camera.discover().catch(() => ((listed = false), []))
        const requested = requestedCamera()
        const cameras = requested
            ? devices.filter(
                  device =>
                      device.vendorId === requested.vendorId &&
                      device.productId === requested.productId &&
                      (requested.serialNumber === undefined || device.serialNumber === requested.serialNumber)
              )
            : devices
        // A listing that failed says nothing about what is attached: the last good one stands.
        if (!listed) return { cameras, listed }
        const before = this.attachedCameras.map(cameraId).join()
        this.attachedCameras = cameras
        if (cameras.map(cameraId).join() !== before) this.broadcastState()
        return { cameras, listed }
    },

    attachedCameraList(): AttachedCamera[] {
        const held = this.connected && this.connectedCamera ? cameraId(this.connectedCamera) : null
        return this.attachedCameras.map(camera => {
            const id = cameraId(camera)
            const connected = id === held
            return {
                id,
                name: cameraDisplayName(camera, connected ? this.cameraInfo : null),
                serial: camera.serialNumber ?? null,
                connected,
                selectable: isDistinctCamera(camera, this.attachedCameras),
            }
        })
    },

    cameraSerial(): string | null {
        if (!this.connected) return null
        return this.connectedCamera?.serialNumber ?? this.cameraInfo?.serialNumber ?? null
    },

    // ---------------------------------------------------------------- notices

    showNotice(notice: NoticeText | null): void {
        this.connectionNotice = notice ? { ...notice, id: ++this.noticeCount } : null
        this.broadcastState()
    },

    dismissNotice(id: number): CameraState {
        if (this.connectionNotice?.id === id) this.showNotice(null)
        return this.getState()
    },

    connectionFailureContext(): ConnectionFailureContext {
        const target = this.connectTarget ?? this.connectedCamera
        if (!target) return {}
        return {
            make: VENDOR_NAMES[target.vendorId] ?? target.manufacturer?.trim() ?? null,
            supportedMake: KNOWN_CAMERA_VENDOR_IDS.has(target.vendorId),
        }
    },

    recoveryStarted(): void {
        this.lostWhileRecording = this.recording
        this.showNotice(recoveringNotice)
    },

    recoverySucceeded(): void {
        this.lostWhileRecording = false
        this.showNotice(recoveredNotice(this.detectedModel))
    },

    recoveryFailed(error: unknown): void {
        const wasRecording = this.lostWhileRecording
        this.lostWhileRecording = false
        this.showNotice(recoveryFailedNotice(error, { ...this.connectionFailureContext(), wasRecording }))
    },

    // --------------------------------------------------------------- hotplug

    /** Auto-connect when a camera of any make is plugged in; clean up when unplugged. */
    startAutoDetect(): void {
        void (async () => {
            try {
                const { usb } = await import('usb')
                usb.on('attach', device => {
                    const vendorId = device?.deviceDescriptor?.idVendor
                    if (!vendorId) return
                    // While a camera is held, only another camera is worth listing: a mouse or a drive changes nothing.
                    if (this.connected && !mayBeCamera(device)) return
                    const productId = device.deviceDescriptor.idProduct
                    void delay(HOTPLUG_CONNECT_DELAY_MS)
                        .then(() => this.cameraPluggedIn(vendorId, productId))
                        .catch(error => this.log('system', `Auto-connect failed: ${errorMessage(error)}`, 'error'))
                })
                usb.on('detach', device => {
                    const vendorId = device?.deviceDescriptor?.idVendor
                    if (!vendorId) return
                    void this.cameraUnplugged(vendorId, device.deviceDescriptor.idProduct).catch(() => {})
                })
            } catch (error) {
                this.log('system', `USB hotplug watch unavailable: ${errorMessage(error)}`, 'error')
            }
        })()
    },

    async cameraPluggedIn(vendorId: number, productId: number): Promise<void> {
        if (this.disposing) return
        const requested = requestedCamera()
        if (requested && (requested.vendorId !== vendorId || requested.productId !== productId)) return
        // Any device can be plugged in; only one with a PTP interface (any make) is a camera to open.
        const { cameras } = await this.refreshAttachedCameras()
        // A camera already held keeps the connection; the new body is only added to the list to choose from.
        if (this.connected || this.connectPromise) return
        const plugged = cameras.filter(camera => camera.vendorId === vendorId && camera.productId === productId)
        // The body just plugged in is the one to open (of two alike, the one Studio held last); after any other
        // device, a camera that is attached and not held is tried again.
        const camera = chooseCamera(plugged.length ? plugged : cameras, this.preferredCameraId, false)
        if (!camera) {
            // A Sony, Canon or Nikon that arrives as a disk is most likely a camera in the wrong USB mode: say so.
            const make = VENDOR_NAMES[vendorId]
            if (make && (await attachedAsDisks()).includes(make))
                this.showNotice(connectionFailureNotice(new ConnectionProblemError('none-found', 'No camera is connected'), { disks: [make] }))
            return
        }
        const cameraName = cameraDisplayName(camera)
        this.log('system', `${cameraName} is attached — connecting…`)
        await this.connect({ cameraId: cameraId(camera), cameraName })
    },

    async cameraUnplugged(vendorId: number, productId: number): Promise<void> {
        const held = this.connectedCamera
        const sameModel = held
            ? held.vendorId === vendorId && held.productId === productId
            : vendorId === this.detectedVendorId
        const wasListed = this.attachedCameras.some(camera => camera.vendorId === vendorId && camera.productId === productId)
        if (!sameModel && !wasListed) return
        const { cameras, listed } = await this.refreshAttachedCameras()
        if (!this.connected || !sameModel) return
        // With two bodies of one model attached, only the one Studio holds leaving ends its session.
        if (held && listed && cameras.some(camera => cameraId(camera) === cameraId(held))) return
        this.log('system', 'Camera unplugged', 'error')
        const wasRecording = this.recording
        await this.disconnect({ transportLost: true }).catch(() => {})
        if (!this.recoveryInProgress) this.showNotice(unpluggedNotice(wasRecording))
    },

    /**
     * While the camera is still reachable, an unconfirmed Stop keeps the connection so Stop stays
     * available. Once the transport is gone (unplugged, or Slate reports the session lost) there is
     * nothing left to stop or restore, so the session is torn down and a replug can reconnect.
     */
    async disconnect(options: { transportLost?: boolean } = {}): Promise<CameraState> {
        this.disconnecting = true
        try {
            await this.disconnectSession(options.transportLost === true)
        } finally {
            this.disconnecting = false
        }

        this.stopBatteryPolling()
        this.stopRecordingWatch()
        this.camera = null
        this.connected = false
        if (!this.recoveryInProgress) this.phase = 'idle'
        // A camera put away on purpose leaves nothing to explain.
        if (!this.recoveryInProgress && !options.transportLost) this.connectionNotice = null
        this.recording = false
        this.recordingState = 'idle'
        this.takeStartedHere = false
        this.battery = null
        this.controls = null
        // What the last body could do says nothing about the next: its buttons wait for a fresh capabilities read.
        this.actions = null
        this.card = null
        this.lens = null
        this.clock = null
        this.stopClockSync()
        this.lastCameraId = this.connectedCamera ? cameraId(this.connectedCamera) : null
        this.lastCameraName = this.detectedModel
        this.connectedCamera = null
        this.cameraInfo = null
        this.detectedVendorId = null
        this.detectedName = null
        this.detectedModel = null
        this.focusPointAvailable = false
        this.focusFramesKey = '[]'
        this.osdOverlay = false
        this.overlaySupported = false
        this.settings = { iso: null, shutterSpeed: null, aperture: null }
        this.log('system', 'Disconnected')
        this.broadcastState()
        return this.getState()
    },

    async disconnectSession(transportLost: boolean): Promise<void> {
        await this.stopLiveView().catch(() => {})
        // Only a take Studio started is Studio's to stop: one started on the camera itself keeps running.
        const ownTake = this.recording && this.takeStartedHere
        if (ownTake) {
            try {
                await this.stopRecording()
            } catch (error) {
                if (!transportLost && !requiresReconnect(error)) throw error
                transportLost = true
            }
        } else if (this.recording && !transportLost)
            this.log('system', 'The recording was started on the camera, so Studio leaves it running')
        if (transportLost && this.recording)
            this.log('system', 'Camera lost while recording; its recording and setup could not be confirmed', 'error')

        if (this.camera) {
            const camera = this.camera
            try {
                await this.enqueue(async () => {
                    if (!transportLost && this.recording && this.takeStartedHere)
                        throw new Error('Stop and confirm the recording before disconnecting')
                    await camera.disconnect()
                })
            } catch (error) {
                this.log('system', `Disconnect error: ${errorMessage(error)}`, 'error')
                if (!transportLost && this.recording && this.takeStartedHere) throw error
            }
        }
    },

    /**
     * Closes the camera before Studio exits. A connection still opening is waited for (it closes the camera
     * itself once it sees `disposing`): a USB handle left open at exit aborts Electron in libusb_close, and a
     * camera left mid-transaction stops answering until it is power-cycled.
     */
    async dispose(): Promise<void> {
        this.disposing = true
        await this.connectPromise?.catch(() => {})
        if (this.connected) await this.disconnect().catch(() => {})
    },
}
