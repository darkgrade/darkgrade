/**
 * The focus slice end to end on simulated Sony, Nikon, Canon and standard PTP bodies whose replies
 * are encoded and decoded with the real codecs: autofocus results, focus points, nudges, the focus
 * settings in canonical names, and the refused, unsupported and unknown outcomes of each.
 */
import type { CanonCamera } from '@vendors/canon/canon-camera'
import { CameraOutcomeUnknownError, CameraRefusedError, CameraUnsupportedError } from '@camera/errors'
import { Camera } from '@camera/index'
import type { NikonCamera } from '@vendors/nikon/nikon-camera'
import type { SonyCamera } from '@vendors/sony/sony-camera'
import { CanonLiveViewDatasetCodec } from '@vendors/canon/datasets/canon-live-view-dataset'
import { NikonLiveViewDatasetCodec } from '@vendors/nikon/datasets/nikon-live-view-dataset'
import { SDIDevicePropInfoArrayCodec } from '@vendors/sony/datasets/sdi-ext-device-prop-info-dataset'
import type { CodecInstance } from '@ptp/types/codec'
import type { OperationDefinition } from '@ptp/types/operation'
import type { PropertyDefinition } from '@ptp/types/property'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { protocolSession } from '@camera/protocol-session'
import { canonAllowedValues, canonEvents, canonValue } from '@tests/fixtures/canon-events'
import { concatenate, deviceInfo, encodedDeviceInfo, fakeTransport, propertyDescriptor } from '@tests/fixtures/camera-fixtures'
import { answeringTransport, ptpContainer } from '@tests/fixtures/ptp-wire'
import { DeviceInfoCodec } from '@ptp/datasets/device-info-dataset'

afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
})

const transport = () =>
    fakeTransport({ connect: async () => undefined, disconnect: async () => undefined, getType: () => 'usb' })

// ------------------------------------------------------------------------------------------- Sony

interface SonyValue {
    value: string
    choices?: string[]
    enabled?: boolean
}

/**
 * A simulated Sony body: SDIO property inventory, SetExtDevicePropValue and ControlDevice, every
 * value encoded with the property's own codec. A half-press sets FocusIndication to `focusOnPress`, and its
 * release sets it back to UNLOCK.
 */
const SONY_AREAS = ['Wide', 'Zone', 'Center', 'Flexible Spot S', 'Flexible Spot M', 'Lock on AF Wide', 'Lock on AF Flexible Spot M']

function sonyCamera(
    initial: { focusArea?: string; focusMode?: string; subjectDetection?: string; areas?: string[]; serialNumber?: string } = {}
) {
    const camera = new Camera({ vendorId: 0x054c, transport: transport() })
    const driver = protocolSession(camera).driver as SonyCamera
    const registry = driver.registry
    const properties = registry.properties
    const codecOf = (property: PropertyDefinition): CodecInstance<unknown> =>
        typeof property.codec === 'function' ? property.codec(registry) : property.codec
    const body = {
        values: new Map<PropertyDefinition, SonyValue>([
            [properties.FocusMode, { value: initial.focusMode ?? 'AF-S', choices: ['Manual', 'AF-S', 'AF-C', 'DMF'] }],
            [
                properties.FocusArea,
                {
                    value: initial.focusArea ?? 'Wide',
                    choices: initial.areas ?? SONY_AREAS,
                },
            ],
            [properties.SubjectRecognitionInAF, { value: initial.subjectDetection ?? 'On', choices: ['Off', 'On'] }],
            [properties.RecognitionTarget, { value: 'Person', choices: ['Person', 'Animal', 'Bird'] }],
            [properties.RightLeftEyeSelect, { value: 'Auto', choices: ['Auto', 'Right Eye', 'Left Eye'] }],
            [properties.FaceEyeFrameDisplay, { value: 'OFF', choices: ['OFF', 'ON'] }],
            [properties.FocusIndication, { value: 'UNLOCK' }],
            [properties.FocusPositionCurrentValue, { value: 16368 as never }],
        ]),
        focusOnPress: 'AF_S_FOCUSED',
        halfPressResponse: 0x2001,
        afterRelease: () => {},
        beforeInventory: () => {},
    }
    const positions: { x: number; y: number }[] = []
    const writes: { name: string; value: unknown }[] = []
    /** The bytes of each property write, as sent. */
    const wire: { name: string; data: number[] }[] = []
    const halfPresses: string[] = []
    /** Near/Far steps sent (SDIO_ControlDevice 0xD2D1), and where the lens then reads (0 far end, 0xFFFF near end). */
    const focusSteps: number[] = []
    const focusAfterStep: { position?: number } = {}
    const inventoryReads = { count: 0 }
    const descriptor = (property: PropertyDefinition, state: SonyValue) => {
        const codec = codecOf(property)
        const current = codec.encode(state.value)
        return concatenate([
            registry.codecs.uint16.encode(property.code),
            registry.codecs.uint16.encode(property.datatype),
            registry.codecs.uint8.encode(property.access === 'Get' ? 0 : 1),
            registry.codecs.uint8.encode(state.enabled === false ? 2 : 1),
            current,
            current,
            ...(state.choices
                ? [
                      registry.codecs.uint8.encode(2),
                      registry.codecs.uint16.encode(state.choices.length),
                      ...state.choices.map(choice => codec.encode(choice)),
                  ]
                : [registry.codecs.uint8.encode(0)]),
        ])
    }
    const send = async (operation: OperationDefinition, parameters: Record<string, unknown>, data?: Uint8Array) => {
        if (operation.name === 'GetDeviceInfo')
            return {
                code: 0x2001,
                data: encodedDeviceInfo(camera, {
                    operationsSupportedRaw: [0x1001, 0x9209, 0x9205, 0x9207, 0x9210],
                    serialNumber: initial.serialNumber ?? '',
                }),
            }
        if (operation.name === 'SDIO_GetAllExtDevicePropInfo') {
            body.beforeInventory()
            inventoryReads.count++
            const entries = [...body.values.entries()]
            const wire = concatenate([
                registry.codecs.uint32.encode(entries.length),
                registry.codecs.uint32.encode(0),
                ...entries.map(([property, state]) => descriptor(property, state)),
            ])
            return { code: 0x2001, data: new SDIDevicePropInfoArrayCodec(registry).decode(wire).value }
        }
        if (operation.name === 'SDIO_SetExtDevicePropValue') {
            const property = [...body.values.keys()].find(candidate => candidate.code === parameters.DevicePropCode)!
            const value = codecOf(property).decode(data!).value
            writes.push({ name: property.name, value })
            wire.push({ name: property.name, data: [...data!] })
            body.values.get(property)!.value = String(value)
            return { code: 0x2001 }
        }
        if (operation.name === 'SDIO_ControlDevice') {
            const code = parameters.sdiControlCode
            if (code === 0xd2d1) {
                focusSteps.push(registry.codecs.int16.decode(data!).value)
                if (focusAfterStep.position !== undefined)
                    body.values.get(properties.FocusPositionCurrentValue)!.value = focusAfterStep.position as never
                return { code: 0x2001 }
            }
            if (code === 0xd2dc) {
                const packed = registry.codecs.uint32.decode(data!).value
                positions.push({ x: packed >>> 16, y: packed & 0xffff })
                return { code: 0x2001 }
            }
            if (code === properties.ShutterHalfReleaseButton.code) {
                const press = String(codecOf(properties.ShutterHalfReleaseButton).decode(data!).value)
                halfPresses.push(press)
                if (press === 'DOWN' && body.halfPressResponse !== 0x2001) return { code: body.halfPressResponse }
                body.values.get(properties.FocusIndication)!.value = press === 'DOWN' ? body.focusOnPress : 'UNLOCK'
                if (press === 'UP') body.afterRelease()
                return { code: 0x2001 }
            }
            return { code: 0x2001 }
        }
        // Opening and closing a session: the handshake is acknowledged, nothing else is simulated.
        if (/Session|SDIO_Connect|SDIO_GetExtDeviceInfo/.test(operation.name)) return { code: 0x2001 }
        throw new Error(`Unexpected Sony operation ${operation.name}`)
    }
    vi.spyOn(driver, 'send').mockImplementation(send as never)
    const value = (property: PropertyDefinition) => body.values.get(property)!.value
    return { camera, driver, body, positions, writes, wire, halfPresses, inventoryReads, value, properties, focusSteps, focusAfterStep }
}

