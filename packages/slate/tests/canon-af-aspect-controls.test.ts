/**
 * Canon's aspect ratio (0xD194) and "Subject to detect" (0xD229, offered as subjectDetection and
 * detectionSubject) on a simulated EOS body whose events are encoded with the real codec. Values from
 * EDSDK 13.21.10 and an R6 Mark III probe (darkgrade02, 2026-12-02).
 */
import { CameraRefusedError } from '@camera/errors'
import { Camera } from '@camera/index'
import { protocolSession } from '@camera/protocol-session'
import type { OperationDefinition } from '@ptp/types/operation'
import { deviceInfo, fakeTransport } from '@tests/fixtures/camera-fixtures'
import { canonAllowedValues, canonEvents, canonValue } from '@tests/fixtures/canon-events'
import type { CanonCamera } from '@vendors/canon/canon-camera'
import { afterEach, describe, expect, it, vi } from 'vitest'

afterEach(() => vi.restoreAllMocks())

const ASPECT = 0xd194,
    SUBJECT = 0xd229,
    FIXED_MOVIE = 0xd1c2

function canonBody(properties: Record<number, { current: number; choices?: number[] }>) {
    const camera = new Camera({ vendorId: 0x04a9, transport: fakeTransport(), keepAlive: false })
    const driver = protocolSession(camera).driver as CanonCamera
    Reflect.set(driver, 'supportedOperations', new Set([0x1001]))
    const initial: Record<number, { current: number; choices?: number[] }> = { [FIXED_MOVIE]: { current: 0 }, ...properties }
    const body = new Map(Object.entries(initial).map(([code, state]) => [Number(code), { ...state }]))
    const writes: { code: number; value: number }[] = []
    const send = async (operation: OperationDefinition, _parameters: unknown, data?: Uint8Array) => {
        if (operation.name === 'GetDeviceInfo') return { code: 0x2001, data: deviceInfo(camera, [], [0x1001, 0x9110, 0x9116]) }
        if (operation.name === 'CanonSetPropValue') {
            const view = new DataView(data!.buffer, data!.byteOffset, data!.byteLength)
            const code = view.getUint32(4, true),
                value = view.getUint32(8, true)
            writes.push({ code, value })
            const property = body.get(code)
            if (property) property.current = value
            return { code: 0x2001 }
        }
        expect(operation.name).toBe('CanonGetEventData')
        const records = [...body].flatMap(([code, property]) => [
            canonValue(code, property.current),
            ...(property.choices ? [canonAllowedValues(code, property.choices)] : []),
        ])
        return { code: 0x2001, data: canonEvents(driver.registry, records) }
    }
    vi.spyOn(driver as unknown as { sendTransaction: typeof send }, 'sendTransaction').mockImplementation(send)
    return { camera, writes }
}

const r6 = () =>
    canonBody({
        [ASPECT]: { current: 0, choices: [0, 1, 2, 7, 13] },
        [SUBJECT]: { current: 1, choices: [0, 1, 2, 3, 4] },
    })

describe('Canon aspect ratio', () => {
    it('reads and writes the still aspect ratio by its name', async () => {
        const { camera, writes } = r6()
        const { controls } = await camera.getCapabilities()
        expect(controls.aspectRatio).toMatchObject({ value: '3:2', allowedValues: ['3:2', '1:1', '4:3', '16:9', '3:2 (1.6x crop)'] })
        expect(await camera.setAspectRatio('16:9')).toBe('16:9')
        expect(await camera.setAspectRatio('3:2 (1.6x crop)')).toBe('3:2 (1.6x crop)')
        expect(writes).toEqual([
            { code: ASPECT, value: 7 },
            { code: ASPECT, value: 13 },
        ])
    })
})

describe('Canon subject detection', () => {
    it('offers detection on/off and the subject, from "Subject to detect"', async () => {
        const { camera } = r6()
        const { controls } = await camera.getCapabilities()
        expect(controls.subjectDetection).toMatchObject({ value: 'On', allowedValues: ['Off', 'On'], writable: true })
        expect(controls.detectionSubject).toMatchObject({ value: 'People', allowedValues: ['People', 'Animals', 'Vehicles', 'Auto'] })
        expect(await camera.getSubjectDetection()).toBe('On')
        expect(await camera.getDetectionSubject()).toBe('People')
    })

    it('turns detection off as None and back on with the subject it had', async () => {
        const { camera, writes } = r6()
        expect(await camera.setDetectionSubject('Animals')).toBe('Animals')
        expect(await camera.setSubjectDetection('Off')).toBe('Off')
        expect((await camera.getCapabilities()).controls.detectionSubject).toBeUndefined()
        expect(await camera.setSubjectDetection('On')).toBe('On')
        expect(writes).toEqual([
            { code: SUBJECT, value: 2 },
            { code: SUBJECT, value: 0 },
            { code: SUBJECT, value: 2 },
        ])
    })

    it('turns detection on with Auto when the camera was never seen with a subject', async () => {
        const { camera, writes } = canonBody({ [SUBJECT]: { current: 0, choices: [0, 1, 2, 3, 4] } })
        expect(await camera.setSubjectDetection('On')).toBe('On')
        expect(writes).toEqual([{ code: SUBJECT, value: 4 }])
    })

    it('refuses a subject the camera does not offer, without a write', async () => {
        const { camera, writes } = canonBody({ [SUBJECT]: { current: 1, choices: [0, 1, 2] } })
        await expect(camera.setDetectionSubject('Vehicles')).rejects.toBeInstanceOf(CameraRefusedError)
        expect(writes).toEqual([])
    })

    it('reads an unknown subject value as unrecognized and offers no views of it', async () => {
        const { camera } = canonBody({ [SUBJECT]: { current: 9, choices: [0, 1, 9] } })
        const { controls } = await camera.getCapabilities()
        expect(controls.subjectDetection).toBeUndefined()
        expect(controls.detectionSubject).toBeUndefined()
    })
})
