/**
 * Fujifilm remote shooting over the body's own Wi-Fi, through the public Camera API, against a
 * simulated X100VI on loopback that answers as the real one did (firmware 1.32, 2026-12-10).
 */
import { CameraRefusedError, CameraUnsupportedError } from '@camera/errors'
import type { Camera } from '@camera/index'
import { fujifilmRemoteWhiteBalances } from '@vendors/fujifilm/remote-state'
import { vendorDriver } from '@tests/fixtures/vendor-driver'
import { simulateFujifilmBody, type SimulatedFujifilmBody } from '@tests/fixtures/fujifilm-wifi-body'
import { FujifilmCamera } from '@vendors/fujifilm/fujifilm-camera'
import { connectFujifilmWifiCamera } from '@vendors/fujifilm/wifi-camera'
import { afterEach, describe, expect, it } from 'vitest'

const SHUTTER = 0xd240
const MODE = 0x500e
const bodies: SimulatedFujifilmBody[] = []
const disconnects: Array<() => Promise<void>> = []

async function remote(dials: Record<number, number> = {}) {
    const body = await simulateFujifilmBody()
    bodies.push(body)
    body.dial(dials)
    const connection = await connectFujifilmWifiCamera({ address: '127.0.0.1', port: body.port, timeoutMilliseconds: 2_000 })
    disconnects.push(() => connection.camera.disconnect())
    return { body, ...connection }
}
const pause = (milliseconds: number) => new Promise(resolve => setTimeout(resolve, milliseconds))
/** The simulated body numbers each live view frame in a comment segment of its JPEG. */
const frameNumber = (jpeg: Uint8Array) => new DataView(jpeg.buffer, jpeg.byteOffset, jpeg.byteLength).getUint32(6, false)
const driverOf = (camera: Camera) => vendorDriver(camera, FujifilmCamera)
const sent = (body: SimulatedFujifilmBody, code: number) => body.commands.filter(command => command.code === code)

afterEach(async () => {
    for (const disconnect of disconnects.splice(0)) await disconnect().catch(() => undefined)
    for (const body of bodies.splice(0)) await body.close()
})

