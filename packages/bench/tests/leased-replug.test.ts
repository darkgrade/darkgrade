import { describe, expect, test, vi } from 'vitest'
import { requireIdle } from '../src/camera-safety.ts'
import type { UsbDevice } from '../src/parsing.ts'
import {
    assertCompanionRoots,
    assertIndividualPort,
    ownedClaim,
    singleSocket,
    unchanged,
} from '../src/replug-guards.ts'

const selector = '054c:0f4a:D561000F5AFA'
const owner = 'parent-uuid'
const claim = {
    resource: `usb-camera:${selector}`,
    owner,
    host: 'mac',
    purpose: 'test',
    processId: 42,
    childProcessIds: [51],
    claimedAt: Date.now(),
    expiresAt: Date.now() + 45000,
}
const rows = [
    { pid: 42, parent: 1, program: 'bun' },
    { pid: 51, parent: 42, program: 'bash' },
    { pid: 53, parent: 51, program: 'bun' },
]
describe('borrow only the current parent lease', () => {
    const check = (change = {}, tree = rows) => ownedClaim([{ ...claim, ...change }], selector, owner, 'mac', tree, 53)
    test('registered child in ancestry', () => expect(check()).toEqual(claim))
    test.each([
        { owner: 'other' },
        { host: 'other' },
        { childProcessIds: [99] },
        { processId: 51 },
        { expiresAt: 0 },
        { resource: 'usb-camera:054c:0f4a' },
        { resource: `usb-camera:${selector}x` },
    ])('reject %j', change => expect(() => check(change)).toThrow())
    test('registered runner in different branch', () =>
        expect(() => check({}, [...rows.slice(0, 2), { ...rows[2], parent: 42 }])).toThrow())
    test('impostor claimant', () =>
        expect(() => check({}, [{ ...rows[0], program: 'sleep' }, ...rows.slice(1)])).toThrow())
    test('broad competing claim', () =>
        expect(() =>
            ownedClaim(
                [claim, { ...claim, owner: 'other', resource: 'usb-camera:054c:0f4a' }],
                selector,
                owner,
                'mac',
                rows,
                53
            )
        ).toThrow())
})
const camera: UsbDevice = {
    vendorId: 0x054c,
    productId: 0x0f4a,
    serial: 'D561000F5AFA',
    name: 'FX2',
    bus: 0,
    path: [2, 4, 4],
    isHub: false,
    entry: 'c1',
    address: 9,
}
const hubs: UsbDevice[] = [1, 2].map(n => ({
    ...camera,
    vendorId: 0x2109,
    productId: n === 1 ? 0x2822 : 0x0822,
    serial: undefined,
    entry: `h${n}`,
    isHub: true,
    containerId: 'pair',
    path: [n, 4],
    address: n,
}))
const snap = (target = camera, other: UsbDevice[] = []) => singleSocket([...hubs, target, ...other], selector)
describe('only one socket', () => {
    test('paired USB2/3 halves with unique target', () => expect(snap().port).toBe(4))
    test.each([
        { isHub: true },
        { entry: '' },
        { serial: 'other' },
        { path: [2] },
        { path: [2, 4, 5] },
        { exclusiveOwner: 'pid 991' },
    ])('reject %j', change => expect(() => snap({ ...camera, ...change })).toThrow())
    test.each([
        [1, 4, 4],
        [1, 4, 4, 3],
        [2, 4, 4, 1],
    ])('refuse companion device or downstream hub %j', (...path) =>
        expect(() => snap(camera, [{ ...hubs[0], path }])).toThrow()
    )
    test('unpaired hubs', () =>
        expect(() => singleSocket([camera, hubs[0], { ...hubs[1], containerId: 'different' }], selector)).toThrow())
    test('changed attachment between probe and cut', () =>
        expect(() => unchanged(snap(), snap({ ...camera, entry: 'c2' }))).toThrow())
    test('changed socket even after re-enumeration', () =>
        expect(() => unchanged(snap(), snap({ ...camera, entry: 'c2', path: [2, 4, 3] }), true)).toThrow())
    test('new entry at same socket required', () => {
        expect(() => unchanged(snap(), snap(), true)).toThrow()
        unchanged(snap(), snap({ ...camera, entry: 'c2' }), true)
    })
    test.each([0, 2, 3])('no full-hub or reserved switching mode %d', mode =>
        expect(() => assertIndividualPort(Buffer.from([9, 41, 5, mode, 0, 0, 0, 0, 0]), 41, 4)).toThrow()
    )
})

describe('observe actual state; disconnect even on failure', () => {
    test.each([
        'idle',
        'unknown',
        'recording',
        'LIBUSB_ERROR_ACCESS',
        'LIBUSB_ERROR_BUSY',
        'OpenSession: no send phase completion',
        'other',
    ])('%s', async result => {
        const camera = {
            connect: vi.fn(async () => {
                if (!['idle', 'unknown', 'recording'].includes(result)) throw Error(result)
            }),
            getInfo: vi.fn(),
            getRecordingState: vi.fn().mockResolvedValue(result),
            disconnect: vi.fn(),
        }
        const outcome = requireIdle(camera)
        if (result === 'idle') await outcome
        else
            await expect(outcome).rejects.toThrow(
                result.startsWith('LIBUSB')
                    ? 'another program'
                    : result.startsWith('OpenSession')
                      ? 'Silent'
                      : result === 'unknown'
                        ? 'prove'
                        : result
            )
        expect(camera.disconnect).toHaveBeenCalledOnce()
    })
})

test('root port routing is reciprocal, not just identical VIA ids', () => {
    const ports = `+-o ss@00200000 <class>
    "UsbProtocolCompanion (2.0)" = "IOService:/hs@00100000"
+-o hs@00100000 <class>
    "UsbProtocolCompanion (3.x)" = "IOService:/ss@00200000"`
    assertCompanionRoots(ports, snap())
    expect(() => assertCompanionRoots(ports.replace('IOService:/ss@002', 'IOService:/ss@003'), snap())).toThrow()
})
