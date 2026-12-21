import { CameraRefusedError } from '@camera/errors'
import { Camera } from '@camera/index'
import { VendorIDs } from '@ptp/definitions/vendor-ids'
import { answeringTransport, ptpContainer } from '@tests/fixtures/ptp-wire'
import { TransportType } from '@transport/interfaces/transport-types'
import { expect, it } from 'vitest'

it.each([
    { connection: 'wifi', expectedSerialNumber: undefined },
    { connection: 'wifi', expectedSerialNumber: '' },
    { connection: 'wifi', expectedSerialNumber: '   ' },
    { connection: 'wifi', expectedSerialNumber: '000' },
    { connection: 'ip', expectedSerialNumber: undefined },
] as const)('checks Nikon serial selection before OpenSession on $connection ($expectedSerialNumber)', async ({ connection, expectedSerialNumber }) => {
    const { transport, sent } = answeringTransport(({ transactionId }) => [ptpContainer(3, 0x2001, transactionId)])
    const camera = new Camera({
        vendorId: VendorIDs.NIKON,
        firstContact: false,
        transport: {
            ...transport,
            getType: () => TransportType.IP,
            connectionKind: () => connection,
            remoteSession: { expectedSerialNumber },
        },
    })
    try {
        if (connection === 'ip') {
            await camera.connect()
            expect(sent.map(command => command.code)).toEqual([0x1002])
            return
        }
        await expect(camera.connect()).rejects.toBeInstanceOf(CameraRefusedError)
        expect(sent).toEqual([])
    } finally {
        await camera.disconnect()
    }
})