describe('focus on a simulated Sony body', () => {
    it('reports the focus result the body gave: acquired, not-acquired, or unknown in movie mode', async () => {
        vi.useFakeTimers()
        const { camera, body, halfPresses } = sonyCamera()
        const autofocus = async () => (await Promise.all([camera.autofocus(), vi.advanceTimersByTimeAsync(5_000)]))[0]
        expect(await autofocus()).toBe('acquired')
        expect(halfPresses).toEqual(['DOWN', 'UP'])
        body.focusOnPress = 'AF_S_NOT_FOCUSED'
        expect(await autofocus()).toBe('not-acquired')
        // Bench finding: in movie mode the body stays at UNLOCK on a half-press.
        body.focusOnPress = 'UNLOCK'
        expect(await autofocus()).toBe('unknown')
        expect(halfPresses).toHaveLength(6)
    })

    it('shows face and eye frames once a session while subject detection is on, from the inventory it read', async () => {
        const { camera, value, properties, writes, inventoryReads } = sonyCamera()
        // getCapabilities only reads; the operations that show frames turn the display on.
        await camera.getCapabilities()
        expect(value(properties.FaceEyeFrameDisplay)).toBe('OFF')
        await camera.autofocus()
        expect(value(properties.FaceEyeFrameDisplay)).toBe('ON')
        // Checked from the last inventory: no read of its own beyond the focus polls.
        const readsBeforeSecond = inventoryReads.count
        await camera.autofocus()
        const readsOfSecond = inventoryReads.count - readsBeforeSecond
        await camera.autofocus()
        expect(inventoryReads.count - readsBeforeSecond - readsOfSecond).toBe(readsOfSecond)
        expect(writes.filter(write => write.name === 'FaceEyeFrameDisplay')).toHaveLength(1)
    })

    it('leaves Face/Eye Frame Display alone while subject detection is off, until it is turned on', async () => {
        const { camera, value, properties } = sonyCamera({ subjectDetection: 'Off' })
        await camera.getCapabilities()
        await camera.autofocus()
        expect(value(properties.FaceEyeFrameDisplay)).toBe('OFF')
        expect(await camera.setSubjectDetection('On')).toBe('On')
        await camera.getCapabilities()
        expect(value(properties.FaceEyeFrameDisplay)).toBe('OFF')
        await camera.autofocus()
        expect(value(properties.FaceEyeFrameDisplay)).toBe('ON')
    })

    it('refuses when the body rejects the half-press, and sends nothing more', async () => {
        const { camera, body, halfPresses } = sonyCamera()
        body.halfPressResponse = 0x2019
        await expect(camera.autofocus()).rejects.toBeInstanceOf(CameraRefusedError)
        expect(halfPresses).toEqual(['DOWN'])
    })

    it('reports unknown when the controls never come back after the release', async () => {
        const { camera, body, properties } = sonyCamera()
        body.afterRelease = () => (body.values.get(properties.FocusMode)!.enabled = false)
        await expect(camera.autofocus()).rejects.toBeInstanceOf(CameraOutcomeUnknownError)
    }, 10_000)

    it('does not wait for a focus mode that the body disabled or removed before the half-press', async () => {
        const { camera, body, properties } = sonyCamera({ subjectDetection: 'Off' })
        await camera.getCapabilities()
        body.values.get(properties.FocusMode)!.enabled = false
        expect(await camera.autofocus()).toBe('acquired')
        body.values.delete(properties.FocusMode)
        expect(await camera.autofocus()).toBe('acquired')
    })

    it('places a point from Wide by switching to a spot and pausing subject detection, then puts both back', async () => {
        const { camera, positions, value, properties, halfPresses } = sonyCamera()
        await camera.setFocusPoint(0.5, 0.25)
        expect(value(properties.FocusArea)).toBe('Flexible Spot M')
        expect(value(properties.SubjectRecognitionInAF)).toBe('Off')
        expect(positions).toEqual([{ x: 320, y: 120 }])
        expect(halfPresses).toEqual(['DOWN', 'UP'])
        expect(await camera.getFocusArea()).toBe('Spot M')

        await camera.resetFocusPoint()
        expect(positions.at(-1)).toEqual({ x: 320, y: 240 })
        expect(value(properties.FocusArea)).toBe('Wide')
        expect(value(properties.SubjectRecognitionInAF)).toBe('On')
        expect(await camera.getFocusArea()).toBe('Wide')
    })

    it.each(['Flexible Spot M', 'Zone'])(
        'rechecks ownership when centering briefly locks the area and it returns as %s',
        async area => {
            const { camera, properties, body, writes, positions, value } = sonyCamera()
            await camera.setFocusPoint(0.1, 0.9, { autofocus: false })
            const spot = body.values.get(properties.FocusArea)
            if (!spot) throw new Error('The simulated body needs a focus area')
            let readsAfterCentering = 0
            body.beforeInventory = () => {
                if (positions.length < 2) return
                spot.enabled = ++readsAfterCentering > 1
                if (readsAfterCentering === 2) spot.value = area
            }
            writes.length = 0
            await camera.resetFocusPoint()
            expect(value(properties.FocusArea)).toBe(area === 'Zone' ? 'Zone' : 'Wide')
            expect(writes.filter(w => w.name === 'FocusArea')).toHaveLength(area === 'Zone' ? 0 : 1)
            expect(value(properties.SubjectRecognitionInAF)).toBe('On')
        }
    )

    it('keeps Lock-on AF when it switches to a spot, and moves a spot as it is', async () => {
        const tracking = sonyCamera({ focusArea: 'Lock on AF Wide' })
        await tracking.camera.setFocusPoint(0.1, 0.9, { autofocus: false })
        expect(tracking.value(tracking.properties.FocusArea)).toBe('Lock on AF Flexible Spot M')
        expect(tracking.halfPresses).toEqual([])

        const spot = sonyCamera({ focusArea: 'Flexible Spot S', subjectDetection: 'Off' })
        await spot.camera.setFocusPoint(1, 1, { autofocus: false })
        expect(spot.writes).toEqual([])
        expect(spot.positions).toEqual([{ x: 639, y: 479 }])
        await spot.camera.resetFocusPoint()
        expect(spot.value(spot.properties.FocusArea)).toBe('Flexible Spot S')
        expect(spot.positions.at(-1)).toEqual({ x: 320, y: 240 })
    })

    it('keeps an area or subject detection the application chose after the point', async () => {
        const { camera, value, properties } = sonyCamera()
        await camera.setFocusPoint(0.5, 0.5, { autofocus: false })
        expect(await camera.setFocusArea('Zone')).toBe('Zone')
        expect(await camera.setSubjectDetection('Off')).toBe('Off')
        await camera.resetFocusPoint()
        expect(value(properties.FocusArea)).toBe('Zone')
        expect(value(properties.SubjectRecognitionInAF)).toBe('Off')
    })

    it('puts the focus area and subject detection back when the camera disconnects, once', async () => {
        const { camera, value, properties, writes } = sonyCamera()
        await camera.setFocusPoint(0.5, 0.5, { autofocus: false })
        expect([value(properties.FocusArea), value(properties.SubjectRecognitionInAF)]).toEqual(['Flexible Spot M', 'Off'])
        await camera.disconnect()
        expect([value(properties.FocusArea), value(properties.SubjectRecognitionInAF)]).toEqual(['Wide', 'On'])
        await camera.connect()
        // Nothing is left to undo: a spot chosen in the new session stays.
        const before = writes.length
        await camera.resetFocusPoint()
        await camera.disconnect()
        expect(writes.slice(before).filter(write => write.name !== 'FaceEyeFrameDisplay')).toEqual([])
    })

    it('lets a new Camera on the same body undo what an earlier one left, unless the body has changed since', async () => {
        // A host that opens a Camera per call and lost the first one before it could disconnect (Test Bench).
        const first = sonyCamera({ serialNumber: 'focus-body-1' })
        await first.camera.setFocusPoint(0.5, 0.5, { autofocus: false })

        const changedOnCamera = sonyCamera({ serialNumber: 'focus-body-1', focusArea: 'Zone', subjectDetection: 'Off' })
        await changedOnCamera.camera.resetFocusPoint()
        expect(changedOnCamera.value(changedOnCamera.properties.FocusArea)).toBe('Zone')

        const second = sonyCamera({ serialNumber: 'focus-body-2' })
        await second.camera.setFocusPoint(0.5, 0.5, { autofocus: false })
        const next = sonyCamera({ serialNumber: 'focus-body-2', focusArea: 'Flexible Spot M', subjectDetection: 'Off' })
        await next.camera.resetFocusPoint()
        expect([next.value(next.properties.FocusArea), next.value(next.properties.SubjectRecognitionInAF)]).toEqual([
            'Wide',
            'On',
        ])
        // Another body, or one never identified, keeps its own settings.
        const other = sonyCamera({ focusArea: 'Flexible Spot M', subjectDetection: 'Off' })
        await other.camera.resetFocusPoint()
        expect(other.value(other.properties.FocusArea)).toBe('Flexible Spot M')
    })

    it('refuses a point outside the picture before sending anything', async () => {
        const { camera, positions, writes } = sonyCamera()
        await expect(camera.setFocusPoint(1.2, 0.5)).rejects.toBeInstanceOf(CameraRefusedError)
        await expect(camera.setFocusPoint(Number.NaN, 0.5)).rejects.toBeInstanceOf(CameraRefusedError)
        expect([positions, writes]).toEqual([[], []])
    })

    it('says in getCapabilities which focus operations it has; a nudge needs MF or DMF', async () => {
        const { camera, focusSteps } = sonyCamera()
        const { operations } = await camera.getCapabilities()
        expect(operations).toMatchObject({
            autofocus: { supported: true },
            setFocusPoint: { supported: true },
            resetFocusPoint: { supported: true },
            nudgeFocus: { supported: false, reason: expect.stringContaining('MF or DMF') },
        })
        await expect(camera.nudgeFocus('near', 'small')).rejects.toBeInstanceOf(CameraUnsupportedError)
        expect(focusSteps).toEqual([])
    })

    it('nudges by Near/Far steps, positive far, and reads the end of travel from the focus position', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true })
        try {
            const { camera, focusSteps, focusAfterStep } = sonyCamera({ focusMode: 'Manual' })
            expect((await camera.getCapabilities()).operations?.nudgeFocus).toEqual({ supported: true })
            expect(await camera.nudgeFocus('far', 'small')).toEqual({ atLimit: false })
            expect(await camera.nudgeFocus('near', 'medium')).toEqual({ atLimit: false })
            focusAfterStep.position = 0
            expect(await camera.nudgeFocus('far', 'large')).toEqual({ atLimit: true })
            focusAfterStep.position = 0xffff
            expect(await camera.nudgeFocus('near', 'large')).toEqual({ atLimit: true })
            // An FX2 moved +1, +3 and +7 by about 370, 2400 and the rest of its travel (2026-12-02).
            expect(focusSteps).toEqual([1, -3, 7, -7])
        } finally {
            vi.useRealTimers()
        }
    })

    it('names the focus settings canonically and writes the camera’s own value', async () => {
        const { camera, writes } = sonyCamera()
        const controls = (await camera.getCapabilities()).controls
        expect(controls.focusMode).toMatchObject({ value: 'AF-S', allowedValues: ['MF', 'AF-S', 'AF-C', 'DMF'] })
        expect(controls.focusArea?.allowedValues).toEqual(['Wide', 'Zone', 'Center', 'Spot S', 'Spot M', 'Tracking Wide', 'Tracking Spot M'])
        expect(await camera.getDetectionSubject()).toBe('People')
        expect(await camera.getEyeSelection()).toBe('Auto')
        expect(await camera.setFocusMode('MF')).toBe('MF')
        expect(await camera.setEyeSelection('Left')).toBe('Left')
        expect(await camera.setDetectionSubject('Birds')).toBe('Birds')
        expect(writes).toEqual([
            { name: 'FocusMode', value: 'Manual' },
            { name: 'RightLeftEyeSelect', value: 'Left Eye' },
            { name: 'RecognitionTarget', value: 'Bird' },
        ])
        await expect(camera.setFocusMode('AF-A')).rejects.toBeInstanceOf(CameraRefusedError)
        await expect(camera.setControl('focusMode', 'Manual')).rejects.toBeInstanceOf(CameraRefusedError)
    })

    it('writes the tracking spot this body offers when two Sony values share its name', async () => {
        const current = sonyCamera({ focusMode: 'AF-C', subjectDetection: 'Off' })
        expect(await current.camera.setFocusArea('Tracking Spot M')).toBe('Tracking Spot M')
        expect(current.wire).toEqual([{ name: 'FocusArea', data: [0x05, 0x02] }])

        const older = sonyCamera({
            focusMode: 'AF-C',
            subjectDetection: 'Off',
            areas: ['Wide', 'Flexible Spot M', 'Tracking Flexible Spot S', 'Tracking Flexible Spot M'],
        })
        expect(await older.camera.setControl('focusArea', 'Tracking Spot M')).toMatchObject({ value: 'Tracking Spot M' })
        expect(older.wire).toEqual([{ name: 'FocusArea', data: [0x02, 0x03] }])

        // A body offering both Sony values under one name cannot be written by that name.
        const both = sonyCamera({ focusMode: 'AF-C', subjectDetection: 'Off', areas: ['Wide', 'Lock on AF Flexible Spot M', 'Tracking Flexible Spot M'] })
        await expect(both.camera.setFocusArea('Tracking Spot M')).rejects.toBeInstanceOf(CameraUnsupportedError)
        expect(both.wire).toEqual([])
    })

    it('refuses a tracking focus area in AF-S before writing anything', async () => {
        const { camera, writes } = sonyCamera({ subjectDetection: 'Off' })
        await expect(camera.setFocusArea('Tracking Spot M')).rejects.toBeInstanceOf(CameraRefusedError)
        expect(writes).toEqual([])
        expect(await camera.setFocusArea('Spot M')).toBe('Spot M')
    })

    it('treats an older Tracking Flexible Spot as a tracking spot of that size, not as a plain area', async () => {
        const { camera, value, properties } = sonyCamera({
            focusArea: 'Tracking Flexible Spot S',
            focusMode: 'AF-C',
            subjectDetection: 'Off',
            areas: ['Wide', 'Flexible Spot S', 'Flexible Spot M', 'Lock on AF Wide', 'Tracking Flexible Spot S'],
        })
        await camera.setFocusPoint(0.5, 0.5, { autofocus: false })
        expect(value(properties.FocusArea)).toBe('Tracking Flexible Spot S')
        expect(await camera.setFocusArea('Wide')).toBe('Wide')
        await camera.setFocusPoint(0.5, 0.5, { autofocus: false })
        expect(value(properties.FocusArea)).toBe('Flexible Spot S')
        expect(await camera.setFocusArea('Tracking Wide')).toBe('Tracking Wide')
        await camera.setFocusPoint(0.5, 0.5, { autofocus: false })
        expect(value(properties.FocusArea)).toBe('Tracking Flexible Spot S')
    })
})

