import { Camera, configureSlateTelemetry } from '@darkgrade/slate'
import { requestSonyWifi, requestNikonWifi, pairFujifilmBluetooth, protocolSession, VendorIDs, withWifiSetup } from '@darkgrade/slate/protocol'
import { validateContribution } from '@darkgrade/slate/telemetry/schema'
import { createTelemetry, diagnosticPattern } from '@darkgrade/slate/telemetry/server'
import { createApplicationDiagnostics, type InstallationState } from '@darkgrade/slate/telemetry/application'
import { NOTICE_VERSION } from '@darkgrade/slate/telemetry/batch'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { camera, enroll, memoryDatabase } from './telemetry-fixture.ts'

function transport() {
    return {
        connect: async () => {},
        disconnect: async () => {},
        classRequestReset: async () => {},
        send: async (_bytes: Uint8Array, _session: number, _transaction: number) => {},
        receive: async () => new Uint8Array(12),
        isConnected: () => true,
        isLittleEndian: () => true,
        getType: () => 'usb' as const,
    }
}
function settings(initial: InstallationState | null = null) {
    let state = initial
    return {
        store: {
            read: async () => structuredClone(state),
            write: async (value: InstallationState) => {
                state = structuredClone(value)
            },
        },
        read: () => structuredClone(state),
    }
}
const bytes = new Uint8Array([12, 0, 0, 0, 1, 0, 1, 16, 0, 0, 0, 0])

test('busy camera sessions flush bounded batches early without dropping healthy traffic', async () => {
    const fixture = memoryDatabase()
    const handle = createTelemetry(fixture.database, { publicUrl: 'https://telemetry.example' })
    const client = await createApplicationDiagnostics({
        endpoint: 'https://telemetry.example',
        store: settings().store,
        fetch: (url, init) => handle(new Request(url, init)),
    })
    try {
        const source = client.observe(transport(), camera)
        for (let index = 0; index < 2700; index++) {
            await source.transport.send(bytes, 1, index)
            if (index % 100 === 0) await new Promise(resolve => setImmediate(resolve))
        }
        while (client.status().queuedEntries) assert.equal(await client.flush(), 'sent')
        const batches = await fixture.database.list('diagnostics')
        assert.ok(batches.length >= 3)
        assert.equal(
            batches.reduce(
                (sum, row) =>
                    sum +
                    JSON.parse(row.data.payload).contributions.reduce(
                        (count: number, contribution: any) => count + contribution.entries.length,
                        0
                    ),
                0
            ),
            // The commands, after the attach marker: the transport was already open when observed.
            2701
        )
        const kinds = batches.flatMap(row =>
            JSON.parse(row.data.payload).contributions.flatMap((contribution: any) => contribution.entries.map((entry: any) => entry.kind))
        )
        assert.equal(kinds.filter(kind => kind === 'attach').length, 1)
        assert.equal(client.status().droppedEntries, 0)
    } finally {
        client.close()
    }
})

test('resuming deletion and repeating delete share the existing request instead of aborting it', async () => {
    const fixture = memoryDatabase()
    const handle = createTelemetry(fixture.database, { publicUrl: 'https://telemetry.example' })
    const saved = settings()
    const first = await createApplicationDiagnostics({
        endpoint: 'https://telemetry.example',
        store: saved.store,
        fetch: (url, init) => handle(new Request(url, init)),
    })
    await first.observe(transport(), camera).transport.send(bytes, 1, 1)
    assert.equal(await first.flush(), 'sent')
    first.close()
    await saved.store.write({ ...saved.read()!, enabled: false, withdrawalPending: true })
    let calls = 0
    const resumed = await createApplicationDiagnostics({
        endpoint: 'https://telemetry.example',
        store: saved.store,
        fetch: async (url, init) => {
            calls++
            return handle(new Request(url, init))
        },
    })
    try {
        await Promise.all([resumed.retryWithdrawal(), resumed.withdraw()])
        assert.equal(calls, 1)
        assert.equal(resumed.status().withdrawalPending, false)
        assert.equal(saved.read()!.enabled, false)
    } finally {
        resumed.close()
    }
})

