/**
 * Canon and Nikon power zoom (startZoom/stopZoom) on simulated bodies. Canon: EDSDK DrivePowerZoom (0x914D), offered
 * when the power-zoom position (0xD055) has a value. Nikon: PowerZoomDrive (0x9464, Z6 III reference §6.2.5.4), offered
 * when LensTypeML (0xD0E7, §6.5.10.2) has bit 8. Built from the references; no bench lens is a power-zoom lens yet.
 */
import { ZOOM_SAFETY_STOP_MILLISECONDS } from '@camera/driver'
import { CameraRefusedError, CameraUnsupportedError } from '@camera/errors'
import { Camera } from '@camera/index'
import { protocolSession } from '@camera/protocol-session'
import type { OperationDefinition } from '@ptp/types/operation'
import { deviceInfo, fakeTransport, propertyDescriptor, vendorCodeList } from '@tests/fixtures/camera-fixtures'
import { canonEvents, canonValue } from '@tests/fixtures/canon-events'
import type { CanonCamera } from '@vendors/canon/canon-camera'
import type { NikonCamera } from '@vendors/nikon/nikon-camera'
import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest'

afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
})

function canonBody({ powerZoomLens, positionUpdate }: { powerZoomLens: boolean; positionUpdate?: Uint8Array }) {
    const camera = new Camera({ vendorId: 0x04a9, transport: fakeTransport(), keepAlive: false })
    const driver = protocolSession(camera).driver as CanonCamera
    const advertised = [0x9116, 0x914d]
    Reflect.set(driver, 'supportedOperations', new Set(advertised))
    const drives: number[] = []
    const response = { code: 0x2001 }
    const send = async (operation: OperationDefinition, parameters: Record<string, number>) => {
        if (operation.name === 'GetDeviceInfo') return { code: 0x2001, data: deviceInfo(camera, [], [0x1001, ...advertised]) }
        if (operation.name === 'CanonDrivePowerZoom') {
            drives.push(parameters.Drive!)
            return response
        }
        expect(operation.name).toBe('CanonGetEventData')
        // A power-zoom lens or adapter gives 0xD055 a value; an R6 Mark III with an RF24-105 F4 L sent it with none.
        const records = [canonValue(0xd1c2, 0), ...(powerZoomLens ? [canonValue(0xd055, 412)] : [])]
        if (positionUpdate) records.push(positionUpdate)
        return { code: 0x2001, data: canonEvents(driver.registry, records) }
    }
    vi.spyOn(driver as unknown as { sendTransaction: typeof send }, 'sendTransaction').mockImplementation(send)
    return { camera, drives, response }
}

function nikonBody({ lensType, datatype = 8 }: { lensType?: number | bigint; datatype?: number }) {
    const camera = new Camera({ vendorId: 0x04b0, transport: fakeTransport() })
    const driver = protocolSession(camera).driver as NikonCamera
    driver.sessionId = 1
    const zooms: Record<string, number>[] = []
    const response = { code: 0x2001 }
    const send = async (operation: OperationDefinition, parameters: Record<string, number>) => {
        if (operation.name === 'GetDeviceInfo') return { code: 0x2001, data: deviceInfo(camera, [], [0x1001, 0x9439, 0x9464]) }
        if (operation.name === 'GetVendorCodes') return { code: 0x2001, data: vendorCodeList(driver.registry, [0xd0e7]) }
        if (operation.name === 'PowerZoomDrive') {
            zooms.push(parameters)
            return response
        }
        if (parameters.DevicePropCode === 0xd0e7 && lensType !== undefined)
            return { code: 0x2001, data: propertyDescriptor(driver.registry, { code: 0xd0e7, datatype, current: lensType, writable: false }, true) }
        return { code: 0x200a }
    }
    vi.spyOn(driver as unknown as { sendTransaction: typeof send }, 'sendTransaction').mockImplementation(send)
    return { camera, zooms, response }
}

