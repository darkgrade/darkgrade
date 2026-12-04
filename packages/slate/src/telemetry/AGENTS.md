# Telemetry and the collector

Read the root [`AGENTS.md`](../../../../AGENTS.md) first: its rules apply here too, and this file only adds
to them.

Notes for work on telemetry: the server in `packages/slate/src/telemetry/server`, the diagnostics
client in `packages/slate/src/contribute`, and the Matrix export. The repository-wide rules
are in the root `AGENTS.md`.

## One telemetry implementation

Telemetry ingestion, Postgres, email confirmation, authenticated support queries, expiry,
withdrawal and Matrix export belong in Slate's `src/telemetry/server`. Do not recreate a
collector workspace or app. The portable client reuses `src/contribute`; canonical imports
are `@darkgrade/slate/telemetry` and `/telemetry/{application,batch,schema,protocol,settings}`.
Importing `/telemetry/server` never starts a service or connects Postgres; only the explicit
`/telemetry/postgres` adapter and `telemetry:start` use the optional `pg` peer.
Keep deployment assets in `packages/slate/telemetry`, and reuse its Dockerfile and workflows.
The former collector's type escapes were carried over without additions from #126
(`4f1f9e2`) into Slate's existing guard budget; this now guards the server too. Never raise
those counts or weaken the camera guard to accommodate server changes.

## Contact identity

Email linking reuses `requestContact`, `contactStatus`, `removeContact` and the collector's
existing single-use challenges. Keep Resend credentials in server Secret Manager configuration;
never embed them in Slate's client, CLI, Studio, diagnostic events, Matrix exports or client preferences.
Private support lookup belongs in Telemetry, never Matrix exports. Join current/pending
addresses to retained sessions by installation ID; shared camera fingerprints never merge
people. Pending submissions are claims. Keep the old verified identity until the latest
replacement is confirmed; generation checks must prevent old links restoring it. Confirmation
expires after two hours, and logout/withdrawal remove pending as well as verified identities.
Use existing per-session signal summaries to distinguish explicit failures from busy/retry
warnings; do not label every non-OK response as a red error.
Plain `telemetry status` stays offline; `status --email` explicitly reads the collector.
Do not claim email delivery from an HTTP acknowledgement or a fake sender: verify a real
provider receipt and, when authorized, the recipient's inbox. Sending requires a verified domain.

## Collector database

Telemetry scale and identity (2026-11-13): the collector keeps `telemetry_sessions` and
`telemetry_session_signals` current with statement triggers on `telemetry_events`; the overview,
session list, filters and suggestions read those and never scan raw events. Deletions decrement
counts at once and mark the session stale; maintenance refreshes time bounds and label sets.
A one-time startup rebuild (marker `sessions-v1` in `telemetry_rollup_state`) holds a brief table
lock. Any new writer of `telemetry_events` is covered by the triggers; a change to how a signal
or error is derived must change the trigger functions, the queries and the marker together.
Events recorded before a connection's identity read adopt the single identity the same session
read later (derived columns only; signed payloads stay as uploaded). Native Sony sessions read
standard DeviceInfo once per connection after authentication; a refusal is logged and ignored.
The in-session read was confirmed physically on the a6700 and FX2 (2026-11-14): it follows
authentication and precedes the first property read. Slate remembers which inventory and setting
facts this installation already shared in `reported-facts.json` under the settings directory
(short hashes only), because bench camera work runs in short-lived workers; a fact is shared
again when it changes or after six hours. Probe and vendor-session scopes are kept separately.
Benchmark profiles are exempt and stay complete. Each kind of fact has its own memory entry
(vendor scope, operation and field set): a Canon setting's value and its allowed values, or two
operations listing one inventory category, must not replace each other.
The unknown-code queue reads `telemetry_unknown_codes` (per installation, kept by the same
triggers, marker `unknown-codes-v1`); session, body and signal scopes still read events.
Collector rules learned the hard way on 2026-11-14:
- Startup must not queue table locks. DDL on `telemetry_events` and the summary tables
  (including `CREATE INDEX IF NOT EXISTS`, `ALTER ... IF NOT EXISTS`, `CREATE TRIGGER`) runs only
  until those objects exist (`eventsSchemaReady`, `summarySchemaReady` in postgres.ts). A schema
  change to those tables must update the readiness check, or it will never be applied.
