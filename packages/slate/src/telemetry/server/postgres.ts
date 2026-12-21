import type { Database, Transaction } from '#telemetry-server/database'
import { issueRows, operatorQueries } from '#telemetry-server/operator-queries'
import { Pool, type PoolClient } from 'pg'
import {cameraConnection} from '#telemetry-server/transport'

/** Statements that take a lock on telemetry_events. They run only until its triggers exist:
 * every later start would otherwise queue an exclusive lock behind any long-running work and
 * stall uploads and reads behind it. A change to this block must also change `eventsSchemaReady`. */
const eventsSchema = `
CREATE TABLE IF NOT EXISTS telemetry_state (
    path text PRIMARY KEY,
    data jsonb NOT NULL
);
CREATE INDEX IF NOT EXISTS telemetry_state_install ON telemetry_state ((data->>'installId'));
CREATE INDEX IF NOT EXISTS telemetry_state_expiry ON telemetry_state ((data->>'expiresAt'));
CREATE INDEX IF NOT EXISTS telemetry_state_collection_path ON telemetry_state ((split_part(path,'/',1)),path COLLATE "C");
CREATE TABLE IF NOT EXISTS telemetry_events (
    batch_path text NOT NULL REFERENCES telemetry_state(path) ON DELETE CASCADE,
    sequence integer NOT NULL,
    installation_id uuid NOT NULL,
    session_id uuid,
    occurred_at timestamptz,
    received_at timestamptz NOT NULL,
    manufacturer text NOT NULL,
    model text NOT NULL,
    firmware text NOT NULL,
    revision text NOT NULL,
    transport text NOT NULL,
    evidence text NOT NULL,
    kind text NOT NULL,
    code integer,
    failed boolean NOT NULL,
    properties jsonb NOT NULL,
    PRIMARY KEY (batch_path, sequence)
);
ALTER TABLE telemetry_events ADD COLUMN IF NOT EXISTS hardware_fingerprint text;
ALTER TABLE telemetry_events ADD COLUMN IF NOT EXISTS backend text NOT NULL DEFAULT 'unknown';
ALTER TABLE telemetry_events ADD COLUMN IF NOT EXISTS connection_normalized boolean NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS telemetry_events_pending_connection ON telemetry_events(batch_path) WHERE NOT connection_normalized;
CREATE INDEX IF NOT EXISTS telemetry_events_legacy_connection ON telemetry_events(batch_path) WHERE NOT connection_normalized AND transport='sony-sdk';
CREATE INDEX IF NOT EXISTS telemetry_events_hardware_time ON telemetry_events (hardware_fingerprint,received_at) WHERE hardware_fingerprint IS NOT NULL;
CREATE INDEX IF NOT EXISTS telemetry_events_install_time ON telemetry_events (installation_id, received_at);
CREATE INDEX IF NOT EXISTS telemetry_events_session ON telemetry_events (session_id, occurred_at);
CREATE INDEX IF NOT EXISTS telemetry_events_model ON telemetry_events (manufacturer, model, transport);
CREATE INDEX IF NOT EXISTS telemetry_events_received ON telemetry_events (received_at);
CREATE INDEX IF NOT EXISTS telemetry_events_session_replay ON telemetry_events
    (installation_id,session_id,(coalesce(occurred_at,received_at)),batch_path,sequence);
CREATE INDEX IF NOT EXISTS telemetry_events_protocol ON telemetry_events
    ((properties->'protocol'->>'type'),received_at) WHERE properties ? 'protocol';
CREATE INDEX IF NOT EXISTS telemetry_events_benchmark ON telemetry_events
    (installation_id,(properties->'protocol'->>'benchmarkId')) WHERE properties ? 'protocol';
`
const eventsTriggers = `
DROP TRIGGER IF EXISTS telemetry_events_added ON telemetry_events;
CREATE TRIGGER telemetry_events_added AFTER INSERT ON telemetry_events
    REFERENCING NEW TABLE AS added FOR EACH STATEMENT EXECUTE FUNCTION telemetry_events_added();
DROP TRIGGER IF EXISTS telemetry_events_removed ON telemetry_events;
CREATE TRIGGER telemetry_events_removed AFTER DELETE ON telemetry_events
    REFERENCING OLD TABLE AS removed FOR EACH STATEMENT EXECUTE FUNCTION telemetry_events_removed();
`
/** Summary tables and functions: safe to apply on every start without touching telemetry_events. */
/** Summary tables and their indexes. Creating an index that already exists still locks its
 * table, so these also run only until the last of them exists (see `summarySchemaReady`). */
const summarySchema = `CREATE TABLE IF NOT EXISTS telemetry_sessions (
    installation_id uuid NOT NULL,
    session_id uuid NOT NULL,
    events bigint NOT NULL,
    errors bigint NOT NULL,
    signals bigint NOT NULL,
    started_at timestamptz NOT NULL,
    ended_at timestamptz NOT NULL,
    latest_received_at timestamptz NOT NULL,
    manufacturer text NOT NULL,
    model text NOT NULL,
    transports text[] NOT NULL,
    evidence text[] NOT NULL,
    backends text[] NOT NULL,
    revisions text[] NOT NULL,
    hardware_fingerprints text[] NOT NULL,
    truncated boolean NOT NULL,
    stale boolean NOT NULL DEFAULT false,
    PRIMARY KEY (installation_id, session_id)
);
CREATE INDEX IF NOT EXISTS telemetry_sessions_recent ON telemetry_sessions (latest_received_at, installation_id, session_id);
CREATE INDEX IF NOT EXISTS telemetry_sessions_stale ON telemetry_sessions (installation_id) WHERE stale;
CREATE TABLE IF NOT EXISTS telemetry_session_signals (
    installation_id uuid NOT NULL,
    session_id uuid NOT NULL,
    signal text NOT NULL,
    events bigint NOT NULL,
    latest timestamptz NOT NULL,
    PRIMARY KEY (installation_id, session_id, signal)
);
CREATE INDEX IF NOT EXISTS telemetry_session_signals_signal ON telemetry_session_signals (signal, latest);
CREATE TABLE IF NOT EXISTS telemetry_unknown_codes (
    key text NOT NULL,
    installation_id uuid NOT NULL,
    manufacturer text NOT NULL, model text NOT NULL, firmware text NOT NULL, revision text NOT NULL,
    transport text NOT NULL, evidence text NOT NULL, category text, code bigint,
    occurrences bigint NOT NULL,
    latest timestamptz NOT NULL,
    source text NOT NULL,
    PRIMARY KEY (key, installation_id)
);
CREATE INDEX IF NOT EXISTS telemetry_unknown_codes_latest ON telemetry_unknown_codes (latest);

CREATE TABLE IF NOT EXISTS telemetry_rollup_state (name text PRIMARY KEY, completed_at timestamptz NOT NULL);
`
/** Adds `rows` (from `issueRows`) to the hourly issue summaries. */
const addIssues = (rows: string, carryStale = false) => `
    INSERT INTO telemetry_issues AS i (key,hour,installation_id,manufacturer,model,firmware,revision,transport,evidence,
        hardware_fingerprint,kind,code,operation,command_code,call_operation,call_outcome,call_error,call_response,busy,signal,
        occurrences,failures,latest,latest_received_at,message,surfaces${carryStale ? ',stale' : ''})
    ${rows} ORDER BY 1,2
    ON CONFLICT (key,hour) DO UPDATE SET occurrences=i.occurrences+EXCLUDED.occurrences, failures=i.failures+EXCLUDED.failures,
        message=CASE WHEN EXCLUDED.latest_received_at>=i.latest_received_at THEN EXCLUDED.message ELSE i.message END,
        latest=greatest(i.latest,EXCLUDED.latest), latest_received_at=greatest(i.latest_received_at,EXCLUDED.latest_received_at),
        surfaces=telemetry_union(i.surfaces,EXCLUDED.surfaces)${carryStale ? ',stale=i.stale OR EXCLUDED.stale' : ''}`