test('a saved collector URL without registration does not require network deletion', async () => {
    const saved = settings({
        enabled: false,
        noticeVersion: NOTICE_VERSION,
        withdrawalPending: false,
        collectorOrigin: 'https://telemetry.example',
        installationId: '00000000-0000-4000-8000-000000000001',
        enrollmentKey: 'dgi_00000000-0000-4000-8000-000000000001.' + 'A'.repeat(43),
    })
    let calls = 0
    const client = await createApplicationDiagnostics({
        endpoint: 'https://telemetry.example',
        store: saved.store,
        fetch: async () => {
            calls++
            throw new Error('No registration exists')
        },
    })
    try {
        await client.withdraw()
        assert.equal(calls, 0)
        assert.equal(client.status().withdrawalPending, false)
        assert.equal(saved.read()!.enabled, false)
    } finally {
        client.close()
    }
})

test('one application queues multiple cameras, enrolls once and uploads one metadata-only batch', async () => {
    const { database, records } = memoryDatabase()
    const handle = createTelemetry(database, { publicUrl: 'https://telemetry.example' })
    const saved = settings()
    let enrollments = 0,
        uploads = 0
    const client = await createApplicationDiagnostics({
        endpoint: 'https://telemetry.example',
        store: saved.store,
        fetch: async (url, init) => {
            if (String(url).endsWith('/installations')) enrollments++
            if (String(url).endsWith('/batches')) uploads++
            return handle(new Request(url, init))
        },
    })
    try {
        const first = client.observe(transport(), camera),
            second = client.observe(transport(), { ...camera, model: 'EOS 90D' })
        await first.transport.send(bytes, 111, 222)
        await second.transport.send(bytes, 333, 444)
        assert.deepEqual(await Promise.all([client.flush(), client.flush()]), ['sent', 'sent'])
        assert.equal(enrollments, 1)
        assert.equal(uploads, 1)
        const row = [...records].find(([key]) => key.startsWith('diagnostics/'))![1]
        assert.equal(JSON.parse(row.payload).contributions.length, 2)
        assert.ok(saved.read()?.installKey)
        assert.equal(client.status().queuedEntries, 0)
        assert.ok(row.payload.includes('transactionId'))
        assert.ok(!row.payload.includes('parameters'))
        first.detach()
        second.detach()
    } finally {
        client.close()
    }
})

test('opt-out during enrollment cannot send buffered diagnostics or re-enable collection', async () => {
    const { database, records } = memoryDatabase()
    const handle = createTelemetry(database, { publicUrl: 'https://telemetry.example' })
    const saved = settings()
    let release!: () => void, started!: () => void
    const gate = new Promise<void>(resolve => {
        release = resolve
    })
    const entered = new Promise<void>(resolve => {
        started = resolve
    })
    const client = await createApplicationDiagnostics({
        endpoint: 'https://telemetry.example',
        store: saved.store,
        fetch: async (url, init) => {
            started()
            await gate
            return handle(new Request(url, { ...init, signal: undefined }))
        },
    })
    try {
        await client.observe(transport(), camera).transport.send(bytes, 1, 1)
        const flush = client.flush()
        await entered
        await client.setConsent(false)
        release()
        assert.equal(await flush, 'disabled')
        assert.equal(saved.read()?.enabled, false)
        assert.equal([...records.keys()].filter(key => key.startsWith('diagnostics/')).length, 0)
    } finally {
        release()
        client.close()
    }
})

test('withdrawal persists across restart and retries without creating a new identity', async () => {
    const fixture = memoryDatabase()
    const handle = createTelemetry(fixture.database, { publicUrl: 'https://telemetry.example' })
    const saved = settings()
    const options = {
        endpoint: 'https://telemetry.example',
        store: saved.store,
        fetch: async (url: string | URL | Request, init?: RequestInit) => handle(new Request(url, init)),
    }
    const first = await createApplicationDiagnostics(options)
    await first.observe(transport(), camera).transport.send(bytes, 1, 1)
    await first.flush()
    fixture.failDeletes(true)
    await first.withdraw()
    assert.equal(saved.read()?.withdrawalPending, true)
    assert.equal(first.enabled(), false)
    first.close()
    fixture.failDeletes(false)
    const second = await createApplicationDiagnostics(options)
    try {
        await second.retryWithdrawal()
        assert.equal(saved.read()?.withdrawalPending, false)
        assert.equal(saved.read()?.installKey, undefined)
        assert.equal(second.enabled(), false)
        assert.equal([...fixture.records.keys()].filter(path => path.startsWith('installations/')).length, 1)
    } finally {
        second.close()
    }
})

test('overlapping preference writes finish with the latest choice on disk', async () => {
    const saved = settings()
    const client = await createApplicationDiagnostics({
        endpoint: 'https://telemetry.example',
        store: saved.store,
    })
    try {
        await Promise.all([client.setConsent(true), client.setConsent(false)])
        assert.equal(saved.read()?.enabled, false)
        assert.equal(client.enabled(), false)
    } finally {
        client.close()
    }
})