- Maintenance works in short transactions. One long transaction blocks the next start, and a
  backend keeps running after its collector instance is gone; only a database restart ended it.
- Triggers must stay cheap for bulk deletes: never search events from inside them. A summary row
  that needs a new source is listed in `telemetry_unknown_code_repairs` and repaired by
  maintenance within a time budget; it is hidden from the queue until then.
The v1-to-v2 summary upgrade uses the existing stale-session queue, not a global raw-event
table lock or another identity backfill. `sessions-v2-queued` records admitted work;
`sessions-v2` is written only after that queue drains. Refresh session and signal summaries
in the same short transaction, holding their summary rows before reading raw events, and
skip rows held by uploads. Preserve the writer-lock and interrupted-upgrade Postgres test:
an HTTP health response does not prove ingestion is available during maintenance.
A connection that fails before any identity read (body asleep or off) is attributed to the
camera that last reported itself at the requested USB identity, from `known-cameras.json` in the
settings directory: manufacturer and model only, firmware `unknown`, and a body fingerprint only
when one exact serial was requested. A body never seen stays Unknown. Sony Wi-Fi attempts carry
the model the caller named; the trust (`fingerprint`) step shares the following connect's session.
Collector purge markers `purge-unidentified-2026-11-14` and `-14b` are one-time and dated.
Busy replies (2026-11-25, marker `sessions-v2`): every DeviceBusy (0x2019) and Canon's ObjectNotReady
(0xA102, libgphoto2 `PTP_RC_EOS_ObjectNotReady`, which Slate retries) is a retry warning: a signal,
never an error (`telemetry_event_busy`, `telemetry_event_error`). Nikon's busy DeviceReady poll
(0x2019 answering `commandCode` 0x90C8) is `response:0x2019:device-ready` and Canon's 0xA102
`response:0xa102:object-not-ready`; the filter `response:0x2019` also selects the readings named apart.
Issues leave busy replies out unless a signal filter asks for them. The SQL functions in postgres.ts
are the one derivation: the triggers, the rebuild, maintenance and the operator queries all call
them, so a filter on raw events agrees with the summaries. A signal's `latest` and an issue's
`latest` are when its events happened (`coalesce(occurred_at,received_at)`); an issue also returns
`latest_received_at` and `command_code` (the command a response answers, when the entry carries it).
An unknown session's replay is a 404. The Matrix export (`diagnosticPattern` in review.ts) passes
only the evidence types, fields and entry kinds Matrix's strict importer accepts; teach Matrix a new
type or field before adding it there.

## What clients record

Public API calls (2026-11-25): every public Camera operation a caller makes is one `call` entry
(`kind: 'call'`, `callId`, `call`: the operation table's name such as `setShutterSpeed`, its MCP tool
and CLI command, the surface `library`/`mcp`/`cli`/`studio` (Electron), `ok`/`unsupported`/`refused`/
`outcome-unknown`/`invalid-input`/`error`, the typed error's class, operation, redacted message and the
PTP response it came from, and inputs: values only for switches, numbers, listed choices and setting
values, never media ids, times or objects). Every PTP, protocol-evidence and SDK entry made during
the call carries its `callId`. One wrapper in `core/telemetry.ts` (`instrumentCameraOperations`,
installed on `Camera.prototype` from the generated operation table) does this; calls Slate makes
inside a call (a typed setter's `setControl`, a getter's `getCapabilities`) are part of it, not
calls of their own. Node and Bun link work by AsyncLocalStorage (`core/call-context.ts`); a host
without it links work only while one call runs (`attribution: 'only-active-call'`). Timers and polls a
call started stop being linked once it returns. The collector's signal for a call is
`call:<operation>:<outcome>` (ahead of `failed`); `call:<operation>` as a signal filter matches every
outcome and suggestions offer it. Only `call` entries take that branch, so no earlier event's signal
changed and no rebuild marker was needed. Issues group calls by operation, outcome, error class and
response. Matrix patterns leave call entries out: its strict import has no call kind. An older
collector rejects a batch with call entries; the client (`contribute/application.ts`) then sends it
again without them and leaves them out for the rest of the process, so protocol entries still arrive,
but calls reach Telemetry only once this collector is deployed.