/** Applied on every start: replacing a function or creating a new table waits on nothing. */
const schema = `
-- Entries whose source upload was removed, awaiting a replacement. A separate table: adding a
-- column would need a lock that waits behind any transaction still touching the summary.
CREATE TABLE IF NOT EXISTS telemetry_unknown_code_repairs (
    key text NOT NULL, installation_id uuid NOT NULL, PRIMARY KEY (key, installation_id)
);
-- Issues by the hour (issueRows in postgres.ts): Issues read these rather than every error in the window. A
-- deletion decrements at once and marks the row stale; maintenance recounts it from that hour's events.
CREATE TABLE IF NOT EXISTS telemetry_issues (
    key text NOT NULL, hour timestamptz NOT NULL, installation_id uuid NOT NULL,
    manufacturer text NOT NULL, model text NOT NULL, firmware text NOT NULL, revision text NOT NULL,
    transport text NOT NULL, evidence text NOT NULL, hardware_fingerprint text, kind text NOT NULL, code integer,
    operation text, command_code integer, call_operation text, call_outcome text, call_error text, call_response integer,
    busy boolean NOT NULL, signal text NOT NULL, occurrences bigint NOT NULL, failures bigint NOT NULL,
    latest timestamptz NOT NULL, latest_received_at timestamptz NOT NULL, message text, surfaces text[] NOT NULL,
    stale boolean NOT NULL DEFAULT false,
    PRIMARY KEY (key, hour)
);
CREATE INDEX IF NOT EXISTS telemetry_issues_hour ON telemetry_issues (hour);
CREATE INDEX IF NOT EXISTS telemetry_issues_installation ON telemetry_issues (installation_id, hour);
CREATE INDEX IF NOT EXISTS telemetry_issues_stale ON telemetry_issues (hour) WHERE stale;
-- A busy reply is a retry warning, not an error: every DeviceBusy (0x2019, which Nikon answers to its
-- DeviceReady poll 0x90C8 while it works), Canon's ObjectNotReady (0xA102, libgphoto2
-- PTP_RC_EOS_ObjectNotReady) and Nikon's three release-busy answers to the same poll (0xA200 bulb, 0xA201
-- silent, 0xA202 movie frame; Z6 III USB/MTP command reference rev 2, 6.2.2.11 and 6.3.2.15 to 6.3.2.17), which
-- Slate retries. Recovered frame retries also require a matching command and an explicit recovery label.
-- The client counts the same replies as busy when it folds repeats (busyReply in contribute/schema.ts); change both together.
CREATE OR REPLACE FUNCTION telemetry_event_busy(kind text, code integer, manufacturer text, properties jsonb)
RETURNS boolean LANGUAGE sql IMMUTABLE AS $f$
    SELECT coalesce(kind='response' AND (code=8217 OR (code=41218 AND manufacturer ILIKE 'canon%')
        OR (code BETWEEN 41472 AND 41474 AND manufacturer ILIKE 'nikon%')
        OR (properties->>'operation'='live_view_retry' AND (
            (manufacturer ILIKE 'sony%' AND code=8207 AND properties->>'commandCode'='4105') OR
            (manufacturer ILIKE 'nikon%' AND code=40971 AND properties->>'commandCode'='37928')))),false)
$f$;
CREATE OR REPLACE FUNCTION telemetry_event_error(failed boolean, kind text, code integer, manufacturer text, properties jsonb)
RETURNS boolean LANGUAGE sql IMMUTABLE AS $f$
    SELECT failed OR (kind='response' AND code IS NOT NULL AND code<>8193 AND NOT telemetry_event_busy(kind,code,manufacturer,properties))
$f$;
-- The operator queries call this too, so a signal is derived in one place. (The four-argument
-- version before manufacturer was added stays for an older instance still running during a deploy.)
CREATE OR REPLACE FUNCTION telemetry_event_signal(failed boolean, kind text, code integer, properties jsonb, manufacturer text)
RETURNS text LANGUAGE sql IMMUTABLE AS $f$
    SELECT CASE WHEN kind='call' THEN 'call:'||coalesce(properties->'call'->>'operation','unknown')
            ||':'||coalesce(properties->'call'->>'outcome','unknown')
        WHEN failed THEN 'failed'
        WHEN coalesce((properties->>'droppedEntries')::int,0)>0 THEN 'dropped-events'
        WHEN properties ? 'operation' THEN 'operation:'||(properties->>'operation')
        WHEN kind='response' AND code=8193 AND properties ? 'resultCode' AND properties->>'resultCode'
                <> CASE WHEN manufacturer ILIKE 'nikon%' THEN '8193' ELSE '0' END
            THEN 'response:0x2001:result-0x'||to_hex((properties->>'resultCode')::bigint)
        WHEN kind='response' AND code=8193 THEN 'ok'
        WHEN kind='response' AND code=8217 AND manufacturer ILIKE 'nikon%' AND properties->>'commandCode'='37064'
            THEN 'response:0x2019:device-ready'
        WHEN kind='response' AND code=41218 AND manufacturer ILIKE 'canon%' THEN 'response:0xa102:object-not-ready'
        WHEN kind='response' AND code=41472 AND manufacturer ILIKE 'nikon%' THEN 'response:0xa200:bulb-release-busy'
        WHEN kind='response' AND code=41473 AND manufacturer ILIKE 'nikon%' THEN 'response:0xa201:silent-release-busy'
        WHEN kind='response' AND code=41474 AND manufacturer ILIKE 'nikon%' THEN 'response:0xa202:movie-frame-release-busy'
        WHEN code IS NOT NULL THEN kind||':0x'||lpad(to_hex(code),4,'0')
        ELSE kind END
$f$;
CREATE OR REPLACE FUNCTION telemetry_union(a text[], b text[]) RETURNS text[] LANGUAGE sql IMMUTABLE AS $f$
    SELECT coalesce(array_agg(DISTINCT value ORDER BY value),'{}') FROM unnest(a||b) AS value WHERE value IS NOT NULL
$f$;
CREATE OR REPLACE AGGREGATE telemetry_union_agg(text[]) (SFUNC = telemetry_union, STYPE = text[], INITCOND = '{}');
CREATE OR REPLACE FUNCTION telemetry_events_added() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN
    INSERT INTO telemetry_sessions AS s (installation_id,session_id,events,errors,signals,started_at,ended_at,
        latest_received_at,manufacturer,model,transports,evidence,backends,revisions,hardware_fingerprints,truncated)
    SELECT installation_id, coalesce(session_id,'00000000-0000-0000-0000-000000000000'::uuid) AS session_id, count(*),
        count(*) FILTER (WHERE telemetry_event_error(failed,kind,code,manufacturer,properties)),
        count(*) FILTER (WHERE failed OR (kind='response' AND code IS NOT NULL AND code<>8193)
            OR coalesce((properties->>'droppedEntries')::int,0)>0),
        min(coalesce(occurred_at,received_at)), max(coalesce(occurred_at,received_at)), max(received_at),
        (array_agg(manufacturer ORDER BY (model='Unknown'),received_at DESC))[1],
        (array_agg(model ORDER BY (model='Unknown'),received_at DESC))[1],
        telemetry_union(array_agg(transport),'{}'), telemetry_union(array_agg(evidence),'{}'),
        telemetry_union(array_agg(backend),'{}'), telemetry_union(array_agg(revision),'{}'),
        telemetry_union(array_agg(hardware_fingerprint),'{}'),
        bool_or(coalesce((properties->>'droppedEntries')::int,0)>0)
    FROM added GROUP BY 1,2 ORDER BY 1,2
    ON CONFLICT (installation_id,session_id) DO UPDATE SET
        events=s.events+EXCLUDED.events, errors=s.errors+EXCLUDED.errors, signals=s.signals+EXCLUDED.signals,
        started_at=least(s.started_at,EXCLUDED.started_at), ended_at=greatest(s.ended_at,EXCLUDED.ended_at),
        latest_received_at=greatest(s.latest_received_at,EXCLUDED.latest_received_at),
        manufacturer=CASE WHEN EXCLUDED.model<>'Unknown' OR s.model='Unknown' THEN EXCLUDED.manufacturer ELSE s.manufacturer END,
        model=CASE WHEN EXCLUDED.model<>'Unknown' OR s.model='Unknown' THEN EXCLUDED.model ELSE s.model END,
        transports=telemetry_union(s.transports,EXCLUDED.transports), evidence=telemetry_union(s.evidence,EXCLUDED.evidence),
        backends=telemetry_union(s.backends,EXCLUDED.backends), revisions=telemetry_union(s.revisions,EXCLUDED.revisions),
        hardware_fingerprints=telemetry_union(s.hardware_fingerprints,EXCLUDED.hardware_fingerprints),
        truncated=s.truncated OR EXCLUDED.truncated;
    INSERT INTO telemetry_session_signals AS g (installation_id,session_id,signal,events,latest)
    SELECT installation_id, coalesce(session_id,'00000000-0000-0000-0000-000000000000'::uuid),
        telemetry_event_signal(failed,kind,code,properties,manufacturer), count(*), max(coalesce(occurred_at,received_at))
    FROM added GROUP BY 1,2,3 ORDER BY 1,2,3
    ON CONFLICT (installation_id,session_id,signal) DO UPDATE SET
        events=g.events+EXCLUDED.events, latest=greatest(g.latest,EXCLUDED.latest);
    INSERT INTO telemetry_unknown_codes AS u (key,installation_id,manufacturer,model,firmware,revision,transport,evidence,
        category,code,occurrences,latest,source)
    SELECT md5(jsonb_build_array(manufacturer,model,firmware,revision,transport,evidence,
                properties->'protocol'->>'category',properties->'protocol'->>'code')::text) AS key, installation_id,
            manufacturer, model, firmware, revision, transport, evidence,
            properties->'protocol'->>'category' AS category, (properties->'protocol'->>'code')::bigint AS code,
            count(*) AS occurrences, max(received_at) AS latest,
            (array_agg(batch_path ORDER BY received_at DESC))[1] AS source
    FROM added WHERE properties->'protocol'->>'type'='unknown'
    GROUP BY manufacturer,model,firmware,revision,transport,evidence,properties->'protocol'->>'category',
        properties->'protocol'->>'code',installation_id ORDER BY 1,2
    ON CONFLICT (key,installation_id) DO UPDATE SET occurrences=u.occurrences+EXCLUDED.occurrences,
        source=CASE WHEN EXCLUDED.latest>=u.latest OR EXISTS (SELECT 1 FROM telemetry_unknown_code_repairs p
            WHERE p.key=u.key AND p.installation_id=u.installation_id) THEN EXCLUDED.source ELSE u.source END,
        latest=greatest(u.latest,EXCLUDED.latest);
    DELETE FROM telemetry_unknown_code_repairs p USING (SELECT DISTINCT md5(jsonb_build_array(manufacturer,model,firmware,
            revision,transport,evidence,properties->'protocol'->>'category',properties->'protocol'->>'code')::text) AS key,
            installation_id FROM added WHERE properties->'protocol'->>'type'='unknown') a
    WHERE p.key=a.key AND p.installation_id=a.installation_id;
    ${addIssues(issueRows('added'))};
    RETURN NULL;
END $f$;
CREATE OR REPLACE FUNCTION telemetry_events_removed() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN
    -- Counts stay exact immediately. Time bounds and label sets are refreshed by maintenance (stale).
    UPDATE telemetry_sessions s SET events=s.events-r.events, errors=s.errors-r.errors, signals=s.signals-r.signals, stale=true
    FROM (SELECT installation_id, coalesce(session_id,'00000000-0000-0000-0000-000000000000'::uuid) AS session_id, count(*) AS events,
            count(*) FILTER (WHERE telemetry_event_error(failed,kind,code,manufacturer,properties)) AS errors,
            count(*) FILTER (WHERE failed OR (kind='response' AND code IS NOT NULL AND code<>8193)
                OR coalesce((properties->>'droppedEntries')::int,0)>0) AS signals
          FROM removed GROUP BY 1,2) r
    WHERE s.installation_id=r.installation_id AND s.session_id=r.session_id;
    DELETE FROM telemetry_sessions s USING (SELECT DISTINCT installation_id,
            coalesce(session_id,'00000000-0000-0000-0000-000000000000'::uuid) AS session_id FROM removed) r
    WHERE s.installation_id=r.installation_id AND s.session_id=r.session_id AND s.events<=0;
    UPDATE telemetry_session_signals g SET events=g.events-r.events
    FROM (SELECT installation_id, coalesce(session_id,'00000000-0000-0000-0000-000000000000'::uuid) AS session_id,
            telemetry_event_signal(failed,kind,code,properties,manufacturer) AS signal, count(*) AS events FROM removed GROUP BY 1,2,3) r
    WHERE g.installation_id=r.installation_id AND g.session_id=r.session_id AND g.signal=r.signal;
    DELETE FROM telemetry_session_signals g USING (SELECT DISTINCT installation_id,
            coalesce(session_id,'00000000-0000-0000-0000-000000000000'::uuid) AS session_id FROM removed) r
    WHERE g.installation_id=r.installation_id AND g.session_id=r.session_id AND g.events<=0;
    IF EXISTS (SELECT 1 FROM removed WHERE properties->'protocol'->>'type'='unknown') THEN
        -- A removed source batch is replaced later by maintenance; searching events here made
        -- every large deletion scan an installation's whole history.
        INSERT INTO telemetry_unknown_code_repairs (key, installation_id)
        SELECT u.key, u.installation_id FROM telemetry_unknown_codes u
        JOIN (SELECT DISTINCT installation_id, batch_path FROM removed
              WHERE properties->'protocol'->>'type'='unknown') r
          ON r.installation_id=u.installation_id AND r.batch_path=u.source
        ON CONFLICT DO NOTHING;
        UPDATE telemetry_unknown_codes u SET occurrences=u.occurrences-r.occurrences
        FROM (SELECT md5(jsonb_build_array(manufacturer,model,firmware,revision,transport,evidence,
                    properties->'protocol'->>'category',properties->'protocol'->>'code')::text) AS key, installation_id,
                count(*) AS occurrences, array_agg(DISTINCT batch_path) AS sources
              FROM removed WHERE properties->'protocol'->>'type'='unknown' GROUP BY 1,2) r
        WHERE u.key=r.key AND u.installation_id=r.installation_id;
        DELETE FROM telemetry_unknown_codes u USING (SELECT DISTINCT installation_id FROM removed) r
        WHERE u.installation_id=r.installation_id AND u.occurrences<=0;
        DELETE FROM telemetry_unknown_code_repairs p USING (SELECT DISTINCT installation_id FROM removed) r
        WHERE p.installation_id=r.installation_id AND NOT EXISTS (SELECT 1 FROM telemetry_unknown_codes u
            WHERE u.key=p.key AND u.installation_id=p.installation_id);
    END IF;
    -- Counts stay exact at once; the latest times and message of a row that keeps events are recounted by maintenance.
    UPDATE telemetry_issues i SET occurrences=i.occurrences-r.occurrences, failures=i.failures-r.failures, stale=true
    FROM (SELECT key, hour, sum(occurrences) AS occurrences, sum(failures) AS failures FROM (${issueRows('removed')}) x GROUP BY 1,2) r
    WHERE i.key=r.key AND i.hour=r.hour;
    DELETE FROM telemetry_issues i USING (SELECT DISTINCT installation_id FROM removed) r
    WHERE i.installation_id=r.installation_id AND i.occurrences<=0;
    RETURN NULL;
END $f$;
`

