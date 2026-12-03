import { GenericCamera } from '@vendors/generic/generic-camera'
import { Camera } from '@camera/index'
import { protocolSession } from '@camera/protocol-session'
import type { TransactionPolicy } from '@ptp/transaction-channel'
import { Logger } from '@core/logger'
import { DeviceInfoCodec } from '@ptp/datasets/device-info-dataset'
import { DevicePropDescCodec } from '@ptp/datasets/device-prop-desc-dataset'
import { NikonEventListCodec } from '@vendors/nikon/datasets/nikon-event-list-dataset'
import { SDIExtDevicePropInfoCodec } from '@vendors/sony/datasets/sdi-ext-device-prop-info-dataset'
import { createCanonRegistry, createNikonRegistry, createSonyRegistry, type Registry } from '@vendors/registry'
import type { OperationDefinition } from '@ptp/types/operation'
import type { TransportInterface } from '@transport/interfaces/transport.interface'
import { recordPtpTransport, type CapturedPtpTransaction } from '@transport/ptp-trace'
import { capturePropertyCodes, captureRegistry, captureTextProperties } from '@vendors/capture-properties'
import { NikonEventDataCodec } from '@vendors/nikon/event-data'
import { decodeNikonVendorCodes } from '@vendors/nikon/vendor-codes'
import { qualifyProfileProperty } from '@vendors/profile-qualification'
import { captureDriverImage } from '@vendors/generic/capture-driver-image'
import { holdModes, type ModeStep } from '@vendors/generic/body-mode'

type TraceTransaction = Omit<CapturedPtpTransaction, 'dataFromHost' | 'response'> & {
    dataFromHost?: string
    response: { code: number; parameters: number[]; data?: string }
    redactions?: string[]
}
export interface ProfileObservation {
    kind: 'canon-event-record' | 'sony-property-descriptor'
    operation: number
    transactionId: number
    property: number
    code?: number
    data: string
}
export interface ProfileCaptureOptions {
    vendorId: number
    productId: number
    serialNumber?: string
    revision: string
    initialize?: boolean
    liveView?: boolean
    /**
     * Explicitly writes a new still; autofocus is stated separately from transfer success. A still goes
     * to the card through Camera's takePhoto, its card file's bytes returned with it. `memory` is the driver's own
     * host-memory release (Nikon SDRAM), which takePhoto does not offer, for the simulation's contract.
     */
    takePhoto?: { autofocus: boolean; destination?: 'card' | 'memory'; rawCompression?: 'lossless' }
    /** Repeat still/live in the same session to expose state left behind by an earlier operation. */
    repetitions?: number
    maxProperties?: number
    timeoutSeconds?: number
    onCheck?: (check: { id: string; status: string; detail?: string }) => void
    qualify?: { property: number; value: string | number }
}
/**
 * One still and its bytes, resolved to their length. On the card it is Camera's own photo (each brand's
 * still mode, priority and destination claimed and restored by takePhoto) with the card file's bytes;
 * lossless RAW is set with the typed setting for that photo and put back after it.
 */
async function takeProfilePhoto(
    camera: Camera,
    { autofocus, destination, rawCompression }: NonNullable<ProfileCaptureOptions['takePhoto']>
): Promise<number> {
    if (destination === 'memory') {
        const photo = await captureDriverImage(camera, { autofocus, destination, ...(rawCompression && { rawCompression }) })
        if (!photo.info || !photo.data?.length) throw new Error('No transferred still photo with metadata')
        return photo.data.length
    }
    const lossless: ModeStep = async () => {
        const original = await camera.getRawCompression()
        if (original === 'Lossless') return undefined
        return {
            apply: async () => void (await camera.setRawCompression('Lossless')),
            restore: async () => void (await camera.setRawCompression(original)),
        }
    }
    return holdModes(rawCompression ? [lossless] : [], async () => {
        // Saved to the card, its bytes returned: on Sony the card file, not the reduced host copy. (In
        // Matrix's FX2 model a later downloadMedia of the new id reads as gone, so the bytes come with the photo.)
        const photo = await camera.takePhoto({ autofocus, destination: 'computer' })
        const data = photo.destination === 'computer' ? photo.data : undefined
        if (!data?.length || data.length !== photo.sizeBytes) throw new Error('New card image transfer length mismatch')
        return data.length
    }, 'RAW compression')
}