Commands and requests (2026-11-25): every `data` and `response` entry carries `commandCode`, the
opcode of the command in the same transaction (the operation-name allowlist still names only a few),
so an issue says which command a response answers. Requests keep only numbers, from what the
transaction already held (no extra reads, `vendors/protocol-evidence.ts` `requestEvidence`):
`property-write` for Canon 0x9110, standard and Nikon SetDevicePropValue(Ex) and Sony 0x9205/0x9207 on
allowlisted properties, with `prior`/`priorAgeMilliseconds` from the observed cache when the session
had read the property; `focus-point` (Nikon ChangeAfArea X/Y, Sony AF-area position 0xd2dc, camera
units); `object-info` (format, size as sent, PTP capture date; never the file name or handle);
`transfer` (offset, requested and received bytes of the first read of an object, a short read and
any failed read; Sony's live-view handle is left out); `warning-status` (Nikon reads WarningStatus
0xd102 once after HardwareError 0xa001 and records its value and named bits, `explainResponse`).
These are events, never deduplicated as facts. A DeviceInfo read before the vendor driver is chosen
(discovery, the bench probe) is judged against the vendor its manufacturer names, not the standard
set, so vendor operations no longer fill the unknown-code queue. A diagnostics session belongs to
the connection: a driver replacing another on the same transport continues it, and observation that
starts on a connection already open begins with an `attach` entry. An older collector rejects
these fields; the client then sends what it knows (no calls, attach, commandCode, new evidence types
or prior) for the rest of the process. The Matrix export leaves the new kinds, types and fields out.

Results inside an OK (2026-11-26, from the R8 II bench run): Canon's RemoteReleaseOn (0x9128) answers
OK and carries its AF/shutter result in the first response parameter (1: it could not focus, EDSDK's
TAKE_PICTURE list), and Nikon's navigation service (0x94FD) its inner response. The observer reads that
one parameter for those commands only (`RESULT_COMMANDS` in `contribute/observe.ts`; no other parameter
is read) and records it as the response's `resultCode`. A Canon result other than 0 or a Nikon one other
than 0x2001 is the signal `response:0x2001:result-0x<result>` ("OK carrying camera result"), which the
filter `response:0x2001` also selects; it is not counted as an error, so Issues list it only through
that filter. An older collector rejects `resultCode`; the client then leaves it out.

Recording diagnostics retain bounded observed-cache snapshots around preparation, start/stop,
failure and cleanup. Each setting keeps its numeric PTP value and observation age. Acknowledged
writes never update this cache; reconnect/disconnect clear it. Snapshotting adds no USB reads,
waits or cloud calls. Canon FixedMovie is allowlisted as a numeric readback using the supplied
EDSDK/libgphoto2 references; SDK and PTP property IDs are different. Deploy collector and Matrix
schema support before candidate Slate clients upload snapshots. Missing settings stay unknown;
no snapshot implies that recording or independent media validation passed.

Telemetry benchmark now exports a deep sanitized camera profile through Slate's existing
camera session. Keep inventories and allowlisted numeric descriptors separate from media,
opaque payloads and private settings. Partial/cancelled exports retain evidence without
claiming unsupported features. The CLI saves profiles even with sharing off; Test Bench
supplies leases and exposes the Darkgrade `camera_run_benchmark` tool. Collector research
findings require exact source, model, firmware, revision, transport and evidence scope,
plus attributed references; they expire/withdraw with the source and never certify hardware.
Shared admission quotas must remain consistent across collector instances.

Matrix imports all validated batches as diagnostic evidence automatically, with optional human review separately labeled. Committed ingestion watermarks prevent live uploads starving pagination; review, withdrawal and credit changes invalidate exports. Camera fingerprints are absent when reliable serial identity is unavailable, and reconnect must clear stale body identity.

Telemetry autocomplete uses bounded authenticated database suggestions scoped by other filters,
including old sessions. Preserve hardware/synthetic provenance and hide credentials/contact details.
Inspection modals keep summaries readable and raw evidence collapsed; test keyboard selection, stale
responses, Escape/focus return, friendly installation labels, and narrow screens.

## Ingestion, operators and settings