function checkedPath(path: string) {
    if (!/^[\w-]+\/[\w.-]+$/.test(path)) throw new Error('Invalid telemetry record path')
    return path
}
function restoreDates(data: Record<string, any>) {
    return JSON.parse(JSON.stringify(data), (key, value) =>
        /At$/.test(key) && typeof value === 'string' && /^\d{4}-\d\d-\d\dT/.test(value) ? new Date(value) : value
    )
}

const sessionless = "'00000000-0000-0000-0000-000000000000'::uuid"
/** A connection's first commands precede its identity read. Give those events the single camera
 * identity the same connection session observed later; signed source payloads stay unchanged. */
const adoptSessionIdentity = (scope: string) => `
    UPDATE telemetry_events u SET manufacturer=k.manufacturer, model=k.model, firmware=k.firmware,
        hardware_fingerprint=coalesce(u.hardware_fingerprint,k.hardware_fingerprint)
    FROM (SELECT installation_id, session_id, min(manufacturer) AS manufacturer, min(model) AS model,
            min(firmware) AS firmware, min(hardware_fingerprint) AS hardware_fingerprint
          FROM telemetry_events e WHERE model<>'Unknown' AND session_id IS NOT NULL ${scope}
          GROUP BY 1,2 HAVING count(DISTINCT (manufacturer,model,firmware))=1
            AND count(DISTINCT hardware_fingerprint)<=1) k
    WHERE u.model='Unknown' AND u.installation_id=k.installation_id AND u.session_id=k.session_id`