// ------------------------------------------------------------------------------------------ Nikon

/** Nikon LiveViewObject (big-endian, version 2.1), with the AF fields the focus operations read. */
function nikonLiveView(frame: {
    centerX: number
    centerY: number
    judgement: number
    driving: number
    afModeState: number
}): Uint8Array {
    const jpeg = Uint8Array.of(0xff, 0xd8, 0xff, 0xd9)
    const header = new Uint8Array(56)
    const view = new DataView(header.buffer)
    view.setUint16(0, 2)
    view.setUint16(2, 1)
    view.setUint32(8, header.length)
    view.setUint32(12, jpeg.length)
    view.setUint16(16, 6048)
    view.setUint16(18, 3400)
    view.setUint16(20, 6048)
    view.setUint16(22, 3400)
    view.setUint16(28, 640)
    view.setUint16(30, 360)
    view.setUint8(40, 1)
    view.setUint8(41, frame.driving)
    view.setUint8(42, frame.judgement)
    view.setUint8(43, frame.afModeState)
    view.setUint16(48, 400)
    view.setUint16(50, 400)
    view.setUint16(52, frame.centerX)
    view.setUint16(54, frame.centerY)
    return concatenate([header, jpeg])
}

/** `afArea` advertises the AF-area mode (FocusMeteringMode 0x501C) with these Nikon values. */
function nikonCamera(
    options: { zoom?: number; advertised?: string[]; afArea?: { current: number; choices: number[] }; afModeState?: number; serialNumber?: string } = {}
) {
    const camera = new Camera({ vendorId: 0x04b0, transport: transport() })
    const driver = protocolSession(camera).driver as NikonCamera
    driver.sessionId = 1
    const operations = driver.registry.operations
    const advertised = (options.advertised ?? ['AfDrive', 'AfDriveCancel', 'ChangeAfArea', 'MfDrive', 'DeviceReady', 'StartLiveView', 'GetLiveViewImageEx'])
        .map(name => Object.values(operations).find(operation => operation.name === name)!.code)
    const frame = { centerX: 3024, centerY: 1700, judgement: 0, driving: 0, afModeState: options.afModeState ?? 0 }
    const body = { acquires: true, followsPoint: true, ignoredTracking: 0, responses: new Map<string, number>(), afArea: options.afArea }
    const { FocusMeteringMode: afArea, LiveViewSelector: selector } = driver.registry.properties
    const calls: { name: string; parameters: Record<string, unknown> }[] = []
    const send = async (operation: OperationDefinition, parameters: Record<string, number>, data?: Uint8Array) => {
        calls.push({ name: operation.name, parameters })
        const code = body.responses.get(operation.name)
        if (code !== undefined) return { code }
        if (operation.name === 'GetDeviceInfo')
            return {
                code: 0x2001,
                data: encodedDeviceInfo(camera, {
                    devicePropertiesSupported: body.afArea ? [afArea.code, selector.code] : [],
                    operationsSupportedRaw: [0x1001, ...advertised],
                    serialNumber: options.serialNumber ?? '',
                }),
            }
        if (operation.name === 'GetVendorCodes') return { code: 0x2001, data: Uint8Array.of(1,0,0,0,0xbd,0xd1,0,0) }
        if (operation.name === 'SetDevicePropValueEx' && parameters.DevicePropCode === 0xd1bd && options.zoom !== undefined) {
            expect(data).toHaveLength(2); options.zoom = new DataView(data!.buffer,data!.byteOffset).getUint16(0,true); return {code:0x2001}
        }
        if (operation.name === 'GetDevicePropDescEx' && parameters.DevicePropCode === 0xd1bd && options.zoom !== undefined)
            return {code:0x2001,data:propertyDescriptor(driver.registry,{code:0xd1bd,datatype:4,current:options.zoom,choices:[0,512,1024]},true)}
        if (operation.name === 'GetDevicePropDescEx' && parameters.DevicePropCode === afArea.code && body.afArea)
            return {
                code: 0x2001,
                data: propertyDescriptor(driver.registry, { code: afArea.code, datatype: 0x0004, ...body.afArea }, true),
            }
        if (operation.name === 'GetDevicePropDescEx' && parameters.DevicePropCode === selector.code && body.afArea)
            return {
                code: 0x2001,
                data: propertyDescriptor(driver.registry, { code: selector.code, datatype: 0x0002, current: 0, choices: [0, 1] }, true),
            }
        if (operation.name === 'SetDevicePropValueEx' && parameters.DevicePropCode === afArea.code && body.afArea) {
            body.afArea.current = new DataView(data!.buffer, data!.byteOffset).getUint16(0, true)
            frame.afModeState = body.afArea.current === 0x8011 ? 2 : 0
            return { code: 0x2001 }
        }
        if (operation.name === 'GetLiveViewImageEx')
            return { code: 0x2001, data: new NikonLiveViewDatasetCodec(driver.registry).decode(nikonLiveView(frame)).value }
        if (operation.name === 'AfDrive') {
            frame.judgement = body.acquires ? 2 : 1
            return { code: 0x2001 }
        }
        if (operation.name === 'ChangeAfArea') {
            if (body.followsPoint) [frame.centerX, frame.centerY] = [parameters.X!, parameters.Y!]
            return { code: 0x2001 }
        }
        // StartTracking tracks from the point; `ignoredTracking` of them are accepted without effect first, as a bench
        // Z5 II did right after live view started.
        if (operation.name === 'StartTracking') {
            if (body.ignoredTracking > 0) body.ignoredTracking--
            else if (body.followsPoint) [frame.centerX, frame.centerY] = [parameters.X!, parameters.Y!]
            return { code: 0x2001 }
        }
        if (operation.name === 'GetDevicePropDesc' || operation.name === 'GetDevicePropDescEx') return { code: 0x200a }
        return { code: 0x2001 }
    }
    vi.spyOn(driver, 'send').mockImplementation(send as never)
    return { camera, body, calls, frame }
}

