import { investigate } from '#telemetry-server/investigate'
import { operatorApi } from '#telemetry-server/operator'
import { postgresDatabase } from '#telemetry-server/postgres'
import { diagnosticPattern, exportReviewedPatterns, reviewDiagnostic } from '#telemetry-server/review'
import { createTelemetry } from '#telemetry-server/telemetry'
import { NOTICE_VERSION } from '@darkgrade/slate/telemetry/batch'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { batch, enroll, request } from './telemetry-fixture.ts'
import { Pool } from 'pg'

test('installation lookup pages only the selected collection and exact string ID', { skip: !process.env.DATABASE_URL }, async () => {
    const database = await postgresDatabase(process.env.DATABASE_URL!)
    const prefix = 'lookup-' + randomUUID()
    try {
        await database.transaction(async tx => {
            for (let i = 0; i < 101; i++) tx.set(prefix + '/' + (100 + i), { installId: '123' })
            tx.set(prefix + '/000', { installId: 123 })
            tx.set(prefix + '/001', { installId: 'other' })
            tx.set(prefix + '-other/002', { installId: '123' })
        })
        const first = await database.list(prefix, 'installId', '123')
        assert.equal(first.length, 100)
        assert.equal(first[0].path, prefix + '/100')
        const remaining = await database.list(prefix, 'installId', '123', first.at(-1)!.path)
        assert.deepEqual(remaining.map(row => row.path), [prefix + '/200'])
    } finally {
        await database.close()
    }
})

test('private contributor lookup backfills 20-day history, preserves pending replacements and isolates shared cameras', {skip:!process.env.DATABASE_URL},async()=>{
    const database=await postgresDatabase(process.env.DATABASE_URL!)
    let now=new Date(Date.now()-20*86_400_000)
    const sent:any[]=[]
    const handle=createTelemetry(database,{publicUrl:'https://telemetry.example',now:()=>now,sendContact:async message=>{sent.push(message)}})
    const user=await enroll(handle),other=await enroll(handle),session=randomUUID()
    const fingerprint='camera-v1:'+'a'.repeat(64)
    const body=batch()
    // Isolated database fixture: exercises the fingerprint contract without making a hardware claim.
    Object.assign(body.contributions[0].camera,{hardwareFingerprint:fingerprint,evidence:'hardware'})
    Object.assign(body.contributions[0].entries[0],{sessionId:session,occurredAt:now.toISOString(),kind:'response',code:0x2019,failed:false})
    const key='private-test-operator-key'.padEnd(40,'x')
    const admin=(query:string,authorized=true)=>operatorApi(new Request('https://telemetry.example/internal/api/contributors?'+query,
        {headers:authorized?{authorization:'Basic '+Buffer.from('outpost:'+key).toString('base64')}:{}}),key,database)
    const confirm=(index:number)=>handle(request('/v2/contact/confirm','POST',undefined,{token:new URL(sent[index].confirmationUrl).hash.slice(1)}))
    const search=async(email:string)=>database.operator.contributors({email})
    try {
        let response=await handle(request('/v2/batches','POST',user.installKey,body))
        assert.equal(response.status,202,await response.text())
        const shared=batch();Object.assign(shared.contributions[0].camera,{hardwareFingerprint:fingerprint,evidence:'hardware'})
        Object.assign(shared.contributions[0].entries[0],{sessionId:randomUUID(),failed:true})
        assert.equal((await handle(request('/v2/batches','POST',other.installKey,shared))).status,202)
        now=new Date()
        assert.equal((await handle(request('/v2/contact','POST',user.installKey,{email:'FIRST@example.com'}))).status,202)
        let result=await search('First@EXAMPLE.com')
        assert.equal(result.items.length,1)
        assert.equal(result.items[0].id,user.installId)
        assert.equal(result.items[0].verified,false)
        assert.equal(result.items[0].sessions,1)
        assert.equal(result.items[0].errors,0,'busy response is a warning, not an explicit failure')
        assert.equal(result.items[0].signals,1)
        assert.ok(+new Date(result.items[0].first_seen)<Date.now()-19*86_400_000)
        assert.deepEqual(result.items[0].cameras[0].hardware_fingerprints,[fingerprint])
        assert.equal((await database.operator.session(user.installId,session)).events.length,1)
        assert.equal((await confirm(0)).status,200)
        assert.equal((await handle(request('/v2/contact','POST',user.installKey,{email:'second@example.com'}))).status,202)
        result=await search('second@example.com')
        assert.equal(result.items[0].email,'first@example.com')
        assert.equal(result.items[0].verified,true)
        assert.equal(result.items[0].pending_email,'second@example.com')
        assert.equal((await confirm(1)).status,200)
        assert.equal((await search('first@example.com')).items.length,0)
        result=await search('second@example.com')
        assert.equal(result.items[0].email,'second@example.com')
        assert.equal(result.items[0].verified,true)
        assert.equal(result.items[0].pending_email,null)
        assert.equal(result.items[0].sessions,1)
        assert.equal((await confirm(0)).status,410)
        assert.equal((await admin('email=second%40example.com',false)).status,401)
        assert.equal((await admin('email=second%40example.com')).status,200)
        assert.equal((await admin('email=bad&installations=not-a-uuid')).status,400)
        const report=await database.operator.report({days:90,installation:user.installId})
        assert.equal(report.sessions[0].failures,0)
        assert.equal(report.summary.failures,0)
        assert.doesNotMatch(JSON.stringify(report),/example.com|keyHash|installKey/)
        const otherReport=await database.operator.report({days:90,installation:other.installId})
        assert.equal(otherReport.sessions[0].failures,1)
        assert.doesNotMatch(JSON.stringify(result),/keyHash|installKey|contactChallenges|dgi_/)
        await handle(request('/v2/contact','DELETE',user.installKey))
        assert.equal((await search('second@example.com')).items.length,0)
        await handle(request('/v2/contact','POST',user.installKey,{email:'third@example.com'}))
        await handle(request('/v2/installation','DELETE',user.installKey))
        assert.equal((await search('third@example.com')).items.length,0)
        assert.equal(await database.get(`contactRequests/${user.installId}`),undefined)
        assert.equal((await confirm(2)).status,410)
    } finally {
        await handle(request('/v2/installation','DELETE',user.installKey))
        await handle(request('/v2/installation','DELETE',other.installKey))
        await database.close()
    }
})

test('support rollout preserves only active latest legacy submissions and never resurrects older or withdrawn identities',{skip:!process.env.DATABASE_URL},async()=>{
    let database=await postgresDatabase(process.env.DATABASE_URL!)
    const messages:any[]=[]
    let handle=createTelemetry(database,{publicUrl:'https://telemetry.example',sendContact:async message=>{messages.push(message)}})
    const user=await enroll(handle),revoked=await enroll(handle)
    const pool=new Pool({connectionString:process.env.DATABASE_URL!})
    try {
        await handle(request('/v2/contact','POST',user.installKey,{email:'old@example.com'}))
        await handle(request('/v2/contact','POST',user.installKey,{email:'latest@example.com'}))
        await handle(request('/v2/contact','POST',revoked.installKey,{email:'withdrawn@example.com'}))
        await handle(request('/v2/installation','DELETE',revoked.installKey))
        // Only in this isolated database: recreate the pre-support rollout state.
        await database.transaction(async tx=>tx.delete(`contactRequests/${user.installId}`))
        await pool.query('DROP INDEX telemetry_contacts_email')
        await database.close();database=await postgresDatabase(process.env.DATABASE_URL!)
        handle=createTelemetry(database,{publicUrl:'https://telemetry.example'})
        assert.equal((await database.operator.contributors({email:'latest@example.com'})).items[0].verified,false)
        assert.equal((await database.operator.contributors({email:'old@example.com'})).items.length,0)
        assert.equal((await database.operator.contributors({email:'withdrawn@example.com'})).items.length,0)
        const brief=await database.operator.contributors({installations:[user.installId],includeHistory:false})
        assert.equal(brief.identityOnly,true)
        assert.deepEqual(brief.items[0].cameras,[])
        assert.doesNotMatch(JSON.stringify(brief),/keyHash|installKey|dgi_/)
    } finally {
        await handle(request('/v2/installation','DELETE',user.installKey))
        await database.close();await pool.end()
    }
})

test('legacy transport migration keeps query labels and Matrix projections consistent without rewriting signed source data', {skip:!process.env.DATABASE_URL}, async()=>{
    let database=await postgresDatabase(process.env.DATABASE_URL!)
    const handle=createTelemetry(database,{publicUrl:'https://telemetry.example'}),user=await enroll(handle)
    const pool=new Pool({connectionString:process.env.DATABASE_URL!})
    try{
        const payload=batch(),contribution=payload.contributions[0],entry=contribution.entries[0]
        Object.assign(contribution.camera,{manufacturer:'Sony',model:'ILCE-6700',transport:'sony-sdk'})
        contribution.entries=[{...entry,kind:'command',code:undefined,operation:'connect_wifi'},{...entry,kind:'command',code:undefined,operation:'properties'}] as any
        const uploaded=await handle(request('/v2/batches','POST',user.installKey,payload))
        assert.equal(uploaded.status,202,await uploaded.text())
        const source=await database.get(`diagnostics/${user.installId}_${payload.id}`)
        await pool.query(`UPDATE telemetry_events SET transport='sony-sdk',backend='unknown',connection_normalized=false WHERE installation_id=$1`,[user.installId])
        await database.close();database=await postgresDatabase(process.env.DATABASE_URL!)
        // Startup is independent of historical backfill. Maintenance resumes after a
        // rollout and catches a late write from an old collector instance as well.
        assert.equal((await database.operator.report({days:1,installation:user.installId})).events[0].transport,'sony-sdk')
        assert.equal(await database.normalizeConnections(),2)
        assert.equal(await database.normalizeConnections(),0)
        await pool.query(`UPDATE telemetry_events SET transport='sony-sdk',backend='unknown',connection_normalized=false WHERE installation_id=$1`,[user.installId])
        assert.equal(await database.normalizeConnections(),2)
        const report=await database.operator.report({days:1,installation:user.installId})
        assert.equal(report.events.length,2)
        assert.ok(report.events.every(event=>event.transport==='wifi'&&event.backend==='vendor-api'))
        assert.equal((await database.get(`diagnostics/${user.installId}_${payload.id}`))?.payload,source?.payload)
        const {exportMatrixPage}=await import('#telemetry-server/matrix-pages')
        const page=await exportMatrixPage(database)
        assert.ok(page.records.find(row=>row.installId===user.installId)?.patterns.every(pattern=>pattern.camera.transport==='wifi'))
    }finally{
        await createTelemetry(database,{publicUrl:'https://telemetry.example'})(request('/v2/installation','DELETE',user.installKey))
        await database.close();await pool.end()
    }
})