test('a disabled client never enrolls', async () => {
    for (const extra of [{ disabled: () => true }]) {
        let requests = 0
        const client = await createApplicationDiagnostics({
            endpoint: 'https://telemetry.example',
            store: settings().store,
            fetch: async () => {
                requests++
                throw new Error('Unexpected request')
            },
            ...extra,
        })
        try {
            await client.observe(transport(), camera).transport.send(bytes, 1, 1)
            assert.equal(await client.flush(), 'disabled')
            assert.equal(requests, 0)
        } finally {
            client.close()
        }
    }
})

test('credentials are origin-bound and withdrawal reaches the server even if preference writes fail', async () => {
    const { database, records } = memoryDatabase()
    const handle = createTelemetry(database, { publicUrl: 'https://telemetry.example' })
    const saved = settings()
    let failStorage = false
    const client = await createApplicationDiagnostics({
        endpoint: 'https://telemetry.example',
        store: {
            ...saved.store,
            write: async value => {
                if (failStorage) throw new Error('Storage failed')
                await saved.store.write(value)
            },
        },
        fetch: async (url, init) => handle(new Request(url, init)),
    })
    try {
        await client.observe(transport(), camera).transport.send(bytes, 1, 1)
        await client.flush()
        await assert.rejects(
            createApplicationDiagnostics({
                endpoint: 'https://other.example',
                store: saved.store,
            }),
            /another collector/
        )
        failStorage = true
        await assert.rejects(client.withdraw())
        assert.ok([...records].find(([path]) => path.startsWith('installations/'))?.[1].revoked)
        assert.equal(client.enabled(), false)
        assert.equal(client.status().withdrawalPending, true)
        failStorage = false
        await client.retryWithdrawal()
        assert.equal(client.status().withdrawalPending, false)
        assert.equal(saved.read()?.enabled, false)
    } finally {
        client.close()
    }
})

test('transient failures retry an immutable batch, bounded queues drop overflow, and resets still reach the camera', async () => {
    const { database } = memoryDatabase()
    const handle = createTelemetry(database, { publicUrl: 'https://telemetry.example' })
    const uploads: string[] = []
    let resets = 0
    const client = await createApplicationDiagnostics({
        endpoint: 'https://telemetry.example',
        store: settings().store,
        fetch: async (url, init) => {
            if (String(url).endsWith('/batches')) {
                uploads.push(String(init?.body))
                return Response.json({ error: 'busy' }, { status: 503 })
            }
            return handle(new Request(url, init))
        },
    })
    try {
        const observed = client.observe(
            {
                ...transport(),
                resetPort: async () => {
                    resets++
                },
            },
            camera
        )
        await observed.transport.resetPort!()
        for (let index = 0; index < 2100; index++) await observed.transport.send(bytes, 1, index)
        assert.ok(client.status().queuedEntries <= 2000, 'at most one immutable retry batch and one bounded queue')
        assert.ok(client.status().droppedEntries > 0)
        assert.equal(resets, 1)
        assert.equal(await client.flush(), 'retry')
        // The attach marker, the reset and the commands: each queued or dropped. (The last command waited for its
        // response, as a repeat would, until the upload took it.)
        assert.equal(client.status().queuedEntries + client.status().droppedEntries, 2102)
        assert.equal(await client.flush(), 'retry')
        assert.equal(uploads.length, 1) // Backoff prevents a busy loop.
        await client.setConsent(false)
        assert.equal(client.status().queuedEntries, 0)
    } finally {
        client.close()
    }
})

test("email and deletion failures carry the collector's reason, and sharing off says so", async () => {
    const fixture = memoryDatabase(),
        saved = settings()
    // A collector with no email sender configured.
    const handle = createTelemetry(fixture.database, { publicUrl: 'https://telemetry.example' })
    const client = await createApplicationDiagnostics({
        endpoint: 'https://telemetry.example',
        store: saved.store,
        fetch: (url, init) => handle(new Request(url, init)),
    })
    try {
        await assert.rejects(client.requestContact('camera@example.com'), /Email confirmation is not configured/)
        await client.withdraw()
        assert.equal(client.status().withdrawalPending, false)
        await assert.rejects(client.requestContact('camera@example.com'), /Turn on sharing to link an email/)
    } finally {
        client.close()
    }
})