describe('focus on a simulated Nikon body', () => {
    it('reports acquired only when the camera judges focus, otherwise not-acquired', async () => {
        const { camera, body } = nikonCamera()
        expect(await camera.autofocus()).toBe('acquired')
        body.acquires = false
        expect(await camera.autofocus()).toBe('not-acquired')
    })

    it('rejects an actual Z6 III cropped header before changing AF area, tracking, point or lens', async () => {
        const {camera,calls}=nikonCamera({afArea:{current:0x8011,choices:[0x8011,0x8000]}})
        const session=protocolSession(camera), header=nikonLiveView({centerX:0,centerY:0,judgement:0,driving:0,afModeState:0}).slice(0,56)
        const v=new DataView(header.buffer,header.byteOffset);v.setUint16(18,4032);v.setUint16(20,512);v.setUint16(22,342);v.setUint16(24,3023);v.setUint16(26,2016);v.setUint16(48,0);v.setUint16(50,0)
        let reads=0
        session.setNativeMetadataReader(async request=>{expect(request.operation).toBe(0x9428);reads++;return {code:0x2001,metadata:header}})
        await expect(camera.setFocusPoint(0.65,0.4)).rejects.toThrow('normal magnification');expect(reads).toBe(1)
        expect(calls.map(c=>c.name)).not.toContain('GetLiveViewImageEx') // no ordinary JS transport frame request
        expect(calls.some(c=>['SetDevicePropValueEx','StartTracking','ChangeAfArea','AfDrive'].includes(c.name))).toBe(false)
        session.setNativeMetadataReader(async()=>({code:0x2001,metadata:new Uint8Array(65537)}))
        await expect(camera.setFocusPoint(.5,.5)).rejects.toThrow('Oversized Nikon metadata')
    })

    it('changes only the descriptor-advertised camera focus-check area, never an optical or video zoom',async()=>{
        const {camera,calls}=nikonCamera({zoom:0,advertised:['GetVendorCodes'],afArea:{current:0x8000,choices:[0x8000]}})
        await expect(camera.setControl('cameraFocusView','300 px wide')).rejects.toThrow()
        expect((await camera.setControl('cameraFocusView','1024 px wide')).value).toBe('1024 px wide')
        expect((await camera.setControl('cameraFocusView','Full frame')).value).toBe('Full frame')
        expect(calls.filter(x=>x.name.startsWith('Set')).map(x=>x.parameters)).toEqual([{DevicePropCode:0xd1bd},{DevicePropCode:0xd1bd}])
    })

    it('withdraws point placement and its inspector hint in a camera-magnified view, then restores both', async () => {
        const { camera, calls } = nikonCamera({ zoom: 0, afArea: { current: 0x8000, choices: [0x8000] },
            advertised: ['GetVendorCodes', 'ChangeAfArea', 'DeviceReady', 'StartLiveView', 'GetLiveViewImageEx'] })
        for (const [view, enabled] of [['Full frame', true], ['1024 px wide', false], ['Full frame', true]] as const) {
            if ((await camera.getCapabilities()).controls.cameraFocusView?.value !== view) await camera.setControl('cameraFocusView', view)
            const caps = await camera.getCapabilities()
            expect(caps.controls.cameraFocusView?.value).toBe(view)
            expect(caps.operations?.setFocusPoint?.supported).toBe(enabled)
            expect(caps.inspector?.flatMap(section => section.rows).some(row => row.kind === 'hint' && row.label.includes('Click the picture'))).toBe(enabled)
        }
        expect(calls.some(call => ['StartLiveView', 'ChangeAfArea', 'AfDrive'].includes(call.name))).toBe(false)
    })

    it('checks the reported magnifier before any focus write when movie HDMI leaves a full USB plane and no box', async () => {
        const {camera,calls}=nikonCamera({zoom:1024,advertised:['GetVendorCodes','ChangeAfArea','GetLiveViewImageEx','DeviceReady','StartLiveView']})
        const session=protocolSession(camera)
        const header=nikonLiveView({centerX:0,centerY:0,judgement:0,driving:0,afModeState:0}).slice(0,56)
        header.fill(0,48,52); session.setNativeMetadataReader(async()=>({code:0x2001,metadata:header}))
        await expect(camera.setFocusPoint(.65,.4,{autofocus:false})).rejects.toThrow('normal magnification')
        expect(calls.some(c=>['SetDevicePropValueEx','StartTracking','ChangeAfArea','AfDrive'].includes(c.name))).toBe(false)
    })

    it('places a point on the whole-size AF plane and confirms the AF frame moved there', async () => {
        const { camera, calls } = nikonCamera()
        await camera.setFocusPoint(0.25, 0.75)
        expect(calls.find(call => call.name === 'ChangeAfArea')?.parameters).toEqual({ X: 1512, Y: 2549 })
        expect(calls.filter(call => call.name === 'AfDrive')).toHaveLength(1)
        await camera.resetFocusPoint()
        expect(calls.filter(call => call.name === 'ChangeAfArea').at(-1)?.parameters).toEqual({ X: 3024, Y: 1700 })
        expect(calls.filter(call => call.name === 'AfDrive')).toHaveLength(1)
    })

    it('reports a point the camera accepted but does not show as unknown, sent once', async () => {
        const { camera, body, calls } = nikonCamera()
        body.followsPoint = false
        await expect(camera.setFocusPoint(0.1, 0.1, { autofocus: false })).rejects.toBeInstanceOf(CameraOutcomeUnknownError)
        expect(calls.filter(call => call.name === 'ChangeAfArea')).toHaveLength(1)
    })

    it('nudges by named sizes mapped to MfDrive steps', async () => {
        const { camera, calls } = nikonCamera()
        await camera.nudgeFocus('near', 'small')
        await camera.nudgeFocus('far', 'medium')
        await camera.nudgeFocus('far', 'large')
        expect(calls.filter(call => call.name === 'MfDrive').map(call => call.parameters)).toEqual([
            { Direction: 1, Steps: 10 },
            { Direction: 2, Steps: 100 },
            { Direction: 2, Steps: 500 },
        ])
    })

    it('completes a nudge at the lens end stop from the wire: MfDrive accepted, DeviceReady answers MfDriveStepEnd', async () => {
        const { registry } = protocolSession(new Camera({ vendorId: 0x04b0, transport: transport() })).driver as NikonCamera
        const { MfDrive, DeviceReady, GetDeviceInfo, GetLiveViewImageEx, StartLiveView } = registry.operations
        const advertised = [GetDeviceInfo, MfDrive, DeviceReady, StartLiveView, GetLiveViewImageEx].map(operation => operation.code)
        const info = new DeviceInfoCodec(registry).encode(encodedDeviceInfo(registry, { operationsSupportedRaw: advertised }))
        const live = nikonLiveView({ centerX: 3024, centerY: 1700, judgement: 0, driving: 0, afModeState: 0 })
        let driven = false
        const { transport: wire, sent } = answeringTransport(({ code, transactionId }) => {
            const answer = (response: number, data?: Uint8Array) =>
                [...(data ? [ptpContainer(2, code, transactionId, data)] : []), ptpContainer(3, response, transactionId)]
            if (code === GetDeviceInfo.code) return answer(0x2001, info)
            if (code === GetLiveViewImageEx.code) return answer(0x2001, live)
            if (code === MfDrive.code) return (driven = true), answer(0x2001)
            if (code === DeviceReady.code) return answer(driven ? 0xa00c : 0x2001)
            if (code === StartLiveView.code) return answer(0x2001)
            return answer(0x200a)
        })
        const camera = new Camera({ vendorId: 0x04b0, transport: wire })
        protocolSession(camera).driver.sessionId = 1
        expect(await camera.nudgeFocus('far', 'small')).toEqual({ atLimit: true })
        expect(sent.filter(container => container.code === MfDrive.code).map(container => container.parameters)).toEqual([[2, 10]])
    })

    it('reports a lens already at its end as a nudge at the limit, sent once, and a moved one as not', async () => {
        const { camera, body, calls } = nikonCamera()
        expect(await camera.nudgeFocus('near', 'small')).toEqual({ atLimit: false })
        body.responses.set('MfDrive', 0xa00c)
        expect(await camera.nudgeFocus('near', 'small')).toEqual({ atLimit: true })
        expect(calls.filter(call => call.name === 'MfDrive')).toHaveLength(2)
        body.responses.set('MfDrive', 0xa004)
        const refused = await camera.nudgeFocus('near', 'small').catch(error => error)
        expect(refused).toBeInstanceOf(CameraRefusedError)
        expect(refused.message).toContain('InvalidStatus')
        expect(refused.message).toContain('AF-S')
        body.responses.set('MfDrive', 0x2019)
        expect((await camera.nudgeFocus('near', 'small').catch(error => error)).message).not.toContain('AF-S')
        expect(calls.filter(call => call.name === 'MfDrive')).toHaveLength(4)
        body.responses.set('AfDrive', 0x2019)
        await expect(camera.autofocus()).rejects.toBeInstanceOf(CameraRefusedError)
    })

    it('reports what a body without the focus operations cannot do, before sending any', async () => {
        const { camera, calls } = nikonCamera({ advertised: ['DeviceReady', 'StartLiveView', 'GetLiveViewImageEx'] })
        const { operations } = await camera.getCapabilities()
        expect(operations?.autofocus).toEqual({ supported: false, reason: 'The camera does not advertise AfDrive, AfDriveCancel' })
        expect(operations?.nudgeFocus).toMatchObject({ supported: false })
        calls.length = 0
        await expect(camera.autofocus()).rejects.toBeInstanceOf(CameraUnsupportedError)
        await expect(camera.nudgeFocus('far', 'small')).rejects.toBeInstanceOf(CameraUnsupportedError)
        expect(calls.map(call => call.name)).toEqual(['GetDeviceInfo', 'GetDeviceInfo'])
    })

    it('switches auto-area AF to an advertised single point before placing a point, and puts it back', async () => {
        const autoArea = 0x8011,
            singlePoint = 0x8010
        const { camera, body, calls } = nikonCamera({ afArea: { current: autoArea, choices: [autoArea, singlePoint, 0x8018] } })
        expect((await camera.getCapabilities()).controls.focusArea).toMatchObject({
            value: 'Auto Area',
            allowedValues: ['Auto Area', 'Single Point', 'Wide S'],
        })
        await camera.setFocusPoint(0.25, 0.75, { autofocus: false })
        expect(body.afArea!.current).toBe(singlePoint)
        expect(calls.find(call => call.name === 'ChangeAfArea')?.parameters).toEqual({ X: 1512, Y: 2549 })
        await camera.resetFocusPoint()
        expect(body.afArea!.current).toBe(autoArea)

        // Disconnecting puts it back too; an area chosen since the point stays.
        await camera.setFocusPoint(0.5, 0.5, { autofocus: false })
        await camera.disconnect()
        expect(body.afArea!.current).toBe(autoArea)
        await camera.setFocusPoint(0.5, 0.5, { autofocus: false })
        expect(await camera.setFocusArea('Wide S')).toBe('Wide S')
        await camera.resetFocusPoint()
        expect(body.afArea!.current).toBe(0x8018)
    })

    it('refuses a point in auto-area AF it cannot switch, before any focus command, and says so in getCapabilities', async () => {
        // Advertised, but auto-area is the only choice.
        const fixed = nikonCamera({ afArea: { current: 0x8011, choices: [0x8011] } })
        expect((await fixed.camera.getCapabilities()).operations?.setFocusPoint).toMatchObject({
            supported: false,
            reason: expect.stringContaining('auto-area AF'),
        })
        await expect(fixed.camera.setFocusPoint(0.5, 0.5)).rejects.toBeInstanceOf(CameraUnsupportedError)
        // Not advertised (the bench Z5 II): its live view reports auto-area AF.
        const z5 = nikonCamera({ afModeState: 2 })
        const refused = await z5.camera.setFocusPoint(0.5, 0.5).catch(error => error)
        expect(refused).toBeInstanceOf(CameraUnsupportedError)
        expect(refused.message).toContain('auto-area AF')
        for (const { calls } of [fixed, z5])
            expect(calls.filter(call => ['ChangeAfArea', 'AfDrive', 'SetDevicePropValueEx'].includes(call.name))).toEqual([])
    })

    it('in auto-area AF, a point starts tracking there (StartTracking) and keeps the AF-area mode; reset ends tracking', async () => {
        const tracking = ['AfDrive', 'AfDriveCancel', 'ChangeAfArea', 'StartTracking', 'EndTracking', 'DeviceReady', 'StartLiveView', 'GetLiveViewImageEx']
        // The bench Z5 II in AF-A: auto-area, and its first StartTracking after live view starts does nothing.
        const z5 = nikonCamera({ afModeState: 2, advertised: tracking })
        z5.body.ignoredTracking = 1
        await z5.camera.getLiveViewFrame()
        expect((await z5.camera.getCapabilities()).operations?.setFocusPoint).toEqual({ supported: true })
        await z5.camera.setFocusPoint(0.3, 0.35, { autofocus: false })
        expect(z5.calls.filter(call => call.name === 'StartTracking').map(call => call.parameters)).toEqual([
            { X: 1814, Y: 1190 },
            { X: 1814, Y: 1190 },
        ])
        expect(z5.calls.map(call => call.name)).not.toContain('ChangeAfArea')
        await z5.camera.resetFocusPoint()
        expect(z5.calls.filter(call => call.name === 'EndTracking')).toHaveLength(1)
        expect(z5.calls.map(call => call.name)).not.toContain('ChangeAfArea')

        // An advertised AF-area mode that tracks is kept, never switched to a single point.
        const autoArea = 0x8011
        const z6 = nikonCamera({ afArea: { current: autoArea, choices: [autoArea, 0x8010] }, advertised: tracking })
        await z6.camera.setFocusPoint(0.7, 0.65, { autofocus: false })
        expect(z6.body.afArea!.current).toBe(autoArea)
        expect(z6.calls.filter(call => call.name === 'StartTracking')).toHaveLength(1)
        expect(z6.calls.map(call => call.name)).not.toContain('SetDevicePropValueEx')
    })

    it('goes by the advertised AF-area mode, not a live view that still shows the previous one', async () => {
        // Live view reports a new AF-area mode about half a second late (Z5 II): Single Point is read from the property.
        const lagging = nikonCamera({ afArea: { current: 0x8010, choices: [0x8010, 0x8011] }, afModeState: 2 })
        await lagging.camera.setFocusPoint(0.25, 0.75, { autofocus: false })
        expect(lagging.calls.find(call => call.name === 'ChangeAfArea')?.parameters).toEqual({ X: 1512, Y: 2549 })
    })

    it('reports tracking the camera does not show as unknown after two StartTracking, and a refusal as refused', async () => {
        const tracking = ['AfDrive', 'AfDriveCancel', 'ChangeAfArea', 'StartTracking', 'EndTracking', 'DeviceReady', 'StartLiveView', 'GetLiveViewImageEx']
        const stuck = nikonCamera({ afModeState: 2, advertised: tracking })
        stuck.body.followsPoint = false
        await expect(stuck.camera.setFocusPoint(0.1, 0.1, { autofocus: false })).rejects.toBeInstanceOf(CameraOutcomeUnknownError)
        expect(stuck.calls.filter(call => call.name === 'StartTracking')).toHaveLength(2)
        const refusing = nikonCamera({ afModeState: 2, advertised: tracking })
        refusing.body.responses.set('StartTracking', 0x200f)
        await expect(refusing.camera.setFocusPoint(0.5, 0.5)).rejects.toBeInstanceOf(CameraRefusedError)
        expect(refusing.calls.filter(call => call.name === 'StartTracking')).toHaveLength(1)
        expect(refusing.calls.map(call => call.name)).not.toContain('AfDrive')
    })

    it('judges a point in getCapabilities from live view as the call does, and never starts live view to find out', async () => {
        // The bench Z5 II in AF-A: no FocusMeteringMode, and its live view reports auto-area AF.
        const z5 = nikonCamera({ afModeState: 2 })
        expect((await z5.camera.getCapabilities()).operations).not.toHaveProperty('setFocusPoint')
        expect(z5.calls.map(call => call.name)).not.toContain('StartLiveView')
        await z5.camera.getLiveViewFrame()
        expect((await z5.camera.getCapabilities()).operations?.setFocusPoint).toEqual({
            supported: false,
            reason: expect.stringContaining('auto-area AF'),
        })
        await expect(z5.camera.setFocusPoint(0.5, 0.5)).rejects.toBeInstanceOf(CameraUnsupportedError)
        // Another AF-area mode on the camera: both say yes.
        z5.frame.afModeState = 0
        expect((await z5.camera.getCapabilities()).operations?.setFocusPoint).toEqual({ supported: true })
        await z5.camera.setFocusPoint(0.5, 0.5, { autofocus: false })
    })
})