test('Matrix pages use a bounded database snapshot and preserve watermark, review, credit and withdrawal', {skip:!process.env.DATABASE_URL},async()=>{
    const {exportMatrixPage,MatrixExportChanged}=await import('#telemetry-server/matrix-pages')
    const database=await postgresDatabase(process.env.DATABASE_URL!)
    const handle=createTelemetry(database,{publicUrl:'https://telemetry.example'})
    const user=await enroll(handle)
    const sourceIds:string[]=[]
    try{
        for(let i=0;i<105;i++){
            const payload=batch()
            assert.equal((await handle(request('/v2/batches','POST',user.installKey,payload))).status,202)
            sourceIds.push(`${user.installId}_${payload.id}`)
        }
        await reviewDiagnostic(database,sourceIds[0])
        await database.transaction(async tx=>tx.set(`contacts/${user.installId}`,{
            confirmedAt:new Date(),email:'private@example.com',credit:{name:'Source contributor',publish:true},
        }))
        const now=new Date()
        // Match the transactional implementation exactly, including dates and source references.
        const first=await exportMatrixPage(database,undefined,now)
        const fallback={...database,matrixSources:undefined}
        assert.deepEqual(first,await exportMatrixPage(fallback,undefined,now))
        const originalTransaction=database.transaction
        database.transaction=async()=>{throw Error('Page export must not open per-record transactions')}
        let page
        try{page=await exportMatrixPage(database,undefined,now)}
        finally{database.transaction=originalTransaction}
        const later=batch()
        assert.equal((await handle(request('/v2/batches','POST',user.installKey,later))).status,202)
        const records=[...page.records]
        while(page.next){page=await exportMatrixPage(database,page.next,now);records.push(...page.records)}
        const own=records.filter(r=>r.installId===user.installId)
        assert.equal(own.length,105)
        assert.ok(own.every(r=>r.hardwarePass===false&&r.credit.name==='Source contributor'))
        assert.equal(own.filter(r=>r.reviewedAt!==null).length,1)
        assert.doesNotMatch(JSON.stringify(own),/private@example|keyHash|installKey/)
        assert.ok(first.next)
        assert.equal((await handle(request('/v2/contact','DELETE',user.installKey))).status,200)
        await assert.rejects(exportMatrixPage(database,first.next!),MatrixExportChanged)
        await handle(request('/v2/installation','DELETE',user.installKey))
        let removed=await exportMatrixPage(database)
        do{
            assert.ok(!removed.records.some(r=>r.installId===user.installId))
            if(!removed.next)break
            removed=await exportMatrixPage(database,removed.next)
        }while(true)
    }finally{
        await handle(request('/v2/installation','DELETE',user.installKey))
        await database.close()
    }
})

test(
    'session typeahead searches every session and review queues omit reviewed and withdrawn sources',
    { skip: !process.env.DATABASE_URL },
    async () => {
        const database = await postgresDatabase(process.env.DATABASE_URL!)
        const handle = createTelemetry(database, { publicUrl: 'https://telemetry.example' })
        const user = await enroll(handle),
            payload = batch(),
            entry = payload.contributions[0].entries[0]
        payload.contributions[0].entries = Array.from({ length: 111 }, () => ({
            ...entry,
            sessionId: randomUUID(),
            occurredAt: new Date().toISOString(),
        }))
        try {
            assert.equal((await handle(request('/v2/batches', 'POST', user.installKey, payload))).status, 202)
            const suggestions = await database.operator.suggestions('session', '', {
                days: 1,
                installation: user.installId,
            })
            assert.equal(suggestions.items.length, 20)
            assert.equal(suggestions.more, true)
            const olderId = payload.contributions[0].entries.at(-1)!.sessionId!
            const older = await database.operator.suggestions('session', olderId, {
                days: 1,
                installation: user.installId,
            })
            assert.equal(older.items[0].value, olderId, 'typeahead searches beyond the first report page')
            assert.equal(older.items[0].installation, user.installId)
            assert.deepEqual(older.items[0].evidence, ['synthetic'])
            assert.equal(
                (await database.operator.suggestions('session', olderId, { days: 1, installation: randomUUID() })).items
                    .length,
                0
            )
            assert.equal(
                (await database.operator.suggestions('model', '%', { days: 1, installation: user.installId })).items
                    .length,
                0
            )
            const path = `diagnostics/${user.installId}_${payload.id}`
            let queue = await database.operator.reviewQueue()
            for (let count = 0; !queue.items.some(row => row.path === path) && queue.next && count < 10; count++)
                queue = await database.operator.reviewQueue(queue.next)
            assert.ok(queue.items.some(row => row.path === path))
            await reviewDiagnostic(database, `${user.installId}_${payload.id}`)
            assert.ok(!(await database.operator.reviewQueue()).items.some(row => row.path === path))
        } finally {
            await handle(request('/v2/installation', 'DELETE', user.installKey))
            await database.close()
        }
    }
)

test(
    'operator API scopes issues, guards mutations, preserves provenance and revokes uploads',
    { skip: !process.env.DATABASE_URL },
    async () => {
        const database = await postgresDatabase(process.env.DATABASE_URL!)
        const handle = createTelemetry(database, { publicUrl: 'https://telemetry.example' })
        const user = await enroll(handle)
        const key = 'operator-key-'.padEnd(40, 'x')
        const admin = (path: string, method = 'GET', body?: unknown, extra: Record<string, string> = {}) =>
            new Request('https://telemetry.example/internal/api' + path, {
                method,
                headers: {
                    authorization: `Basic ${Buffer.from(`outpost:${key}`).toString('base64')}`,
                    'content-type': 'application/json',
                    'x-darkgrade-operator': '1',
                    ...extra,
                },
                ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            })
        try {
            const payload = batch()
            payload.contributions[0].entries[0].failed = true
            await handle(request('/v2/batches', 'POST', user.installKey, payload))
            const report = await operatorApi(admin('/report?installation=' + user.installId), key, database)
            assert.equal(report.status, 200)
            const results = await report.json()
            assert.equal(results.summary.events, 1)
            assert.equal(results.summary.errors, 1)
            assert.equal(results.issues.length, 1)
            assert.equal(results.events[0].installation_id, user.installId)
            const lean = await (await operatorApi(admin('/report?installation=' + user.installId + '&includeEvents=false'), key, database)).json()
            assert.deepEqual(lean.events, [])
            assert.equal(lean.eventLimit, 0)
            assert.deepEqual(lean.summary, results.summary)
            assert.deepEqual(lean.sessions, results.sessions)
            assert.equal((await operatorApi(admin('/report?includeEvents=maybe'), key, database)).status, 400)

            const suggestions = await (
                await operatorApi(admin('/suggestions?field=model&installation=' + user.installId), key, database)
            ).json()
            assert.equal(suggestions.items[0].value, payload.contributions[0].camera.model)
            const manufacturer = payload.contributions[0].camera.manufacturer
            assert.equal(
                (await database.operator.suggestions('model', manufacturer, { days: 1, installation: user.installId }))
                    .items.length,
                1
            )
            assert.equal(
                (
                    await database.operator.suggestions(
                        'model',
                        manufacturer + ' ' + payload.contributions[0].camera.model,
                        { days: 1, installation: user.installId }
                    )
                ).items.length,
                1
            )
            assert.doesNotMatch(JSON.stringify(suggestions), /keyHash|installKey|email|credential/)
            for (const query of [
                'field=keyHash',
                'field=session&installation=bad',
                'field=model&q=' + 'x'.repeat(101),
                'field=revision&transport=bad',
            ]) {
                assert.equal((await operatorApi(admin('/suggestions?' + query), key, database)).status, 400)
            }
            const installations = await (
                await operatorApi(admin('/installations?installation=' + user.installId), key, database)
            ).json()
            assert.equal(installations.items.length, 1)
            assert.doesNotMatch(JSON.stringify(installations), /keyHash|installKey|email|credential/)
            assert.equal((await operatorApi(admin('/report?days=0'), key, database)).status, 400)
            assert.equal((await operatorApi(admin('/report?session=invalid'), key, database)).status, 400)
            assert.equal((await operatorApi(admin('/report?days=1&days=7'), key, database)).status, 400)
            assert.equal(
                (await operatorApi(admin('/report', 'GET', undefined, { authorization: '' }), key, database)).status,
                401
            )
            const sourceRecord = `${user.installId}_${payload.id}`
            assert.equal(
                (
                    await operatorApi(
                        admin('/review', 'POST', { sourceRecord }, { origin: 'https://evil.example' }),
                        key,
                        database
                    )
                ).status,
                403
            )
            assert.equal((await operatorApi(admin('/review', 'POST', { sourceRecord }), key, database)).status, 200)
            const exported = await (await operatorApi(admin('/matrix'), key, database)).json()
            assert.ok(exported.records.some((item: any) => item.sourceRecord === sourceRecord && item.sourceHash))
            assert.equal(
                (
                    await operatorApi(
                        admin('/installations/' + user.installId, 'DELETE', { confirm: randomUUID() }),
                        key,
                        database
                    )
                ).status,
                400
            )
            const removed = await operatorApi(
                admin('/installations/' + user.installId, 'DELETE', { confirm: user.installId }),
                key,
                database
            )
            assert.equal(removed.status, 200)
            assert.equal((await removed.json()).deletionPending, false)
            assert.ok(
                !(await database.operator.installations()).items.some(item => item.id === user.installId),
                'fully deleted installations do not clutter the live list'
            )
            assert.equal(
                (await database.operator.installations(undefined, user.installId)).items[0].revoked,
                true,
                'an exact lookup still verifies revocation'
            )
            assert.equal((await handle(request('/v2/batches', 'POST', user.installKey, batch()))).status, 410)
            assert.equal(
                (await database.operator.suggestions('installation', user.installId, { days: 90 })).items.length,
                0
            )
            const refreshed = await (await operatorApi(admin('/matrix'), key, database)).json()
            assert.ok(!refreshed.records.some((item: any) => item.sourceRecord === sourceRecord))
        } finally {
            await handle(request('/v2/installation', 'DELETE', user.installKey))
            await database.close()
        }
    }
)

