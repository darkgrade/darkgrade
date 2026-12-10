import { CameraUnsupportedError } from '@camera/errors'
import { Camera } from '@camera/index'
import { protocolSession } from '@camera/protocol-session'
import type { OperationDefinition } from '@ptp/types/operation'
import { fakeTransport } from '@tests/fixtures/camera-fixtures'
import { canonEvents, canonValue } from '@tests/fixtures/canon-events'
import type { CanonCamera } from '@vendors/canon/canon-camera'
import { afterEach, describe, expect, it, vi } from 'vitest'

afterEach(() => vi.restoreAllMocks())

/** A Canon body whose event read reports TempStatus (0xD1AB) with this value, or not at all. */
function canonBody(tempStatus?: number) {
    const camera = new Camera({ vendorId: 0x04a9, transport: fakeTransport(), keepAlive: false })
    const driver = protocolSession(camera).driver as CanonCamera
    const send = async (operation: OperationDefinition) => {
        expect(operation.name).toBe('CanonGetEventData')
        return { code: 0x2001, data: canonEvents(driver.registry, tempStatus === undefined ? [] : [canonValue(0xd1ab, tempStatus)]) }
    }
    vi.spyOn(driver as unknown as { sendTransaction: typeof send }, 'sendTransaction').mockImplementation(send)
    return driver
}

describe('Canon overheating', () => {
    it.each([
        [0, 'normal'],
        [1, 'warm'],
        [2, 'hot'],
        [3, 'hot'],
    ] as const)('reads TempStatus %i as %s, as EDSDK names it', async (value, level) => {
        await expect(canonBody(value).getOverheating()).resolves.toEqual({ level })
    })

    it('does not guess when the body never reports TempStatus or sends a value EDSDK does not name', async () => {
        await expect(canonBody().getOverheating()).rejects.toBeInstanceOf(CameraUnsupportedError)
        await expect(canonBody(7).getOverheating()).rejects.toBeInstanceOf(CameraUnsupportedError)
    })
})
