/**
 * Definitions added from test-bench captures (EOS R6 Mark III, Z6 III) and from libgphoto2's
 * camlibs/ptp2 tables. Byte strings marked "captured" are the exact wire values recorded on the
 * darkgrade test bench; the rest check the shapes the cited libgphoto2 helpers use.
 */
import { Camera } from '@camera/index'
import { VendorExtensionCamera } from '@vendors/generic/vendor-extension-camera'
import { NikonEventListCodec } from '@vendors/nikon/datasets/nikon-event-list-dataset'
import { VendorIDs } from '@ptp/definitions/vendor-ids'
import { createCanonRegistry, createNikonRegistry, createSonyRegistry } from '@vendors/registry'
import { nikonOperationRegistry } from '@vendors/nikon/definitions/nikon-operation-definitions'
import { nikonReferenceOperations } from '@vendors/nikon/definitions/nikon-reference-operation-definitions'
import { answeringTransport, ptpContainer } from '@tests/fixtures/ptp-wire'
import { describe, expect, it } from 'vitest'
import { protocolSession } from '@camera/protocol-session'

/** Records command containers and answers every transaction with OK, after a data phase when one is given. */
function recordingTransport(dataReplies: Map<number, Uint8Array> = new Map()) {
    const commands: number[][] = []
    const dataPhases: Uint8Array[] = []
    const { transport } = answeringTransport(container => {
        if (container.type === 2) return void dataPhases.push(container.payload)
        commands.push([container.code, ...container.parameters])
        const data = dataReplies.get(container.code)
        return [
            ...(data ? [ptpContainer(2, container.code, container.transactionId, data)] : []),
            ptpContainer(3, 0x2001, container.transactionId),
        ]
    })
    return { transport, commands, dataPhases }
}

function cameraFor(vendorId: number) {
    const recorded = recordingTransport()
    const camera = new Camera({ transport: recorded.transport, vendorId })
    return { ...recorded, camera, registry: protocolSession(camera).driver.registry }
}

describe('Canon EOS definitions', () => {
    const registry = createCanonRegistry(true)
    const remoteMode = registry.operations.CanonSetRemoteMode.operationParameters[0].codec(registry)

    it('reads the captured R6 III folder record without inventing a decoder or additional selectors', async () => {
        const bytes = Uint8Array.from(Buffer.from('14000000000020a33130304d5344434600000000', 'hex'))
        const recorded = recordingTransport(new Map([[0x9195, bytes]]))
        const camera = new Camera({ transport: recorded.transport, vendorId: VendorIDs.CANON })
        const response = await protocolSession(camera).send(registry.operations.CanonGetFolderRecord, { Selector: 'OBSERVED_FOLDER' })
        expect(recorded.commands).toEqual([[0x9195, 1]])
        expect(response.code).toBe(0x2001)
        expect(response.data).toEqual(bytes)
        expect(recorded.dataPhases).toEqual([])
    })

    it('replays the public R5 Mark II remote-mode 2 request without changing the default ENABLE encoding', async () => {
        // gphoto/libgphoto2#1028 comment 2382684065, remote-capture.txt:
        // transaction 21: 10000000010014911500000002000000; response 0x2001.
        const { camera, commands } = cameraFor(VendorIDs.CANON)
        // 5 was captured on the EOS R6 Mark III; 0x15 and 0x11 are libgphoto2 EOS M defaults.
        for (const raw of [0x05, 0x15, 0x11])
            expect(remoteMode.decode(Uint8Array.of(raw, 0, 0, 0)).value).toBe(`MODE_0x${raw.toString(16).padStart(2, '0')}`)
        const mode = remoteMode.decode(Uint8Array.of(2, 0, 0, 0)).value
        expect(mode).toBe('MODE_0x02')
        await protocolSession(camera).send(registry.operations.CanonSetRemoteMode, { RemoteMode: mode })
        await protocolSession(camera).send(registry.operations.CanonSetRemoteMode, { RemoteMode: 'ENABLE' })
        expect(commands).toEqual([[0x9114, 2], [0x9114, 1]])
    })

    it('expresses the EOS M combined release CanonRemoteReleaseOn [3, 0] that libgphoto2 sends', () => {
        const releaseMode = registry.operations.CanonRemoteReleaseOn.operationParameters[0].codec(registry)
        expect([...releaseMode.encode('FOCUS_AND_SHUTTER')]).toEqual([0x03, 0, 0, 0])
        expect(releaseMode.decode(Uint8Array.of(0x03, 0, 0, 0)).value).toBe('FOCUS_AND_SHUTTER')
    })

    it('sends the captured R6 Mark III requests byte for byte', async () => {
        const { camera, commands, registry: canon } = cameraFor(VendorIDs.CANON)
        const operations = canon.operations as ReturnType<typeof createCanonRegistry>['operations']
        await protocolSession(camera).send(operations.CanonGetCameraSupport, {
            Selector: 0x10000,
            PropertyCode: 0x80000518,
            Reserved: 0,
        })
        await protocolSession(camera).send(operations.CanonSetUILock, { Reserved: 0 })
        await protocolSession(camera).send(operations.CanonResetUILock, {})
        await protocolSession(camera).send(operations.CanonGetRemoteErrLogMode, {})
        await protocolSession(camera).send(operations.CanonGetDebugLogEx, { Selector: 0 })
        await protocolSession(camera).send(operations.CanonSetRemoteMode, { RemoteMode: 'MODE_0x05' })
        expect(commands).toEqual([
            [0x913f, 0x10000, 0x80000518, 0],
            [0x911b, 0],
            [0x911c],
            [0x917c],
            [0x917d, 0],
            [0x9114, 5],
        ])
    })
})