test(
    'real Postgres: atomic retries, timeline, review, withdrawal race and expiry',
    { skip: !process.env.DATABASE_URL },
    async () => {
        const database = await postgresDatabase(process.env.DATABASE_URL!)
        const handle = createTelemetry(database, { publicUrl: 'https://telemetry.example' })
        try {
            const user = await enroll(handle)
            const payload = batch()
            payload.contributions[0].entries[0] = {
                ...payload.contributions[0].entries[0],
                ...{ sessionId: randomUUID(), occurredAt: new Date().toISOString(), transactionId: 123 },
            }
            const results = await Promise.all(
                Array.from({ length: 5 }, () => handle(request('/v2/batches', 'POST', user.installKey, payload)))
            )
            assert.ok(results.every(result => result.status === 202))
            assert.equal((await database.timeline({ installation: user.installId })).length, 1)
            const source = `${user.installId}_${payload.id}`
            await reviewDiagnostic(database, source)
            assert.ok((await exportReviewedPatterns(database)).records.some(row => row.sourceRecord === source))
            const conflict = structuredClone(payload)
            conflict.contributions[0].entries[0].failed = true
            assert.equal((await handle(request('/v2/batches', 'POST', user.installKey, conflict))).status, 409)

            const key = 'operator-'.padEnd(40, 'x')
            assert.equal(
                (await investigate(new Request('https://telemetry.example/internal'), key, database.timeline)).status,
                401
            )
            const timeline = await investigate(
                new Request(`https://telemetry.example/internal/events?installation=${user.installId}`, {
                    headers: { authorization: `Basic ${Buffer.from(`outpost:${key}`).toString('base64')}` },
                }),
                key,
                database.timeline
            )
            assert.equal(timeline.status, 200)
            const text = await timeline.text()
            assert.ok(text.includes('transactionId'))
            assert.doesNotMatch(text, /keyHash|installKey|email|PRIVATE/)

            await Promise.all([
                handle(request('/v2/batches', 'POST', user.installKey, batch())),
                handle(request('/v2/installation', 'DELETE', user.installKey)),
            ])
            assert.equal((await handle(request('/v2/batches', 'POST', user.installKey, batch()))).status, 410)
            assert.equal((await database.timeline({ installation: user.installId })).length, 0)
            assert.ok(!(await exportReviewedPatterns(database)).records.some(row => row.sourceRecord === source))

            const another = await enroll(handle)
            const old = batch()
            old.contributions[0].entries = Array.from({ length: 1000 }, () => ({
                ...old.contributions[0].entries[0],
            }))
            await handle(request('/v2/batches', 'POST', another.installKey, old))
            assert.equal((await database.timeline({ installation: another.installId })).length, 500)
            await database.transaction(async transaction => {
                const path = `diagnostics/${another.installId}_${old.id}`
                transaction.set(path, { ...(await transaction.get(path))!, expiresAt: new Date(0) })
            })
            await database.expire()
            assert.equal((await database.timeline({ installation: another.installId })).length, 0)
            await handle(request('/v2/installation', 'DELETE', another.installKey))
        } finally {
            await database.close()
        }
    }
)

test(
    'local identity enrollment is idempotent and deletion defeats delayed enrollment',
    { skip: !process.env.DATABASE_URL },
    async () => {
        const database = await postgresDatabase(process.env.DATABASE_URL!)
        const handle = createTelemetry(database, { publicUrl: 'https://telemetry.example' })
        const installId = randomUUID(),
            installKey = `dgi_${installId}.${randomBytes(32).toString('base64url')}`
        const register = () =>
            handle(request('/v2/installations', 'POST', undefined, { noticeVersion: NOTICE_VERSION, installKey }))
        try {
            const responses = await Promise.all([register(), register()])
            assert.ok(responses.every(response => response.status === 201))
            for (const response of responses) assert.equal((await response.json()).installKey, installKey)
            assert.equal((await handle(request('/v2/installation', 'DELETE', installKey))).status, 200)
            assert.equal((await register()).status, 410)
            const pending = `dgi_${randomUUID()}.${randomBytes(32).toString('base64url')}`
            assert.equal((await handle(request('/v2/installation', 'DELETE', pending))).status, 200)
            assert.equal(
                (
                    await handle(
                        request('/v2/installations', 'POST', undefined, {
                            noticeVersion: NOTICE_VERSION,
                            installKey: pending,
                        })
                    )
                ).status,
                410
            )
        } finally {
            await database.close()
        }
    }
)

test(
    'session replay pages retain chronological ties and enforce installation scope',
    { skip: !process.env.DATABASE_URL },
    async () => {
        const database = await postgresDatabase(process.env.DATABASE_URL!),
            handle = createTelemetry(database, { publicUrl: 'https://telemetry.example' }),
            user = await enroll(handle),
            session = randomUUID(),
            key = 'replay-operator-'.padEnd(40, 'x')
        const admin = (query: string) =>
            new Request('https://telemetry.example/internal/api' + query, {
                headers: { authorization: 'Basic ' + Buffer.from('outpost:' + key).toString('base64') },
            })
        try {
            const payload = batch(),
                entry = payload.contributions[0].entries[0]
            payload.contributions[0].entries = Array.from({ length: 502 }, (_, index) => ({
                ...entry,
                sessionId: session,
                transactionId: index,
                occurredAt: new Date().toISOString(),
                operation: index === 0 ? 'record_start' : index === 501 ? 'record_stop' : 'properties',
            }))
            assert.equal((await handle(request('/v2/batches', 'POST', user.installKey, payload))).status, 202)
            const report = await (
                await operatorApi(admin('/report?installation=' + user.installId), key, database)
            ).json()
            assert.equal(report.sessions.length, 1)
            assert.equal(report.sessions[0].events, 502)
            const path = '/session?installation=' + user.installId + '&session=' + session
            const first = await (await operatorApi(admin(path), key, database)).json()
            assert.equal(first.events.length, 500)
            assert.ok(first.next)
            const second = await (await operatorApi(admin(path + '&after=' + first.next), key, database)).json()
            assert.equal(second.events.length, 2)
            assert.equal(second.next, null)
            assert.equal(
                new Set([...first.events, ...second.events].map(event => event.batch_path + ':' + event.sequence)).size,
                502
            )
            assert.equal(first.events[0].properties.operation, 'record_start')
            assert.equal(second.events.at(-1).properties.operation, 'record_stop')
            assert.equal((await operatorApi(admin(path + '&after=not-a-cursor'), key, database)).status, 400)
            assert.equal((await operatorApi(admin('/session?session=' + session), key, database)).status, 400)
            // Another installation's session, a session never uploaded and a withdrawn one are not found.
            const other = await operatorApi(admin('/session?installation=' + randomUUID() + '&session=' + session), key, database)
            assert.equal(other.status, 404)
            assert.deepEqual(await other.json(), { error: 'Session not found' })
            const unknown = '/session?installation=' + user.installId + '&session=' + randomUUID()
            assert.equal((await operatorApi(admin(unknown), key, database)).status, 404)
            await handle(request('/v2/installation', 'DELETE', user.installKey))
            assert.equal((await operatorApi(admin(path), key, database)).status, 404)
        } finally {
            await handle(request('/v2/installation', 'DELETE', user.installKey))
            await database.close()
        }
    }
)

test(
    'real Postgres indexes a body across installations, sessions and Matrix without leaking its serial',
    { skip: !process.env.DATABASE_URL },
    async () => {
        const { exportMatrixPage } = await import('#telemetry-server/matrix-pages')
        const { cameraHardwareFingerprint } = await import('@darkgrade/slate/telemetry/schema')
        const database = await postgresDatabase(process.env.DATABASE_URL!)
        const handle = createTelemetry(database, { publicUrl: 'https://telemetry.example' })
        const users = await Promise.all([enroll(handle), enroll(handle)])
        const fingerprint = await cameraHardwareFingerprint({
            manufacturer: 'Nikon',
            model: 'Z5_2',
            serialNumber: 'PRIVATE-123',
        })
        try {
            await Promise.all(
                users.map(async user => {
                    const payload = batch()
                    Object.assign(payload.contributions[0].camera, {
                        evidence: 'hardware',
                        hardwareFingerprint: fingerprint,
                    })
                    Object.assign(payload.contributions[0].entries[0], { sessionId: randomUUID(), failed: true })
                    assert.equal((await handle(request('/v2/batches', 'POST', user.installKey, payload))).status, 202)
                })
            )
            const report = await database.operator.report({ days: 1, hardware: fingerprint })
            assert.equal(report.summary.events, 2)
            assert.equal(report.summary.installations, 2)
            assert.equal(report.sessions.length, 2)
            assert.ok(report.sessions.every(s => s.hardware_fingerprints[0] === fingerprint))
            assert.equal(report.issues[0].hardware_fingerprint, fingerprint)
            const choices = await database.operator.suggestions('hardware', fingerprint!.slice(0, 20), { days: 1 })
            assert.equal(choices.items[0].value, fingerprint)
            assert.equal(choices.items[0].installations, 2)
            const session = await database.operator.session(
                report.sessions[0].installation_id,
                report.sessions[0].session_id
            )
            assert.equal(session.events[0].hardware_fingerprint, fingerprint)
            let page = await exportMatrixPage(database)
            const records = [...page.records]
            while (page.next) {
                page = await exportMatrixPage(database, page.next)
                records.push(...page.records)
            }
            const own = records.filter(r => users.some(u => u.installId === r.installId))
            assert.equal(own.length, 2)
            assert.ok(own.every(r => r.reviewedAt === null && r.patterns[0].camera.hardwareFingerprint === fingerprint))
            assert.doesNotMatch(JSON.stringify({ report, choices, own }), /PRIVATE-123/)
            await handle(request('/v2/installation', 'DELETE', users[0].installKey))
            assert.equal((await database.operator.report({ days: 1, hardware: fingerprint })).summary.events, 1)
        } finally {
            for (const user of users) await handle(request('/v2/installation', 'DELETE', user.installKey))
            await database.close()
        }
    }
)

