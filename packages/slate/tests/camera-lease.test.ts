import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { FileOwnershipStore, type HardwareClaim } from '@runtime/file-ownership-store'
import { assertStudioDisjoint, cameraLabel, cameraLeaseResource, parseCameraSelector, parseLeaseArguments, studioProcess, withCameraLeases } from '@scripts/camera-lease'

const leaseDirectory = mkdtempSync(join(tmpdir(), 'camera-lease-test-'))
process.env.DARKGRADE_LEASE_DIRECTORY = leaseDirectory
afterAll(() => rmSync(leaseDirectory, { recursive: true, force: true }))

const sonyA = { vendorId: 0x054c, productId: 0x0f7a, serialNumber: 'A1' }
const sonyB = { vendorId: 0x054c, productId: 0x0f7a, serialNumber: 'B2' }

describe('camera:lease', () => {
    it('keys a lease by USB vendor:product and serial, and parses its own label', () => {
        expect(cameraLabel(sonyA)).toBe('054c:0f7a:A1')
        expect(cameraLeaseResource({ vendorId: 0x04a9, productId: 0x32f5 })).toBe('usb-camera:04a9:32f5')
        expect(parseCameraSelector('054c:0f7a:A1')).toEqual(sonyA)
        expect(parseCameraSelector('04a9:32f5')).toEqual({ vendorId: 0x04a9, productId: 0x32f5 })
        expect(() => parseCameraSelector('sony')).toThrow(/VID:PID/)
    })

    it('accepts the Finder handoff without consuming executable arguments', () => {
        const app = '/Applications/Darkgrade Studio.app/Contents/MacOS/Darkgrade Studio'
        expect(parseLeaseArguments(['--', '--wait-minutes', '0.05', '--purpose', 'Finder Studio session', '--camera', cameraLabel(sonyA), app, '-AppleLanguages', '(en)']))
            .toEqual({ waitMinutes: 0.05, purpose: 'Finder Studio session', cameras: [sonyA], command: [app, '-AppleLanguages', '(en)'] })
    })

    it('never starts daemon or child work across a model-only alias or an in-progress inventory', async () => {
        const store = new FileOwnershipStore()
        const effects: string[] = []
        for (const resource of ['usb-camera:054c:0f7a', 'camera-lease:inventory']) {
            store.claimHardwareResource(resource, 'synthetic', 'test', 60000)
            try {
                await expect(withCameraLeases([sonyB], 'test', 1, async () => effects.push('child'),
                    {studioRunning: () => false, stopDaemons: async () => effects.push('daemon')})).rejects.toThrow(/discovery in progress|overlaps/)
                expect(effects).toEqual([])
            } finally { store.releaseHardwareOwner('synthetic') }
        }
    })

    it('runs different cameras in parallel and keeps one camera exclusive', async () => {
        const events: string[] = []
        const hold = (camera: typeof sonyA, name: string) =>
            withCameraLeases(
                [camera],
                name,
                1,
                async () => {
                    events.push(`${name} start`)
                    await new Promise(resolve => setTimeout(resolve, 300))
                    events.push(`${name} end`)
                },
                { studioRunning: () => false, stopDaemons: async () => [] }
            )
        await Promise.all([hold(sonyA, 'first'), hold(sonyB, 'other'), hold(sonyA, 'second')])
        expect(events.slice(0, 2).sort()).toEqual(['first start', 'other start'])
        expect(events.indexOf('second start')).toBeGreaterThan(events.indexOf('first end'))
    })

    it('recognises Studio by its program, not by a command line that mentions its path', () => {
        const app = '/Users/me/Projects/darkgrade/apps/studio/release/mac-arm64/Darkgrade Studio.app/Contents/MacOS/Darkgrade Studio'
        expect(studioProcess(app)).toBe(true)
        expect(studioProcess(`${app} --enable-features=Metal`)).toBe(true)
        expect(studioProcess('/Users/me/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron /Users/me/darkgrade/apps/studio/out/main/index.js')).toBe(true)
        expect(studioProcess(`/bin/zsh -c open "${app.replace('/Contents/MacOS/Darkgrade Studio', '')}"; pgrep -f "Darkgrade Studio.app/Contents/MacOS"`)).toBe(false)
        expect(studioProcess(`${app.replace('Darkgrade Studio.app/Contents/MacOS/Darkgrade Studio', 'Darkgrade Studio.app/Contents/Frameworks/Darkgrade Studio Helper (GPU).app/Contents/MacOS/Darkgrade Studio Helper (GPU)')} --type=gpu-process`)).toBe(false)
        expect(studioProcess('/opt/homebrew/bin/node playwright test apps/studio/out/main')).toBe(false)
    })
})


// All rows/claims are synthetic. Never inspect or signal a real app or system camera daemon.
describe('Studio coexistence', () => {
    const app = '/Applications/Darkgrade Studio.app/Contents/MacOS/Darkgrade Studio'
    const rows = [{ pid: 20, parent: 1, program: '/bin/bun', args: 'bun run scripts/camera-lease.ts --camera 054c:0f7a:A1' }, { pid: 21, parent: 20, program: '/bin/sh' },
        { pid: 22, parent: 21, program: app }]
    const claim: HardwareClaim = { resource: cameraLeaseResource(sonyA), owner: 'test-owner', host: 'test', processId: 20,
        childProcessIds: [21], expiresAt: Date.now() + 60000, claimedAt: Date.now(), purpose: 'test' }
    it('allows only a disjoint explicit selector for a direct or nested registered child', () => {
        expect(() => assertStudioDisjoint(rows, [claim], [sonyB], 'test')).not.toThrow()
        expect(() => assertStudioDisjoint([rows[0]!, { ...rows[1]!, program: app }], [claim], [sonyB], 'test')).not.toThrow()
        for (const requested of [[], [sonyA], [{ ...sonyA, serialNumber: undefined }]])
            expect(() => assertStudioDisjoint(rows, [claim], requested, 'test')).toThrow()
    })
    it('rejects unregistered, expired, foreign and LS-reparented Studio; a related runner is not proof', () => {
        for (const claims of [[], [{ ...claim, childProcessIds: [] }], [{ ...claim, expiresAt: 0 }], [{ ...claim, host: 'elsewhere' }]])
            expect(() => assertStudioDisjoint(rows, claims, [sonyB], 'test')).toThrow(/ancestry/)
        expect(() => assertStudioDisjoint([{ ...rows[0]!, args: 'bun some-other-service.ts' }, ...rows.slice(1)], [claim], [sonyB], 'test')).toThrow(/ancestry/)
        expect(() => assertStudioDisjoint([...rows, { pid: 23, parent: 1, program: app }], [claim], [sonyB], 'test')).toThrow(/ancestry/)
        expect(() => assertStudioDisjoint([{ pid: 3, parent: 1, program: 'Electron', args: 'Electron /some path/apps/studio/out/main/index.js' }], [], [sonyA], 'test')).toThrow(/ancestry/)
        expect(() => assertStudioDisjoint([{ pid: 3, parent: 1, program: '/bin/sh', args: app }], [], [sonyA], 'test')).not.toThrow()
    })
})