describe('Nikon definitions', () => {
    const registry = createNikonRegistry(true)

    it('decodes the GetEvent queue (UINT16 count, then UINT16 code + UINT32 parameter entries)', () => {
        const codec = new NikonEventListCodec(registry)
        const bytes = Uint8Array.of(0x02, 0x00, 0x02, 0x40, 0x01, 0x00, 0x00, 0x00, 0x06, 0x40, 0x0f, 0x50, 0x00, 0x00)
        expect(codec.decode(bytes)).toEqual({
            value: [
                { code: 0x4002, parameter: 1 },
                { code: 0x4006, parameter: 0x500f },
            ],
            bytesRead: 14,
        })
        expect(codec.encode(codec.decode(bytes).value)).toEqual(bytes)
        expect(codec.decode(Uint8Array.of(0, 0)).value).toEqual([])
        expect(() => codec.decode(Uint8Array.of(0x03, 0x00, 0x02, 0x40))).toThrow('declares 3 events')
        expect(() => codec.decode(Uint8Array.of(0, 0, 6, 0x40, 0x0f, 0x50, 0, 0))).toThrow('Unexpected bytes')
        for (const offset of [-1, 0.5, NaN, bytes.length + 1])
            expect(() => codec.decode(bytes, offset)).toThrow('offset')
        for (const event of [{ code: 0x10000, parameter: 1 }, { code: 0x4006, parameter: -1 },
            { code: 0x4006, parameter: 0x100000000 }])
            expect(() => codec.encode([event])).toThrow('Invalid')
        expect(() => codec.encode(Array.from({ length: 0x10000 }, () => ({ code: 0x4006, parameter: 1 })))).toThrow('Too many')
    })

    it('sends the captured Z6 III wireless requests byte for byte', async () => {
        const { camera, commands, dataPhases, registry: nikon } = cameraFor(VendorIDs.NIKON)
        const operations = nikon.operations as ReturnType<typeof createNikonRegistry>['operations']
        const authenticate = operations.WirelessAuthenticate
        const password = protocolSession(camera).driver.resolveCodec(authenticate.dataCodec).encode('')
        await protocolSession(camera).send(operations.GetWirelessHardwareType, {})
        await protocolSession(camera).send(operations.GetSupportedWirelessProfileTypes, {})
        await protocolSession(camera).send(authenticate, {}, password)
        await protocolSession(camera).send(operations.CompleteWirelessPairing, { Status: 0x2001 })
        expect(commands).toEqual([[0x935d], [0x936d], [0x90e8], [0x935a, 0x2001]])
        // Captured: empty password as the PTP string 01 00 00.
        expect([...dataPhases[0]]).toEqual([0x01, 0x00, 0x00])
    })
})

describe('vendor classes selected by USB vendor ID', () => {
    it.each([
        [VendorIDs.FUJIFILM, 'FujiGetDeviceInfo', 0x902b],
        [VendorIDs.PANASONIC, 'PanasonicInitiateCapture', 0x9404],
        [VendorIDs.OLYMPUS, 'OlympusOmdCapture', 0x9481],
        [VendorIDs.OM_DIGITAL, 'OlympusGetLiveViewImage', 0x9484],
        [VendorIDs.LEICA, 'LeicaLEOpenSession', 0x9005],
        [VendorIDs.SIGMA, 'SigmaSnap', 0x901b],
    ])('vendor 0x%s gets its operations on top of the standard ones', (vendorId, name, code) => {
        const { camera, registry } = cameraFor(vendorId)
        expect(protocolSession(camera).driver).toBeInstanceOf(VendorExtensionCamera)
        expect(protocolSession(camera).driver.vendorId).toBe(vendorId)
        expect((registry.operations as Record<string, { code: number }>)[name]?.code).toBe(code)
        expect(registry.operations.GetDeviceInfo.code).toBe(0x1001)
    })

    it('keeps vendor code spaces apart: 0x9016 is Sigma SetDataGroup1, not a Leica operation', () => {
        const named = (vendorId: number) =>
            Object.values(cameraFor(vendorId).registry.operations).filter(operation => operation.code === 0x9016).map(operation => operation.name)
        expect(named(VendorIDs.SIGMA)).toEqual(['SigmaSetDataGroup1'])
        expect(named(VendorIDs.LEICA)).toEqual([])
    })

})