test('deep profiles and unknown-code queues retain scopes and source references in real Postgres', {skip:!process.env.DATABASE_URL},async()=>{
 const database=await postgresDatabase(process.env.DATABASE_URL!),handle=createTelemetry(database,{publicUrl:'https://telemetry.example'}),user=await enroll(handle),payload=batch(),benchmark=randomUUID()
 const entry=payload.contributions[0].entries[0]
 Object.assign(entry,{protocol:{type:'unknown',benchmarkId:benchmark,vendorId:0x04b0,category:'property',code:0xdfff,advertised:true}})
 const other=structuredClone(entry);Object.assign(other,{protocol:{type:'inventory',benchmarkId:benchmark,vendorId:0x04b0,category:'operation',codes:[0x1001,0x9fff]}})
 payload.contributions[0].entries.push(other)
 const write=structuredClone(entry)
 Object.assign(write,{kind:'command',direction:'out',failed:true,transactionId:23,
  protocol:{type:'property-write',benchmarkId:benchmark,vendorId:0x04a9,property:0xd1b8,
   dataType:6,requested:4,transactionId:23,outcome:'response',response:0x2019}})
 payload.contributions[0].entries.push(write)
 try {
  assert.equal((await handle(request('/v2/batches','POST',user.installKey,payload))).status,202)
  const queue=await database.operator.protocol({days:1,installation:user.installId})
  assert.equal(queue.items.length,1);assert.equal(Number(queue.items[0].code),0xdfff);assert.equal(queue.items[0].evidence,'synthetic')
  assert.equal(queue.items[0].source,'diagnostics/'+user.installId+'_'+payload.id)
  assert.equal((await database.operator.protocol({days:1,installation:user.installId},queue.items[0].key)).items.length,0)
  const profile=await database.operator.profile(user.installId,benchmark);assert.equal(profile.items.length,3);assert.equal(profile.hardwarePass,false)
  assert.deepEqual(profile.items.find(item=>item.protocol.type==='property-write')?.protocol,write.protocol)
  assert.equal((await database.operator.profile(randomUUID(),benchmark)).items.length,0)
  const lossy=batch(),lossyBenchmark=randomUUID()
  lossy.contributions[0].droppedEntries=1
  Object.assign(lossy.contributions[0].entries[0],{protocol:{type:'benchmark',benchmarkId:lossyBenchmark,vendorId:0x04b0,status:'complete',checks:1,failures:0}})
  await handle(request('/v2/batches','POST',user.installKey,lossy))
  assert.equal((await database.operator.profile(user.installId,lossyBenchmark)).truncated,true)
  const sourcePath='diagnostics/'+user.installId+'_'+payload.id
  let original: any
  await database.transaction(async transaction=>{
    original=await transaction.get(sourcePath)
    transaction.set(sourcePath,{...original,expiresAt:new Date(0)})
  })
  assert.equal((await database.operator.profile(user.installId,benchmark)).items.length,0)
  assert.equal((await database.operator.protocol({days:1,installation:user.installId})).items.length,0)
  await database.transaction(async transaction=>{
    transaction.set(sourcePath,original)
    const path='installations/'+user.installId
    transaction.set(path,{...await transaction.get(path),revoked:true})
  })
  assert.equal((await database.operator.profile(user.installId,benchmark)).items.length,0)
  assert.equal((await database.operator.protocol({days:1,installation:user.installId})).items.length,0)
  await handle(request('/v2/installation','DELETE',user.installKey))
  assert.equal((await database.operator.protocol({days:1,installation:user.installId})).items.length,0)
 } finally {await handle(request('/v2/installation','DELETE',user.installKey));await database.close()}
})

test('observed camera snapshots survive Postgres replay and Matrix independently of requested writes', {skip:!process.env.DATABASE_URL}, async()=>{
 const database=await postgresDatabase(process.env.DATABASE_URL!),handle=createTelemetry(database,{publicUrl:'https://telemetry.example'}),user=await enroll(handle),payload=batch(),session=randomUUID()
 const snapshot={type:'state-snapshot',vendorId:0x04a9,workflow:'recording',phase:'after-prepare',basis:'observed-cache',settings:[{property:0xd1c2,dataType:6,current:0,ageMilliseconds:450}]}
 const benchmarkId=randomUUID(),initial={...snapshot,workflow:'benchmark',phase:'before-prepare',benchmarkId}
 payload.contributions[0].camera.manufacturer='Canon'
 payload.contributions[0].entries=[
  {...payload.contributions[0].entries[0],kind:'data',sessionId:session,protocol:snapshot},
  {...payload.contributions[0].entries[0],kind:'command',sessionId:session,protocol:{type:'property-write',vendorId:0x04a9,property:0xd11c,dataType:6,requested:2,transactionId:1,outcome:'response',response:0x2001}},
  {...payload.contributions[0].entries[0],kind:'data',sessionId:session,protocol:initial},
 ] as any
 try{
  assert.equal((await handle(request('/v2/batches','POST',user.installKey,payload))).status,202)
  const replay=await database.operator.session(user.installId,session)
  assert.deepEqual(replay.events[0].properties.protocol,snapshot)
  const {exportMatrixPage}=await import('#telemetry-server/matrix-pages'),page=await exportMatrixPage(database)
  const row=page.records.find(row=>row.sourceRecord===user.installId+'_'+payload.id)
  assert.ok(row);assert.equal(page.hardwarePass,false)
  const evidence=row.patterns.flatMap((pattern:any)=>pattern.protocol||[])
  assert.deepEqual(evidence.find((entry:any)=>entry.type==='state-snapshot'),snapshot)
  assert.equal(evidence.find((entry:any)=>entry.type==='property-write').requested,2)
  assert.deepEqual(evidence.find((entry:any)=>entry.workflow==='benchmark'),initial)
  const profile=await database.operator.profile(user.installId,benchmarkId)
  assert.deepEqual(profile.items[0].protocol,initial)
 }finally{await handle(request('/v2/installation','DELETE',user.installKey));await database.close()}
})

test('signal search and every session sort paginate tied values without losing sessions', {skip:!process.env.DATABASE_URL}, async()=>{
    const database=await postgresDatabase(process.env.DATABASE_URL!),handle=createTelemetry(database,{publicUrl:'https://telemetry.example'}),user=await enroll(handle)
    try{
        const payload=batch(),entry=payload.contributions[0].entries[0]
        payload.contributions[0].entries=Array.from({length:111},(_,index)=>{
            const sessionId=randomUUID()
            return Array.from({length:1+index%3},(_,ordinal)=>({...entry,sessionId,kind:'response',direction:'in',code:index%2?0x2001:0x2019,failed:false,occurredAt:new Date(Date.now()-10000+ordinal*100).toISOString()}))
        }).flat()
        assert.equal((await handle(request('/v2/batches','POST',user.installKey,payload))).status,202)
        for(const sort of ['recent','signals','events','duration','camera'] as const)for(const direction of ['asc','desc'] as const){
            const filters={days:1,installation:user.installId,includeEvents:false,sort,direction}
            const first=await database.operator.report(filters)
            assert.equal(first.sessions.length,100)
            const after=JSON.parse(Buffer.from(first.sessionsNext!,'base64url').toString())
            const last=await database.operator.report({...filters,after})
            assert.equal(last.sessions.length,11,sort+' '+direction)
            assert.equal(new Set([...first.sessions,...last.sessions].map(s=>s.session_id)).size,111)
            await assert.rejects(database.operator.report({...filters,direction:direction==='asc'?'desc':'asc',after}),/different sort/)
        }
        const suggested=await database.operator.suggestions('signal','busy',{days:1,installation:user.installId})
        assert.equal(suggested.items[0].value,'response:0x2019');assert.match(suggested.items[0].label,/Device busy/)
        const filtered=await database.operator.report({days:1,installation:user.installId,signal:'response:0x2019'})
        assert.equal(filtered.sessions.length,56)
        assert.ok(filtered.events.every(e=>e.code===0x2019))
    }finally{await handle(request('/v2/installation','DELETE',user.installKey));await database.close()}
})