describe('Canon power zoom', () => {
    it('drives a power-zoom lens: in is tele, slow is the slow speed, and stop is always sent', async () => {
        const { camera, drives } = canonBody({ powerZoomLens: true })
        expect((await camera.getCapabilities()).operations).toMatchObject({ startZoom: { supported: true }, stopZoom: { supported: true } })
        await camera.startZoom('in', { speed: 'fast' })
        await camera.startZoom('out', { speed: 'slow' })
        await camera.stopZoom()
        expect(drives).toEqual([0x02, 0x11, 0x00])
        expect((await camera.getCapabilities()).operations?.zoomTo).toMatchObject({ supported: false })
    })

    it('stops by itself after the safety stop', async () => {
        vi.useFakeTimers()
        const { camera, drives } = canonBody({ powerZoomLens: true })
        await camera.startZoom('out', { speed: 'medium' })
        await vi.advanceTimersByTimeAsync(ZOOM_SAFETY_STOP_MILLISECONDS + 10)
        expect(drives).toEqual([0x01, 0x00])
    })

    it('withdraws a previously valued position when the position update has no value word', async () => {
        const positionUpdate = canonValue(0xd055, 0).slice(0, 12) // size, event, property; no value bytes
        new DataView(positionUpdate.buffer).setUint32(0, positionUpdate.length, true)
        const { camera, drives } = canonBody({ powerZoomLens: true, positionUpdate })
        const { operations } = await camera.getCapabilities()
        expect(operations?.startZoom?.supported).toBe(false)
        expect(operations?.stopZoom?.supported).toBe(false)
        await expect(camera.startZoom('in', { speed: 'slow' })).rejects.toBeInstanceOf(CameraUnsupportedError)
        await expect(camera.stopZoom()).rejects.toBeInstanceOf(CameraUnsupportedError)
        expect(drives).toEqual([])
    })

    it('does not mistake the first word of a longer EOS dataset for a motor position', async () => {
        const record = new Uint8Array(20)
        record.set(canonValue(0xd055, 412))
        new DataView(record.buffer).setUint32(0, record.length, true)
        const { camera, drives } = canonBody({ powerZoomLens: false, positionUpdate: record })
        expect((await camera.getCapabilities()).operations?.startZoom?.supported).toBe(false)
        await expect(camera.startZoom('in', { speed: 'slow' })).rejects.toBeInstanceOf(CameraUnsupportedError)
        expect(drives).toEqual([])
    })

    it('refuses an ordinary lens before sending anything, and reports a refused start', async () => {
        const plain = canonBody({ powerZoomLens: false })
        expect((await plain.camera.getCapabilities()).operations?.startZoom).toMatchObject({ supported: false, reason: expect.stringContaining('power-zoom lens') })
        await expect(plain.camera.startZoom('in', { speed: 'fast' })).rejects.toBeInstanceOf(CameraUnsupportedError)
        // No stop reaches an ordinary lens either: nothing this session started is moving.
        await expect(plain.camera.stopZoom()).rejects.toBeInstanceOf(CameraUnsupportedError)
        expect(plain.drives).toEqual([])
        const refused = canonBody({ powerZoomLens: true })
        refused.response.code = 0x2019
        await expect(refused.camera.startZoom('in', { speed: 'fast' })).rejects.toBeInstanceOf(CameraRefusedError)
        // Nothing was moving, so a refused stop changed nothing.
        await expect(refused.camera.stopZoom()).resolves.toBeUndefined()
    })
})