test('disabled sharing leaves setup off, including local diagnostics', async () => {
    const client = await createApplicationDiagnostics({
        endpoint: 'https://telemetry.example',
        store: settings({ enabled: false, withdrawalPending: false, noticeVersion: NOTICE_VERSION }).store,
        localRecord: () => { recorded++ },
    })
    let recorded = 0
    configureSlateTelemetry(client)
    try {
        const result = await withWifiSetup({ vendorId: VendorIDs.CANON, method: 'usb', evidence: 'hardware' },
            setup => setup.run('wake', async () => true))
        assert.equal(result, true)
        assert.equal(client.enabled(), false)
        assert.equal(client.status().queuedEntries, 0)
        assert.equal(recorded, 0)
    } finally {
        configureSlateTelemetry(undefined)
        client.close()
    }
})

test('wireless setup measures only consented steps, independently of camera identity and PTP coverage', async () => {
    const fixture = memoryDatabase()
    const handle = createTelemetry(fixture.database, { publicUrl: 'https://telemetry.example' })
    const user = await enroll(handle)
    const client = await createApplicationDiagnostics({
        endpoint: 'https://telemetry.example', store: settings({
            enabled: true, withdrawalPending: false, noticeVersion: NOTICE_VERSION,
            collectorOrigin: 'https://telemetry.example', installKey: user.installKey,
        }).store,
        fetch: (url, init) => handle(new Request(url, init)),
    })
    configureSlateTelemetry(client)
    const options = { vendorId: VendorIDs.SONY, evidence: 'synthetic', method: 'bluetooth' } as const
    const failure = new Error('secret camera name 192.0.2.1 pairing PIN 123456')
    const fail = async (): Promise<never> => { throw failure }
    const channel = { read: fail, write: fail, subscribe: fail, nextIndication: fail, exchangeAuthentication: fail }
    try {
        await assert.rejects(withWifiSetup(options, async setup => {
            setup.skip('pairing')
            assert.equal(await setup.run('network-join', async () => 'private address'), 'private address')
            return requestSonyWifi(channel, { ssid: 'private SSID', setup })
        }), error => error === failure)
        const canon = new Camera({ vendorId: VendorIDs.CANON })
        await assert.rejects(withWifiSetup({ ...options, vendorId: VendorIDs.CANON, method: 'manual' }, setup =>
            protocolSession(canon).requestCanonWifi('123456', setup)))
        await assert.rejects(withWifiSetup({ ...options, vendorId: VendorIDs.NIKON }, setup =>
            requestNikonWifi(channel, { controllerIdentity: new Uint8Array(8).fill(1), expectedSerialNumber: '123456', expectedName: 'private name', setup })))
        await assert.rejects(withWifiSetup({ ...options, vendorId: VendorIDs.FUJIFILM }, setup =>
            pairFujifilmBluetooth(channel, { clientName: 'private name', attempts: 1, intervalMilliseconds: 1, setup })))
        assert.equal(await client.flush(), 'sent')
        const [row] = await fixture.database.list('diagnostics')
        assert.doesNotMatch(row.data.payload, /secret|private|192\.0\.2\.1|123456/)
        const pattern = diagnosticPattern(row.path, row.data)
        assert.equal(pattern.hardwarePass, false)
        const ids = new Set()
        for (const { camera, setup, observed } of pattern.patterns) {
            assert.equal(camera.model, 'Unknown')
            assert.equal(camera.transport, 'unknown')
            assert.equal(camera.backend, 'unknown')
            assert.equal(camera.hardwareFingerprint, undefined)
            assert.deepEqual(observed, [])
            assert.equal(setup?.length, 6)
            assert.equal(new Set(setup!.map(step => step.attemptId)).size, 1)
            ids.add(setup![0].attemptId)
            assert.equal(setup!.find(step => step.stage === 'open')?.outcome, 'unobserved')
            const failure = setup!.find(step => step.outcome === 'error')
            assert.equal(failure?.method, camera.manufacturer === 'Canon' ? 'usb' : 'bluetooth')
            assert.equal(failure?.stage, camera.manufacturer === 'Fujifilm' ? 'pairing' :
                camera.manufacturer === 'Nikon' ? 'authentication' : 'wake')
            if (camera.manufacturer === 'Sony') {
                assert.equal(setup!.find(step => step.stage === 'pairing')?.outcome, 'skipped')
                assert.equal(setup!.find(step => step.stage === 'network-join')?.outcome, 'ok')
            }
        }
        assert.equal(ids.size, 4)
        const [contribution] = JSON.parse(row.data.payload).contributions
        const [entry] = contribution.entries
        for (const field of [{ ssid: 'private' }, { method: 'unknown' }, { stage: 'secret' }, { outcome: 'secret' }]) {
            assert.throws(() => validateContribution({ ...contribution, entries: [{ ...entry, setup: { ...entry.setup, ...field } }] }))
        }
        assert.throws(() => validateContribution({ ...contribution, camera }))
        const connection = { kind: 'connect', direction: 'lifecycle', bytes: 0, failed: true, durationMilliseconds: 1 }
        for (const entries of [[entry, connection], [connection, entry]])
            assert.throws(() => validateContribution({ ...contribution, entries }))
        await withWifiSetup(options, async setup => setup.run('pairing', async () => {
            await client.setConsent(false)
            await client.setConsent(true)
        }))
        assert.equal(client.status().queuedEntries, 0)
        await withWifiSetup(options, async setup => setup.run('pairing', () => client.setConsent(false)))
        await withWifiSetup(options, async setup => setup.run('pairing', () => client.setConsent(true)))
        assert.equal(client.status().queuedEntries, 0)
    } finally {
        configureSlateTelemetry(undefined)
        client.close()
    }
})