test('session summaries stay exact through uploads, late identity, withdrawal, rebuild and refresh', {skip:!process.env.DATABASE_URL}, async()=>{
    let database=await postgresDatabase(process.env.DATABASE_URL!)
    let handle=createTelemetry(database,{publicUrl:'https://telemetry.example'})
    const user=await enroll(handle),other=await enroll(handle)
    const pool=new Pool({connectionString:process.env.DATABASE_URL!})
    const session=randomUUID(),native=randomUUID()
    const upload=async(who:typeof user,camera:Record<string,unknown>,entries:Record<string,unknown>[])=>{
        const payload=batch(),entry=payload.contributions[0].entries[0]
        Object.assign(payload.contributions[0].camera,camera)
        payload.contributions[0].entries=entries.map(fields=>({...entry,occurredAt:new Date().toISOString(),...fields})) as any
        const sent=await handle(request('/v2/batches','POST',who.installKey,payload))
        assert.equal(sent.status,202,await sent.text())
        return payload
    }
    const summaries=async()=>(await pool.query(`SELECT session_id,events::int,errors::int,signals::int,model,manufacturer,hardware_fingerprints,stale
        FROM telemetry_sessions WHERE installation_id=$1 ORDER BY session_id`,[user.installId])).rows
    const recomputed=async()=>(await pool.query(`SELECT session_id,count(*)::int AS events,
        count(*) FILTER (WHERE failed OR (kind='response' AND code IS NOT NULL AND code NOT IN (8193,8217)))::int AS errors
        FROM telemetry_events WHERE installation_id=$1 AND session_id IS NOT NULL GROUP BY 1 ORDER BY 1`,[user.installId])).rows
    try{
        // The first commands of a connection are uploaded before its identity read completes.
        const early=await upload(user,{manufacturer:'Unknown',model:'Unknown',firmware:'unknown'},[
            {sessionId:session,kind:'connect',code:undefined},{sessionId:session,kind:'command',code:0x1002},
            {sessionId:native,kind:'command',code:0x9210}])
        let rows=await summaries()
        assert.deepEqual(rows.map(row=>row.model),['Unknown','Unknown'])
        await upload(user,{manufacturer:'Canon.Inc',model:'Canon EOS R6 Mark III',firmware:'3-1.0.1'},[
            {sessionId:session,kind:'response',code:0x2019},{sessionId:session,kind:'response',code:0x2001,failed:true}])
        rows=await summaries()
        const identified=rows.find(row=>row.session_id===session),unidentified=rows.find(row=>row.session_id===native)
        // DeviceBusy is a retry warning: a signal, never an error.
        assert.deepEqual([identified.events,identified.errors,identified.signals,identified.model],[4,1,2,'Canon EOS R6 Mark III'])
        assert.equal(unidentified.model,'Unknown','a session that never read identity is not given one')
        const events=await pool.query('SELECT model,firmware FROM telemetry_events WHERE installation_id=$1 AND session_id=$2',[user.installId,session])
        assert.ok(events.rows.every(row=>row.model==='Canon EOS R6 Mark III'&&row.firmware==='3-1.0.1'),'early events adopt the session identity')
        assert.match((await database.get(`diagnostics/${user.installId}_${early.id}`))!.payload,/"model":"Unknown"/,'signed source payload is unchanged')
        const report=await database.operator.report({days:1,installation:user.installId,includeEvents:false})
        assert.deepEqual([report.summary.events,report.summary.errors,report.summary.sessions],[5,1,2])
        assert.equal((await database.operator.suggestions('model','',{days:1,installation:user.installId})).items.find(item=>item.value==='Unknown').events,1)
        assert.equal((await database.operator.report({days:1,installation:user.installId,signal:'response:0x2019',includeEvents:false})).sessions.length,1)
        assert.equal((await database.operator.report({days:1,installation:user.installId,model:'Canon EOS R6 Mark III',includeEvents:false})).summary.events,4)

        // Rebuilding from raw events yields exactly what incremental maintenance produced.
        const before=await summaries()
        await pool.query("DELETE FROM telemetry_rollup_state; UPDATE telemetry_sessions SET events=999 WHERE installation_id='"+user.installId+"'")
        await database.close();database=await postgresDatabase(process.env.DATABASE_URL!)
        handle=createTelemetry(database,{publicUrl:'https://telemetry.example'})
        assert.deepEqual(await summaries(),before)
        assert.deepEqual((await summaries()).map(({session_id,events,errors})=>({session_id,events,errors})),await recomputed())

        // Removing one batch decrements immediately; maintenance then refreshes bounds and labels.
        await pool.query('DELETE FROM telemetry_state WHERE path=$1',[`diagnostics/${user.installId}_${early.id}`])
        rows=await summaries()
        assert.deepEqual(rows.map(row=>[row.session_id,row.events,row.stale]),[[session,2,true]])
        assert.deepEqual((await pool.query('SELECT signal,events::int FROM telemetry_session_signals WHERE installation_id=$1 ORDER BY signal',[user.installId])).rows,
            [{signal:'failed',events:1},{signal:'response:0x2019',events:1}])
        await database.refreshSessions()
        assert.deepEqual((await summaries()).map(row=>[row.events,row.errors,row.stale]),[[2,1,false]])

        // Another installation's withdrawal never touches these summaries; this one's removes them.
        await upload(other,{},[{sessionId:randomUUID()}])
        await handle(request('/v2/installation','DELETE',other.installKey))
        assert.equal((await summaries()).length,1)
        await handle(request('/v2/installation','DELETE',user.installKey))
        assert.deepEqual(await summaries(),[])
        assert.equal((await pool.query('SELECT count(*)::int AS n FROM telemetry_session_signals WHERE installation_id=$1',[user.installId])).rows[0].n,0)
    }finally{
        for(const who of [user,other])await handle(request('/v2/installation','DELETE',who.installKey)).catch(()=>{})
        await database.close();await pool.end()
    }
})

test('the unknown-code queue reads its summary: counts across installations, a current source, and removal with its events', {skip:!process.env.DATABASE_URL}, async()=>{
    let database=await postgresDatabase(process.env.DATABASE_URL!)
    let handle=createTelemetry(database,{publicUrl:'https://telemetry.example'})
    const users=[await enroll(handle),await enroll(handle)],pool=new Pool({connectionString:process.env.DATABASE_URL!})
    const model='Queue body '+randomUUID().slice(0,8)
    const upload=async(user:typeof users[0],codes:number[])=>{
        const payload=batch(),entry=payload.contributions[0].entries[0]
        Object.assign(payload.contributions[0].camera,{model})
        payload.contributions[0].entries=codes.map(code=>({...entry,sessionId:randomUUID(),kind:'data',protocol:{type:'unknown',vendorId:0x04a9,category:'operation',code,advertised:true}})) as any
        const sent=await handle(request('/v2/batches','POST',user.installKey,payload));assert.equal(sent.status,202,await sent.text())
        return 'diagnostics/'+user.installId+'_'+payload.id
    }
    try{
        const first=await upload(users[0],[0x9101,0x9101,0x9102])
        const second=await upload(users[0],[0x9101])
        await upload(users[1],[0x9101])
        let queue=await database.operator.protocol({days:1,model})
        const item=(code:number)=>queue.items.find(row=>Number(row.code)===code)
        assert.deepEqual([queue.items.length,item(0x9101).occurrences,item(0x9101).installations,item(0x9102).occurrences],[2,4,2,1])
        assert.deepEqual(await database.operator.protocolFromEvents({days:1,model}).then(old=>old.items.map(row=>[Number(row.code),row.occurrences,row.installations]).sort()),
            queue.items.map(row=>[Number(row.code),row.occurrences,row.installations]).sort(),'the summary agrees with a direct read of the events')
        const own=await database.operator.protocol({days:1,model,installation:users[0].installId})
        assert.equal(own.items.find(row=>Number(row.code)===0x9101).source,second,'the newest batch is the source')
        // Rebuilding from events gives the same queue.
        await pool.query("DELETE FROM telemetry_rollup_state WHERE name='unknown-codes-v1'; UPDATE telemetry_unknown_codes SET occurrences=999 WHERE model=$$"+model+"$$")
        await database.close();database=await postgresDatabase(process.env.DATABASE_URL!);handle=createTelemetry(database,{publicUrl:'https://telemetry.example'})
        queue=await database.operator.protocol({days:1,model})
        assert.deepEqual([item(0x9101).occurrences,item(0x9101).installations,item(0x9102).occurrences],[4,2,1])
        // Removing the newest batch moves the source to the remaining one; removing all removes the entry.
        await pool.query('DELETE FROM telemetry_state WHERE path=$1',[second])
        assert.equal((await database.operator.protocol({days:1,model,installation:users[0].installId})).items.length,1,'an entry whose source was removed is hidden until maintenance repairs it')
        await database.refreshUnknownCodeSources()
        const remaining=await database.operator.protocol({days:1,model,installation:users[0].installId})
        assert.deepEqual(remaining.items.map(row=>[Number(row.code),row.occurrences,row.source]).sort(),[[0x9101,2,first],[0x9102,1,first]])
        await handle(request('/v2/installation','DELETE',users[0].installKey))
        queue=await database.operator.protocol({days:1,model})
        assert.deepEqual(queue.items.map(row=>[Number(row.code),row.occurrences,row.installations]),[[0x9101,1,1]])
    }finally{
        for(const user of users)await handle(request('/v2/installation','DELETE',user.installKey)).catch(()=>{})
        await database.close();await pool.end()
    }
})

test('the one-time removal deletes only old unidentified events, keeps identified and later ones, and leaves summaries exact', {skip:!process.env.DATABASE_URL}, async()=>{
    const {unidentifiedPurge}=await import('#telemetry-server/postgres')
    let database=await postgresDatabase(process.env.DATABASE_URL!)
    let handle=createTelemetry(database,{publicUrl:'https://telemetry.example'})
    const user=await enroll(handle),pool=new Pool({connectionString:process.env.DATABASE_URL!})
    const upload=async(cameras:{model:string,sessions:string[]}[])=>{
        const payload=batch(),template=payload.contributions[0],entry=template.entries[0]
        payload.contributions=cameras.map(({model,sessions})=>({...template,id:randomUUID(),
            camera:{...template.camera,model,manufacturer:model==='Unknown'?'Unknown':'Sony Corporation'},
            entries:sessions.map(sessionId=>({...entry,sessionId}))})) as any
        const sent=await handle(request('/v2/batches','POST',user.installKey,payload));assert.equal(sent.status,202,await sent.text())
        return 'diagnostics/'+user.installId+'_'+payload.id
    }
    const native=randomUUID(),mixedUnknown=randomUUID(),identified=randomUUID(),later=randomUUID()
    try{
        const onlyUnknown=await upload([{model:'Unknown',sessions:[native,native,native]}])
        const mixed=await upload([{model:'Unknown',sessions:[mixedUnknown]},{model:'ILCE-6700',sessions:[identified,identified]}])
        const old=new Date(Date.parse(unidentifiedPurge.before)-3_600_000).toISOString()
        await pool.query('UPDATE telemetry_events SET received_at=$2 WHERE installation_id=$1',[user.installId,old])
        const recent=await upload([{model:'Unknown',sessions:[later]}])
        assert.ok(Date.now()>Date.parse(unidentifiedPurge.before),'new uploads are after the cutoff')
        await pool.query('DELETE FROM telemetry_rollup_state WHERE name=$1',[unidentifiedPurge.marker])
        await database.close();database=await postgresDatabase(process.env.DATABASE_URL!);handle=createTelemetry(database,{publicUrl:'https://telemetry.example'})
        const events=(await pool.query('SELECT session_id,model,count(*)::int AS n FROM telemetry_events WHERE installation_id=$1 GROUP BY 1,2 ORDER BY 2,1',[user.installId])).rows
        assert.deepEqual(events.map(row=>[row.session_id,row.model,row.n]).sort(),[[identified,'ILCE-6700',2],[later,'Unknown',1]].sort())
        assert.equal(await database.get(onlyUnknown),undefined,'an upload with nothing left is removed')
        assert.ok(await database.get(mixed),'an upload that still describes an identified camera stays');assert.ok(await database.get(recent))
        const sessions=(await pool.query('SELECT session_id,events::int,model FROM telemetry_sessions WHERE installation_id=$1 ORDER BY session_id',[user.installId])).rows
        assert.deepEqual(sessions.map(row=>[row.session_id,row.events,row.model]).sort(),[[identified,2,'ILCE-6700'],[later,1,'Unknown']].sort())
        // A second start does nothing more.
        await database.close();database=await postgresDatabase(process.env.DATABASE_URL!);handle=createTelemetry(database,{publicUrl:'https://telemetry.example'})
        assert.equal((await pool.query('SELECT count(*)::int AS n FROM telemetry_events WHERE installation_id=$1',[user.installId])).rows[0].n,3)
    }finally{
        await handle(request('/v2/installation','DELETE',user.installKey)).catch(()=>{})
        await database.close();await pool.end()
    }
})