const sessionAggregate = `count(*) AS events,
    count(*) FILTER (WHERE telemetry_event_error(failed,kind,code,manufacturer,properties)) AS errors,
    count(*) FILTER (WHERE failed OR (kind='response' AND code IS NOT NULL AND code<>8193)
        OR coalesce((properties->>'droppedEntries')::int,0)>0) AS signals,
    min(coalesce(occurred_at,received_at)) AS started_at, max(coalesce(occurred_at,received_at)) AS ended_at,
    max(received_at) AS latest_received_at,
    (array_agg(manufacturer ORDER BY (model='Unknown'),received_at DESC))[1] AS manufacturer,
    (array_agg(model ORDER BY (model='Unknown'),received_at DESC))[1] AS model,
    telemetry_union(array_agg(DISTINCT transport),'{}') AS transports, telemetry_union(array_agg(DISTINCT evidence),'{}') AS evidence,
    telemetry_union(array_agg(DISTINCT backend),'{}') AS backends, telemetry_union(array_agg(DISTINCT revision),'{}') AS revisions,
    telemetry_union(array_agg(DISTINCT hardware_fingerprint),'{}') AS hardware_fingerprints,
    bool_or(coalesce((properties->>'droppedEntries')::int,0)>0) AS truncated`
const sessionColumns = `events,errors,signals,started_at,ended_at,latest_received_at,manufacturer,model,
    transports,evidence,backends,revisions,hardware_fingerprints,truncated`

/** One-time removal requested on 2026-11-14: events recorded with no camera identity before
 * Slate learned to read it (the first commands of every connection that could not be matched to
 * a session identity, and whole native Sony sessions). Later unidentified events are kept. */
export const unidentifiedPurges = [
    { marker: 'purge-unidentified-2026-11-14', before: '2026-11-14T18:30:00Z' },
    // The same request, for events recorded that day before Slate could attribute failed connections.
    { marker: 'purge-unidentified-2026-11-14b', before: '2026-11-14T21:05:00Z' },
] as const
export const unidentifiedPurge = unidentifiedPurges[unidentifiedPurges.length - 1]

/** Short transactions of a few thousand rows: uploads and later starts never wait behind it.
 * Returns false when another instance is doing the work. */
async function purgeUnidentified(connection: PoolClient, purge: { marker: string; before: string }) {
    const marker = purge.marker
    if ((await connection.query('SELECT 1 FROM telemetry_rollup_state WHERE name=$1', [marker])).rowCount) return true
    const lock = await connection.query("SELECT pg_try_advisory_lock(hashtext('darkgrade.telemetry.purge')) AS held")
    if (!lock.rows[0].held) return false
    try {
        let events = 0, uploads = 0
        for (;;) {
            await connection.query('BEGIN')
            await connection.query('SET LOCAL statement_timeout=0')
            const removed = await connection.query(
                `WITH page AS (SELECT batch_path, sequence FROM telemetry_events
                     WHERE model='Unknown' AND received_at < $1::timestamptz LIMIT 4000),
                 gone AS (DELETE FROM telemetry_events e USING page p
                     WHERE e.batch_path=p.batch_path AND e.sequence=p.sequence RETURNING e.batch_path)
                 SELECT array_agg(DISTINCT batch_path) AS batches, count(*)::int AS removed FROM gone`,
                [purge.before]
            )
            const { batches, removed: count } = removed.rows[0]
            // An upload that held nothing but unidentified events has nothing left to describe.
            const empty = count ? await connection.query(
                `DELETE FROM telemetry_state s WHERE s.path=ANY($1::text[])
                 AND NOT EXISTS (SELECT 1 FROM telemetry_events e WHERE e.batch_path=s.path)`, [batches]) : { rowCount: 0 }
            if (!count) await connection.query('INSERT INTO telemetry_rollup_state VALUES($1,now()) ON CONFLICT DO NOTHING', [marker])
            await connection.query('COMMIT')
            events += count
            uploads += empty.rowCount ?? 0
            if (!count) break
        }
        console.log(JSON.stringify({ component: 'contribution-collector', maintenance: marker, removedEvents: events, removedUploads: uploads }))
        return true
    } catch (error) {
        await connection.query('ROLLBACK').catch(() => {})
        throw error
    } finally {
        await connection.query("SELECT pg_advisory_unlock(hashtext('darkgrade.telemetry.purge'))").catch(() => {})
    }
}

/** Build the session summaries once from existing events. Uploads wait behind the table lock so
 * no event is counted twice or missed; later starts find the marker and skip this. The work is
 * done a few hundred sessions at a time: one statement over every event needs more temporary
 * space than a small database instance allows. v2 separated busy warnings from errors.
 * v3 additionally recognizes confirmed live-view retries. */
const rebuilt = new WeakSet<Pool>()
/** Reuse the stale-session queue for a v1 upgrade; never lock the raw event table. */
async function upgradeSessionRollups(pool: Pool) {
    const connection = await pool.connect()
    try {
        await connection.query('BEGIN')
        await connection.query('SET LOCAL statement_timeout=5000')
        await connection.query("SET LOCAL lock_timeout='250ms'")
        const lock = await connection.query("SELECT pg_try_advisory_xact_lock(hashtext('darkgrade.telemetry.rollup')) AS acquired")
        if (!lock.rows[0].acquired) {
            await connection.query('ROLLBACK')
            return
        }
        const queued = await connection.query("SELECT 1 FROM telemetry_rollup_state WHERE name='sessions-v3-queued'")
        if (!queued.rowCount) {
            await connection.query('UPDATE telemetry_sessions SET stale=true WHERE NOT stale')
            await connection.query("INSERT INTO telemetry_rollup_state VALUES('sessions-v3-queued',now())")
        }
        await connection.query('COMMIT')
    } catch (error) {
        await connection.query('ROLLBACK').catch(() => {})
        throw error
    } finally {
        connection.release()
    }
    await refreshSessions(pool)
    await pool.query(`INSERT INTO telemetry_rollup_state
        SELECT 'sessions-v3',now() WHERE NOT EXISTS (SELECT 1 FROM telemetry_sessions WHERE stale)
        ON CONFLICT DO NOTHING`)
}

/** Refresh only leased summary rows, so concurrent inserts/deletes cannot be counted twice. */
async function refreshSessions(pool: Pool) {
    let refreshed = 0
    const started = performance.now()
    for (let page = 0; page < 50 && performance.now() - started < 5000; page++) {
        const connection = await pool.connect()
        try {
            await connection.query('BEGIN')
            await connection.query('SET LOCAL statement_timeout=5000')
            await connection.query("SET LOCAL lock_timeout='250ms'")
            const picked = await connection.query(`SELECT installation_id,session_id FROM telemetry_sessions
                WHERE stale ORDER BY installation_id,session_id LIMIT 25 FOR UPDATE SKIP LOCKED`)
            if (!picked.rowCount) {
                await connection.query('COMMIT')
                break
            }
            const parameters = [JSON.stringify(picked.rows)]
            const keys = `jsonb_to_recordset($1::jsonb) AS p(installation_id uuid,session_id uuid)`
            // Preserve both columns of the session index; coalesce(e.session_id,...) scans
            // an installation's entire history for each page on a large deployed database.
            const events = `${keys} JOIN LATERAL (
                SELECT * FROM telemetry_events WHERE installation_id=p.installation_id AND session_id=p.session_id
                UNION ALL
                SELECT * FROM telemetry_events WHERE installation_id=p.installation_id
                    AND p.session_id=${sessionless} AND session_id IS NULL
                ) e ON true`
            await connection.query(`WITH fresh AS (
                SELECT e.installation_id,coalesce(e.session_id,${sessionless}) AS session_id,${sessionAggregate}
                FROM ${events} GROUP BY 1,2)
                UPDATE telemetry_sessions s SET (${sessionColumns})=
                    (f.events,f.errors,f.signals,f.started_at,f.ended_at,f.latest_received_at,f.manufacturer,f.model,
                     f.transports,f.evidence,f.backends,f.revisions,f.hardware_fingerprints,f.truncated)
                FROM fresh f WHERE s.installation_id=f.installation_id AND s.session_id=f.session_id`, parameters)
            await connection.query(`DELETE FROM telemetry_session_signals g USING ${keys}
                WHERE g.installation_id=p.installation_id AND g.session_id=p.session_id`, parameters)
            await connection.query(`INSERT INTO telemetry_session_signals (installation_id,session_id,signal,events,latest)
                SELECT e.installation_id,coalesce(e.session_id,${sessionless}),
                    telemetry_event_signal(e.failed,e.kind,e.code,e.properties,e.manufacturer),
                    count(*),max(coalesce(e.occurred_at,e.received_at))
                FROM ${events} GROUP BY 1,2,3`, parameters)
            await connection.query(`UPDATE telemetry_sessions s SET stale=false FROM ${keys}
                WHERE s.installation_id=p.installation_id AND s.session_id=p.session_id`, parameters)
            await connection.query('COMMIT')
            refreshed += picked.rowCount
        } catch (error) {
            await connection.query('ROLLBACK').catch(() => {})
            throw error
        } finally {
            connection.release()
        }
    }
    return refreshed
}