The ingestion audit adds early bounded SDK flushes, email login/logout, paged session lists,
an operator review queue and generation-consistent Matrix exports. Reviewed evidence expires
with its original diagnostic. Test with real Postgres and a separate growth-test database:
reviewing or withdrawing during an export deliberately invalidates its cursor.
Terraform now includes encrypted-only SQL connections, server-side deletion protection and
minimal health/CPU/disk monitoring. Notification delivery requires verified channel IDs;
email requires a configured sender. Do not claim live email delivery from a mock sender test.

The ingestion implementation replaced project 18 with one HTTPS service and Postgres.
`packages/slate/src/telemetry/server/postgres.ts`
stores flat telemetry_events plus operational state; main.ts performs its own cleanup and
serves an operator-authenticated /internal timeline. Firestore/GCS/grant collector deployment
code and the separate cleanup job were removed. Terraform provisions Cloud Run + Cloud SQL
with restricted configuration secrets; validation is not a live deployment.

The Outpost Telemetry app uses `/internal/api` for bounded issues/session reports,
installation lookup, batch review, full Matrix exports and authenticated revocation.
Never expose credential hashes. Contact details belong only to the authenticated private
contributor support lookup, not event reports or Matrix exports. Operator mutations require JSON, the
operator header, no browser Origin and an exact ID confirmation for deletion. Keep
deletion shared with the installation API so pending cleanup and revocation stay consistent.
`bootstrap_principal` in Terraform grants scoped actAs on the collector service account;
it does not grant organization or billing-account access.

Slate instruments existing USB/PTP-IP sessions, with Unknown identity until GetDeviceInfo. Custom
transports need explicit telemetry configuration, and loopback IP defaults to synthetic.
Do not mistake a real socket for proof of physical hardware. Sony SDK bridge calls have separate named-operation telemetry; no SDK arguments or payloads
are collected. USB SDK model/firmware remain Unknown when the bridge cannot supply them. Model/firmware/revision/transport,
source hashes and contributor attribution stay attached; metadata never becomes a hardware
pass. All validated Matrix diagnostic snapshots replace fully and expire within 24 hours.

Direct-source bench execution resolves revision/dirty state from the Slate source checkout when
build constants are absent. Normal Node/Bun process exit attempts a bounded final flush; forced
exit preserves buffered local metadata but cannot promise cloud delivery. Keep these lifecycle
checks alongside transport attribution tests.

Node applications and packages/cli share packages/slate/src/contribute/settings: one random installation
ID and scoped secret in ~/.darkgrade/settings.json, mode 0600. Installation identity stays random; camera-body fingerprints are separate versioned hashes of manufacturer/model/serial. Never retain the raw serial in telemetry. Default sharing is enabled; there is no first-run notice in CLI/Studio and no UI
retention-age blurb. The built-in hosted collector is used when no endpoint override is supplied. Opt-out stops
cloud uploads but keeps bounded sanitized local logs. Delete disables sharing first and
preserves retry state. Respect environment overrides and saved/corrupt preferences. Native
Studio migrates the earlier encrypted preference before initializing the shared file.

Run SDK, real Postgres collector, CLI, Studio and Slate tests; validate Terraform and the
actual HTTP container. Test the event listener before/after observer replacement: telemetry
must not steal a camera's event handler. Run the Matrix export/import contract without
promoting metadata or mutating the installed Matrix app. No hardware operations are needed
for ordinary telemetry validation. Keep unrelated dependency symlinks intact.

## Running, deploying and testing the collector

The service is `src/telemetry/server`, built with Slate. Its deployment assets are
`packages/slate/telemetry/` (Dockerfile, Terraform in `infra/`), not another workspace.

**Locally:** build Slate, run Postgres 17, set `DATABASE_URL` and `TELEMETRY_PUBLIC_URL` (the
intended HTTPS origin), then `npm run telemetry:start --prefix packages/slate` (port 8080),
`test:telemetry` (real Postgres tests run when `DATABASE_URL` is set) and `telemetry:smoke`
(`TELEMETRY_SMOKE_URL`, HTTPS or loopback HTTP; it creates and deletes only its own synthetic
installation). Build the image from the repository root after Slate:
`docker build -f packages/slate/telemetry/Dockerfile -t darkgrade-telemetry .`. Production reaches
Cloud SQL through its authenticated Unix socket; any remote Postgres connection needs
certificate-verified TLS, and no plaintext Postgres port is ever public.