// ------------------------------------------------------------------------------------------ Canon

function words(length: number, ...values: number[]): Uint8Array {
    const wire = new Uint8Array(length)
    const view = new DataView(wire.buffer)
    values.forEach((value, index) => view.setUint32(index * 4, value, true))
    return wire
}

/**
 * A simulated EOS body: CanonGetEventData records for each property (and the FixedMovie state),
 * CanonSetPropValue writes, and a viewfinder frame whose zoom-border segments follow
 * CanonViewfinderPosition.
 */
function canonCamera(initial: { focusMode?: number; servo?: number; video?: boolean; magnification?: number; driveLens?: boolean } = {}) {
    const camera = new Camera({ vendorId: 0x04a9, transport: transport(), keepAlive: false })
    const driver = protocolSession(camera).driver as CanonCamera
    const properties = driver.registry.properties
    const operations = driver.registry.operations
    const body = {
        values: new Map<number, { current: number; choices: number[] }>([
            [properties.CanonFocusMode.code, { current: initial.focusMode ?? 0, choices: [0, 1, 3] }],
            [properties.CanonMovieServoAutofocus.code, { current: initial.servo ?? 1, choices: [0, 1] }],
            [properties.CanonContinuousAutofocus.code, { current: 0, choices: [0, 1] }],
            [properties.CanonLiveViewMode.code, { current: 3, choices: [0, 1, 2, 3] }],
        ]),
        fixedMovie: initial.video ? 1 : 0,
        frame: { x: 2700, y: 1800, magnification: initial.magnification ?? 1 },
        autofocusResponse: 0x2001,
        halfPressResponse: 0x2001,
        /** DriveLens answers in turn; OK once they run out. */
        driveLensResponses: [] as number[],
        /** Viewfinder segment 8: per AF frame flags, kind, x, y, width, height in sensor coordinates. */
        afFrames: [] as number[][],
    }
    const advertised = [
        'CanonGetEventData',
        'CanonSetPropValue',
        'CanonDoAutofocus',
        'CanonCancelAutofocus',
        'CanonRemoteReleaseOn',
        'CanonRemoteReleaseOff',
        'CanonGetViewfinderData',
        'CanonViewfinderPosition',
        ...(initial.driveLens ? ['CanonDriveLens'] : []),
    ].map(name => Object.values(operations).find(operation => operation.name === name)!.code)
    Reflect.set(driver, 'supportedOperations', new Set(advertised))
    const calls: { name: string; parameters: Record<string, unknown> }[] = []
    const writes: { code: number; value: number }[] = []
    const send = async (operation: OperationDefinition, parameters: Record<string, number>, data?: Uint8Array) => {
        calls.push({ name: operation.name, parameters })
        if (operation.name === 'GetDeviceInfo')
            return { code: 0x2001, data: deviceInfo(camera, [], [0x1001, ...advertised]) }
        if (operation.name === 'CanonGetEventData') {
            const records = [...body.values.entries()].flatMap(([code, state]) => [
                canonValue(code, state.current),
                canonAllowedValues(code, state.choices),
            ])
            return { code: 0x2001, data: canonEvents(driver.registry, [...records, canonValue(0xd1c2, body.fixedMovie)]) }
        }
        if (operation.name === 'CanonSetPropValue') {
            const view = new DataView(data!.buffer, data!.byteOffset, data!.byteLength)
            const write = { code: view.getUint32(4, true), value: view.getUint32(8, true) }
            writes.push(write)
            body.values.get(write.code)!.current = write.value
            return { code: 0x2001 }
        }
        if (operation.name === 'CanonDoAutofocus') return { code: body.autofocusResponse }
        if (operation.name === 'CanonDriveLens') return { code: body.driveLensResponses.shift() ?? 0x2001 }
        if (operation.name === 'CanonRemoteReleaseOn') return { code: body.halfPressResponse, parameters: [0] }
        if (operation.name === 'CanonViewfinderPosition') {
            ;[body.frame.x, body.frame.y] = [parameters.X!, parameters.Y!]
            return { code: 0x2001 }
        }
        if (operation.name === 'CanonGetViewfinderData') {
            const { x, y, magnification } = body.frame
            const wire = concatenate([
                concatenate([words(8, 12, 1), Uint8Array.of(0xff, 0xd8, 0xff, 0xd9)]),
                words(12, 12, 4, magnification),
                words(16, 16, 5, x, y),
                words(24, 24, 13, x, y, 600, 400),
                words(16, 16, 14, 6000, 4000),
                words(24, 24, 19, 0, 0, 6000, 4000),
                ...(body.afFrames.length ? [words(12 + body.afFrames.length * 24, 12 + body.afFrames.length * 24, 8, body.afFrames.length, ...body.afFrames.flat())] : []),
            ])
            return { code: 0x2001, data: new CanonLiveViewDatasetCodec(driver.registry).decode(wire).value }
        }
        return { code: 0x2001 }
    }
    vi.spyOn(driver, 'send').mockImplementation(send as never)
    return { camera, body, calls, writes, properties }
}