async function upgradeRetrySummaries(pool: Pool) {
    // Older collectors counted Nikon release polls as errors. A client may also have sent
    // confirmed frame retries before the collector upgrade. Re-key only those hourly rows
    // using the ingest query, preserving counts alongside concurrent uploads. The existing
    // session queue can then refresh the affected calls without locking raw events.
    await pool.query(`WITH moved AS (
        DELETE FROM telemetry_issues WHERE kind='response' AND NOT busy AND failures=0
            AND EXISTS (SELECT 1 FROM telemetry_rollup_state WHERE name='issues-v1')
            AND NOT EXISTS (SELECT 1 FROM telemetry_rollup_state WHERE name='issues-v2')
            AND telemetry_event_busy(kind,code,manufacturer,jsonb_build_object('operation',operation,'commandCode',command_code))
        RETURNING *
    ), queued AS (
        UPDATE telemetry_sessions s SET stale=true FROM telemetry_session_signals g
        WHERE (s.installation_id,s.session_id)=(g.installation_id,g.session_id)
            AND (g.installation_id,g.signal) IN (SELECT installation_id,signal FROM moved)
    )
    ${addIssues(`SELECT updated.key,r.hour,r.installation_id,r.manufacturer,r.model,r.firmware,r.revision,r.transport,r.evidence,
        r.hardware_fingerprint,r.kind,r.code,r.operation,r.command_code,r.call_operation,r.call_outcome,r.call_error,r.call_response,
        updated.busy,updated.signal,r.occurrences,r.failures,r.latest,r.latest_received_at,r.message,r.surfaces,r.stale
        FROM moved r CROSS JOIN LATERAL (${issueRows(`(SELECT r.*, false AS failed, r.hour AS received_at,
            r.latest AS occurred_at, jsonb_strip_nulls(jsonb_build_object('operation',r.operation,'commandCode',r.command_code)) AS properties) e`)}) updated`, true)}`)
}

