import { beforeEach, describe, expect, it, vi } from 'vitest'
import { connectNikonWifiCamera } from '@vendors/nikon/wifi-camera'

const fixture = vi.hoisted(() => ({
    connect: vi.fn(),
    disconnect: vi.fn(),
    transportDisconnect: vi.fn(),
    transport: vi.fn(),
}))

vi.mock('@transport/ip/ip-transport', () => ({
    IPTransport: class {
        constructor(options: unknown) {
            fixture.transport(options)
        }
        disconnect = fixture.transportDisconnect
    },
}))
vi.mock('@camera/index', () => ({
    Camera: class {
        connect = fixture.connect
        disconnect = fixture.disconnect
    },
}))

const options = { address: '192.0.2.1', clientGuid: new Uint8Array(16).fill(4), expectedSerialNumber: '123' }

describe('Nikon Wi-Fi connection setup', () => {
    beforeEach(() => { vi.resetAllMocks() })

    it('preserves a failed handshake when the session cannot be closed', async () => {
        fixture.connect.mockRejectedValue(new Error('Pair on camera first'))
        fixture.disconnect.mockRejectedValue(new Error('Session unavailable'))
        await expect(connectNikonWifiCamera(options)).rejects.toThrow('Pair on camera first')
        expect(fixture.transportDisconnect).toHaveBeenCalledOnce()
    })

    it('requires a controller identity, selected body and valid endpoint before opening sockets', async () => {
        for (const invalid of [
            { clientGuid: new Uint8Array(16) }, { clientGuid: new Uint8Array(15) }, { expectedSerialNumber: '' },
            { expectedSerialNumber: ' 000 ' }, { timeoutMilliseconds: Infinity }, { port: 0 }, { port: 65536 },
        ]) await expect(connectNikonWifiCamera({ ...options, ...invalid })).rejects.toThrow()
        expect(fixture.transport).not.toHaveBeenCalled()
    })
})
