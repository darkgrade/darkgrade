import { expect, test } from 'vitest'
import type { UsbDevice } from '../src/parsing.ts'
import { ownedClaim, uiSocket } from '../src/replug-guards.ts'
import { walkCycle } from '../src/walk-cycle.ts'
import { checkListener, disconnected, idleIdentity, publicList, walkInventory } from '../src/walk-proof.ts'
const sel = '04a9:3323',
    pin = '0123456789abcdef0123456789abcdef',
    serial = '054c:0f4a:ABC'
const camera: UsbDevice = {
    vendorId: 0x04a9,
    productId: 0x3323,
    name: 'body',
    entry: 'old',
    address: 9,
    path: [2, 4, 4],
    isHub: false,
    bus: 0,
}
const hubs = [1, 2].map(n => ({
    ...camera,
    isHub: true,
    path: [n, 4],
    entry: `hub${n}`,
    address: n,
    vendorId: 0x2109,
    productId: n === 1 ? 0x2822 : 0x0822,
    containerId: 'pair',
}))
const row = { id: '054c:0f4a@1.2', connected: false, serialNumber: 'ABC' }
test('MCP must explicitly show exactly the disconnected selector on this listener', () => {
    checkListener('p71\nf10\nn127.0.0.1:123', 71, 123)
    for (const list of [
        'p72\nf10\nn127.0.0.1:123',
        'p71\nf10\nn*:123',
        'p71\nf10\nn127.0.0.1:123\np72',
        'p71\nf10\nn127.0.0.1:456',
    ])
        expect(() => checkListener(list, 71, 123)).toThrow()
    disconnected(JSON.stringify([row]), serial)
    disconnected(JSON.stringify([{ id: sel, connected: false }]), sel, pin)
    for (const rows of [
        [],
        [row, row],
        [{ ...row, connected: true }],
        [{ ...row, connected: null }],
        [{ ...row, id: serial + 'X' }],
        [{ ...row, productId: 0 }],
        [{ ...row, serialNumber: null }],
    ])
        expect(() => disconnected(JSON.stringify(rows), serial)).toThrow()
    const frame = JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: '[]' }] } })
    expect(publicList('data: ' + frame + '\r\n')).toBe('[]')
    for (const f of [
        frame.replace('"id":1', '"id":2'),
        frame.replace('"content"', '"isError":true,"content"'),
        'data:' + frame + '\ndata:' + frame,
    ])
        expect(() => publicList(f)).toThrow()
})
test('Canon requires a deliberate canonical pin and one physical pair', () => {
    idleIdentity({ manufacturer: 'Canon', model: 'R', serialNumber: pin.toUpperCase() + '\0' }, pin)
    for (const v of [undefined, '', pin + '1', '0'.repeat(32)])
        expect(() => idleIdentity({ manufacturer: 'Canon', model: 'R', serialNumber: v }, pin)).toThrow()
    for (const v of [undefined, '', 'x', '0'.repeat(32)]) expect(() => uiSocket([...hubs, camera], sel, v)).toThrow()
    expect(() => uiSocket([...hubs, camera, { ...camera, serial: 'other' }], sel, pin)).toThrow()
    expect(() => uiSocket([...hubs, camera], serial, pin)).toThrow()
    const claim = {
        owner: 'o',
        host: 'mac',
        processId: 42,
        childProcessIds: [43],
        expiresAt: Date.now() + 60000,
        claimedAt: 0,
        purpose: 'walk',
        resource: 'usb-camera:' + sel,
    }
    const rows = [
        { pid: 42, parent: 1, program: 'bun' },
        { pid: 43, parent: 42, program: 'bash' },
    ]
    expect(ownedClaim([claim], sel, 'o', 'mac', rows, 43, pin)).toBe(claim)
    expect(() =>
        ownedClaim(
            [claim, { ...claim, owner: 'other', resource: claim.resource + ':ABC' }],
            sel,
            'o',
            'mac',
            rows,
            43,
            pin
        )
    ).toThrow()
})
test('incomplete or ambiguous IOUSB output cannot prove absence', () => {
    const row = `+-o Hub@00200000 <class IOUSBHostDevice, id 0x1234, registered>\n"idVendor" = 8457\n"idProduct" = 2082\n"locationID" = 2097152\n"bDeviceClass" = 9\n"USB Address" = 1\n`
    expect(walkInventory(row)).toHaveLength(1)
    for (const text of ['', row + row, row.replace('locationID', '?'), row + '+-o mystery <class Unknown>'])
        expect(() => walkInventory(text)).toThrow()
})
for (const fault of [
    'ok',
    'recording',
    'changed entry',
    'wrong gui',
    'early',
    'no absence',
    'lost hubs',
    'no reconnect prompt',
    'old entry',
    'moved',
    'interrupted',
])
    test(`cycle: ${fault}`, async () => {
        const events: string[] = []
        let phase = 'initial'
        let probes = 0
        const outcome = walkCycle(sel, pin, {
            inventory() {
                if (phase === 'off')
                    return fault === 'lost hubs' ? [] : fault === 'no absence' ? [...hubs, camera] : hubs
                if (phase === 'on')
                    return [
                        ...hubs,
                        {
                            ...camera,
                            entry: fault === 'old entry' ? 'old' : 'new',
                            path: fault === 'moved' ? [2, 4, 3] : camera.path,
                            exclusiveOwner: 'walk',
                        },
                    ]
                return [
                    ...hubs,
                    phase === 'checked' && fault === 'changed entry' ? { ...camera, entry: 'other' } : camera,
                ]
            },
            async idle() {
                probes++
                if (fault === 'recording') throw Error('recording')
            },
            async finalProof() {
                phase = 'checked'
                if (fault === 'wrong gui') throw Error('GUI')
            },
            active() {
                if (fault === 'interrupted' && phase === 'off') throw Error('stop')
            },
            restoreRequested: () => fault === 'early' || (phase === 'off' && fault !== 'no reconnect prompt'),
            wait: async (_ms, fn) => fn(),
            async cycle(_before, final, off) {
                await final()
                phase = 'off'
                events.push(phase)
                try {
                    await off()
                } finally {
                    phase = 'on'
                    events.push(phase)
                }
            },
        })
        if (fault === 'ok') expect((await outcome).to).toBe('new')
        else await expect(outcome).rejects.toThrow()
        expect(probes).toBe(1)
        expect(events).toEqual(
            ['recording', 'changed entry', 'wrong gui', 'early'].includes(fault) ? [] : ['off', 'on']
        )
    })