async function backfillRollups(pool: Pool) {
    if (rebuilt.has(pool)) return
    const done = await pool.query(
        `SELECT 1 FROM telemetry_rollup_state WHERE name IN ('sessions-v3','unknown-codes-v1','issues-v2',${
            unidentifiedPurges.map(purge => `'${purge.marker}'`).join(',')})`
    )
    if (done.rowCount === 3 + unidentifiedPurges.length) {
        rebuilt.add(pool)
        return
    }
    await upgradeRetrySummaries(pool)
    await pool.query(`INSERT INTO telemetry_rollup_state(name,completed_at)
        SELECT CASE name WHEN 'sessions-v2' THEN 'sessions-v3' ELSE 'issues-v2' END,now()
        FROM telemetry_rollup_state WHERE name IN ('sessions-v2','issues-v1')
        ON CONFLICT DO NOTHING`)
    const legacy = await pool.query("SELECT 1 FROM telemetry_rollup_state WHERE name IN ('sessions-v1','sessions-v2')")
    const current = await pool.query("SELECT 1 FROM telemetry_rollup_state WHERE name='sessions-v3'")
    if (legacy.rowCount && !current.rowCount) {
        await upgradeSessionRollups(pool)
        return
    }
    const connection = await pool.connect()
    try {
        await connection.query('BEGIN')
        await connection.query('SET LOCAL statement_timeout=0')
        await connection.query("SET LOCAL work_mem='64MB'")
        await connection.query("SELECT pg_advisory_xact_lock(hashtext('darkgrade.telemetry.rollup'))")
        const again = await connection.query("SELECT 1 FROM telemetry_rollup_state WHERE name='sessions-v3'")
        if (!again.rowCount) {
            await connection.query('LOCK TABLE telemetry_events IN SHARE ROW EXCLUSIVE MODE')
            await connection.query(`CREATE INDEX IF NOT EXISTS telemetry_events_errors ON telemetry_events (received_at)
                WHERE failed OR (kind='response' AND code IS NOT NULL AND code<>8193)`)
            await connection.query('DELETE FROM telemetry_session_signals')
            await connection.query('DELETE FROM telemetry_sessions')
            await connection.query(`CREATE TEMP TABLE rollup_keys ON COMMIT DROP AS
                SELECT installation_id, session_id, row_number() OVER (ORDER BY installation_id, session_id) AS position
                FROM (SELECT DISTINCT installation_id, session_id FROM telemetry_events WHERE session_id IS NOT NULL) keys`)
            await connection.query('CREATE INDEX ON rollup_keys (position)')
            const total = Number((await connection.query('SELECT count(*) AS total FROM rollup_keys')).rows[0].total)
            const page = `(SELECT installation_id, session_id FROM rollup_keys WHERE position>$1 AND position<=$2)`
            for (let offset = 0; offset < total; offset += 200) {
                const range = [offset, offset + 200]
                // The first and last identified events of a session must agree before its
                // earlier, unidentified events take that identity.
                await connection.query(
                    `UPDATE telemetry_events u SET manufacturer=k.manufacturer, model=k.model, firmware=k.firmware,
                        hardware_fingerprint=coalesce(u.hardware_fingerprint,k.hardware_fingerprint)
                     FROM (SELECT p.installation_id, p.session_id, first.manufacturer, first.model, first.firmware,
                                first.hardware_fingerprint
                           FROM ${page} p
                           CROSS JOIN LATERAL (SELECT manufacturer, model, firmware, hardware_fingerprint FROM telemetry_events e
                               WHERE e.installation_id=p.installation_id AND e.session_id=p.session_id AND e.model<>'Unknown'
                               ORDER BY coalesce(e.occurred_at,e.received_at), e.batch_path, e.sequence LIMIT 1) first
                           CROSS JOIN LATERAL (SELECT manufacturer, model, firmware, hardware_fingerprint FROM telemetry_events e
                               WHERE e.installation_id=p.installation_id AND e.session_id=p.session_id AND e.model<>'Unknown'
                               ORDER BY coalesce(e.occurred_at,e.received_at) DESC, e.batch_path DESC, e.sequence DESC LIMIT 1) last
                           WHERE (first.manufacturer, first.model, first.firmware)=(last.manufacturer, last.model, last.firmware)
                             AND first.hardware_fingerprint IS NOT DISTINCT FROM last.hardware_fingerprint) k
                     WHERE u.model='Unknown' AND u.installation_id=k.installation_id AND u.session_id=k.session_id`,
                    range
                )
                await connection.query(
                    `INSERT INTO telemetry_sessions (installation_id,session_id,${sessionColumns})
                     SELECT e.installation_id, e.session_id, ${sessionAggregate}
                     FROM telemetry_events e JOIN ${page} p ON e.installation_id=p.installation_id AND e.session_id=p.session_id
                     GROUP BY 1,2`,
                    range
                )
                await connection.query(
                    `INSERT INTO telemetry_session_signals (installation_id,session_id,signal,events,latest)
                     SELECT e.installation_id, e.session_id, telemetry_event_signal(e.failed,e.kind,e.code,e.properties,e.manufacturer),
                        count(*), max(coalesce(e.occurred_at,e.received_at))
                     FROM telemetry_events e JOIN ${page} p ON e.installation_id=p.installation_id AND e.session_id=p.session_id
                     GROUP BY 1,2,3`,
                    range
                )
            }
            await connection.query(`INSERT INTO telemetry_sessions (installation_id,session_id,${sessionColumns})
                SELECT installation_id, ${sessionless}, ${sessionAggregate}
                FROM telemetry_events WHERE session_id IS NULL GROUP BY 1`)
            await connection.query(`INSERT INTO telemetry_session_signals (installation_id,session_id,signal,events,latest)
                SELECT installation_id, ${sessionless}, telemetry_event_signal(failed,kind,code,properties,manufacturer), count(*), max(coalesce(occurred_at,received_at))
                FROM telemetry_events WHERE session_id IS NULL GROUP BY 1,3`)
            await connection.query("INSERT INTO telemetry_rollup_state VALUES('sessions-v3',now())")
        }
        const codes = await connection.query("SELECT 1 FROM telemetry_rollup_state WHERE name='unknown-codes-v1'")
        if (!codes.rowCount) {
            // The same pages of sessions as above: a statement over every event needs too much temporary space.
            await connection.query('LOCK TABLE telemetry_events IN SHARE ROW EXCLUSIVE MODE')
            await connection.query('DELETE FROM telemetry_unknown_codes')
            await connection.query(`CREATE TEMP TABLE IF NOT EXISTS code_keys ON COMMIT DROP AS
                SELECT installation_id, session_id, row_number() OVER (ORDER BY installation_id, session_id) AS position
                FROM (SELECT DISTINCT installation_id, session_id FROM telemetry_events WHERE session_id IS NOT NULL) keys`)
            await connection.query('CREATE INDEX IF NOT EXISTS code_keys_position ON code_keys (position)')
            const total = Number((await connection.query('SELECT count(*) AS total FROM code_keys')).rows[0].total)
            const summarize = (from: string) => `INSERT INTO telemetry_unknown_codes AS u (key,installation_id,manufacturer,model,
                    firmware,revision,transport,evidence,category,code,occurrences,latest,source)
                SELECT md5(jsonb_build_array(e.manufacturer,e.model,e.firmware,e.revision,e.transport,e.evidence,
                        e.properties->'protocol'->>'category',e.properties->'protocol'->>'code')::text), e.installation_id,
                    e.manufacturer, e.model, e.firmware, e.revision, e.transport, e.evidence,
                    e.properties->'protocol'->>'category', (e.properties->'protocol'->>'code')::bigint,
                    count(*), max(e.received_at), (array_agg(e.batch_path ORDER BY e.received_at DESC))[1]
                FROM ${from} AND e.properties->'protocol'->>'type'='unknown'
                GROUP BY e.manufacturer,e.model,e.firmware,e.revision,e.transport,e.evidence,
                    e.properties->'protocol'->>'category',e.properties->'protocol'->>'code',e.installation_id
                ON CONFLICT (key,installation_id) DO UPDATE SET occurrences=u.occurrences+EXCLUDED.occurrences,
                    source=CASE WHEN EXCLUDED.latest>=u.latest THEN EXCLUDED.source ELSE u.source END,
                    latest=greatest(u.latest,EXCLUDED.latest)`
            for (let offset = 0; offset < total; offset += 200)
                await connection.query(
                    summarize(`telemetry_events e JOIN (SELECT installation_id, session_id FROM code_keys
                        WHERE position>$1 AND position<=$2) p ON e.installation_id=p.installation_id AND e.session_id=p.session_id
                        WHERE true`),
                    [offset, offset + 200]
                )
            await connection.query(summarize('telemetry_events e WHERE e.session_id IS NULL'))
            await connection.query("INSERT INTO telemetry_rollup_state VALUES('unknown-codes-v1',now())")
        }
        const issues = await connection.query("SELECT 1 FROM telemetry_rollup_state WHERE name='issues-v2'")
        if (!issues.rowCount) {
            // Uploads wait on the lock, so the summary and the events it counts cannot disagree. Pages of sessions,
            // as above: one statement over every error would need too much temporary space.
            await connection.query('LOCK TABLE telemetry_events IN SHARE ROW EXCLUSIVE MODE')
            await connection.query('DELETE FROM telemetry_issues')
            await connection.query(`CREATE TEMP TABLE IF NOT EXISTS issue_keys ON COMMIT DROP AS
                SELECT installation_id, session_id, row_number() OVER (ORDER BY installation_id, session_id) AS position
                FROM (SELECT DISTINCT installation_id, session_id FROM telemetry_events WHERE session_id IS NOT NULL) keys`)
            await connection.query('CREATE INDEX IF NOT EXISTS issue_keys_position ON issue_keys (position)')
            const total = Number((await connection.query('SELECT count(*) AS total FROM issue_keys')).rows[0].total)
            for (let offset = 0; offset < total; offset += 200)
                await connection.query(
                    addIssues(issueRows(`(SELECT e.* FROM telemetry_events e JOIN (SELECT installation_id, session_id FROM issue_keys
                        WHERE position>$1 AND position<=$2) p ON e.installation_id=p.installation_id AND e.session_id=p.session_id) e`)),
                    [offset, offset + 200]
                )
            await connection.query(addIssues(issueRows('telemetry_events', 'session_id IS NULL')))
            await connection.query("INSERT INTO telemetry_rollup_state VALUES('issues-v2',now())")
        }
        await connection.query('COMMIT')
        let finished = true
        for (const purge of unidentifiedPurges) finished = (await purgeUnidentified(connection, purge)) && finished
        if (finished) rebuilt.add(pool)
    } catch (error) {
        await connection.query('ROLLBACK').catch(() => {})
        console.error('Telemetry summary rebuild failed:', (error as Error).message)
        throw error
    } finally {
        connection.release()
    }
}