test('public API calls are their own signals, group issues by operation and error, and link the PTP work under them', {skip:!process.env.DATABASE_URL}, async()=>{
    const database=await postgresDatabase(process.env.DATABASE_URL!),handle=createTelemetry(database,{publicUrl:'https://telemetry.example'}),user=await enroll(handle)
    try{
        const payload=batch(),sessionId=randomUUID(),refused=randomUUID(),read=randomUUID(),at=new Date().toISOString()
        const call=(operation:string,outcome:string,extra:Record<string,unknown>={})=>({operation,tool:'camera_'+operation.replace(/[A-Z]/g,c=>'_'+c.toLowerCase()),
            command:'darkgrade camera '+operation.replace(/[A-Z]/g,c=>'-'+c.toLowerCase()),surface:'mcp',outcome,attribution:'async-context',...extra})
        payload.contributions[0].entries=[
            {kind:'command',direction:'out',code:0x9205,transactionId:7,callId:refused,bytes:16,durationMilliseconds:1,failed:false,sessionId,occurredAt:at},
            {kind:'response',direction:'in',code:0x2005,transactionId:7,callId:refused,bytes:12,durationMilliseconds:1,failed:false,sessionId,occurredAt:at},
            {kind:'call',direction:'lifecycle',callId:refused,bytes:0,durationMilliseconds:3,failed:true,sessionId,occurredAt:at,
                call:call('setShutterSpeed','refused',{arguments:[{name:'value',type:'text',value:'1/250'}],
                    error:{type:'CameraRefusedError',operation:'shutterSpeed',message:'The camera refused 1/250 (0x2005)',response:0x2005}})},
            {kind:'call',direction:'lifecycle',callId:read,bytes:0,durationMilliseconds:2,failed:false,sessionId,occurredAt:at,call:call('getBattery','ok')},
        ] as any
        assert.equal((await handle(request('/v2/batches','POST',user.installKey,payload))).status,202)
        const report=await database.operator.report({days:1,installation:user.installId})
        const issue=report.issues.find(row=>row.kind==='call')
        assert.deepEqual([issue.call_operation,issue.call_outcome,issue.call_error,issue.call_response,issue.call_surfaces],
            ['setShutterSpeed','refused','CameraRefusedError',0x2005,['mcp']])
        assert.match(issue.call_message,/refused 1\/250/)
        assert.equal(report.issues.filter(row=>row.kind==='call').length,1,'a successful call is not an issue')
        assert.equal(report.summary.failures,1)
        assert.equal(report.sessions[0].failures,1)
        assert.equal(report.summary.events,4)
        const failed=await database.operator.report({days:1,installation:user.installId,signal:'failed'})
        assert.deepEqual(failed.events.map(row=>row.properties.call.outcome),['refused'])
        assert.equal(failed.sessions.length,1)
        assert.equal(failed.issues[0].failures,1)
        const failures=await database.operator.suggestions('signal','failed',{days:1,installation:user.installId})
        assert.equal(failures.items.find(item=>item.value==='failed')?.events,1)
        const suggested=await database.operator.suggestions('signal','shutter',{days:1,installation:user.installId})
        assert.deepEqual(suggested.items.map(item=>item.value).sort(),['call:setShutterSpeed','call:setShutterSpeed:refused'])
        assert.ok(suggested.items.some(item=>item.label==='setShutterSpeed · Refused'))
        for(const signal of ['call:setShutterSpeed','call:setShutterSpeed:refused']){
            const filtered=await database.operator.report({days:1,installation:user.installId,signal})
            assert.equal(filtered.sessions.length,1,signal)
            assert.deepEqual(filtered.events.map(event=>event.properties.call.operation),['setShutterSpeed'])
        }
        assert.equal((await database.operator.report({days:1,installation:user.installId,signal:'call:setShutter'})).sessions.length,0)
        const replay=await database.operator.session(user.installId,sessionId)
        assert.deepEqual(replay.events.filter(event=>event.properties.callId===refused).map(event=>event.kind).sort(),['call','command','response'])
        // Matrix's pattern schema has no call kind: its export leaves call records out.
        const stored=await database.get(`diagnostics/${user.installId}_${payload.id}`)
        const pattern=diagnosticPattern(`${user.installId}_${payload.id}`,stored!)
        assert.deepEqual(pattern.patterns[0].observed.map((row:{kind:string})=>row.kind).sort(),['command','response'])
    }finally{await handle(request('/v2/installation','DELETE',user.installKey));await database.close()}
})

test('only recovered frame polls are warnings in sessions, issues and Matrix', {skip:!process.env.DATABASE_URL}, async () => {
    const database = await postgresDatabase(process.env.DATABASE_URL!)
    const handle = createTelemetry(database, {publicUrl:'https://telemetry.example'})
    const user = await enroll(handle)
    try {
        for (const [manufacturer, commandCode, code] of [['Sony', 0x1009, 0x200f], ['Nikon', 0x9428, 0xa00b]] as const) {
            const sessionId = randomUUID()
            const payload = batch()
            const contribution = payload.contributions[0]
            Object.assign(contribution.camera, {manufacturer, model: manufacturer, transport: 'wifi'})
            const reply = { ...contribution.entries[0], sessionId, code, commandCode, kind: 'response' as const,
                direction: 'in' as const, failed: false, operation: 'live_view_retry' }
            contribution.entries = [reply, { ...reply, operation: 'get_object' }, { ...reply, commandCode: 0x1008 }, { ...reply, failed: true }]
            const sent = await handle(request('/v2/batches','POST',user.installKey,payload))
            assert.equal(sent.status, 202, await sent.text())
            for (const session of [sessionId, undefined]) {
                const report = await database.operator.report({days:1, installation:user.installId, model:manufacturer, session})
                assert.equal(report.summary.errors, 3)
                assert.equal(report.sessions[0].signals, 4)
                assert.equal(report.issues.reduce((sum, issue) => sum + issue.occurrences, 0), 3)
            }
            const record = await database.get(`diagnostics/${user.installId}_${payload.id}`)
            const pattern = diagnosticPattern(`${user.installId}_${payload.id}`, record!)
            assert.equal(pattern.patterns[0].observed.reduce((sum, item) => sum + item.errors, 0), 3)
        }
    } finally {
        await handle(request('/v2/installation','DELETE',user.installKey))
        await database.close()
    }
})