const hex = (bytes: Uint8Array) => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
/** Empty only the original DeviceInfo serial field, leaving every other byte unchanged. */
export function redactDeviceInfoSerial(data: Uint8Array): Uint8Array {
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
    const stringEnd = (offset: number) => {
        if (offset >= data.length) throw new Error('Truncated DeviceInfo string')
        const end = offset + 1 + data[offset] * 2
        if (end > data.length) throw new Error('Truncated DeviceInfo string')
        return end
    }
    let offset = stringEnd(8) + 2
    for (let array = 0; array < 5; array++) {
        if (offset + 4 > data.length) throw new Error('Truncated DeviceInfo array')
        offset += 4 + view.getUint32(offset, true) * 2
        if (offset > data.length) throw new Error('Truncated DeviceInfo array')
    }
    for (let field = 0; field < 3; field++) offset = stringEnd(offset)
    if (stringEnd(offset) !== data.length) throw new Error('Unexpected DeviceInfo trailer')
    const result = new Uint8Array(offset + 1)
    result.set(data.subarray(0, offset))
    return result
}

/** These vendor datasets contain only protocol versions and counted numeric code lists. */
function numericCapabilityPayload(data: Uint8Array, vendorId: number, operation: number): boolean {
    if (vendorId === 0x04b0 && (operation === 0x941c || operation === 0x90c7)) {
        const codec =
            operation === 0x941c
                ? new NikonEventDataCodec(createNikonRegistry(true))
                : new NikonEventListCodec(createNikonRegistry(true))
        if (codec.decode(data).bytesRead !== data.length) throw new Error('Unexpected Nikon event trailer')
        return true
    }
    const format =
        vendorId === 0x04a9 && operation === 0x9108
            ? { offset: 4, widths: [4, 4, 4] }
            : vendorId === 0x054c && operation === 0x9202
              ? { offset: 2, widths: [2, 2] }
              : vendorId === 0x04b0 && operation === 0x9439
                ? { offset: 0, widths: [4] }
                : vendorId === 0x04b0 && operation === 0x90ca
                  ? { offset: 0, widths: [2] }
                  : undefined
    if (!format) return false
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
    let offset = format.offset
    for (const width of format.widths) {
        if (offset + 4 > data.length) throw new Error('Truncated capability count')
        const count = view.getUint32(offset, true)
        if (count > 4096) throw new Error('Capability count exceeds capture bound')
        offset += 4 + count * width
        if (offset > data.length) throw new Error('Truncated capability array')
    }
    if (offset !== data.length) throw new Error('Unexpected capability trailer')
    return true
}