/** Private operational state, flat diagnostic events, and per-session summaries kept current at ingest. */
export async function postgresDatabase(connectionString: string, options: { deferSummaryRebuild?: boolean } = {}) {
    if (!connectionString) throw new Error('DATABASE_URL is required')
    const pool = new Pool({
        connectionString,
        max: 8,
        connectionTimeoutMillis: 5000,
        statement_timeout: 15_000,
        idle_in_transaction_session_timeout: 20_000,
    })
    // Pool errors must not crash an otherwise idle HTTP service.
    pool.on('error', () => console.error('Telemetry database connection unavailable'))
    try {
        const ready = await pool.query(`SELECT count(*)::int AS triggers,
            to_regclass('telemetry_contacts_email') IS NOT NULL AS contacts_ready
            FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
            WHERE c.relname='telemetry_events' AND t.tgname IN ('telemetry_events_added','telemetry_events_removed')`)
        const eventsSchemaReady = ready.rows[0].triggers === 2
        const summaries = await pool.query(`SELECT to_regclass('telemetry_unknown_codes_latest') IS NOT NULL
            AND to_regclass('telemetry_session_signals_signal') IS NOT NULL AND to_regclass('telemetry_sessions_stale') IS NOT NULL
            AND to_regclass('telemetry_sessions_recent') IS NOT NULL AND to_regclass('telemetry_rollup_state') IS NOT NULL AS ready`)
        const summarySchemaReady = summaries.rows[0].ready === true
        await pool.query(
            "BEGIN; SELECT pg_advisory_xact_lock(hashtext('darkgrade.telemetry.schema'));" +
                (eventsSchemaReady ? '' : eventsSchema) + (summarySchemaReady ? '' : summarySchema) + schema +
                (ready.rows[0].contacts_ready ? '' :
                    `CREATE INDEX IF NOT EXISTS telemetry_contacts_email ON telemetry_state ((lower(data->>'email')),path COLLATE "C")
                    WHERE split_part(path,'/',1) IN ('contacts','contactRequests');
                    INSERT INTO telemetry_state(path,data)
                    SELECT 'contactRequests/'||(c.data->>'installId'),
                        jsonb_build_object('installId',c.data->>'installId','email',c.data->>'email',
                            'requestedAt',coalesce(c.data->'requestedAt',i.data->'lastEmailAt'))
                    FROM telemetry_state c JOIN telemetry_state i ON i.path='installations/'||(c.data->>'installId')
                    WHERE split_part(c.path,'/',1)='contactChallenges'
                        AND c.data->>'expiresAt'>to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
                        AND (c.data->>'generation')::int=(i.data->>'emailGeneration')::int
                        AND NOT coalesce((i.data->>'revoked')::boolean,false)
                    ON CONFLICT(path) DO NOTHING;`) +
                (eventsSchemaReady ? '' : eventsTriggers) + ';COMMIT;'
        )
        // A service defers this until it is listening: the rebuild can outlast a startup probe.
        if (!options.deferSummaryRebuild) await backfillRollups(pool)
    } catch (error) {
        await pool.end()
        throw error
    }
    const read = async (connection: Pool | PoolClient, path: string) => {
        const result = await connection.query('SELECT data FROM telemetry_state WHERE path = $1', [checkedPath(path)])
        return result.rows[0] ? restoreDates(result.rows[0].data) : undefined
    }
    const write = async (connection: PoolClient, path: string, data: Record<string, any>) => {
        await connection.query(
            'INSERT INTO telemetry_state(path,data) VALUES($1,$2) ON CONFLICT(path) DO UPDATE SET data=EXCLUDED.data',
            [checkedPath(path), JSON.stringify(data)]
        )
        if (!path.startsWith('diagnostics/')) return
        const batch = JSON.parse(data.payload)
        let sequence = 0
        await connection.query('DELETE FROM telemetry_events WHERE batch_path=$1', [path])
        const events = batch.contributions.flatMap((contribution: any) => {
            const camera = cameraConnection(contribution.camera,contribution.entries)
            return contribution.entries.map((event: any) => ({
                batch_path: path,
                sequence: sequence++,
                installation_id: data.installId,
                session_id: event.sessionId ?? null,
                occurred_at: event.occurredAt ?? null,
                received_at: data.receivedAt,
                manufacturer: contribution.camera.manufacturer,
                model: contribution.camera.model,
                firmware: contribution.camera.firmware,
                revision: contribution.camera.revision,
                transport: camera.transport,
                backend: camera.backend,
                connection_normalized: true,
                evidence: contribution.camera.evidence,
                hardware_fingerprint: contribution.camera.hardwareFingerprint ?? null,
                kind: event.kind,
                code: event.code ?? null,
                failed: event.failed,
                properties: { ...event, dirty: contribution.camera.dirty, droppedEntries: contribution.droppedEntries },
            }))
        })
        // One database round trip for a whole batch, not one per camera message.
        await connection.query(
            `INSERT INTO telemetry_events
            (batch_path,sequence,installation_id,session_id,occurred_at,received_at,manufacturer,model,
             firmware,revision,transport,evidence,kind,code,failed,properties,hardware_fingerprint,backend,connection_normalized)
            SELECT * FROM jsonb_to_recordset($1::jsonb) AS events(
                batch_path text, sequence integer, installation_id uuid, session_id uuid,
                occurred_at timestamptz, received_at timestamptz, manufacturer text, model text,
                firmware text, revision text, transport text, evidence text, kind text, code integer,
                failed boolean, properties jsonb, hardware_fingerprint text, backend text, connection_normalized boolean)`,
            [JSON.stringify(events)]
        )
        const sessions = [...new Set(events.map((event: { session_id: string | null }) => event.session_id).filter(Boolean))]
        if (!sessions.length) return
        const unidentified = await connection.query(
            `SELECT DISTINCT session_id FROM telemetry_events
             WHERE installation_id=$1::uuid AND session_id=ANY($2::uuid[]) AND model='Unknown'`,
            [data.installId, sessions]
        )
        if (!unidentified.rowCount) return
        await connection.query(adoptSessionIdentity('AND e.installation_id=$1::uuid AND e.session_id=ANY($2::uuid[])'), [
            data.installId,
            unidentified.rows.map(row => row.session_id),
        ])
        // Session summaries were written before adoption; a later identity must replace Unknown there too.
        await connection.query(
            `UPDATE telemetry_sessions s SET manufacturer=k.manufacturer, model=k.model,
                hardware_fingerprints=telemetry_union(s.hardware_fingerprints,k.fingerprints)
             FROM (SELECT installation_id, session_id, min(manufacturer) AS manufacturer, min(model) AS model,
                    array_agg(DISTINCT hardware_fingerprint) AS fingerprints FROM telemetry_events
                   WHERE installation_id=$1::uuid AND session_id=ANY($2::uuid[]) AND model<>'Unknown'
                   GROUP BY 1,2 HAVING count(DISTINCT (manufacturer,model))=1) k
             WHERE s.installation_id=k.installation_id AND s.session_id=k.session_id AND s.model='Unknown'`,
            [data.installId, unidentified.rows.map(row => row.session_id)]
        )
    }
    const database: Database & {
        operator: ReturnType<typeof operatorQueries>
        close(): Promise<void>
        expire(): Promise<void>
        normalizeConnections(): Promise<number>
        refreshSessions(): Promise<number>
        rebuildSummaries(): Promise<void>
        refreshUnknownCodeSources(): Promise<number>
        /** Recounts issue summaries a deletion left stale; returns how many. */
        refreshIssues(): Promise<number>
        health(): Promise<void>
        timeline(filters: {
            installation?: string
            model?: string
            session?: string
        }): Promise<Record<string, unknown>[]>
    } = {
        operator: operatorQueries(pool),
        get: path => read(pool, path),
        async transaction<T>(work: (transaction: Transaction) => Promise<T>): Promise<T> {
            for (let attempt = 0; attempt < 6; attempt++) {
                const connection = await pool.connect()
                try {
                    await connection.query('BEGIN ISOLATION LEVEL SERIALIZABLE')
                    const changes = new Map<string, Record<string, any> | null>()
                    const value = await work({
                        get: async path =>
                            changes.has(path)
                                ? structuredClone(changes.get(path) ?? undefined)
                                : read(connection, path),
                        set: (path, data) => {
                            changes.set(checkedPath(path), structuredClone(data))
                        },
                        delete: path => {
                            changes.set(checkedPath(path), null)
                        },
                    })
                    for (const [path, data] of changes) {
                        if (data === null) await connection.query('DELETE FROM telemetry_state WHERE path=$1', [path])
                        else await write(connection, path, data)
                    }
                    await connection.query('COMMIT')
                    return value
                } catch (error) {
                    await connection.query('ROLLBACK').catch(() => {})
                    if (!['40001', '40P01', '23505'].includes((error as { code?: string }).code ?? '') || attempt === 5)
                        throw error
                } finally {
                    connection.release()
                }
                await new Promise(resolve => setTimeout(resolve, 10 * 2 ** attempt + Math.random() * 20))
            }
            throw new Error('Telemetry transaction contended')
        },
        async list(collection, field, value, after) {
            if (!/^[\w-]+$/.test(collection) || (field && !/^\w+$/.test(field))) throw new Error('Invalid query')
            // Withdrawal searches each collection by installation. JSONB equality alone misses
            // telemetry_state_install and can read every unrelated diagnostic batch before timing out.
            if (field === 'installId' && typeof value === 'string') {
                const result = await pool.query(
                    `SELECT path,data FROM telemetry_state WHERE data->>'installId'=$1
                     AND data->'installId'=to_jsonb($1::text) AND split_part(path,'/',1)=$2
                     AND ($3::text IS NULL OR path COLLATE "C" > $3 COLLATE "C") ORDER BY path COLLATE "C" LIMIT 100`,
                    [value, collection, after ?? null]
                )
                return result.rows.map(row => ({ path: row.path, data: restoreDates(row.data) }))
            }
            const result = await pool.query(
                `SELECT path,data FROM telemetry_state WHERE split_part(path,'/',1)=$1
                 AND ($2::text IS NULL OR data->$2=$3::jsonb)
                 AND ($4::text IS NULL OR path COLLATE "C" > $4 COLLATE "C") ORDER BY path COLLATE "C" LIMIT 100`,
                [collection, field ?? null, field ? JSON.stringify(value) : null, after ?? null]
            )
            return result.rows.map(row => ({ path: row.path, data: restoreDates(row.data) }))
        },
        async matrixSources(after) {
            // One statement supplies a consistent snapshot without hundreds of serializable
            // transactions competing with camera uploads. Bound the source page before joins.
            const result = await pool.query(
                `WITH sources AS MATERIALIZED (
                    SELECT path,data FROM telemetry_state
                    WHERE split_part(path,'/',1)='diagnostics'
                    AND ($1::text IS NULL OR path COLLATE "C" > $1 COLLATE "C")
                    ORDER BY path COLLATE "C" LIMIT 100
                )
                SELECT s.path,s.data AS original,i.data AS installation,r.data AS reviewed,
                    c.data AS contact,f.data AS research
                FROM sources s
                LEFT JOIN telemetry_state i ON i.path='installations/'||(s.data->>'installId')
                LEFT JOIN telemetry_state r ON r.path='reviewedPatterns/'||substring(s.path from 13)
                LEFT JOIN telemetry_state c ON c.path='contacts/'||(s.data->>'installId')
                LEFT JOIN telemetry_state f ON f.path='protocolFindings/'||substring(s.path from 13)
                ORDER BY s.path COLLATE "C"`,
                [after ?? null]
            )
            return result.rows.map(row => ({
                path: row.path,
                ...Object.fromEntries(['original', 'installation', 'reviewed', 'contact', 'research']
                    .map(key => [key, row[key] ? restoreDates(row[key]) : undefined])),
            }))
        },
        async expire() {
            // FK cascade removes the associated flat events in the same transaction.
            await pool.query(`DELETE FROM telemetry_state WHERE path IN (
                SELECT path FROM telemetry_state
                WHERE data->>'expiresAt' < to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
                LIMIT 1000
            )`)
        },
        async normalizeConnections() {
            // Run after HTTP startup. Each statement commits a bounded set of whole batches,
            // so interrupted rollouts resume without rewriting signed source payloads.
            // Old collector instances can still insert during a rolling update: their default
            // false marker keeps those late arrivals eligible on the next maintenance pass.
            let updated = 0
            const started = performance.now()
            for (let page = 0; page < 100 && performance.now() - started < 5000; page++) {
                const result = await pool.query(`
                    WITH candidates AS MATERIALIZED (
                        SELECT DISTINCT batch_path FROM (
                            (SELECT batch_path FROM telemetry_events
                             WHERE NOT connection_normalized AND transport='sony-sdk' LIMIT 1000)
                            UNION ALL
                            (SELECT batch_path FROM telemetry_events
                             WHERE NOT connection_normalized ORDER BY batch_path LIMIT 1000)
                        ) pending
                    ), wifi_batches AS MATERIALIZED (
                        SELECT DISTINCT e.batch_path FROM telemetry_events e JOIN candidates c USING(batch_path)
                        WHERE e.transport='sony-sdk'
                          AND e.properties->>'operation' IN ('connect_wifi','connect_bluetooth_direct')
                    )
                    , updated AS (UPDATE telemetry_events e SET
                        backend=CASE WHEN e.backend<>'unknown' THEN e.backend
                            WHEN e.properties ? 'operation' OR e.transport='sony-sdk' THEN 'vendor-api'
                            ELSE 'ptp' END,
                        transport=CASE WHEN e.transport<>'sony-sdk' THEN e.transport
                            WHEN e.batch_path IN (SELECT batch_path FROM wifi_batches) THEN 'wifi'
                            ELSE 'unknown' END,
                        connection_normalized=true
                    FROM candidates c WHERE e.batch_path=c.batch_path AND NOT e.connection_normalized
                    RETURNING e.installation_id, e.session_id),
                    marked AS (UPDATE telemetry_sessions s SET stale=true
                        FROM (SELECT DISTINCT installation_id, coalesce(session_id,${sessionless}) AS session_id FROM updated) u
                        WHERE s.installation_id=u.installation_id AND s.session_id=u.session_id)
                    SELECT count(*)::int AS updated FROM updated
                `)
                updated += result.rows[0].updated
                if (!result.rows[0].updated) break
            }
            return updated
        },
        rebuildSummaries: () => backfillRollups(pool),
        async refreshIssues() {
            // Rows a deletion left stale: each recounted from its own hour's events, holding the row first so an upload
            // into that hour waits rather than counting twice. Short transactions, bounded per pass.
            const started = performance.now()
            let refreshed = 0
            while (performance.now() - started < 5000) {
                const connection = await pool.connect()
                try {
                    await connection.query('BEGIN')
                    const rows = (await connection.query(`SELECT key, hour, installation_id FROM telemetry_issues
                        WHERE stale ORDER BY hour LIMIT 20 FOR UPDATE SKIP LOCKED`)).rows
                    for (const row of rows) {
                        const fresh = (await connection.query(`SELECT * FROM (${issueRows('telemetry_events',
                            `installation_id=$2 AND received_at>=$3 AND received_at<$3+interval '1 hour'`)}) x WHERE key=$1`,
                            [row.key, row.installation_id, row.hour])).rows[0]
                        if (!fresh) await connection.query('DELETE FROM telemetry_issues WHERE key=$1 AND hour=$2', [row.key, row.hour])
                        else await connection.query(`UPDATE telemetry_issues SET occurrences=$3, failures=$4, latest=$5,
                            latest_received_at=$6, message=$7, surfaces=$8, stale=false WHERE key=$1 AND hour=$2`,
                            [row.key, row.hour, fresh.occurrences, fresh.failures, fresh.latest, fresh.latest_received_at, fresh.message, fresh.surfaces])
                    }
                    await connection.query('COMMIT')
                    refreshed += rows.length
                    if (rows.length < 20) break
                } catch (error) {
                    await connection.query('ROLLBACK').catch(() => {})
                    throw error
                } finally {
                    connection.release()
                }
            }
            return refreshed
        },
        refreshSessions: () => refreshSessions(pool),
        async refreshUnknownCodeSources() {
            // A summary row whose source upload was removed is hidden until it points at a remaining one.
            const started = performance.now()
            const stale = await pool.query('SELECT key, installation_id FROM telemetry_unknown_code_repairs LIMIT 20')
            for (const row of stale.rows) {
                if (performance.now() - started > 5000) break
                const parameters = [row.key, row.installation_id]
                try {
                    await pool.query(
                        `UPDATE telemetry_unknown_codes u SET source=found.batch_path
                         FROM (SELECT e.batch_path FROM telemetry_events e JOIN telemetry_unknown_codes c
                                ON c.key=$1 AND c.installation_id=$2
                               WHERE e.installation_id=c.installation_id AND e.model=c.model AND e.revision=c.revision
                                 AND e.firmware=c.firmware AND e.transport=c.transport AND e.evidence=c.evidence
                                 AND e.properties->'protocol'->>'type'='unknown'
                                 AND (e.properties->'protocol'->>'code')::bigint IS NOT DISTINCT FROM c.code
                                 AND e.properties->'protocol'->>'category' IS NOT DISTINCT FROM c.category
                               ORDER BY e.received_at DESC LIMIT 1) found
                         WHERE u.key=$1 AND u.installation_id=$2`,
                        parameters
                    )
                    await pool.query('DELETE FROM telemetry_unknown_code_repairs WHERE key=$1 AND installation_id=$2', parameters)
                } catch {
                    /* A slow search leaves the entry hidden; the next pass tries again. */
                }
            }
            return stale.rows.length
        },
        async health() {
            await pool.query('SELECT 1')
        },
        async timeline(filters) {
            const result = await pool.query(
                `SELECT batch_path, sequence, installation_id, session_id, occurred_at, received_at, manufacturer, model,
                    firmware, revision, transport, evidence, kind, code, failed, properties, hardware_fingerprint
                 FROM telemetry_events
                 WHERE ($1::text IS NULL OR installation_id::text=$1)
                   AND ($2::text IS NULL OR model=$2)
                   AND ($3::text IS NULL OR session_id::text=$3)
                   AND received_at > now() - interval '90 days'
                 ORDER BY received_at DESC, batch_path, sequence LIMIT 500`,
                [filters.installation || null, filters.model || null, filters.session || null]
            )
            return result.rows
        },
        close: () => pool.end(),
    }
    return database
}