test('busy replies are warnings with their own signals, issues name the command answered and when it happened', {skip:!process.env.DATABASE_URL}, async()=>{
    let database=await postgresDatabase(process.env.DATABASE_URL!),handle=createTelemetry(database,{publicUrl:'https://telemetry.example'})
    const user=await enroll(handle),pool=new Pool({connectionString:process.env.DATABASE_URL!})
    const canon=randomUUID(),nikon=randomUUID(),occurred=new Date(Date.now()-3_600_000).toISOString()
    const upload=async(camera:Record<string,unknown>,entries:Record<string,unknown>[])=>{
        const payload=batch(),entry=payload.contributions[0].entries[0]
        Object.assign(payload.contributions[0].camera,camera)
        payload.contributions[0].entries=entries.map(fields=>({...entry,kind:'response',direction:'in',failed:false,occurredAt:occurred,...fields})) as any
        const sent=await handle(request('/v2/batches','POST',user.installKey,payload))
        assert.equal(sent.status,202,await sent.text())
    }
    const summaries=async()=>(await pool.query(`SELECT session_id,events::int,errors::int,signals::int FROM telemetry_sessions
        WHERE installation_id=$1 ORDER BY session_id`,[user.installId])).rows
    const signals=async()=>(await pool.query(`SELECT session_id,signal,events::int,latest FROM telemetry_session_signals
        WHERE installation_id=$1 ORDER BY session_id,signal`,[user.installId])).rows
    try{
        await upload({manufacturer:'Canon.Inc',model:'Canon EOS R6 Mark III'},[
            {sessionId:canon,code:0x2019},{sessionId:canon,code:0xa102},{sessionId:canon,code:0x2002},{sessionId:canon,code:0xa201}])
        // A response carries the opcode it answers; attach says observation began on an open connection.
        await upload({manufacturer:'Nikon',model:'Z 6_3'},[{sessionId:nikon,code:0x2001},
            {sessionId:nikon,kind:'attach',direction:'lifecycle',code:undefined},
            {sessionId:nikon,code:0x2019,commandCode:0x90c8},{sessionId:nikon,code:0x2002,commandCode:0x9207},
            {sessionId:nikon,code:0xa102,commandCode:0x9207},{sessionId:nikon,code:0xa201,commandCode:0x90c8},
            {sessionId:nikon,code:0xa200,commandCode:0x90c8},{sessionId:nikon,code:0xa202,commandCode:0x90c8}])

        const before=await summaries()
        assert.deepEqual(before.find(row=>row.session_id===canon),{session_id:canon,events:4,errors:2,signals:4},
            'DeviceBusy and Canon ObjectNotReady are signals, not errors; 0xA201 is an error on a Canon body')
        assert.deepEqual(before.find(row=>row.session_id===nikon),{session_id:nikon,events:8,errors:2,signals:6},
            'a busy DeviceReady poll is a warning, answered DeviceBusy or SilentReleaseBusy; 0xA102 is an error on a Nikon body')
        const kept=await signals()
        assert.deepEqual(kept.filter(row=>row.session_id===canon).map(row=>row.signal),
            ['response:0x2002','response:0x2019','response:0xa102:object-not-ready','response:0xa201'])
        assert.deepEqual(kept.filter(row=>row.session_id===nikon).map(row=>row.signal),
            ['attach','ok','response:0x2002','response:0x2019:device-ready','response:0xa102','response:0xa200:bulb-release-busy',
             'response:0xa201:silent-release-busy','response:0xa202:movie-frame-release-busy'])
        assert.ok(kept.every(row=>row.latest.toISOString()===occurred),'a signal is dated when its events happened')

        const report=await database.operator.report({days:1,installation:user.installId})
        assert.deepEqual(report.issues.map(issue=>[issue.manufacturer,issue.code,issue.command_code]).sort(),
            [['Canon.Inc',0xa201,null],['Canon.Inc',0x2002,null],['Nikon',0xa102,0x9207],['Nikon',0x2002,0x9207]],'busy replies are left out of Issues')
        assert.ok(report.issues.every(issue=>issue.latest.toISOString()===occurred&&+issue.latest_received_at>+issue.latest),
            'an issue is dated when it happened, not when it was uploaded')
        assert.equal(report.summary.errors,4)

        // A response code also selects the readings of it named apart, in sessions and in Issues.
        const busy=await database.operator.report({days:1,installation:user.installId,signal:'response:0x2019'})
        assert.equal(busy.sessions.length,2)
        assert.deepEqual(busy.issues.map(issue=>[issue.manufacturer,issue.command_code]).sort(),[['Canon.Inc',null],['Nikon',0x90c8]])
        const poll=await database.operator.report({days:1,installation:user.installId,signal:'response:0x2019:device-ready'})
        assert.deepEqual(poll.sessions.map(row=>row.session_id),[nikon])
        assert.deepEqual(poll.events.map(event=>event.properties.commandCode),[0x90c8])
        const label=async(query:string)=>(await database.operator.suggestions('signal',query,{days:1,installation:user.installId})).items
            .map(item=>[item.value,item.label])
        assert.deepEqual(await label('poll'),[['response:0x2019:device-ready','Device busy · 0x2019 (DeviceReady poll)']])
        assert.deepEqual(await label('not ready'),[['response:0xa102:object-not-ready','Object not ready · 0xA102']])
        assert.deepEqual(await label('silent'),[['response:0xa201:silent-release-busy','Silent release busy · 0xA201']])
        assert.deepEqual(await label('attached'),[['attach','Attached to an open connection']])

        // The rebuild derives exactly what the triggers kept.
        await pool.query("DELETE FROM telemetry_rollup_state WHERE name='sessions-v3'")
        await pool.query('UPDATE telemetry_sessions SET errors=99 WHERE installation_id=$1',[user.installId])
        await database.close();database=await postgresDatabase(process.env.DATABASE_URL!)
        handle=createTelemetry(database,{publicUrl:'https://telemetry.example'})
        assert.deepEqual(await summaries(),before)
        assert.deepEqual(await signals(),kept)
    }finally{await handle(request('/v2/installation','DELETE',user.installKey));await pool.end();await database.close()}
})

test('Issues read from hourly summaries equal the raw events, through uploads, the rebuild, a deletion and its refresh', {skip:!process.env.DATABASE_URL}, async()=>{
    let database=await postgresDatabase(process.env.DATABASE_URL!),handle=createTelemetry(database,{publicUrl:'https://telemetry.example'})
    const user=await enroll(handle),pool=new Pool({connectionString:process.env.DATABASE_URL!})
    const first=randomUUID(),second=randomUUID(),occurred=new Date(Date.now()-600_000).toISOString()
    const uploaded:string[]=[]
    const upload=async(camera:Record<string,unknown>,entries:Record<string,unknown>[])=>{
        const payload=batch(),entry=payload.contributions[0].entries[0]
        Object.assign(payload.contributions[0].camera,camera)
        payload.contributions[0].entries=entries.map(fields=>({...entry,kind:'response',direction:'in',failed:false,occurredAt:occurred,...fields})) as any
        const sent=await handle(request('/v2/batches','POST',user.installKey,payload))
        assert.equal(sent.status,202,await sent.text())
        uploaded.push(`diagnostics/${user.installId}_${payload.id}`)
    }
    const call=(surface:string,message:string)=>({kind:'call',direction:'lifecycle',failed:true,callId:randomUUID(),code:undefined,
        call:{operation:'setFocusPoint',tool:'camera_set_focus_point',command:'darkgrade camera set-focus-point',surface,
            outcome:'outcome-unknown',attribution:'async-context',error:{type:'CameraOutcomeUnknownError',operation:'setFocusPoint',message}}})
    const issues=async(signal?:string)=>(await database.operator.report({days:7,installation:user.installId,...(signal&&{signal})})).issues
        .map(issue=>({...issue,call_surfaces:issue.call_surfaces?.slice().sort()??null}))
        .sort((a,b)=>JSON.stringify([a.kind,a.code,a.command_code,a.call_operation]).localeCompare(JSON.stringify([b.kind,b.code,b.command_code,b.call_operation])))
    const signals=['response:0x2019','response:0x2002','call:setFocusPoint','call:setFocusPoint:outcome-unknown']
    const raw=async()=>{
        // The same queries on the raw events: without the marker the operator reads them as before.
        await pool.query("DELETE FROM telemetry_rollup_state WHERE name='issues-v2'")
        await database.close();database=await postgresDatabase(process.env.DATABASE_URL!,{deferSummaryRebuild:true})
        handle=createTelemetry(database,{publicUrl:'https://telemetry.example'})
        const rows={all:await issues(),...Object.fromEntries(await Promise.all(signals.map(async signal=>[signal,await issues(signal)])))}
        await database.rebuildSummaries()
        await database.close();database=await postgresDatabase(process.env.DATABASE_URL!)
        handle=createTelemetry(database,{publicUrl:'https://telemetry.example'})
        return rows
    }
    try{
        await upload({manufacturer:'Canon.Inc',model:'Canon EOS 80D'},[
            {sessionId:first,code:0x2002,commandCode:0x9159},{sessionId:first,code:0xa102,commandCode:0x9153},
            {sessionId:first,...call('studio','Canon did not apply live-view position (391, 1943)')}])
        await upload({manufacturer:'Canon.Inc',model:'Canon EOS 80D'},[
            {sessionId:second,code:0x2002,commandCode:0x9159},{sessionId:second,code:0x2019},
            {sessionId:second,...call('mcp','Canon did not apply live-view position (2204, 1171)')}])
        assert.ok((await pool.query("SELECT 1 FROM telemetry_rollup_state WHERE name='issues-v2'")).rowCount,'the summaries are built')
        const summarized=await issues()
        assert.deepEqual(summarized.map(issue=>[issue.kind,issue.code,issue.occurrences]),
            [['call',null,2],['response',0x2002,2]],'busy replies are left out; each group counts both uploads')
        const focus=summarized.find(issue=>issue.kind==='call')!
        assert.deepEqual(focus.call_surfaces,['mcp','studio'])
        assert.equal(focus.call_message,'Canon did not apply live-view position (2204, 1171)','the newest message')
        const filtered=Object.fromEntries(await Promise.all(signals.map(async signal=>[signal,await issues(signal)])))
        assert.deepEqual(filtered['response:0x2019'].map((issue:any)=>issue.code),[0x2019],'a busy signal filter lists busy replies')
        assert.deepEqual(await raw(),{all:summarized,...filtered},'the summaries answer exactly what the events do, filtered or not')
        assert.deepEqual(await issues(),summarized,'the rebuild derives what the triggers kept')

        // Removing one upload's events: counts drop at once, the row is recounted, and both answers still agree.
        await pool.query('DELETE FROM telemetry_events WHERE batch_path=$1',[uploaded[1]])
        assert.ok((await pool.query('SELECT 1 FROM telemetry_issues WHERE installation_id=$1 AND stale',[user.installId])).rowCount)
        assert.ok(await database.refreshIssues()>0)
        assert.equal((await pool.query('SELECT 1 FROM telemetry_issues WHERE installation_id=$1 AND stale',[user.installId])).rowCount,0)
        const after=await issues()
        assert.deepEqual(after.map(issue=>[issue.kind,issue.code,issue.occurrences]),[['call',null,1],['response',0x2002,1]])
        assert.deepEqual(after.find(issue=>issue.kind==='call')!.call_surfaces,['studio'])
        const afterFiltered=Object.fromEntries(await Promise.all(signals.map(async signal=>[signal,await issues(signal)])))
        assert.deepEqual(await raw(),{all:after,...afterFiltered})
    }finally{await handle(request('/v2/installation','DELETE',user.installKey));await pool.end();await database.close()}
})