describe('Nikon power zoom', () => {
    it('never treats a 32-bit descriptor with bit 8 set as the 64-bit lens capabilities', async () => {
        const { camera, zooms } = nikonBody({ lensType: 0x100, datatype: 6 })
        expect((await camera.getCapabilities()).operations?.startZoom?.supported).toBe(false)
        await expect(camera.startZoom('in', { speed: 'slow' })).rejects.toBeInstanceOf(CameraUnsupportedError)
        await expect(camera.stopZoom()).rejects.toBeInstanceOf(CameraUnsupportedError)
        expect(zooms).toEqual([])
    })

    it('does not send a protocol write to the read-only physical lens type', async () => {
        const { camera } = nikonBody({ lensType: 0x80n })
        const driver = protocolSession(camera).driver as NikonCamera
        expectTypeOf(driver.registry.properties.NikonLensTypeML.access).toEqualTypeOf<'Get'>()
        expectTypeOf(driver.registry.properties.NikonMovieRecordScreenSize.access).toEqualTypeOf<'GetSet'>()
        const send = vi.spyOn(driver, 'send')
        await expect(driver.set(driver.registry.properties.NikonLensTypeML, 0x100n)).rejects.toThrow('not writable')
        expect(send).not.toHaveBeenCalled()
    })

    it('drives a power-zoom lens with PowerZoomDrive: start, direction, speed 0 to 10, and stop', async () => {
        const { camera, zooms } = nikonBody({ lensType: 0x190n })
        expect((await camera.getCapabilities()).operations).toMatchObject({ startZoom: { supported: true }, stopZoom: { supported: true } })
        await camera.startZoom('in', { speed: 'slow' })
        await camera.startZoom('out', { speed: 'fast' })
        await camera.stopZoom()
        expect(zooms).toEqual([{ Action: 1, Direction: 2, Speed: 2 }, { Action: 1, Direction: 1, Speed: 8 }, { Action: 0, Direction: 1, Speed: 0 }])
    })

    it('refuses an ordinary lens (LensTypeML 0x80, the Z6 III bench lens) before sending anything', async () => {
        const { camera, zooms } = nikonBody({ lensType: 0x80n })
        expect((await camera.getCapabilities()).operations?.startZoom).toMatchObject({ supported: false, reason: expect.stringContaining('power-zoom lens') })
        await expect(camera.startZoom('in', { speed: 'fast' })).rejects.toBeInstanceOf(CameraUnsupportedError)
        await expect(camera.startZoom('sideways' as never, { speed: 'fast' })).rejects.toBeInstanceOf(CameraRefusedError)
        await expect(camera.stopZoom()).rejects.toBeInstanceOf(CameraUnsupportedError)
        expect(zooms).toEqual([])
    })

    it('does not identify the lens as non-motorized when its type was not reported', async () => {
        const { camera, zooms } = nikonBody({})
        const reason = 'The camera did not report whether the attached lens supports power zoom'
        expect((await camera.getCapabilities()).operations).toMatchObject({ startZoom: { supported: false, reason }, stopZoom: { supported: false, reason } })
        await expect(camera.startZoom('in', { speed: 'slow' })).rejects.toThrow(reason)
        await expect(camera.stopZoom()).rejects.toThrow(reason)
        expect(zooms).toEqual([])
    })

    it('reports a refused start and refuses a bad speed before sending', async () => {
        const { camera, zooms, response } = nikonBody({ lensType: 0x100n })
        await expect(camera.startZoom('in', { speed: 'warp' as never })).rejects.toBeInstanceOf(CameraRefusedError)
        expect(zooms).toEqual([])
        response.code = 0x200f
        await expect(camera.startZoom('in', { speed: 'fast' })).rejects.toBeInstanceOf(CameraRefusedError)
    })
})

describe('a stop wins over a start still being prepared', () => {
    it('sends only the stop when stopZoom comes while startZoom reads the lens (Canon and Nikon)', async () => {
        const nikon = nikonBody({ lensType: 0x100n })
        await Promise.all([nikon.camera.startZoom('in', { speed: 'fast' }), nikon.camera.stopZoom()])
        expect(nikon.zooms).toEqual([{ Action: 0, Direction: 1, Speed: 0 }])
        const canon = canonBody({ powerZoomLens: true })
        await Promise.all([canon.camera.startZoom('in', { speed: 'fast' }), canon.camera.stopZoom()])
        expect(canon.drives).toEqual([0x00])
    })
})


// These are explicit calls from the client, not an automatic retry of an ambiguous Stop.
it.each(['Canon', 'Nikon'])('%s: repeated refused Stops after an accepted Start never acknowledge idle', async brand => {
    vi.useFakeTimers()
    const { camera, response } = brand === 'Canon' ? canonBody({ powerZoomLens: true }) : nikonBody({ lensType: 0x100n })
    await camera.startZoom('in', { speed: 'slow' })
    response.code = 0x2019
    await expect(camera.stopZoom()).rejects.toBeInstanceOf(CameraRefusedError)
    await expect(camera.stopZoom()).rejects.toBeInstanceOf(CameraRefusedError)
    response.code = 0x2001
    await expect(camera.stopZoom()).resolves.toBeUndefined()
})