/** A serial-free, deliberately scoped snapshot. Omitted payloads remain visibly incomplete. */
export function sanitizeProfileTransaction(
    transaction: CapturedPtpTransaction,
    vendorId: number,
    observations: ProfileObservation[]
): TraceTransaction {
    const { dataFromHost, response, ...request } = transaction
    const result: TraceTransaction = { ...request, response: { code: response.code, parameters: response.parameters } }
    const safe = capturePropertyCodes(vendorId)
    const property = transaction.parameters[0]
    if (vendorId === 0x054c && transaction.operation === 0x9201) {
        const standardHandshake =
            transaction.parameters.length === 3 &&
            [1, 2, 3].includes(property) &&
            transaction.parameters[1] === 0 &&
            transaction.parameters[2] === 0 &&
            response.code === 0x2001 &&
            !dataFromHost?.length
        if (standardHandshake) {
            if (!response.parameters.length && !response.data?.length) return result
            return { ...result, response: { code: response.code, parameters: [] },
                redactions: ['unused-sony-handshake-reply'] }
        }
        return { ...result, parameters: [], response: { code: response.code, parameters: [] }, redactions: ['authentication-payload'] }
    }
    const propertyOperation = [0x1014, 0x1015, 0x1016, 0x943a, 0x943b, 0x943c, 0x9251].includes(transaction.operation) ||
        vendorId === 0x054c && [0x9205, 0x9207].includes(transaction.operation)
    const answered = response.code === 0x2001 ? response.data : undefined
    if (vendorId === 0x04a9 && transaction.operation === 0x9110 && dataFromHost && !response.data && !transaction.parameters.length) {
        const view = new DataView(dataFromHost.buffer, dataFromHost.byteOffset, dataFromHost.byteLength)
        if (dataFromHost.length >= 12 && dataFromHost.length <= 24 &&
            view.getUint32(0, true) === dataFromHost.length && safe.has(view.getUint32(4, true))) {
            result.dataFromHost = hex(dataFromHost)
            return result
        }
    }
    if (answered && transaction.operation === 0x1001) {
        result.response.data = hex(redactDeviceInfoSerial(answered))
        result.redactions = ['device-serial']
        return result
    }
    if (answered && numericCapabilityPayload(answered, vendorId, transaction.operation)) {
        result.response.data = hex(answered)
        return result
    }
    const text = captureTextProperties[vendorId]?.[property]
    if (text && answered && response.code === 0x2001 && !dataFromHost && [0x1014, 0x943a].includes(transaction.operation)) {
        // A text descriptor is kept only whole, and only when every value it carries has the accepted shape;
        // anything else stays out like any unscoped payload.
        const decoded = new DevicePropDescCodec(captureRegistry(vendorId), transaction.operation === 0x943a).decode(answered)
        const { devicePropertyCode, dataType, factoryDefaultValue, currentValueRaw, supportedValuesRaw, formFlag } = decoded.value
        const values = [factoryDefaultValue, currentValueRaw, ...(supportedValuesRaw ?? [])]
        if (devicePropertyCode === property && dataType === 0xffff && decoded.bytesRead === answered.length &&
            (formFlag === 0 || formFlag === 2) && values.every(value => typeof value === 'string' && text.test(value))) {
            result.response.data = hex(answered)
            return result
        }
    }
    if (propertyOperation && safe.has(property)) {
        if (answered && [0x1014, 0x943a, 0x9251].includes(transaction.operation)) {
            const codec =
                transaction.operation === 0x9251
                    ? new SDIExtDevicePropInfoCodec(createSonyRegistry(true))
                    : new DevicePropDescCodec(captureRegistry(vendorId), transaction.operation === 0x943a)
            const decoded = codec.decode(answered)
            const { devicePropertyCode, dataType } = decoded.value
            if (devicePropertyCode !== property || dataType < 1 || dataType > 10 || decoded.bytesRead !== answered.length)
                throw new Error('Property descriptor is not a complete numeric control')
        } else if ((response.data?.length ?? 0) > 16 || (dataFromHost?.length ?? 0) > 16)
            throw new Error('Scalar property payload exceeds capture scope')
        if (response.data) result.response.data = hex(response.data)
        if (dataFromHost) result.dataFromHost = hex(dataFromHost)
        return result
    }
    if (answered && vendorId === 0x04a9 && transaction.operation === 0x9116) {
        const bytes = answered
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
        for (let offset = 0; offset + 8 <= bytes.length;) {
            const size = view.getUint32(offset, true)
            if (size <= 8) break
            if (size < 12 || offset + size > bytes.length) throw new Error('Truncated Canon event record')
            const code = view.getUint32(offset + 4, true)
            const property = view.getUint32(offset + 8, true)
            if ((code === 0xc189 || code === 0xc18a) && safe.has(property))
                observations.push({ kind: 'canon-event-record', operation: transaction.operation,
                    transactionId: transaction.transactionId, code, property, data: hex(bytes.subarray(offset, offset + size)) })
            offset += size
        }
    }
    if (answered && vendorId === 0x054c && transaction.operation === 0x9209) {
        const bytes = answered
        if (bytes.length < 8) throw new Error('Truncated Sony inventory header')
        const count = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0, true)
        if (count > 4096) throw new Error('Sony inventory count exceeds capture bound')
        const codec = new SDIExtDevicePropInfoCodec(createSonyRegistry(true))
        let offset = 8
        for (let index = 0; index < count; index++) {
            const decoded = codec.decode(bytes, offset)
            const property = decoded.value.devicePropertyCode
            if (safe.has(property) && decoded.value.dataType >= 1 && decoded.value.dataType <= 10)
                observations.push({ kind: 'sony-property-descriptor', operation: transaction.operation,
                    transactionId: transaction.transactionId, property, data: hex(bytes.subarray(offset, offset + decoded.bytesRead)) })
            offset += decoded.bytesRead
        }
        if (offset !== bytes.length) throw new Error('Unexpected Sony inventory trailer')
    }
    if (response.data || dataFromHost) result.redactions = ['private-or-unscoped-payload']
    return result
}