describe('MTP requests observed in Fujifilm recordings', () => {
    it('preserves all five list selectors and raw response bytes', async () => {
        const bytes = Uint8Array.of(0, 0, 0, 0)
        const recorded = recordingTransport(new Map([[0x9805, bytes]]))
        const camera = new Camera({transport: recorded.transport, vendorId: 0x04cb})
        const response = await protocolSession(camera).send(protocolSession(camera).driver.registry.operations.MtpGetObjectPropList, {
            ObjectHandle: 2, ObjectFormatCode: 0, ObjectPropertyCode: 0xffffffff, GroupCode: 0, Depth: 0,
        })
        expect(recorded.commands).toEqual([[0x9805, 2, 0, 0xffffffff, 0, 0]])
        expect(response.data).toEqual(bytes)
        expect(recorded.dataPhases).toEqual([])
    })
    it('can express the captured single-parameter DeleteObject and an explicit format filter', async () => {
        const {camera, registry, commands} = cameraFor(0x04cb)
        await protocolSession(camera).send(registry.operations.DeleteObject, {ObjectHandle: 2})
        await protocolSession(camera).send(registry.operations.DeleteObject, {ObjectHandle: 3, ObjectFormatCode: 0x3801})
        expect(commands).toEqual([[0x100b, 2], [0x100b, 3, 0x3801]])
    })
})


it('expresses legacy Sony protocol 2.00 without a version-3 option word', async () => {
    // Public ILCE-7M2 recording by tmandys: libgphoto2 issue 981, comment 2189832650.
    const {camera, commands} = cameraFor(0x054c)
    const registry = createSonyRegistry(true)
    await protocolSession(camera).send(registry.operations.SDIO_GetExtDeviceInfo, {initiatorVersion: '2.00'})
    await protocolSession(camera).send(registry.operations.SDIO_GetExtDeviceInfo, {initiatorVersion: '3.00', flagOfDevicePropertyOption: 'ENABLE'})
    await protocolSession(camera).send(registry.operations.SDIO_SetExtDevicePropValue, {DevicePropCode: 0xd25a}, Uint8Array.of(1, 0))
    await protocolSession(camera).send(registry.operations.SDIO_ControlDevice, {sdiControlCode: 0xd2c2}, Uint8Array.of(2, 0))
    expect(commands).toEqual([[0x9202, 200], [0x9202, 300, 1], [0x9205, 0xd25a], [0x9207, 0xd2c2]])
})

describe('Nikon operations named from the Z6 III command reference', () => {
    const definitions = Object.values(nikonReferenceOperations)

    it('gives each code one definition, none of them a code a driver already uses under another name', () => {
        const every = Object.values(nikonOperationRegistry)
        expect(new Set(every.map(definition => definition.code)).size).toBe(every.length)
        expect(new Set(every.map(definition => definition.name)).size).toBe(every.length)
        expect(definitions).toHaveLength(59)
        for (const definition of definitions) {
            expect(definition.code).toBeGreaterThanOrEqual(0x9000)
            expect(definition.description.length).toBeGreaterThan(10)
        }
    })

    it('sends the parameters in the order the reference gives, with no data phase where it has none', async () => {
        const { camera, commands, dataPhases } = cameraFor(VendorIDs.NIKON)
        const session = protocolSession(camera)
        await session.send(nikonReferenceOperations.ChangeMonitorOff, { MonitorOffStatus: 1 })
        await session.send(nikonReferenceOperations.ChangeAELock, { LockValue: 1, LockType: 1 })
        await session.send(nikonReferenceOperations.SetFlickerReductionShutterSpeed, { Direction: 0, Steps: 3 })
        await session.send(nikonReferenceOperations.ClearEvent, {})
        expect(commands).toEqual([[0x9422, 1], [0x9426, 1, 1], [0x9463, 0, 3], [0x9461]])
        expect(dataPhases).toEqual([])
    })

    it('decodes the response parameters the reference lists', async () => {
        // GetVideoCodec answers in its response: 0x01 H.265 at 10 bits here.
        const { transport } = answeringTransport(container => [ptpContainer(3, 0x2001, container.transactionId, Uint8Array.of(0x01, 0, 0, 0, 10, 0, 0, 0))])
        const camera = new Camera({ transport, vendorId: VendorIDs.NIKON })
        const response = await protocolSession(camera).send(nikonReferenceOperations.GetVideoCodec, { ObjectHandle: 0x00010042 })
        expect(response.code).toBe(0x2001)
        expect(response.parameters).toEqual([0x01, 10])
    })
})