describe('Fujifilm Wi-Fi remote shooting', () => {
    it('opens session 1, asks for remote shooting with live view and reports the body', async () => {
        const { body, camera, model } = await remote()
        expect(model).toBe('X100VI')
        expect(sent(body, 0x1002)[0]?.parameters).toEqual([1])
        const writes = sent(body, 0x1016).map(command => command.parameters[0])
        expect(writes.slice(0, 3)).toEqual([0xdf00, 0xdf01, 0xdf2a])
        const order = body.commands.map(command => command.code)
        expect(order.indexOf(0x101c)).toBeGreaterThan(order.lastIndexOf(0x1016))
        expect(await camera.getInfo()).toMatchObject({ manufacturer: 'Fujifilm', model: 'X100VI', connection: 'wifi' })
    })

    it('refuses a body that started its Wi-Fi for something else, and an unpaired controller', async () => {
        const viewing = await simulateFujifilmBody({ state: 3 })
        const unpaired = await simulateFujifilmBody({ paired: false })
        bodies.push(viewing, unpaired)
        await expect(connectFujifilmWifiCamera({ address: '127.0.0.1', port: viewing.port, timeoutMilliseconds: 2_000 })).rejects.toThrow(
            /other than remote shooting \(state 3\)/
        )
        expect(sent(viewing, 0x101c)).toEqual([])
        await expect(connectFujifilmWifiCamera({ address: '127.0.0.1', port: unpaired.port, timeoutMilliseconds: 2_000 })).rejects.toThrow(/pair it first/)
    }, 15_000)

    it('reports exposure, look and focus mode with what the dials allow', async () => {
        const { body, camera } = await remote()
        const { controls, operations } = await camera.getCapabilities()
        expect(controls.exposureMode).toMatchObject({ value: 'Manual', writable: false })
        expect(controls.photoFormat).toMatchObject({ value: 'RAW+JPEG Fine', writable: false })
        expect(controls.jpegQuality).toMatchObject({ value: 'Fine', writable: false })
        // The shutter in use, by its own read: the body's state list does not carry it.
        expect(controls.shutterType).toMatchObject({ value: 'Mechanical', writable: false })
        body.dial({ 0xd243: 1 })
        expect((await camera.getCapabilities()).controls.shutterType).toMatchObject({ value: 'Electronic', writable: false })
        expect(controls.photoSize).toMatchObject({ value: 'Large', writable: false })
        expect(controls.aspectRatio).toMatchObject({ value: '3:2', writable: false })
        expect(controls.shutterSpeed).toMatchObject({ value: '1/125', writable: true })
        expect(controls.aperture).toMatchObject({ value: 'f/2', writable: true })
        expect(controls.iso).toMatchObject({ value: 'ISO 6400', writable: true })
        expect(controls.whiteBalance).toMatchObject({ value: 'Auto', writable: true })
        expect(controls.pictureStyle).toMatchObject({ value: 'Provia / Standard', writable: true })
        expect(controls.pictureStyle?.allowedValues).toHaveLength(20)
        expect(controls.focusMode).toMatchObject({ value: 'AF-S', writable: false })
        // Manual exposure has no compensation: the body leaves it out of its state.
        expect(controls.exposureCompensation).toBeUndefined()
        for (const name of ['takePhoto', 'autofocus', 'setFocusPoint', 'resetFocusPoint', 'getBattery'] as const)
            expect(operations?.[name]).toMatchObject({ supported: true })
        expect(operations?.getLiveViewFrame).toMatchObject({ supported: true, options: { overlay: { supported: false } } })
        expect(operations?.listMedia?.supported).toBe(true)
    })

    it('steps the shutter to the asked speed and puts it back when the speed lies between two steps', async () => {
        const { body, camera } = await remote()
        expect((await camera.setControl('shutterSpeed', '1/200')).value).toBe('1/200')
        expect(sent(body, 0x902c).map(command => command.parameters[0])).toEqual([1, 1])
        await expect(camera.setControl('shutterSpeed', '1/90')).rejects.toThrow(/1\/90 is between two of the camera's steps, 1\/100 and 1\/80/)
        expect(body.value(SHUTTER)).toBe((0x80000000 + 200_000) >>> 0)
    })

    it('steps the aperture ring and the exposure compensation', async () => {
        const { body, camera } = await remote({ [MODE]: 3 })
        expect((await camera.setControl('aperture', 'f/2.8')).value).toBe('f/2.8')
        expect(sent(body, 0x902d)).toHaveLength(3)
        expect((await camera.setControl('exposureCompensation', '+0.7')).value).toBe('+0.7')
        expect(sent(body, 0x902e).map(command => command.parameters[0])).toEqual([1, 1])
    })

    it('does not step a shutter the body sets itself', async () => {
        const { body, camera } = await remote({ [MODE]: 3 })
        expect((await camera.getCapabilities()).controls.shutterSpeed).toMatchObject({ writable: false })
        await expect(camera.setControl('shutterSpeed', '1/200')).rejects.toThrow(/the camera picks the shutter speed in Aperture priority/)
        expect(sent(body, 0x902c)).toEqual([])
    })

    it('writes sensitivity, white balance and film simulation as the values the body listed', async () => {
        const { body, camera } = await remote()
        expect((await camera.setControl('iso', 'ISO 800')).value).toBe('ISO 800')
        expect(body.value(0xd02a)).toBe(800)
        expect((await camera.setControl('whiteBalance', 'Daylight')).value).toBe('Daylight')
        expect(body.value(0x5005)).toBe(4)
        expect((await camera.setControl('pictureStyle', 'Classic Chrome')).value).toBe('Classic Chrome')
        expect(body.value(0xd001)).toBe(11)
    })

    it('takes a photo, reads the preview, and names the file by asking the same session for image viewing', async () => {
        const { body, camera } = await remote()
        const photo = await camera.takePhoto()
        expect(photo).toMatchObject({ destination: 'card', name: 'DSCF1001.JPG', sizeBytes: 5 })
        expect(body.photos).toBe(1)
        expect(sent(body, 0x9022)).toHaveLength(1)
        // Open capture is ended only once the body has saved, then viewing is asked for and the file described.
        const after = body.commands.slice(body.commands.findIndex(command => command.code === 0x9022) + 1)
        const ended = after.findIndex(command => command.code === 0x1018)
        const asked = after.findIndex(command => command.code === 0x1016 && command.parameters[0] === 0xdf01)
        expect(ended).toBeGreaterThanOrEqual(0)
        expect(asked).toBeGreaterThan(ended)
        expect(after.findIndex(command => command.code === 0x1008)).toBeGreaterThan(asked)
        expect(body.value(0xdf01)).toBe(20)
    })

    it('answers its settings from what it read while the session is viewing the card', async () => {
        const { body, camera } = await remote()
        await camera.takePhoto()
        expect(body.value(0xdf01)).toBe(20)
        const descriptorReads = sent(body, 0x902b).length
        // The body never answers the descriptor read in viewing: asking would cost the whole timeout.
        expect((await camera.getCapabilities()).controls.iso).toMatchObject({ writable: true })
        expect(sent(body, 0x902b)).toHaveLength(descriptorReads)
        expect(body.value(0xdf01)).toBe(20)
    })

    it('returns the newest whole frame when the stream stops part-way through the next', async () => {
        const { body, camera } = await remote()
        // Whole frames queue unread, then the stream stops inside one.
        await pause(60)
        body.liveViewPaused = true
        await pause(60)
        expect(body.wholeFrames).toBeGreaterThan(2)
        expect(frameNumber((await camera.getLiveViewFrame()).jpeg)).toBe(body.wholeFrames)
    })

    it('finds the next frame after a stream that stopped part-way before the card was read', async () => {
        const { body, camera } = await remote()
        body.liveViewPaused = true
        await pause(60)
        await camera.listMedia()
        const stopped = body.wholeFrames
        body.liveViewPaused = false
        const first = frameNumber((await camera.getLiveViewFrame()).jpeg)
        expect(first).toBeGreaterThan(stopped)
        await pause(40)
        expect(frameNumber((await camera.getLiveViewFrame()).jpeg)).toBeGreaterThan(first)
    })

    it('runs one operation at a time, so a poll never lands inside the switch another is making', async () => {
        const { body, camera } = await remote()
        const [photo] = await Promise.all([
            camera.takePhoto(),
            camera.getLiveViewFrame(),
            camera.listMedia(),
            camera.getLiveViewFrame(),
            camera.getCardStatus(),
            camera.getRecordingState(),
        ])
        expect(photo).toMatchObject({ name: 'DSCF1001.JPG' })
        expect(body.misdirected).toEqual([])
    })

    it('stops at a switch the body does not finish, until a reconnect', async () => {
        const { body, camera } = await remote()
        body.unanswered.add(0x1018)
        await expect(camera.listMedia()).rejects.toThrow()
        body.unanswered.clear()
        await expect(camera.getLiveViewFrame()).rejects.toThrow(/reconnect/)
        await expect(camera.takePhoto()).rejects.toThrow(/reconnect/)
        expect(body.photos).toBe(0)
        // The reconnect the refusal asks for is a new session, which starts clean.
        await camera.disconnect()
        await camera.connect()
        expect((await camera.getLiveViewFrame()).jpeg.length).toBeGreaterThan(0)
        expect((await camera.takePhoto()).name).toMatch(/\.JPG$/)
        expect(body.photos).toBe(1)
    })

    it('stops a clip it started before the session ends, since no later session could', async () => {
        const { body, camera } = await remote()
        await camera.startRecording()
        await camera.disconnect()
        const sent = body.commands.map(command => command.code)
        expect(sent.indexOf(0x9021)).toBeGreaterThan(sent.indexOf(0x9020))
        expect(sent.indexOf(0x1018)).toBeGreaterThan(sent.indexOf(0x9021))
        expect(body.clips).toBe(1)
    })

    it('reports a camera that switched off as disconnected, and works again after a connect', async () => {
        const { body, camera } = await remote()
        body.powerOff()
        // The controller learns of the closed sockets a moment later, as it would over the air.
        await new Promise(resolve => setTimeout(resolve, 50))
        await expect(camera.getLiveViewFrame()).rejects.toThrow(/closed|failed/)
        await expect(camera.takePhoto()).rejects.toThrow()
        expect(body.photos).toBe(0)
        await camera.connect()
        expect((await camera.getLiveViewFrame()).jpeg.length).toBeGreaterThan(0)
        expect((await camera.takePhoto()).name).toMatch(/\.JPG$/)
    })

    it('says a disconnected camera is disconnected, not that live view needs Wi-Fi', async () => {
        const { camera } = await remote()
        await camera.disconnect()
        await expect(camera.getLiveViewFrame()).rejects.toThrow(/not connected/)
    })

    it('recovers without closing the session, since the body\'s Wi-Fi ends with it', async () => {
        const { body, camera } = await remote()
        const report = await camera.recover({ stepTimeoutMilliseconds: 1_500, waitForDeviceMilliseconds: 1_500 })
        expect(report).toMatchObject({ recovered: true, needsPhysicalAction: false, identity: { model: 'X100VI' } })
        // No session was opened or closed, twice over, and the same session goes on.
        expect((await camera.recover({ stepTimeoutMilliseconds: 1_500 })).recovered).toBe(true)
        expect(sent(body, 0x1003)).toHaveLength(0)
        expect(sent(body, 0x1002)).toHaveLength(1)
        await camera.connect()
        expect(sent(body, 0x1002)).toHaveLength(1)
        expect((await camera.getLiveViewFrame()).jpeg.length).toBeGreaterThan(0)
    })

    it('reports a body that no longer answers as needing its Wi-Fi woken again', async () => {
        const { body, camera } = await remote()
        body.unanswered.add(0x1015)
        const report = await camera.recover({ stepTimeoutMilliseconds: 400 })
        expect(report).toMatchObject({ recovered: false, needsPhysicalAction: true })
        expect(report.steps[0]?.detail).toMatch(/Bluetooth/)
    })

    it('finishes a start that is still waiting for its answer before the session ends, and stops that clip', async () => {
        const { body, camera } = await remote()
        await camera.setControl('photoVideoMode', 'video')
        body.late.set(0x9020, 400)
        const start = camera.startRecording()
        await pause(100)
        await camera.disconnect()
        await start
        expect(sent(body, 0x9021)).toHaveLength(1)
        expect(body.clips).toBe(1)
    })

    it('finds live view again after the stream stopped part-way during a clip, on the one socket the body gives', async () => {
        const { body, camera } = await remote()
        await camera.startRecording()
        await camera.getLiveViewFrame()
        body.liveViewPaused = true
        await pause(60)
        await camera.getLiveViewFrame().catch(() => undefined)
        body.liveViewPaused = false
        await pause(100)
        // Whatever the first reads after the pause make of the cut frame, the stream is found again.
        let frames = 0
        for (let attempt = 0; attempt < 4; attempt += 1) frames += await camera.getLiveViewFrame().then(() => 1, () => 0)
        expect(frames).toBeGreaterThanOrEqual(2)
        await camera.stopRecording()
    })

    it('keeps the session when a megabyte answer comes after its timeout', async () => {
        const bytes = new Uint8Array(100_000)
        bytes.set([0xff, 0xd8])
        const body = await simulateFujifilmBody({ files: [{ handle: 1, name: 'DSCF0001.MOV', format: 0x300d, bytes }] })
        bodies.push(body)
        const { camera } = await connectFujifilmWifiCamera({ address: '127.0.0.1', port: body.port, timeoutMilliseconds: 1_000 })
        disconnects.push(() => camera.disconnect())
        const [item] = await camera.listMedia()
        // During the third read, earlier replies arrive about 400 and 800 ms in. Neither may
        // restart its one-second timeout and let the third late reply through at 1,400 ms.
        body.late.set(0x101b, [2_400, 1_800, 1_400])
        // Every attempt at the chunk comes late, so the download fails once they are used up.
        await expect(camera.downloadMedia(item.id)).rejects.toThrow()
        expect(sent(body, 0x101b)).toHaveLength(3)
        body.late.clear()
        await pause(2_000)
        // The late chunks are dropped by their transaction ids; the next command and live view go on.
        await camera.setIso('ISO 800')
        expect((await camera.getLiveViewFrame()).jpeg.length).toBeGreaterThan(0)
    }, 20_000)

    it('holds the next release back while the body has not reported the last photo saved', async () => {
        const { body, camera } = await remote()
        const driver = driverOf(camera)
        driver.saveTimeoutMs = 300
        driver.saveHoldMs = 1_500
        body.neverSaves = true
        await expect(camera.takePhoto()).rejects.toThrow(/did not report it saved/)
        const second = camera.takePhoto().catch(() => undefined)
        await pause(500)
        expect(sent(body, 0x100e)).toHaveLength(1)
        await second
        expect(sent(body, 0x100e)).toHaveLength(2)
    })

    it('opens the event channel again on a connect after the body closed it', async () => {
        const { body, camera } = await remote()
        body.endEvents()
        await pause(50)
        await expect(camera.takePhoto()).rejects.toThrow(/event channel/)
        await camera.connect()
        expect((await camera.takePhoto()).name).toMatch(/^DSCF/)
    })

    it('reads and writes movie mode\'s own sensitivity, and leaves the stills Auto as it was', async () => {
        const { body, camera } = await remote({ 0xd02a: 0x80003200 })
        // As the body does it: the state list holds only what changed since it was last read.
        body.changesOnly = true
        expect((await camera.getCapabilities()).controls.iso?.allowedValues).toContain('Auto')
        await camera.setControl('iso', 'ISO 800')
        const stills = (await camera.getCapabilities()).controls.iso
        await camera.setControl('photoVideoMode', 'video')
        const movie = (await camera.getCapabilities()).controls.iso
        expect(movie).toMatchObject({ value: 'Auto', writable: true, source: { name: 'FujiRemoteMovieISO' } })
        expect(movie?.allowedValues).toHaveLength(23)
        expect(movie?.allowedValues).toContain('ISO 25600 (extended)')
        await camera.setControl('iso', 'ISO 1600')
        expect(body.value(0xd02a)).toBe(800)
        expect((await camera.getCapabilities()).controls.iso?.value).toBe('ISO 1600')
        await camera.setControl('photoVideoMode', 'photo')
        // The stills list still offers its own Auto, not movie mode's marker.
        const back = (await camera.getCapabilities()).controls.iso
        expect(back).toMatchObject({ value: 'ISO 800', allowedValues: stills?.allowedValues })
        expect(back?.allowedValues).toContain('Auto')
    })

    it('lets a session go on after the body refuses to stop a clip whose start it never answered', async () => {
        const { body, camera } = await remote()
        body.unanswered.add(0x9020)
        await expect(camera.startRecording()).rejects.toThrow()
        body.refused.set(0x9021, 0x2002)
        await expect(camera.stopRecording()).rejects.toThrow()
        body.refused.clear()
        body.unanswered.clear()
        // The doubt is over: the session is not held to a clip that does not exist.
        expect((await camera.takePhoto()).name).toMatch(/^DSCF/)
    })

    it('says the recorder is unknown after a stop the body did not answer', async () => {
        const { body, camera } = await remote()
        await camera.startRecording()
        body.unanswered.add(0x9021)
        await expect(camera.stopRecording()).rejects.toThrow(/may still be recording/)
        expect(await camera.getRecordingState()).toBe('unknown')
        body.unanswered.clear()
        await camera.stopRecording()
        expect(await camera.getRecordingState()).toBe('idle')
    })

    it('stops at a return to shooting the body does not finish, until a reconnect', async () => {
        const { body, camera } = await remote()
        await camera.listMedia()
        body.unanswered.add(0x101c)
        await expect(camera.getLiveViewFrame()).rejects.toThrow()
        body.unanswered.clear()
        await expect(camera.getLiveViewFrame()).rejects.toThrow(/reconnect/)
    })

    it('gives no card counts while viewing the card in a session that only ever saw movie mode', async () => {
        const { camera } = await remote({ 0xd246: 1 })
        await camera.listMedia()
        expect((await camera.getCardStatus())[0]).not.toHaveProperty('photosRemaining', 293)
    })

    it('names no file for a photo the body never reports saved', async () => {
        const { body, camera } = await remote()
        driverOf(camera).saveTimeoutMs = 300
        body.neverSaves = true
        await expect(camera.takePhoto()).rejects.toThrow(/did not report it saved/)
        expect(body.photos).toBe(1)
        expect(sent(body, 0x1018)).toHaveLength(0)
    })

    it('names no file when the card lists none newer than before the photo', async () => {
        const { body, camera } = await remote()
        await camera.takePhoto()
        driverOf(camera).listingSettleMs = 600
        body.hidesNewFiles = true
        await expect(camera.takePhoto()).rejects.toThrow(/lists no new file/)
        expect(body.photos).toBe(2)
    })

    it('releases nothing once the body has closed its event channel: a photo could not be confirmed', async () => {
        const { body, camera } = await remote()
        body.endEvents()
        await pause(50)
        await expect(camera.takePhoto()).rejects.toThrow(/event channel/)
        expect(body.photos).toBe(0)
    })

    it('leaves no event wait armed after a release the body refuses', async () => {
        const { body, camera } = await remote()
        body.refused.set(0x100e, 0x2019)
        await expect(camera.takePhoto()).rejects.toThrow()
        expect(driverOf(camera).armedEventWaits).toBe(0)
    })

    it('keeps the session and Stop when a start is answered too late', async () => {
        const { body, camera } = await remote()
        body.late.set(0x9020, 2_400)
        await expect(camera.startRecording()).rejects.toThrow(/may be recording/)
        // Nothing says whether the clip began, so the state is not claimed either way.
        expect(await camera.getRecordingState()).toBe('unknown')
        body.late.clear()
        // The start's late OK arrives during or after the stop, and is not taken for a later answer.
        await camera.stopRecording()
        await pause(500)
        expect(body.clips).toBe(1)
        expect(await camera.getRecordingState()).toBe('idle')
        expect(frameNumber((await camera.getLiveViewFrame()).jpeg)).toBeGreaterThan(0)
    }, 15_000)

    it('writes stills before a photo when the body has not repeated its program since movie mode', async () => {
        const { body, camera } = await remote()
        body.changesOnly = true
        await camera.startRecording()
        await camera.stopRecording()
        await camera.listMedia()
        // Back in shooting the body repeats nothing it already reported: what was read before stands.
        await camera.getLiveViewFrame()
        const { controls } = await camera.getCapabilities()
        expect(controls.photoVideoMode).toMatchObject({ value: 'video' })
        expect(controls.whiteBalance?.value).toBe('Auto')
        await camera.takePhoto({ destination: 'card' })
        expect(body.value(0xd246)).toBe(0)
        expect(body.photos).toBe(1)
    }, 15_000)

    it('goes back to remote shooting for the next frame, setting or photo', async () => {
        const { body, camera } = await remote()
        await camera.takePhoto()
        expect((await camera.getLiveViewFrame()).jpeg.slice(0, 2)).toEqual(Uint8Array.from([0xff, 0xd8]))
        expect(body.value(0xdf01)).toBe(22)
        expect(sent(body, 0x101c)).toHaveLength(2)
        expect(await camera.takePhoto()).toMatchObject({ name: 'DSCF1002.JPG' })
        await camera.setIso('ISO 800')
        expect(body.value(0xdf01)).toBe(22)
        expect(body.value(0xd02a)).toBe(800)
    })

    it('gives the photo to the computer when asked', async () => {
        const { body, camera } = await remote()
        const photo = await camera.takePhoto({ destination: 'computer' })
        expect(photo.data).toEqual(Uint8Array.from([0xff, 0xd8, 1, 0xff, 0xd9]))
        expect(photo.name).toBe('DSCF1001.JPG')
        expect(body.photos).toBe(1)
    })

    it('keeps settings, battery and card counts answerable while the session views', async () => {
        const { body, camera } = await remote()
        expect((await camera.getCardStatus())[0]).toMatchObject({ photosRemaining: 283 })
        await camera.takePhoto()
        expect(body.value(0xdf01)).toBe(20)
        const before = body.commands.length
        expect((await camera.getCapabilities()).controls.iso).toMatchObject({ value: 'ISO 6400' })
        expect(await camera.getBattery()).toMatchObject({ level: 'medium' })
        // One fewer than before the photo: the count was read again before shooting was left.
        expect((await camera.getCardStatus())[0]).toMatchObject({ photosRemaining: 282 })
        expect(body.value(0xdf01)).toBe(20)
        expect(body.commands.slice(before).some(command => command.code === 0x101c)).toBe(false)
    })

    it('says idle only where no clip can be running: stills, or a movie mode it set itself', async () => {
        const { body, camera } = await remote()
        expect(await camera.getRecordingState()).toBe('idle')
        // Movie mode the driver did not ask for may hold a clip the body began on its own.
        body.dial({ 0xd246: 1 })
        expect(await camera.getRecordingState()).toBe('unknown')
    })

    it('returns a live view frame through its JPEG end marker, without what the body pads after it', async () => {
        const { body, camera } = await remote()
        body.liveViewPadding = 40
        await pause(60)
        let frame = await camera.getLiveViewFrame()
        for (let read = 0; read < 20 && frame.jpeg.length !== 12; read++) frame = await camera.getLiveViewFrame()
        expect(frame.jpeg).toHaveLength(12)
        expect([...frame.jpeg.subarray(-2)]).toEqual([0xff, 0xd9])
    })

    it('keeps the event channel through an event longer than a kilobyte', async () => {
        const { body, camera } = await remote()
        body.longEvent(400)
        await pause(50)
        // The release waits on events: a channel the long one broke would leave the photo unconfirmed.
        expect(await camera.takePhoto()).toMatchObject({ name: 'DSCF1001.JPG' })
    })

    it('focuses at the AF point, moves it to the cell asked for and lets the hold go', async () => {
        const { body, camera } = await remote()
        expect(await camera.autofocus()).toBe('acquired')
        expect(sent(body, 0x9026)[0]?.parameters).toEqual([0x03020706])
        await camera.setFocusPoint(0.5, 0.5)
        expect(body.value(0xd17c)).toBe(0x03020705)
        await camera.setFocusPoint(0, 0, { autofocus: false })
        expect(body.value(0xd17c)).toBe(0x03020101)
        await camera.resetFocusPoint()
        expect(body.value(0xd17c)).toBe(0x03020705)
        expect(sent(body, 0x9027)).toHaveLength(4)
        expect(body.value(0xd209)).toBe(0)
    })

    it('refuses to focus with the focus switch on manual', async () => {
        const { body, camera } = await remote({ 0x500a: 1 })
        await expect(camera.autofocus()).rejects.toThrow(/manual focus/)
        expect(sent(body, 0x9026)).toEqual([])
    })

    it('reports the battery as bars', async () => {
        const { camera } = await remote()
        expect(await camera.getBattery()).toMatchObject({ level: 'medium', powerSource: 'battery' })
    })

    it('records in movie mode it sets itself, and goes back to stills for a photo', async () => {
        const { body, camera } = await remote()
        expect((await camera.getCapabilities()).controls.photoVideoMode).toMatchObject({ value: 'photo', writable: true })
        await camera.startRecording()
        expect(body.value(0xd246)).toBe(1)
        // Two zero parameters: with none the body answers OK and records nothing.
        expect(sent(body, 0x9020)).toEqual([{ code: 0x9020, parameters: [0, 0] }])
        expect(body.photos).toBe(0)
        expect(await camera.getRecordingState()).toBe('recording')
        await camera.stopRecording()
        expect(body.clips).toBe(1)
        expect(await camera.getRecordingState()).toBe('idle')
        await camera.takePhoto({ destination: 'card' })
        expect(body.value(0xd246)).toBe(0)
        expect(body.photos).toBe(1)
        expect(sent(body, 0x9020)).toHaveLength(1)
    })

    it('sets the flash and the self-timer, and counts what the card still holds', async () => {
        const { body, camera } = await remote()
        const { controls } = await camera.getCapabilities()
        expect(controls.flashMode).toMatchObject({ value: 'On', writable: true })
        expect(controls.driveMode).toMatchObject({ value: 'Single', writable: true })
        await camera.setControl('flashMode', 'Off')
        expect(body.value(0x500c)).toBe(0x8009)
        await camera.setControl('driveMode', 'Self-timer 2 s')
        expect(body.value(0x5012)).toBe(2)
        expect(await camera.getCardStatus()).toEqual([expect.objectContaining({ slot: 1, state: 'ready', photosRemaining: 283 })])
    })

    it('keeps the stills counts through a recording started before the card was ever asked about', async () => {
        const { camera } = await remote()
        await camera.startRecording()
        expect(await camera.getCardStatus()).toEqual([expect.objectContaining({ photosRemaining: 283, recordingSecondsRemaining: 1218 })])
        await camera.stopRecording()
    })

    it('gives no card counts in a movie mode it found the session in', async () => {
        const { camera } = await remote({ 0xd246: 1 })
        const [card] = await camera.getCardStatus()
        expect(card).not.toHaveProperty('photosRemaining')
        expect(card).not.toHaveProperty('recordingSecondsRemaining')
    })

    it('keeps the stills counts and drops the exposure program while the session is in movie mode', async () => {
        const { camera } = await remote()
        await camera.getCardStatus()
        await camera.setControl('photoVideoMode', 'video')
        const movie = (await camera.getCapabilities()).controls
        expect(movie.photoVideoMode).toMatchObject({ value: 'video' })
        expect(movie.exposureMode).toBeUndefined()
        expect(movie.photoFormat).toBeUndefined()
        expect(movie.jpegQuality).toBeUndefined()
        expect(movie.shutterType).toBeUndefined()
        expect(movie.photoSize).toBeUndefined()
        expect(movie.aspectRatio).toBeUndefined()
        expect(await camera.getCardStatus()).toEqual([expect.objectContaining({ photosRemaining: 283, recordingSecondsRemaining: 1218 })])
        expect(await camera.setControl('photoVideoMode', 'photo')).toMatchObject({ value: 'photo' })
    })

    it('reports overheating from the fault word: hot at the shutdown warning, normal with none, no answer otherwise', async () => {
        expect(await (await remote()).camera.getOverheating()).toEqual({ level: 'normal' })
        expect(await (await remote({ 0xd21b: 14 })).camera.getOverheating()).toEqual({ level: 'hot' })
        await expect((await remote({ 0xd21b: 0x3000 })).camera.getOverheating()).rejects.toBeInstanceOf(CameraUnsupportedError)
    })

    it('raises mediaAdded once the body reports the photo saved, and nothing after unsubscribing', async () => {
        const { camera } = await remote()
        let added = 0
        const count = () => void added++
        camera.on('mediaAdded', count)
        await camera.takePhoto({ destination: 'card' })
        expect(added).toBe(1)
        camera.off('mediaAdded', count)
        await camera.takePhoto({ destination: 'card' })
        expect(added).toBe(1)
    })

    it('a saved photo is mediaAdded only: it is not a lost camera, nor any other status event', async () => {
        const { camera } = await remote()
        const raised: string[] = []
        for (const event of ['disconnected', 'recordingChanged', 'batteryChanged', 'cardChanged'] as const)
            camera.on(event, () => void raised.push(event))
        await camera.takePhoto({ destination: 'card' })
        expect(raised).toEqual([])
    })

    it('keeps one settings poll when the last listener leaves and another arrives during a read', async () => {
        const { body, camera } = await remote()
        const driver = driverOf(camera)
        const reads = () => body.commands.filter(command => command.code === 0x1015 && command.parameters[0] === 0xd212).length
        // The poll's read takes 400 ms; the listeners are swapped while it is on the wire.
        body.late.set(0x1015, 400)
        let stop = driver.subscribe('settingsChanged', () => {})
        await new Promise(resolve => setTimeout(resolve, 1_200))
        stop()
        stop = driver.subscribe('settingsChanged', () => {})
        await new Promise(resolve => setTimeout(resolve, 400))
        const before = reads()
        await new Promise(resolve => setTimeout(resolve, 4_200))
        // One loop: a read every 1.4 s. Two loops read twice as often.
        expect(reads() - before).toBeLessThanOrEqual(4)
        stop()
        await new Promise(resolve => setTimeout(resolve, 600))
        const after = reads()
        await new Promise(resolve => setTimeout(resolve, 1_600))
        expect(reads()).toBe(after)
    }, 15_000)

    it('tells one settingsChanged for a stepped write, and drops its listeners when the session closes', async () => {
        const { camera } = await remote()
        const driver = driverOf(camera)
        let changes = 0
        driver.subscribe('settingsChanged', () => { changes += 1 })
        // 1/125 to 1/500 is six steps of the dial.
        expect((await camera.setControl('shutterSpeed', '1/500')).value).toBe('1/500')
        expect(changes).toBe(1)
        await camera.disconnect()
        expect(driver['settingsHandlers'].size).toBe(0)
        expect(driver['settingsPoll']).toBeUndefined()
    })

    it('keeps its settingsChanged listeners through a failed recover, and tells them again once connected', async () => {
        const { body, camera } = await remote()
        let told = 0
        camera.on('settingsChanged', () => {
            told++
        })
        body.unanswered.add(0x1015)
        expect((await camera.recover({ stepTimeoutMilliseconds: 400 })).recovered).toBe(false)
        body.unanswered.delete(0x1015)
        await camera.connect()
        await camera.getCapabilities()
        body.dial({ 0x5005: 4 })
        await camera.getCapabilities()
        expect(told).toBe(1)
    })

    it('reports its other settings when the body never answers the shutter type read', async () => {
        const { body, camera } = await remote()
        body.silentProperties.add(0xd243)
        const { controls } = await camera.getCapabilities()
        expect(controls.shutterType).toBeUndefined()
        expect(controls.whiteBalance?.value).toBe('Auto')
    }, 30_000)

    it('keeps reading settings and telling other listeners when a settingsChanged listener throws', async () => {
        const { body, camera } = await remote()
        let told = 0
        camera.on('settingsChanged', () => {
            throw new Error('listener failed')
        })
        camera.on('settingsChanged', () => {
            told++
        })
        await camera.getCapabilities()
        body.dial({ 0x5005: 4 })
        await expect(camera.getCapabilities()).resolves.toBeDefined()
        expect(told).toBe(1)
    })

    it('raises settingsChanged when a setting moves on the body, not for the card or battery counts, and stops reading with the last listener', async () => {
        const { body, camera } = await remote()
        const reads = () => body.commands.filter(command => command.code === 0x1015 && command.parameters[0] === 0xd212).length
        const idle = reads()
        await new Promise(resolve => setTimeout(resolve, 1_300))
        // Nobody listens: nothing is read.
        expect(reads()).toBe(idle)
        let changes = 0
        const count = () => void changes++
        camera.on('settingsChanged', count)
        await new Promise(resolve => setTimeout(resolve, 1_300))
        expect(reads()).toBeGreaterThan(idle)
        expect(changes).toBe(0)
        // The dial on the body: white balance to Daylight.
        body.dial({ 0x5005: 4 })
        await new Promise(resolve => setTimeout(resolve, 1_300))
        expect(changes).toBe(1)
        // A frame used and the battery dropping are not settings.
        body.dial({ 0xd229: 7, 0xd242: 2 })
        await new Promise(resolve => setTimeout(resolve, 1_300))
        expect(changes).toBe(1)
        // A change Slate reads for another reason is still a change.
        body.dial({ 0x5005: 2 })
        await camera.getCapabilities()
        await new Promise(resolve => setTimeout(resolve, 20))
        expect(changes).toBe(2)
        camera.off('settingsChanged', count)
        // A read already on its way when the last listener left may still land: count from after it has.
        await new Promise(resolve => setTimeout(resolve, 1_300))
        const stopped = reads()
        await new Promise(resolve => setTimeout(resolve, 2_300))
        expect(reads()).toBe(stopped)
    }, 20_000)

    it('reports no photo size for a size code nobody has named', async () => {
        const { camera } = await remote({ 0xd241: 37 })
        const { controls } = await camera.getCapabilities()
        expect(controls.photoSize).toBeUndefined()
        expect(controls.aspectRatio).toBeUndefined()
        expect(controls.photoFormat).toMatchObject({ value: 'RAW+JPEG Fine' })
    })

    it('reads the card in a shooting session by asking for image viewing, and refuses that while recording', async () => {
        const { body, camera } = await remote()
        expect(await camera.listMedia()).toEqual([])
        expect(body.value(0xdf01)).toBe(20)
        await camera.startRecording()
        expect(body.value(0xdf01)).toBe(22)
        await expect(camera.listMedia()).rejects.toBeInstanceOf(CameraRefusedError)
        await camera.stopRecording()
    })
})

describe('Fujifilm Wi-Fi image viewing', () => {
    // Three quarter-megabyte chunks, the last one short: enough to show the chunking, and quick on a slow runner.
    const clip = Uint8Array.from({ length: 600_000 }, (_, index) => index % 251)
    /** Compared as bytes: a deep comparison of arrays this long takes seconds. */
    const sameBytes = (bytes: Uint8Array) => Buffer.compare(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), Buffer.from(clip.buffer, clip.byteOffset, clip.byteLength)) === 0
    const files = [
        { handle: 2, name: 'DSCF0542.JPG', format: 0x3801, bytes: Uint8Array.from([0xff, 0xd8, 1, 2, 3, 0xff, 0xd9]) },
        { handle: 3, name: 'DSCF0543.MOV', format: 0x300d, bytes: clip },
    ]
    async function viewing() {
        const body = await simulateFujifilmBody({ files })
        bodies.push(body)
        const connection = await connectFujifilmWifiCamera({ address: '127.0.0.1', port: body.port, timeoutMilliseconds: 2_000, purpose: 'viewing' })
        disconnects.push(() => connection.camera.disconnect())
        return { body, ...connection }
    }

    it('asks for image viewing with the whole opening sequence and never opens capture', async () => {
        const { body } = await viewing()
        expect(sent(body, 0x1016).map(command => command.parameters[0])).toEqual([0xdf01, 0xdf28, 0xd226, 0xd227, 0xd226, 0xd227])
        expect(body.value(0xdf01)).toBe(20)
        const order = body.commands.map(command => command.code).filter(code => code >= 0x9050)
        expect(order).toEqual([0x9054, 0x9055, 0x9050, 0x9053])
        expect(sent(body, 0x101c)).toEqual([])
    })

    it('lists the card from the handle list, without the listing operations the body ignores', async () => {
        const { body, camera } = await viewing()
        const media = await camera.listMedia()
        expect(media.map(item => [item.name, item.kind, item.sizeBytes])).toEqual(
            expect.arrayContaining([
                ['DSCF0542.JPG', 'photo', 7],
                ['DSCF0543.MOV', 'clip', clip.length],
            ])
        )
        expect(media).toHaveLength(2)
        for (const code of [0x1004, 0x1005, 0x1007]) expect(sent(body, code)).toEqual([])
    })

    it('downloads a clip whole in quarter-megabyte chunks, and a thumbnail', async () => {
        const { body, camera } = await viewing()
        const item = (await camera.listMedia()).find(candidate => candidate.name === 'DSCF0543.MOV')
        if (!item) throw new Error('the clip is not listed')
        const bytes = await camera.downloadMedia(item.id)
        expect(bytes).toHaveLength(clip.length)
        expect(sameBytes(bytes)).toBe(true)
        // A quarter megabyte a chunk: a megabyte outlasted the timeout when the body's Wi-Fi slowed.
        const chunk = 262_144
        const chunks = sent(body, 0x101b).map(command => command.parameters)
        expect(chunks).toHaveLength(Math.ceil(clip.length / chunk))
        expect(chunks.slice(0, 2)).toEqual([[3, 0, chunk], [3, chunk, chunk]])
        expect(chunks.at(-1)).toEqual([3, chunk * (chunks.length - 1), clip.length - chunk * (chunks.length - 1)])
        const preview = await camera.getMediaPreview(item.id, item.previews[0])
        expect([...preview.subarray(0, 2)]).toEqual([0xff, 0xd8])
    })

    it('opens capture when a session that began in viewing is asked to shoot', async () => {
        const { body, camera } = await viewing()
        expect(sent(body, 0x101c)).toEqual([])
        expect((await camera.getLiveViewFrame()).jpeg.slice(0, 2)).toEqual(Uint8Array.from([0xff, 0xd8]))
        expect(sent(body, 0x101c)).toHaveLength(1)
        expect(await camera.takePhoto()).toMatchObject({ name: 'DSCF1004.JPG' })
        expect(body.photos).toBe(1)
    })
    it('names the Wi-Fi white balances as the X100VI recorded them in its own files, not by the USB table', async () => {
        const { body, camera } = await remote()
        const whiteBalance = (await camera.getCapabilities()).controls.whiteBalance
        expect(whiteBalance?.allowedValues?.slice(-5)).toEqual(['Underwater', 'Color Temperature', 'Custom 1', 'Auto White Priority', 'Auto Ambience Priority'])
        await camera.setControl('whiteBalance', 'Underwater')
        expect(body.value(0x5005)).toBe(0x800a)
    })
    it('asks again for a download chunk the body\'s Wi-Fi stalled under, and returns the file whole', async () => {
        const { body, camera } = await viewing()
        const item = (await camera.listMedia()).find(candidate => candidate.name === 'DSCF0543.MOV')
        if (!item) throw new Error('the clip is not listed')
        // The first chunk answers after the timeout; the rest answer at once.
        body.late.set(0x101b, 2_500)
        setTimeout(() => body.late.delete(0x101b), 500)
        const bytes = await camera.downloadMedia(item.id)
        expect(bytes).toHaveLength(clip.length)
        expect(sameBytes(bytes)).toBe(true)
        const chunks = sent(body, 0x101b).map(command => command.parameters)
        expect(chunks.slice(0, 2)).toEqual([[3, 0, 262_144], [3, 0, 262_144]])
        // The stalled chunk alone waits out its 2.5 seconds, so this test is given room beyond the default five.
    }, 15_000)
    it('steps to 1/1.3 s under the name it is read back by, 0.8"', async () => {
        const { body, camera } = await remote({ 0xd240: 0x80000000 + 2000 })
        await camera.setControl('shutterSpeed', '0.8"')
        expect(body.value(0xd240)).toBe(0x80000514)
        expect((await camera.getCapabilities()).controls.shutterSpeed?.value).toBe('0.8"')
    })

    it('refuses a time that only rounds to a stop\'s name, and names no white balance twice', async () => {
        const { body, camera } = await remote({ 0xd240: 0x80000000 + 2000 })
        await expect(camera.setControl('shutterSpeed', '0.75"')).rejects.toThrow(/between two/)
        // Refused, and put back where it was.
        expect(body.value(0xd240)).toBe(0x80000000 + 2000)
        const names = Object.values(fujifilmRemoteWhiteBalances)
        expect(new Set(names).size).toBe(names.length)
    })
})