/** The read-only profile's own standard-PTP driver, with the capture registry and its transaction policy. */
function readOnlyCamera(transport: TransportInterface, logger: Logger, registry: Registry, policy: Partial<TransactionPolicy>): () => GenericCamera {
    const driver = new GenericCamera(transport, logger)
    Object.assign(driver, { registry })
    driver.configureTransactions(policy)
    return () => driver
}

/** Runs only when explicitly invoked; callers own the physical bench lease and recovery policy. */
export async function captureCameraProfile(source: TransportInterface, options: ProfileCaptureOptions) {
    if (options.liveView && !options.initialize) throw new Error('Live view requires explicit initialization')
    if (options.takePhoto && (!options.initialize || typeof options.takePhoto.autofocus !== 'boolean'))
        throw new Error('Still capture requires explicit initialization and autofocus choice')
    if (options.takePhoto?.destination !== undefined && !['card', 'memory'].includes(options.takePhoto.destination))
        throw new Error('Still destination must be card or memory')
    if (options.takePhoto?.rawCompression !== undefined &&
        (options.takePhoto.rawCompression !== 'lossless' || options.vendorId !== 0x04b0))
        throw new Error('Lossless RAW recording requires a Nikon camera')
    const repetitions = options.repetitions ?? 1
    if (!Number.isInteger(repetitions) || repetitions < 1 || repetitions > 3 ||
        (repetitions > 1 && !options.takePhoto && !options.liveView))
        throw new Error('Repeat 1–3 explicit still/live workflows')
    if (options.qualify && !options.initialize) throw new Error('Property qualification requires explicit initialization')
    const limit = options.maxProperties ?? 128
    const seconds = options.timeoutSeconds ?? 60
    if (!Number.isInteger(limit) || limit < 1 || limit > 512) throw new Error('maxProperties must be between 1 and 512')
    if (!Number.isInteger(seconds) || seconds < 5 || seconds > 300)
        throw new Error('timeoutSeconds must be between 5 and 300')
    const capturedAt = new Date().toISOString()
    const deadline = Date.now() + seconds * 1000
    const transactions: TraceTransaction[] = []
    const observations: ProfileObservation[] = []
    const checks: Array<{ id: string; status: 'pass' | 'error' | 'skipped'; detail?: string }> = []
    const media: Array<{ check: string; bytes: number; metadataPresent: boolean }> = []
    let retainedBytes = 0
    let budgetReached = false
    let qualification: Awaited<ReturnType<typeof qualifyProfileProperty>> | undefined
    const device: { vendorId: number; productId: number; manufacturer?: string; model?: string; firmware?: string } = {
        vendorId: options.vendorId,
        productId: options.productId,
    }
    const trace = recordPtpTransport(source, transaction => {
        if (transactions.length >= 4096) {
            budgetReached = true
            return
        }
        const previousObservations = observations.length
        try {
            const sanitized = sanitizeProfileTransaction(transaction, options.vendorId, observations)
            const bytes =
                ((sanitized.dataFromHost?.length ?? 0) +
                    (sanitized.response.data?.length ?? 0) +
                    observations.slice(previousObservations).reduce((sum, entry) => sum + entry.data.length, 0)) /
                2
            if (retainedBytes + bytes > 8 * 1024 * 1024) {
                budgetReached = true
                throw new Error('Capture retention limit reached')
            }
            retainedBytes += bytes
            transactions.push(sanitized)
        } catch {
            observations.splice(previousObservations)
            const { operation, transactionId, parameters, response } = transaction
            const redactions = ['invalid-or-private-payload']
            transactions.push({ operation, transactionId, parameters, response: { code: response.code, parameters: response.parameters }, redactions })
        }
    })
    const logger = new Logger({ expanded: false })
    const registry = captureRegistry(options.vendorId)
    const descriptorPolicy = { timeoutMilliseconds: 2000, deviceBusyRetries: 0, automaticUSBReset: false }
    const facade = options.initialize
        ? new Camera({
              transport: trace.transport,
              vendorId: options.vendorId,
              // The profile is the inventory; a first-contact inventory would add its own reads.
              firstContact: false,
              // Applied to whichever driver connect selects for the opened body.
              transactionPolicy: descriptorPolicy,
          })
        : undefined
    // Camera.connect may replace its driver once the body's vendor is known, so read it at each use.
    const camera = facade ? () => protocolSession(facade).driver : readOnlyCamera(trace.transport, logger, registry, descriptorPolicy)
    const check = async <T>(id: string, action: () => Promise<T>, cleanup = false): Promise<T | undefined> => {
        if (!cleanup && Date.now() >= deadline) {
            checks.push({ id, status: 'skipped', detail: 'Capture deadline reached' })
            return undefined
        }
        try {
            const value = await action()
            checks.push({ id, status: 'pass' })
            return value
        } catch (error) {
            const failure = error as { name?: string; code?: number }
            const code = typeof failure.code === 'number' ? ` (0x${failure.code.toString(16)})` : ''
            checks.push({ id, status: 'error', detail: `${failure.name || 'Error'}${code}` })
            return undefined
        } finally {
            const last = checks.at(-1)
            if (last) options.onCheck?.(last)
        }
    }
    const send = async (operation: OperationDefinition, parameters: Record<string, unknown> = {}) => {
        const response: { code: number; data?: unknown } = await camera().send(operation, parameters as never, undefined, 1024 * 1024)
        if (response.code !== 0x2001) throw Object.assign(new Error('Camera refused read'), { code: response.code })
        return response.data
    }
    try {
        const { vendorId, productId, serialNumber } = options
        const selection = {
            usb: { filters: [{ vendorId, productId, ...(serialNumber && { serialNumber }), classCode: 6, subclassCode: 1 }] },
        }
        // Initialization opens the vendor session read-only: Sony keeps its dial priority and image routing.
        await check('session', () =>
            facade ? facade.connect({ device: selection, observeOnly: true }) : camera().connect(selection)
        )
        const info = await check('device-info', () => send(registry.operations.GetDeviceInfo))
        if (info) {
            const identity = info as ReturnType<DeviceInfoCodec['decode']>['value']
            Object.assign(device, { manufacturer: identity.manufacturer, model: identity.model, firmware: identity.deviceVersion })
            const supported = new Set(identity.operationsSupportedRaw)
            const safe = capturePropertyCodes(options.vendorId)
            const text = captureTextProperties[options.vendorId] ?? {}
            let properties = identity.devicePropertiesSupported.filter(code => safe.has(code) || code in text)
            if (options.vendorId === 0x054c && options.initialize && supported.has(0x9209)) {
                await check('sony-property-inventory', () =>
                    send(createSonyRegistry(true).operations.SDIO_GetAllExtDevicePropInfo, {
                        flagOfGetOnlyDifferenceData: 0,
                        flagOfDevicePropertyOption: 'ENABLE',
                    })
                )
                const described = observations.filter(item => item.kind === 'sony-property-descriptor')
                properties = [...new Set([...properties, ...described.map(item => item.property)])]
            }
            // Sony's initialized inventory already contains the actual descriptors.
            // Neither standard GetDevicePropDesc nor 0x9251 is implied by those
            // property codes; probing them stalled the FX2 after a valid inventory.
            if (options.vendorId === 0x054c) properties = []
            if (options.vendorId === 0x04b0 && supported.has(0x9439)) {
                const data = await check('nikon-vendor-property-codes', () =>
                    send(createNikonRegistry(true).operations.GetVendorCodes, { Kind: 13 })
                )
                const codes = data instanceof Uint8Array ? decodeNikonVendorCodes(data) : undefined
                if (codes) properties = [...new Set([...properties, ...codes.filter(code => safe.has(code))])]
            }
            for (const property of properties.slice(0, limit)) {
                if (Date.now() >= deadline) break
                const operation =
                    options.vendorId === 0x054c && supported.has(0x9251)
                        ? createSonyRegistry(true).operations.SDIO_GetExtDevicePropValue
                        : options.vendorId === 0x04b0 && supported.has(0x943a)
                          ? createNikonRegistry(true).operations.GetDevicePropDescEx
                          : registry.operations.GetDevicePropDesc
                await check(`property-0x${property.toString(16)}`, () => send(operation, { DevicePropCode: property }))
            }
            if (options.vendorId === 0x04a9) {
                const operations = createCanonRegistry(true).operations
                if (supported.has(0x9108))
                    await check('canon-extended-device-info', () => send(operations.CanonGetExtendedDeviceInfo))
                if (supported.has(0x9116))
                    await check('canon-event-properties', () => send(operations.CanonGetEventData))
            }
            if (options.vendorId === 0x04b0 && supported.has(0x941c))
                await check('nikon-events', async () => {
                    const operation = createNikonRegistry(true).operations.GetEventEx
                    try {
                        return await send(operation, { KeepEvents: 'RETAIN' })
                    } catch (error) {
                        // Older bodies expose this operation without a retention parameter.
                        // Capture owns this session, so a documented drain is safe here.
                        if ((error as { code?: number })?.code !== 0x2006) throw error
                        return send(operation)
                    }
                })
            else if (options.vendorId === 0x04b0 && supported.has(0x90c7))
                await check('nikon-events', () => send(createNikonRegistry(true).operations.GetEvent))
            // Full transfers and busy polling need more time than descriptor reads.
            if (options.takePhoto || options.liveView)
                camera().configureTransactions({ timeoutMilliseconds: 30000, deviceBusyRetries: 0, automaticUSBReset: false })
            for (let index = 0; index < repetitions; index++) {
              const suffix = index ? `-${index + 1}` : ''
              if (options.takePhoto)
                await check('take-photo' + suffix, async () => {
                    const bytes = await takeProfilePhoto(facade!, options.takePhoto!)
                    media.push({ check: 'take-photo' + suffix, bytes, metadataPresent: true })
                })
              if (options.liveView)
                await check('live-view' + suffix, async () => {
                    const frame = await camera().captureLiveView({ includeInfo: false, includeData: true })
                    if (!frame.data?.length) throw new Error('No live-view image')
                    media.push({ check: 'live-view' + suffix, bytes: frame.data.length, metadataPresent: false })
                })
            }
            if (options.qualify && deadline - Date.now() < 30000)
                checks.push({ id: 'property-roundtrip', status: 'skipped', detail: 'Insufficient time remains for write, fresh reads and restoration' })
            else if (options.qualify) {
                qualification = await check('property-roundtrip', () =>
                    qualifyProfileProperty(camera(), options.vendorId, options.qualify!.property, options.qualify!.value))
                if (qualification && !qualification.passed)
                    checks.push({ id: 'property-roundtrip-verification', status: 'error', detail: qualification.restored ? 'Target readback failed; original restored' : 'Original-value restoration failed' })
            }
            if (properties.length > limit || Date.now() >= deadline)
                checks.push({ id: 'property-coverage', status: 'skipped', detail: 'Property count or time bound reached; capture is partial' })
        }
    } finally {
        await check('disconnect', () => (facade ? facade.disconnect() : camera().disconnect()), true)
    }
    if (budgetReached)
        checks.push({ id: 'trace-coverage', status: 'skipped', detail: 'Trace retention bound reached; capture is partial' })
    return {
        schema: 'darkgrade.ptp-trace/v1' as const,
        capturedAt,
        revision: options.revision,
        device,
        mode: options.initialize ? ('initialized' as const) : ('read-only' as const),
        checks,
        media,
        transactions,
        observations,
        ...(qualification && { qualification }),
        events: trace.events,
        skippedIncomplete: trace.skippedIncomplete(),
    }
}