test('an older collector still receives camera work alongside an unsupported setup attempt', async () => {
    const fixture = memoryDatabase()
    const handle = createTelemetry(fixture.database, { publicUrl: 'https://telemetry.example' })
    let rejections = 0
    const client = await createApplicationDiagnostics({
        endpoint: 'https://telemetry.example', store: settings({
            enabled: true, withdrawalPending: false, noticeVersion: NOTICE_VERSION,
        }).store,
        fetch: async (url, init) => {
            const request = new Request(url, init)
            if (request.url.endsWith('/v2/batches') && (await request.clone().text()).includes('"setup"')) {
                rejections++
                return new Response('{}', { status: 400 })
            }
            return handle(request)
        },
    })
    configureSlateTelemetry(client)
    const attempt = () => withWifiSetup({ vendorId: VendorIDs.CANON, evidence: 'synthetic', method: 'usb' },
        setup => setup.run('wake', async () => true))
    try {
        await attempt()
        client.record(camera, { kind: 'connect', direction: 'lifecycle', failed: false, bytes: 0, durationMilliseconds: 13 })
        assert.equal(await client.flush(), 'sent')
        const [row] = await fixture.database.list('diagnostics')
        assert.doesNotMatch(row.data.payload, /setup/)
        assert.match(row.data.payload, /connect/)
        await attempt()
        assert.equal(await client.flush(), 'empty')
        assert.equal(rejections, 1)
    } finally {
        configureSlateTelemetry(undefined)
        client.close()
    }
})

test('concurrent attempts stay separate from an unidentified connection with the same camera context', async () => {
    const fixture = memoryDatabase()
    const handle = createTelemetry(fixture.database, { publicUrl: 'https://telemetry.example' })
    const client = await createApplicationDiagnostics({
        endpoint: 'https://telemetry.example', store: settings().store,
        fetch: (url, init) => handle(new Request(url, init)),
        localRecord(context, entry) {
            if (entry.setup?.stage === 'wake')
                client.record(context, { kind: 'connect', direction: 'lifecycle', bytes: 0, failed: true, durationMilliseconds: 1 })
        },
    })
    configureSlateTelemetry(client)
    try {
        const options = { vendorId: VendorIDs.NIKON, method: 'bluetooth', evidence: 'synthetic' } as const
        await Promise.all(Array.from({ length: 12 }, () => withWifiSetup(options, async setup => {
            await setup.run('wake', async () => true)
            await setup.run('discovery', async () => [])
        })))
        assert.equal(await client.flush(), 'sent')
        const [row] = await fixture.database.list('diagnostics')
        const { patterns } = diagnosticPattern(row.path, row.data)
        assert.equal(patterns.length, 2)
        const stages = patterns.find(pattern => pattern.setup)
        assert.deepEqual(stages?.observed, [])
        assert.equal(stages?.setup?.length, 72)
        assert.equal(new Set(stages?.setup?.map(step => step.attemptId)).size, 12)
        assert.equal(stages?.setup?.filter(step => step.stage === 'discovery' && step.outcome === 'error').length, 12)
        assert.equal(patterns.find(pattern => !pattern.setup)?.observed[0].count, 12)
    } finally {
        configureSlateTelemetry(undefined)
        client.close()
    }
})