**Entries:** `/telemetry` (and `/telemetry/application`) is the application client,
`/telemetry/settings` the Node installation settings, `/telemetry/{batch,schema,protocol}` the
validators shared with the server; `/contribute/*` are aliases. `/telemetry/server` exports the
handler, cleanup, Resend confirmation, operator queries and Matrix export, and importing it starts
nothing. `/telemetry/postgres` is the database adapter and the only user of the optional peer `pg`.
`telemetry:cleanup`, `telemetry:review RECORD_ID` and `telemetry:export FILE` are the operator commands.

**Limits** (application limits, not DDoS protection): 1,000 registrations a day across the
service; 16,384 batches a day per installation (`TELEMETRY_DAILY_BATCH_LIMIT`, Terraform
`daily_batch_limit`, 1–65,536; live view sends about 14 batches a minute); 30 registrations and
600 uploads a minute globally, 120 per installation; 100 requests a second and 32 concurrent per
process before parsing; bodies at most 256 KiB, 1,000 entries and 16 camera contexts. Rejections
carry Retry-After, and withdrawal is never blocked by a spent upload budget. Batches expire after
90 days; the resident service cleans up and retries withdrawals every minute.

**Email** uses Resend: verify the sender's domain (DKIM records beside, not replacing, its inbound
mail records), put the key in Terraform `email_api_key` and the sender in `email_from` (locally
`TELEMETRY_EMAIL_API_KEY` and `TELEMETRY_EMAIL_FROM`, both or neither). Links last 2 hours and work
once; five requests per installation a day, one minute between resends to one address. To test
enrollment without touching your own identity, build Slate and the CLI, `export
DARKGRADE_HOME="$(mktemp -d)"`, then run `node packages/cli/dist/main.js telemetry opt-in`,
`telemetry login you@example.com` and `telemetry status --email` (`verified: false` until the link
is opened). A second `login` in the same `DARKGRADE_HOME` shows `pendingEmail` until confirmed.
Clean up with `telemetry logout`, `telemetry delete`, `unset DARKGRADE_HOME`. Provider acceptance
does not prove inbox delivery. Outpost **Telemetry → Contributors** looks an address up.

**Operator view:** a random `TELEMETRY_ADMIN_KEY` (32+ characters) enables `/internal`; sign in as
`outpost` with it over HTTPS. Outpost's Telemetry app and Matrix use `/internal/api`; Matrix pages
through `/internal/api/matrix/page` (100 records a page) at startup and every five minutes.

**Deploying to GCP:** Terraform in `telemetry/infra` provisions Cloud Run (one resident instance,
at most two) and single-zone Cloud SQL with backups, deletion protection, encrypted connections,
uptime checks and CPU/disk alerts (`notification_channels` takes verified channel IDs).
1. Create a private versioned state bucket and
   `terraform init -backend-config=bucket=BUCKET -backend-config=prefix=telemetry`.
2. Supply `project_id`, `region`, `collector_image` pinned by digest, `public_url`, a random
   `database_password` and a separate random `admin_key` from the deployment environment; never
   commit tfvars or print a plan with secrets, and restrict the state bucket. If the bootstrap
   identity cannot act as the runtime identity, set `bootstrap_principal`.
3. For a new registry, apply `google_artifact_registry_repository.telemetry` first, push a
   linux/amd64 image, then apply the full plan with its digest. On a first default hostname use
   `https://pending.invalid`, read `collector_url` and apply again.
4. Check `/health` (`/healthz` is the internal alias), enrollment, duplicates, opt-out, withdrawal,
   `/internal` and a backup restore before trusting it with diagnostics.

The manual `telemetry-deploy.yml` workflow deploys over OIDC from `deploy_ref` (main by default),
with the `telemetry` environment's `TELEMETRY_PROJECT`, `TELEMETRY_REGION`, `TELEMETRY_PUBLIC_URL`,
`TELEMETRY_WIF_PROVIDER` and `TELEMETRY_DEPLOY_ACCOUNT`. It updates only the web service and
smoke-tests it; record its image digest in the Terraform inputs so a later apply does not roll it
back. `DARKGRADE_TELEMETRY_URL` points clients at another collector.