for (const [code, commandCode, operation, previous, current] of [
    [0xa201, 0x90c8, undefined, 'response:0xa201', 'response:0xa201:silent-release-busy'],
    [0xa00b, 0x9428, 'live_view_retry', 'operation:live_view_retry', 'operation:live_view_retry'],
] as const) test(`upgrading ${previous} merges old and new uploads without blocking an event writer`, {skip:!process.env.DATABASE_URL}, async () => {
    const pool = new Pool({connectionString:process.env.DATABASE_URL!})
    await (await postgresDatabase(process.env.DATABASE_URL!)).close()
    const writer = await pool.connect()
    const database = await postgresDatabase(process.env.DATABASE_URL!, {deferSummaryRebuild:true})
    const handle = createTelemetry(database, {publicUrl:'https://telemetry.example'})
    const user = await enroll(handle)
    const sessionId = randomUUID()
    const upload = async () => {
        const payload = batch()
        const part = payload.contributions[0]
        Object.assign(part.camera, {manufacturer:'Nikon', model:'Test'})
        part.entries = [{...part.entries[0], sessionId, kind:'response', direction:'in', code, commandCode, ...(operation && { operation }), failed:false}]
        const sent = await handle(request('/v2/batches','POST',user.installKey,payload))
        assert.equal(sent.status, 202, await sent.text())
    }
    try {
        await upload()
        // The old collector counted this reply as an error, with a different issue key.
        await pool.query("UPDATE telemetry_issues SET key='legacy',busy=false,signal=$2 WHERE installation_id=$1",[user.installId,previous])
        await pool.query("UPDATE telemetry_session_signals SET signal=$2 WHERE installation_id=$1",[user.installId,previous])
        await pool.query('UPDATE telemetry_sessions SET errors=1 WHERE installation_id=$1',[user.installId])
        await pool.query(`INSERT INTO telemetry_rollup_state VALUES ('sessions-v2', now()), ('issues-v1', now()) ON CONFLICT DO NOTHING;
            DELETE FROM telemetry_rollup_state WHERE name IN ('sessions-v3', 'issues-v2')`)
        await writer.query('BEGIN; LOCK TABLE telemetry_events IN ROW EXCLUSIVE MODE')
        await upload()
        await Promise.race([database.rebuildSummaries(), new Promise((_, reject) => {
            setTimeout(() => reject(new Error('Upgrading blocked a raw-event writer')), 2000).unref()
        })])
        await database.refreshSessions()
        const report = await database.operator.report({days:1,installation:user.installId})
        assert.equal(report.summary.errors, 0)
        assert.equal(report.issues.length, 0)
        const busy = await database.operator.report({days:1,installation:user.installId,signal:current})
        assert.equal(busy.issues[0].occurrences, 2)
        assert.equal(busy.sessions.length, 1)
        await handle(request('/v2/installation','DELETE',user.installKey))
        assert.equal((await pool.query('SELECT 1 FROM telemetry_issues WHERE installation_id=$1',[user.installId])).rowCount, 0)
    } finally {
        await writer.query('ROLLBACK')
        writer.release()
        await pool.query("DELETE FROM telemetry_rollup_state WHERE name IN ('sessions-v2','issues-v1')")
        await pool.end()
        await database.close()
    }
})

test('v1 upgrades allow raw-event writers, resume around busy sessions and restore signal summaries', {skip:!process.env.DATABASE_URL}, async()=>{
    let database=await postgresDatabase(process.env.DATABASE_URL!)
    let handle=createTelemetry(database,{publicUrl:'https://telemetry.example'})
    const user=await enroll(handle),pool=new Pool({connectionString:process.env.DATABASE_URL!})
    const blocker=await pool.connect(),sessions=Array.from({length:30},()=>randomUUID())
    const payload=batch(),entry=payload.contributions[0].entries[0]
    payload.contributions[0].entries=[...sessions.map(sessionId=>({...entry,kind:'response',direction:'in',code:0x2019,sessionId})),
        {...entry,kind:'response',direction:'in',code:0x2019}]
    try{
        const uploaded=await handle(request('/v2/batches','POST',user.installKey,payload))
        assert.equal(uploaded.status,202,await uploaded.text())
        await pool.query("INSERT INTO telemetry_rollup_state VALUES('sessions-v1',now()) ON CONFLICT DO NOTHING")
        await pool.query("DELETE FROM telemetry_rollup_state WHERE name IN ('sessions-v3','sessions-v3-queued')")
        await pool.query('UPDATE telemetry_sessions SET errors=99 WHERE installation_id=$1',[user.installId])
        await pool.query("UPDATE telemetry_session_signals SET signal='legacy-busy' WHERE installation_id=$1",[user.installId])
        // The old full rebuild blocks behind this ordinary writer's table lock.
        await blocker.query('BEGIN; LOCK TABLE telemetry_events IN ROW EXCLUSIVE MODE')
        await database.close()
        database=await postgresDatabase(process.env.DATABASE_URL!,{deferSummaryRebuild:true})
        handle=createTelemetry(database,{publicUrl:'https://telemetry.example'})
        await Promise.race([database.rebuildSummaries(),new Promise((_,reject)=>{
            setTimeout(()=>reject(new Error('The upgrade blocked a raw-event writer')),2000).unref()
        })])
        const summaries=await pool.query('SELECT events::int,errors::int,stale FROM telemetry_sessions WHERE installation_id=$1',[user.installId])
        assert.equal(summaries.rowCount,31,'includes the sessionless summary')
        assert.ok(summaries.rows.every(row=>row.events===1&&row.errors===0&&!row.stale))
        const signals=await pool.query('SELECT signal,events::int FROM telemetry_session_signals WHERE installation_id=$1',[user.installId])
        assert.equal(signals.rowCount,31)
        assert.ok(signals.rows.every(row=>row.signal==='response:0x2019'&&row.events===1))
        await blocker.query('ROLLBACK')

        // A queued upgrade must not claim completion while a summary is owned elsewhere.
        await pool.query("DELETE FROM telemetry_rollup_state WHERE name='sessions-v3'")
        await pool.query('UPDATE telemetry_sessions SET errors=99,stale=true WHERE installation_id=$1',[user.installId])
        await blocker.query('BEGIN')
        await blocker.query('SELECT 1 FROM telemetry_sessions WHERE installation_id=$1 AND session_id=$2 FOR UPDATE',
            [user.installId,sessions[0]])
        await database.rebuildSummaries()
        assert.equal((await pool.query("SELECT 1 FROM telemetry_rollup_state WHERE name='sessions-v3'")).rowCount,0)
        assert.equal((await pool.query('SELECT 1 FROM telemetry_sessions WHERE installation_id=$1 AND stale',[user.installId])).rowCount,1)
        const next=batch()
        Object.assign(next.contributions[0].entries[0],{sessionId:randomUUID()})
        const accepted=await handle(request('/v2/batches','POST',user.installKey,next))
        assert.equal(accepted.status,202,await accepted.text(),'another session can upload before the upgrade finishes')
        await blocker.query('ROLLBACK')
        await database.rebuildSummaries()
        assert.equal((await pool.query("SELECT 1 FROM telemetry_rollup_state WHERE name='sessions-v3'")).rowCount,1)
        assert.equal((await pool.query('SELECT 1 FROM telemetry_sessions WHERE installation_id=$1 AND stale',[user.installId])).rowCount,0)
        assert.equal((await database.get(`diagnostics/${user.installId}_${payload.id}`))?.payload,JSON.stringify(payload),
            'the signed original is not rewritten')
    }finally{
        await blocker.query('ROLLBACK').catch(()=>{})
        blocker.release()
        await handle(request('/v2/installation','DELETE',user.installKey))
        await pool.end()
        await database.close()
    }
})

test('a revision suggestion names the camera of one session that carried it', {skip:!process.env.DATABASE_URL}, async()=>{
    let now=new Date(Date.now()-60_000)
    const database=await postgresDatabase(process.env.DATABASE_URL!),handle=createTelemetry(database,{publicUrl:'https://telemetry.example',now:()=>now})
    const user=await enroll(handle),revision=randomBytes(4).toString('hex')
    try{
        // min() of each column alone would say "Nikon ILCE-6700": a camera that never sent this revision.
        for(const camera of [{manufacturer:'Sony',model:'ILCE-6700'},{manufacturer:'Nikon',model:'Z 6_3'}]){
            const payload=batch()
            Object.assign(payload.contributions[0].camera,camera,{revision})
            Object.assign(payload.contributions[0].entries[0],{sessionId:randomUUID()})
            assert.equal((await handle(request('/v2/batches','POST',user.installKey,payload))).status,202)
            now=new Date(+now+1000)
        }
        const [item]=(await database.operator.suggestions('revision',revision,{days:1,installation:user.installId})).items
        assert.deepEqual([item.value,item.manufacturer,item.model,item.models],[revision,'Nikon','Z 6_3',2])
    }finally{await handle(request('/v2/installation','DELETE',user.installKey));await database.close()}
})

test('setup receipts survive storage separately from camera sessions', { skip: !process.env.DATABASE_URL }, async () => {
    const database = await postgresDatabase(process.env.DATABASE_URL!)
    const pool = new Pool({ connectionString: process.env.DATABASE_URL! })
    try {
        // Give this fixture its own enrollment quota window.
        const handle = createTelemetry(database, { publicUrl: 'https://telemetry.example', now: () => new Date(Date.now() - 300_000) })
        const user = await enroll(handle)
        const payload = batch()
        const sessionId = randomUUID()
        const setup = { method: 'usb', stage: 'wake', outcome: 'error' }
        const attempt = {
            ...payload.contributions[0], id: randomUUID(),
            camera: { ...payload.contributions[0].camera, model: 'Unknown', firmware: 'unknown', transport: 'unknown', backend: 'unknown' },
            entries: [{ kind: 'setup', direction: 'lifecycle', bytes: 0, failed: true, durationMilliseconds: 37,
                occurredAt: new Date().toISOString(), sessionId, setup }],
        }
        const body = { ...payload, contributions: [attempt, ...payload.contributions] }
        assert.equal((await handle(request('/v2/batches', 'POST', user.installKey, body))).status, 202)
        const result = await pool.query(`SELECT model,transport,backend,hardware_fingerprint,properties->'setup' AS setup
            FROM telemetry_events WHERE session_id=$1 AND kind='setup'`, [sessionId])
        assert.deepEqual(result.rows, [{ model: 'Unknown', transport: 'unknown', backend: 'unknown', hardware_fingerprint: null, setup }])
        assert.equal((await handle(request('/v2/batches', 'POST', user.installKey, body))).status, 202)
        assert.equal((await pool.query('SELECT 1 FROM telemetry_events WHERE session_id=$1', [sessionId])).rowCount, 1)
        await handle(request('/v2/installation', 'DELETE', user.installKey))
        assert.equal((await pool.query('SELECT 1 FROM telemetry_events WHERE session_id=$1', [sessionId])).rowCount, 0)
        assert.equal((await handle(request('/v2/batches', 'POST', user.installKey, body))).status, 410)
    } finally {
        await pool.end()
        await database.close()
    }
})