describe('focus on a simulated Canon body', () => {
    it('reports a timed AF hold as unknown, and refuses when the body accepts neither AF command', async () => {
        const { camera, body, calls } = canonCamera()
        expect(await camera.autofocus()).toBe('unknown')
        expect(calls.map(call => call.name)).toEqual(['CanonDoAutofocus', 'CanonCancelAutofocus'])
        body.autofocusResponse = 0x2019
        body.halfPressResponse = 0x2019
        await expect(camera.autofocus()).rejects.toBeInstanceOf(CameraRefusedError)
    })

    it('moves the AF frame (the zoom border) to a point and back to the centre, confirmed by readback', async () => {
        const { camera, body, calls } = canonCamera()
        await camera.setFocusPoint(0.5, 0.25)
        expect(calls.find(call => call.name === 'CanonViewfinderPosition')?.parameters).toEqual({ X: 2700, Y: 800 })
        // In photo mode it focuses there with a half-press, whose answer says whether it found focus.
        expect(calls.some(call => call.name === 'CanonRemoteReleaseOn')).toBe(true)
        await camera.resetFocusPoint()
        expect(body.frame).toMatchObject({ x: 2700, y: 1800 })
        await camera.setFocusPoint(1, 1, { autofocus: false })
        expect(body.frame).toMatchObject({ x: 5400, y: 3600 })
    })

    it('does not place a point in magnified live view', async () => {
        const { camera, calls } = canonCamera({ magnification: 5 })
        await expect(camera.setFocusPoint(0.5, 0.5)).rejects.toBeInstanceOf(CameraUnsupportedError)
        expect(calls.some(call => call.name === 'CanonViewfinderPosition')).toBe(false)
    })

    it('reports the AF frames the camera draws, never as in focus, and none when magnified or in Wide area', async () => {
        const { camera, body } = canonCamera()
        expect((await camera.getLiveViewFrame()).focusFrames).toEqual([])
        // R6 Mark III layout: a 528-pixel point centred at 0.5,0.5, and one at 0.8,0.7 with its half-press flag set.
        body.afFrames = [[16, 3, 2736, 1736, 528, 528], [17, 1, 4536, 2536, 528, 528]]
        const frames = (await camera.getLiveViewFrame()).focusFrames
        expect(frames).toHaveLength(2)
        expect(frames[0]).toMatchObject({ kind: 'focus', focused: false })
        expect(frames.map(frame => [frame.centerX, frame.centerY].map(value => Number(value.toFixed(3))))).toEqual([[0.5, 0.5], [0.8, 0.7]])
        expect(frames[0]!.width).toBeCloseTo(0.088)
        expect(frames[1]!.focused).toBe(false)
        body.frame.magnification = 5
        expect((await camera.getLiveViewFrame()).focusFrames).toEqual([])
    })

    it('offers live-view quality as High and Low, applied when live view turns on and at once while it runs', async () => {
        // R6 Mark III (2026-12-03): output 3 sent 960x640, 5 and 9 sent 480x320.
        // With the computer's live view off the camera reports no size, so there is no setting to read or write.
        const off = canonCamera()
        off.body.values.get(off.properties.CanonLiveViewMode.code)!.current = 1
        const before = await off.camera.getCapabilities()
        expect(before.controls.liveViewQuality).toBeUndefined()
        expect(before.shortcuts?.previewQuality).toBeUndefined()
        expect(before.shortcutLabels).toBeUndefined()
        await expect(off.camera.setLiveViewQuality('Low')).rejects.toBeInstanceOf(CameraUnsupportedError)
        const session = protocolSession(off.camera)
        session.driver.sessionId = 1
        await session.prepareNativeLiveView()
        const refreshed = await off.camera.getCapabilities()
        expect(refreshed.shortcuts?.previewQuality).toBe('liveViewQuality')
        expect(refreshed.shortcutLabels?.previewQuality).toEqual({ High: 'HQ', Low: 'LQ' })
        expect(refreshed.controls[refreshed.shortcuts!.previewQuality!]).toMatchObject({ value: 'High', allowedValues: ['Low', 'High'] })
        expect(off.writes).toEqual([{ code: off.properties.CanonLiveViewMode.code, value: 3 }])
        expect(await off.camera.getLiveViewQuality()).toBe('High')
        expect(await off.camera.setLiveViewQuality('Low')).toBe('Low')
        expect(off.writes.at(-1)).toEqual({ code: off.properties.CanonLiveViewMode.code, value: 5 })

        await session.stopNativeLiveView()
        expect((await off.camera.getCapabilities()).shortcuts?.previewQuality).toBeUndefined()

        const on = canonCamera()
        expect(await on.camera.setLiveViewQuality('Low')).toBe('Low')
        expect(await on.camera.setLiveViewQuality('High')).toBe('High')
        expect(on.writes).toEqual([
            { code: on.properties.CanonLiveViewMode.code, value: 5 },
            { code: on.properties.CanonLiveViewMode.code, value: 3 },
        ])
        await expect(on.camera.setLiveViewQuality('Medium')).rejects.toBeInstanceOf(CameraRefusedError)
    })

    it('steps focus with DriveLens in live view: Near1-3 and Far1-3, never claiming the end of travel', async () => {
        const { camera, body, calls, writes, properties } = canonCamera({ driveLens: true })
        body.values.get(properties.CanonLiveViewMode.code)!.current = 1
        expect((await camera.getCapabilities()).operations?.nudgeFocus).toEqual({ supported: true })
        expect(await camera.nudgeFocus('near', 'small')).toEqual({ atLimit: false })
        expect(await camera.nudgeFocus('near', 'large')).toEqual({ atLimit: false })
        body.driveLensResponses = [0x2019, 0x2019]
        expect(await camera.nudgeFocus('far', 'medium')).toEqual({ atLimit: false })
        expect(await camera.nudgeFocus('far', 'large')).toEqual({ atLimit: false })
        expect(calls.filter(call => call.name === 'CanonDriveLens').map(call => call.parameters.Step)).toEqual([
            0x0001, 0x0003, 0x8002, 0x8002, 0x8002, 0x8003,
        ])
        // The drive needs host live view: the camera-only output is switched on once.
        expect(writes).toEqual([{ code: properties.CanonLiveViewMode.code, value: 3 }])
    })

    it('refuses a step the camera rejects, and has none when DriveLens is not advertised', async () => {
        const { camera, body } = canonCamera({ driveLens: true })
        body.driveLensResponses = [0x2005]
        await expect(camera.nudgeFocus('near', 'small')).rejects.toBeInstanceOf(CameraRefusedError)
        await expect(camera.nudgeFocus('sideways' as never, 'small')).rejects.toBeInstanceOf(CameraRefusedError)
        const without = canonCamera()
        expect((await without.camera.getCapabilities()).operations?.nudgeFocus).toMatchObject({ supported: false })
        await expect(without.camera.nudgeFocus('near', 'large')).rejects.toBeInstanceOf(CameraUnsupportedError)
    })

    it('resets the point in magnified live view too: the frame goes back to the centre', async () => {
        const { camera, body, calls } = canonCamera({ magnification: 5 })
        body.frame.x = 4000
        body.frame.y = 3000
        await camera.resetFocusPoint()
        expect(calls.filter(call => call.name === 'CanonViewfinderPosition').map(call => call.parameters)).toEqual([
            { X: 2700, Y: 1800 },
        ])
        expect(body.frame).toMatchObject({ x: 2700, y: 1800, magnification: 5 })
    })

    it('names One-Shot, AI Servo and manual AF-S, AF-C and MF, and writes the EOS value', async () => {
        const { camera, writes, properties } = canonCamera()
        const controls = (await camera.getCapabilities()).controls
        expect(controls.focusMode).toMatchObject({ value: 'AF-S', allowedValues: ['AF-S', 'AF-C', 'MF'], source: { name: 'CanonFocusMode' } })
        expect(controls.continuousAutofocus).toMatchObject({ value: 'Off', allowedValues: ['Off', 'On'] })
        expect(await camera.setFocusMode('AF-C')).toBe('AF-C')
        expect(writes).toEqual([{ code: properties.CanonFocusMode.code, value: 1 }])
        await expect(camera.setFocusMode('AF-A')).rejects.toBeInstanceOf(CameraRefusedError)
        expect(writes).toHaveLength(1)
        expect(await camera.getContinuousAutofocus()).toBe('Off')
        expect(await camera.setContinuousAutofocus('On')).toBe('On')
        expect(writes.at(-1)).toEqual({ code: properties.CanonContinuousAutofocus.code, value: 1 })
    })

    it('folds Movie Servo AF into the focus mode in video mode, unless the lens is at MF', async () => {
        const video = canonCamera({ video: true, servo: 1 })
        expect(await video.camera.getFocusMode()).toBe('AF-C')
        expect(await video.camera.setFocusMode('AF-S')).toBe('AF-S')
        expect(video.writes).toEqual([{ code: video.properties.CanonMovieServoAutofocus.code, value: 0 }])

        const manual = canonCamera({ video: true, servo: 1, focusMode: 3 })
        expect((await manual.camera.getCapabilities()).controls.focusMode).toMatchObject({
            value: 'MF',
            source: { name: 'CanonFocusMode' },
        })
    })
})