import { supervisorTree } from '../src/replug-host.ts'
test('only cutter/probe from the fixed supervisor with its own live walk build', () => {
    const args = '-derivedDataPath /studio/.build/xcode -project Studio.xcodeproj -scheme Walk test'
    const rows = [
        { pid: 7, parent: 1, program: 'bun' },
        { pid: 8, parent: 7, program: '/usr/bin/xcodebuild' },
        { pid: 9, parent: 7, program: 'bun' },
        { pid: 10, parent: 9, program: 'bun' },
    ]
    const cmd = (p: number) =>
        (
            ({
                7: 'bun /studio/Tests/Replug/operator/supervise.ts ' + args,
                8: 'xcodebuild ' + args,
                9: 'bun /bench --operator 42',
            }) as Record<number, string>
        )[p] ?? ''
    const check = (rs = rows, leaf = 9, probe = false, gui = 42) =>
        supervisorTree(rs, leaf, probe, gui, '/studio', '/bench', '/Xcode', cmd)
    check()
    check(rows, 10, true)
    expect(() => check(rows, 10, true, 41)).toThrow()
    expect(() => check(rows, 10)).toThrow()
    expect(() => check(rows.filter(r => r.pid !== 8))).toThrow()
    expect(() => check([...rows, { ...rows[1], pid: 11 }])).toThrow()
})