// ------------------------------------------------------------------------------- Standard PTP

describe('focus on a standard PTP body', () => {
    function genericCamera() {
        const camera = new Camera({ transport: transport() })
        const registry = protocolSession(camera).driver.registry
        const focusMode = registry.properties.FocusMode
        const descriptor = () =>
            propertyDescriptor(registry, { code: focusMode.code, datatype: focusMode.datatype, current: 2, choices: [1, 2] })
        vi.spyOn(protocolSession(camera).driver, 'send').mockImplementation((async (operation: OperationDefinition) => {
            if (operation.name === 'GetDeviceInfo') return { code: 0x2001, data: deviceInfo(camera, [focusMode.code], [0x1001]) }
            if (operation.name === 'GetDevicePropDesc') return { code: 0x2001, data: descriptor() }
            return { code: 0x2001 }
        }) as never)
        return camera
    }

    it('reports every focus operation as unsupported, with the reason, and throws CameraUnsupportedError', async () => {
        const camera = genericCamera()
        const { operations, controls } = await camera.getCapabilities()
        const focusOperations = ['autofocus', 'setFocusPoint', 'resetFocusPoint', 'nudgeFocus'] as const
        expect(focusOperations.every(name => operations?.[name]?.supported === false)).toBe(true)
        expect(controls.focusMode).toMatchObject({ value: 'AF', allowedValues: ['MF', 'AF'] })
        await expect(camera.autofocus()).rejects.toBeInstanceOf(CameraUnsupportedError)
        await expect(camera.setFocusPoint(0.5, 0.5)).rejects.toBeInstanceOf(CameraUnsupportedError)
        await expect(camera.resetFocusPoint()).rejects.toBeInstanceOf(CameraUnsupportedError)
        await expect(camera.nudgeFocus('near', 'small')).rejects.toBeInstanceOf(CameraUnsupportedError)
    })
})
