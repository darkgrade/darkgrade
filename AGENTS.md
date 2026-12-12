# Darkgrade

Darkgrade runs Sony, Canon and Nikon cameras from a computer. This repository holds its four products
(Studio, MCP, the CLI and Slate) and its two sites. `README.md` says what they are, for users;
darkgrade.com/docs (`apps/docs`) is the documentation; this file is everything a contributor, human or
agent, needs beyond the code. It is the only one: add a rule to the section it belongs in here.

```sh
bun install                                   # once; Bun 1.4, Node.js 22.18 or later
bun run build                                 # every workspace (or bun run --cwd <workspace> build)
bun run test                                  # every workspace; never opens a camera
bun run lint && bun run format
bun run security:check && bun run security:test
bun run --cwd packages/slate typecheck
bun run --cwd packages/slate test:package     # the packed library, its types and the guards
bun run --cwd apps/docs dev                   # http://localhost:3333/docs
```

## Working rules

- **Accuracy.** Check the code, config or live output before you answer or write a doc claim, and
  say what you read. If you did not verify something, say you don't know; never state behaviour,
  hosts, paths or versions from memory.
- **Say why a PR grows.** Report Slate's net source and test lines against `main`, and justify
  growth; report moved code and generated data separately.
- **Record decisions here**, in the section they belong to, as rules. Evidence (bench runs, traces,
  measurements) goes in the pull request, not in this file or another Markdown file.
- **Real solutions.** No mocks or stubs in product code. If a script or test close to what you need
  exists, extend it rather than adding another. Everything runnable is a `package.json` script.

### Audit before adding code

Before adding a primitive, command, property map, parser, retry loop, package or helper, search its
canonical name, aliases and existing consumers. State in the PR which existing implementation was
reused, or why a new one is necessary. Consolidate a primitive and its callers together; never add a
parallel implementation for a new host.

1. State the behaviour to preserve; list its definitions, adapters, workflows, UI consumers and
   tests, searching canonical names and aliases.
2. Check README promises against built package exports, strict consumer types and real behaviour.
   Source imports are not package evidence.
3. Separate generated catalogs, tests and necessary vendor encodings from duplicated behaviour.
4. Trace reachability from exports, manifest scripts, app and worker entry points and private
   harnesses. An exported declaration or a module's own test is not a product caller; review
   unreachable cycles as well as files with no importers.
5. Reuse the smallest existing primitive and update all consumers together.
6. Test different vendors and modes, absent, read-only, empty and ambiguous choices, failed
   readback and real package consumers. Keep failed evidence.

**One vocabulary.** Every operation, setting, MCP tool and CLI command has one canonical name in
`packages/slate/src/camera/vocabulary.ts` (settings in `camera/controls.ts`), with synonyms, vendor
terms and older names as aliases. Look a new name's words up with `findCameraTerm` first; if it
answers, use that name and extend its aliases. `check:guards` fails on a published name that is not
canonical, one that rewords an existing name (`capturePhoto` is `takePhoto`) and an alias under two
names. Protocol names stay in their vendor namespaces. A published CLI name that changes stays as a
hidden, deprecated alias. An alias never creates support, writable choices or hardware qualification.

## Engineering principles

Readable, maintainable code first; optimize only what you have measured.

- Composition over inheritance: interfaces and injected dependencies, no abstract base classes.
- Abstract only after three similar implementations, and only when it is worth the coupling.
- Full words for names, no single letters outside short loops, units in names (`delaySeconds`), no
  `Helper`, `Utils`, `Base` or `Abstract` classes. Struggling to name it means restructure it.
- At most three levels of indentation; early returns and guard clauses; one responsibility a function.
- Comments only for performance, algorithms and API documentation; otherwise make the code clearer.
- Ask of every change: is it more readable, less coupled, easier to test, and solving a real problem?

## Repository layout

- **Products:** `packages/slate` (`@darkgrade/slate`: drivers, runtime, CLI behaviour, telemetry,
  schemas) and `packages/cli` (the thin `darkgrade` executable). Studio, the Mac app, is in its own repository.
  `apps/darkgrade.com` and `apps/docs` are the sites; `packages/bench` is internal (below). Don't add workspace packages or apps; use
  modules and explicit exports in these. Only an explicit user request changes these boundaries.
- **The bench:** `packages/bench` (`@darkgrade/bench`, private, never published) is our own camera bench on a
  Mac. Its one command, `bench`, serves Slate's camera tools for every attached camera together with the
  bench's own tools for the hardware around them (Shelly power plugs, hub sockets, HDMI capture adapters and
  which of them belongs to which camera). Four ways start it: `bench` itself (`bench mcp` on standard input
  and output, `bench serve` on http://127.0.0.1:8790/mcp; with neither it serves over HTTP in a terminal and
  on standard input and output when an app started it), `bun run bench` at the root (builds Slate and serves
  this checkout over HTTP), `darkgrade bench` and `darkgrade mcp --bench`. `bun run bench:call <tool> [json]`
  calls one tool on the HTTP server and `bun run bench:link` puts `bench` on the PATH (Bun's global bin), so
  a pull is all an update takes.
    - The bench imports Slate (the workspace's built package); nothing in Slate or the CLI imports the bench,
      and it is never bundled into a published package. `darkgrade bench` and `darkgrade mcp --bench` (both
      hidden from help, the manual page and completions) only start the `bench` command when it is on the
      PATH. The published `darkgrade mcp` stays one camera at a time; several cameras at once is the bench's
      job.
    - It never reimplements a camera operation: those are Slate's generated tools, registered with
      `registerCameraTools` and a provider (`src/slate.ts`) that opens a camera when a tool first names it,
      closes it five seconds after its last operation (not while it records), and holds the same lease
      `camera:lease` takes for as long as it is open.
    - Everything is named by a serial number or a MAC address (a camera by its USB serial, or vendor:product
      when it reports none; a plug by MAC; a capture adapter by serial); a camera is also found by part of its
      name or model. Ports, list positions and IP addresses are looked up fresh on every call and never saved
      as identity.
    - Only plugs adopted with `configure_plug` are ever switched. `identify_camera_wiring` is how a mapping is
      made: it cuts each bench plug in turn and saves the camera that left USB and the picture that went dark.
    - A tool that cuts power or USB first asks the camera through Slate: it refuses while the camera records
      or another program holds it, unless `force` is set, and closes the bench's own session before cutting.
      `bench_recover_camera` leaves a camera that answers alone, tries `camera_recover` on a silent one, and
      cycles power only when that fails.
    - While a hub socket is off the Mac keeps the device's registry entry, so "reconnected" means a new entry.
      The VIA VT3599 hub needs its own driver bit cleared for a real cutoff; standard port power leaves 5 V on.
    - ffmpeg (9.1 or later, which opens a capture adapter by serial) is started with responsibility disclaimed
      (`src/disclaimed.ts`), because the Bun runtime cannot hold the camera permission. Its tests never touch
      hardware; state is in `~/.darkgrade/bench`, outside the repository.
- **The CLI wrapper** holds only the entry point, npm packaging, docs and executable smoke checks.
  Command parsing, help, settings actions, diagnostics and benchmark orchestration live in
  `packages/slate/src/cli` (`@darkgrade/slate/cli`). The command tree is one table,
  `src/cli/commands.ts`; help, the manual page, completions, argument checks and typo suggestions
  are generated from it. Terminal output goes through `src/cli/terminal.ts`, which decides colour,
  the spinner and whether a question may be asked: a new prompt needs a flag that answers it, and a
  pipe keeps getting the output it got before. The executable bundles Slate, so it does not depend on
  `@darkgrade/slate` from npm; build Slate first.
- **Publishing:** `publish-cli.yml` and `publish-slate.yml` publish `darkgrade` and
  `@darkgrade/slate` from `main` through npm trusted publishing, as `<release>-alpha.<commit count>`
  on `alpha` and `latest`. A package ships `dist` and its README (Slate also `tsconfig.base.json`,
  which Studio extends). Slate ships ES modules and types only: CommonJS consumers load the same files
  through Node's `require()` of ES modules (Node 22.18+), so don't add a CommonJS build. Every declared
  dependency stays external to a bundle, and nothing undeclared is external. The publish workflows
  run `npm@latest`: `prepublishOnly` builds before it type-checks (a fresh checkout has no `dist`),
  and a script that calls npm accepts both npm 11 and npm 12 output (`npm pack --json` became an
  object keyed by package name) and drops the `npm_config_*` settings a parent `npm publish` passes down.
- **Documentation:** the repository has two documents, both at the root: `README.md` for users and
  this file for contributors. Everything a user needs beyond the README is a page of the docs site
  (`apps/docs`, which also serves its `skill.md` to agents). The one exception is the README npm
  shows for each package, `packages/slate/README.md` and `packages/cli/README.md`. Don't add another
  README, a nested `AGENTS.md`, a file for one agent or harness (`CLAUDE.md`, `.codex/`, `.cursor/`,
  commands, rules, skills, MCP settings: those stay in your own configuration), or audit reports,
  plans, previews and per-commit notes as files. `LICENSE` is the license; `context7.json` and the
  two `server.json` files are our listings on Context7 and the MCP registry.
- **A README** is short and for users, like the root one: what it is, a quickstart, links to
  darkgrade.com/docs, with absolute URLs (npm cannot resolve repository paths). Never write
  contributor notes, flags tables, or license or privacy statements or links to either in one, and
  don't publish size or dependency counts without a dated measurement.
- **Stack:** TypeScript only, Bun to run, Vite to build, Vitest to test, React for UIs. Inside Slate,
  import through aliases (`@camera/…`, `@vendors/…`), never `../../`.

## Vendor SDKs

Never commit, publish, bundle or redistribute a camera vendor's SDK (binaries, libraries, headers,
sample code, manuals or archives: Canon EDSDK, Sony Camera Remote SDK, Nikon MAID, Fujifilm, OM System,
Panasonic or any other) in any repository, package, Studio build or fixture. An operator installs an
SDK outside the repositories, and Slate reaches it only through an operator-installed bridge (Sony
Wi-Fi: `vendors/sony/sdk-node-bridge.ts`, `transport/sony-remote`). USB is native PTP in Slate only:
`transport/usb`, `transport/ip`, `ptp` and the native drivers never import `vendors/sony/sdk-*` or
`transport/sony-remote`, and no USB feature waits for an SDK. SDK documents may inform research,
attributed and kept private; never copy their code. `check:guards` fails on tracked SDK-looking files
and on those imports.

## Slate's public API

One `Camera` works the same on every camera that supports an operation, with the same names in the
library, the MCP tools and the CLI. Dependencies point one way: surfaces → `Camera` → driver contract
(`src/camera/driver.ts`) ← brand drivers (`src/vendors/<brand>`) → `ptp/` → `transport/`. No import
cycles.

- **The public/private bar.** An operation or setting is public if a user would click a button or
  pick from a list to change it in Studio. Setup and mode changes (video mode, card destination, focus
  area for a focus point, overlay output, keep-alive, live-view pacing) happen inside the operation
  that needs them and are undone afterwards. Everything else (raw send/get/set, registries, driver
  classes, vendor diagnostics) is `protocolSession(camera)` from the unsupported
  `@darkgrade/slate/protocol`. No vendor-named method or main-entry export. Use the word an operator
  would say on set and the units people use: millimetres, Kelvin, named speeds and sizes, 0–1 across
  the picture from the top-left.
- **A new public operation** needs an audit of Camera's methods (`src/camera/index.ts`), the driver
  contract, each vendor's `control-properties.ts` and `resolveCameraControl` aliases, each driver,
  Studio's callers and `protocolSession`; say in the PR why nothing existing covers it. Implement it
  for every vendor that can, as a driver method; report `getCapabilities().operations[name]` with a
  reason where it cannot; fail with `CameraUnsupportedError` (cannot now, nothing sent),
  `CameraRefusedError` (the camera said no, nothing changed) or `CameraOutcomeUnknownError` (sent but
  unconfirmed, never resent). Return only once the camera shows the result. Stop is never blocked.
- **Camera drives every surface.** MCP tools (`camera_` + method in snake_case, `src/runtime/mcp.ts`)
  and CLI commands (`darkgrade camera ` + method in kebab-case) are generated from Camera's signatures
  and doc comments by `scripts/generate-camera-operations.ts` into the committed
  `src/runtime/camera-operations.ts` (so `src` builds alone for Matrix and bench CI). Never write a
  tool, command or table entry by hand; run `bun run --cwd packages/slate generate:operations` after
  changing a Camera method. Every public method needs a doc comment (first sentence is the summary)
  and `@param` text for positional inputs. Results are what the library returns, with bytes moved into
  files. Events are library only (`darkgrade camera watch` streams them); `start-recording` and
  `start-zoom` hold the CLI until Ctrl-C or `--duration`. `darkgrade cameras` (`Camera.discover`) is
  the one naming exception.
- **Settings.** Applications use `getCapabilities()`, the typed getter and setter per setting
  (`setShutterSpeed()`, `setIso()` …) and, for UIs that list every setting, `setControl(id, value)`.
  Ids, labels and aliases are in `src/camera/controls.ts`, value types in `src/camera/settings/values.ts`;
  each vendor maps its properties in `src/vendors/<vendor>/control-properties.ts`.
  `getCapabilities().operations` says what the camera can do now, with the reason when not.
  `shutterSpeed` is the one id for exposure duration and angle (search aliases); conversion needs the
  actual frame rate. Never guess units, round to the nearest choice or treat registry presence as
  availability. A setting write never changes another setting or mode to make itself writable (except
  Sony ISO, which switches gain mode). A relative workflow may explicitly opt into a restorable manual
  Kelvin mode switch; undo checks all affected observations before each reverse write. Preserve Bulb/Time/flash-sync, read-only, empty and ambiguous
  choices, idle and session guards and failed readbacks. `setControl()` returns confirmed observations;
  it invalidates `settingsChanged` after success even if the body sends no event. Hosts re-read capabilities, never echo the request. After a failed refresh Studio keeps its last observations with
  choices disabled, and clears them on disconnect. A transport never claims parity with another
  without adapter evidence.
- **No type escapes.** No `any`, `as any`, `as never` or `as unknown as` in camera code.
  `check:guards` keeps a per-file budget (`scripts/guards/escape-budget.json`) that only goes down
  (`check:guards -- --update` after removing escapes). Setting value types come from the vendor codecs
  (exceptions below); no typed setter takes a plain `string`, and each rejects a value its codecs
  can't produce.
- **Nothing vendor-specific outside `/protocol`.** No published entry exports a vendor-named symbol,
  and no public type carries a vendor's word as a value. Shared code never imports a brand folder or
  tests `instanceof SonyCamera` or a vendor id; the driver answers.
- **Hosts don't re-implement Slate.** Studio, Test Bench and other hosts use the public API and
  runtime: no second camera queue, vendor table, alias map, session cache or nearest-value snapping.
- **Packaging checks.** `bun run --cwd packages/slate test:package` builds, packs and checks strict
  NodeNext ESM and CommonJS consumers (with `skipLibCheck: false` and negative input checks), compiles
  the README's and docs' TypeScript fragments, checks browser boundaries, and runs `check:guards`.
  Source-only typechecking does not prove package types. Keep browser-safe controls in
  `@darkgrade/slate/controls`. Constructing a Camera never takes over the host's console or exception
  handlers, and a crash still exits nonzero. Slate draws nothing in a terminal of its own.
- **On an API or name change,** update the root README, the package README and the docs in the same pull request.

### Where things live

- `src/runtime`: the shared runtime (`@darkgrade/slate/runtime`, `/browser`, `/mcp`, `/ownership`):
  per-camera operation queue, leases, MCP tools. A host hands it a `CameraProvider`
  (`camera(id)`, `discover`, `assertAllowed`, optional `saveFile`, `benchmark`); HTTP hosts serve
  `POST /api/cameras/<id>/operations/<name>`, `/api/cameras/discover` and `/api/cameras/<id>/benchmark`.
  Its tests run under Bun (`test:runtime`), not Vitest.
- `src/contribute`: the diagnostics client, exported as `@darkgrade/slate/telemetry` and
  `/telemetry/{application,batch,installation-store,protocol,schema,settings}` (`@contribute/*` inside
  Slate). `src/telemetry/server`: the collector. Deployment assets: `packages/slate/telemetry`.
- DeviceInfo carries numeric lists as `operationsSupportedRaw`, `eventsSupportedRaw` and
  `devicePropertiesSupported`. Build test replies with the real codec; never fake a field.

## Tests and real cameras

- **Tests.** Test each behaviour once, at the highest layer that sees it (the public `Camera` with a
  fake device, or a host behaviour), using `packages/slate/tests/fixtures/`. Use one table rather than
  re-proving a shared path per setting or vendor. A test must be able to fail on a real regression.
  Delete a test with the code it covered. Organise by vendor and layer, never by how parallel work
  was split. A RAW capture fixture reuses Slate's photo-mode capture and restoration, refuses before
  the shutter when idle cannot be confirmed, and checks the returned original's bytes.
- **`bun run --cwd packages/slate test` never opens a camera**: hardware tests need
  `SLATE_HARDWARE_TESTS=1`, which only `bun run --cwd packages/slate camera:lease -- <command>` sets.
  The lease waits for exclusive use across checkouts (`~/.darkgrade/leases`), stops the macOS camera
  daemons and always releases.
- **The real-camera check is `camera:api-check`** (every attached Sony, Canon and Nikon in parallel;
  `-- --only canon` for one). It calls every public method once through the library, writing another
  advertised choice for each setting and restoring it. Steps are `pass`, `unsupported` (and
  `getCapabilities` agrees), `read-only` or `fail`; supported-then-unsupported is a `fail`. Results go
  to `/tmp/camera-api-check.json`; `camera:parity` lists what each vendor lacks against Sony. A run
  takes 1–2 minutes a camera: run once, fix, re-run only that brand, run nothing else meanwhile, close
  Studio first. It adds one photo and one clip per camera; never format or delete card contents.
  Record the body's mode and lens with a result. Extend this check rather than adding a runner.
- **Release CI** is the Matrix app on Outpost: simulation and physical qualification run the exact PR
  commit through Fleet Bench's Test Bench job. Don't add another Matrix worker or engine. Keep
  current-head checks, first-attempt failures, camera leases, cleanup receipts and the `matrix/*`
  check names. An infrastructure error is not a camera regression, and a skipped camera is not a
  pass; an all-skipped run cannot pass. Physical CI may power on a mapped supply and attempt one
  guarded recovery before tests; a camera verified absent afterwards is an explicit skip, but any
  failure after testing starts is a failure.
- **Fuzz:** `test:fuzz` mutates PTP input from the fixed seed `0x4d415452`. Matrix keeps its own copy
  of the seeds so a driver change cannot weaken its own gate.

### Physical test bench

The `darkgrade_testbench` MCP server (`http://127.0.0.1:8790/mcp` on the bench machine; add it to
your own harness configuration) owns the bench. Before touching a camera, call `bench_status`, start
a leased job with `agent_job_start`, keep it alive with `agent_job_heartbeat`, and always call
`agent_job_finish`, also on failure. A camera is healthy only when `camera_probe` completes a PTP
GetDeviceInfo; USB enumeration is not enough. Camera tools take Slate's generated names
(`camera_get_capabilities`, `camera_set_iso`, `camera_take_photo` …). `camera_recover` is
`Camera.recover()`: a fresh session, a PTP Device Reset, then a USB port reset, each proven by
GetDeviceInfo; it closes the transport. Hardware tools are `bench_*`: when a transaction times out
or the camera stays busy, `bench_recover_camera` with `strategy=auto` emulates an unplug on both hub
halves, re-runs `packages/slate/tests/bench-probe.ts` and escalates to the camera's Shelly power
feed only if needed. Ask the user before calling `camera_recover`, `bench_recover_camera`,
`camera_usb_reconnect` or `camera_power`, and set your harness to require approval for them. The
same probe runs directly as `bun run --cwd packages/slate bench:probe -- --camera 04a9:32f5`.

### Studio

Studio, the Mac app, lives in its own repository. It uses Slate through the published
`@darkgrade/slate` package, like any other host.

## Driver invariants

**Every driver**
- Camera opens USB through the driver's `connectTransport` lifecycle (event subscription, channel
  reset, per-connection identity cleanup). Test disconnect/connect and recover/connect on the same
  Camera. A transport names its own connection (`connectionKind()`); native code never asks which.
- Writes and Record/Stop/capture are single attempts. Confirmation polls reads, never replays a
  command. An unknown outcome or transport error never admits a retry. Keep Stop available, and keep
  the connection and mode when stopping cannot be confirmed. Missing telemetry never proves idle.
- An operation that changes a mode restores it only after confirmed idle. Never format or delete
  footage to make a test pass.
- What a focus point changes (focus area, Sony subject detection, Nikon AF-area mode) is kept per body
  by serial (`vendors/generic/body-mode.ts`) and restored by `resetFocusPoint` and disconnect, also
  from a later Camera, only where the body still shows Slate's value.
- A value the camera does not offer is `CameraRefusedError` before writability is judged; an offered
  value on a momentarily read-only control is `CameraUnsupportedError`.
- Colour temperature 0, and an unnamed value that is disabled or has nothing to choose, are
  inapplicable: `withoutInapplicableValues` (`camera/controls.ts`) reports them `enabled: false` with no
  value or choices, and the getter answers `CameraUnsupportedError`. A name table's missing word is
  unrecognized, not a choice.
- A picture (live view or preview) is returned through the JPEG end marker its segments lead to:
  bodies pad live view with 0xFF and thumbnails with zeros and trailers. One without an end marker is
  read once more (live view) or reported, never returned.
- Card listings are newest-first by the camera's own numbering (DCF folder and file number, Sony
  content id), never its clock or the object handle (a Nikon handle's top byte is the file type).
  Card slots are numbered in GetStorageIDs order. ISO BMFF atoms of size 0 and 1 are legal.
- `Camera.discover` lists PTP interfaces from USB descriptors without opening them, so a body open
  elsewhere is still listed, without its strings.
- Detach a discarded driver's telemetry before constructing its replacement. Internal transport
  helpers stay out of the packed declarations.

- A standard PTP media id is scoped to its storage. Verify its handle before a transfer; if it no longer
  matches, only rebind to a unique fresh match on that storage, never from a cached listing. Listings and
  capture receipts include the observed capture date and pixel dimensions in the id; never drop an old
  observation to make a match, or invent one for a historical name/size id. Cache a file or folder only
  on its observed storage, retire absent handles, and never treat unreadable metadata as a known folder.

**Sony**
- Sony content/file numbers are addresses, even in the listing session. Before a preview or download,
  verify the selected slot, full path, size and observed creation time against a complete current
  card index. Historical ids constrain only basename and size. Download only on a unique join to
  fresh ObjectInfo on that slot; never break ties with a cached handle or a 32-bit size sentinel.
- Originals over 4 GiB report ObjectInfo size 0xffffffff: read the size with GetObjectPropList for the
  exact handle (ObjectSize, UINT64), since bodies may advertise GetObjectPropDesc and answer 0x2005.
- The card index answers oldest first, at most 1000 a query: page it (2 s overlap, merged by content
  id). After a download the body stays in content-transfer mode and answers list and preview with
  0xA106, so leave it first. A body whose clock moved takes contents numbered above the last one.
- takePhoto to the card waits for SDIE_ContentInfoListChanged (0xC234) when advertised, then reads
  SDIO_GetContentInfoList (0x923C); no announcement in time is `CameraOutcomeUnknownError`, and the card
  is never scanned instead. A computer photo is the card file, not the reduced 0xFFFFC001 copy.
- From a movie program, takePhoto selects its photo counterpart (or the first advertised still mode)
  and restores it afterwards (`vendors/sony/photo-mode.ts`). It reads ShutterSpeed with S1 held and
  waits 15 s plus twice the exposure (long-exposure noise reduction); Bulb or an unreadable value
  keeps 15 s.
- An exposure-mode change resolves once the settings it hands over are writable (at most 1.5 s); a
  photo/video switch once they stay writable for 400 ms (at most 3 s). Explicit mode preparation may
  select a mode once more only after a typed confirmation failure, fresh idle, an unchanged old mode
  and advertised choices.
- zoomTo: ZoomDistance (0xD00B) is whole millimetres, updates every 160–250 ms and trails the lens by
  about 0.25 s, and the lens coasts after a stop. A movement stops on an estimate
  (`vendors/sony/zoom-motion.ts`), learns coast and lag per lens, speed and direction, finishes with
  slow moves from one side, accepts ±1 mm and fails with `CameraOutcomeUnknownError` after six moves.
  stopZoom resolves once the focal length holds still.
- Focus waits latch AF_S/AF_C focused (0x02/0x06); a later AF_C_TRACKING (0x05) read does not undo it.
  A focus timeout includes the last focus status. Movie mode stays at UNLOCK on half-press.
- Native movie states 2 and 3 mean recording failure and interval-recording waiting. Card presence is
  not movie capacity; a zero remaining-movie-time counts only in a recognized movie mode or while
  recording, and the virtual PTP storage size is not card free space.
- The SDK session writes once and polls the canonical readback; an ignored write is
  `CameraConfirmationError`. Native sessions read DeviceInfo once after authentication.

**Canon**
- Sessions send advertised KeepDeviceOn every ten seconds through the event loop
  (`Camera({ keepAlive: false })` turns it off); it rewrites no saved power setting.
- Movie workflows prepare an advertised card destination before selecting movie, restoring host
  routing afterwards. A body with its stills/movie lever at Movie cannot be put in still mode over PTP.
- RemoteReleaseOn (0x9128) answers OK with its AF/shutter result in the first parameter (1: could not
  focus). setClock writes UTCTime 0xD17C as libgphoto2 does; it is unverified on hardware.
- Refusals name the SDK reason. ObjectNotReady (0xA102) is retried.

**Nikon**
- Control writes refresh only the requested descriptor and its mode and availability guards; never
  admit a write from a cache.
- On reconnect, a fresh recording observation keeps the interrupted PTP session: closing it first
  restores photo modes and can hang Stop. Unreadable recording ownership keeps the session and
  reports an error.
- Stills get a bounded readout allowance after a 30 s exposure; poll readiness without replaying the
  release.
- A body without 0x9207 support takes the standard InitiateCapture; one with it focuses through
  0x9207 (OutOfFocus is a refusal).
- setFocusPoint in auto-area AF switches an advertised FocusMeteringMode (0x501C) to single-point, or
  refuses when the body has none (judged from a running live view's afModeState; unreported while
  live view is off).
- Right after power-on a body may refuse StartLiveView with HardwareError while WarningStatus bit 0
  is set: that is "not ready", a refusal. Live view retries only StartLiveView (after 1, 2, 4, then
  every 8 s, 90 s in all) and clears a recoverable sequence-error warning with one release only
  after that exact warning, idle state and a fresh readback; the release is never repeated.
- A nudge that reaches the end stop (MfDriveStepEnd 0xA00C) is complete with `{ atLimit: true }`.
  FNumber 0 means no aperture. 0xD061 value 5 is AF-A.

### Recorded exceptions

- Canon's AE mode, metering and compensation are plain UINT16 codecs, so their canonical tables live in
  `src/vendors/canon/control-properties.ts` (from libgphoto2 and EDSDK) rather than codec names; only
  simulated replies cover them.
- `exposureProgram` stays a public control carrying the camera's own shooting-mode word until
  photoVideoMode replaces its consumers; `exposure program` resolves to it by name.
- A ranged property keeps a range behind a canonical name only when the name is an exact number on its
  wire scale (`ISO 800` is 800; `f/2.8` is 280 for FNumber). Off-step or out-of-range writes are
  refused, never rounded; other ranged controls stay read-only.
- Canon's 0x0000, 0xffff and 0x00b0 apertures read as `Auto`, which is never offered or written.
  Aperture input takes exact spellings only (`F4.0` is `f/4`; `f/2.83` is refused).

## Protocol traces and recordings

- **usbmon captures:** construct `USBTransport(logger, { maxBulkReadBytes: 16384 })` (Linux usbmon
  cannot copy IOMMU-coalesced scatter/gather buffers; `bench:probe` sets it). Check a capture has
  command, data and response phases before treating it as evidence.
- **Profiles:** `bun run bench:profile --camera VID:PID --output /absolute/new-file.json`, under the
  lease, writes a `darkgrade.ptp-trace/v1` profile (DeviceInfo and up to 128 numeric descriptors in
  60 s, serial removed, private payloads omitted, never overwriting). `--initialize` uses the vendor
  session; `--live-view` and `--take-photo` (with `--autofocus true|false`) need it; `--serial` picks
  among identical models. It never resets USB on its own.
- **Private recordings:** `recordFullTransport` wraps a transport and records every byte, event and
  timing. `--recording-directory NEW_DIRECTORY` writes a v2 bundle encrypted with an external key
  (`DARKGRADE_RECORDING_KEY`, base64 of 32 bytes, and `DARKGRADE_RECORDING_KEY_ID`); the key is never
  stored with it. `bench:inspect-recording` reads it; an interrupted bundle is always reported
  incomplete. Recordings can hold private image and identity data: never commit them or send them
  through Matrix, and keep contributor attribution attached.

## Telemetry and the collector

One implementation: the client in `src/contribute`, the collector in `src/telemetry/server`. Importing
`/telemetry/server` starts nothing; only `/telemetry/postgres` and `telemetry:start` use the optional
`pg` peer. The collector shares Slate's escape budget.

- **Identity.** Node apps and the CLI share one random installation id and scoped secret in
  `~/.darkgrade/settings.json` (mode 0600). Body fingerprints are versioned hashes of
  manufacturer, model and serial: never store the raw serial. Opt-out stops uploads but keeps
  bounded local logs; delete disables sharing first.
  A connection that fails before identifying is attributed to the camera last seen at that USB
  identity (`known-cameras.json`), model only.
- **Email.** Linking uses single-use challenges (two hours). Resend credentials stay in the server's
  Secret Manager configuration, never in a client. The old verified address stays until the
  replacement is confirmed; logout and withdrawal remove both. Plain `telemetry status` stays offline.
  An HTTP acknowledgement or fake sender does not prove delivery. Contact details appear only in the
  authenticated support lookup, never in reports or Matrix exports.
- **What clients record.** Each public Camera call is one `call` entry (operation, surface, outcome,
  typed error, response, and only simple input values), and every PTP, evidence and SDK entry made
  during it carries its `callId` (`instrumentCameraOperations` in `core/telemetry.ts`, linked by
  AsyncLocalStorage in `core/call-context.ts`). `data` and `response` entries carry the transaction's
  `commandCode`. Requests keep only numbers the transaction already held (`requestEvidence` in
  `vendors/protocol-evidence.ts`). `RESULT_COMMANDS` in `contribute/observe.ts` reads the result
  parameter of an OK for Canon 0x9128 and Nikon 0x94FD only. Already-shared inventory facts are
  remembered by hash in `reported-facts.json` and resent when they change or after six hours.
  Snapshotting adds no USB reads. An older collector that rejects new fields makes the client drop
  them for the rest of the process. Deploy collector and Matrix support for a new field before
  clients send it; Matrix's importer is strict (`diagnosticPattern` in `review.ts`).
- **Database rules.** Statement triggers on `telemetry_events` keep `telemetry_sessions`,
  `telemetry_session_signals` and `telemetry_unknown_codes` current; reads never scan raw events. The
  SQL functions in `postgres.ts` are the one derivation of signals, used by triggers, rebuilds,
  maintenance and queries, so change them, the queries and the rebuild marker together. Startup runs
  DDL only until the objects exist (`eventsSchemaReady`, `summarySchemaReady`): a schema change must
  update those checks. Maintenance uses short transactions. Triggers never search events; a summary
  that needs a new source goes in `telemetry_unknown_code_repairs`. DeviceBusy (0x2019) and Canon
  ObjectNotReady (0xA102) are retry warnings, never errors; an OK carrying a camera result is the
  signal `response:0x2001:result-0x<result>`. Test with real Postgres, including the writer-lock and
  interrupted-upgrade test.
- **Operators.** Outpost's Telemetry app and Matrix use `/internal/api` with the operator key.
  Mutations need JSON, the operator header, no browser Origin and the exact id for deletion. Matrix
  imports every validated batch, pages through `/internal/api/matrix/page` and replaces its snapshot;
  review, withdrawal and contributor changes invalidate a running export. Metadata never becomes a
  hardware pass, and loopback IP defaults to synthetic. Deletion shares the installation API's path.
- **Lifecycle.** Identity is Unknown until GetDeviceInfo. A custom transport needs explicit telemetry
  configuration. Sony SDK bridge calls get named-operation entries with no arguments or payloads. A
  normal process exit attempts a bounded final flush; a forced exit keeps local metadata only.

### Running and deploying the collector

- **Locally:** build Slate, run Postgres 17, set `DATABASE_URL` and `TELEMETRY_PUBLIC_URL`, then
  `telemetry:start` (port 8080), `test:telemetry` and `telemetry:smoke` (`TELEMETRY_SMOKE_URL`; it
  creates and deletes only its own synthetic installation). Image:
  `docker build -f packages/slate/telemetry/Dockerfile -t darkgrade-telemetry .` from the root.
  Operator commands: `telemetry:cleanup`, `telemetry:review RECORD_ID`, `telemetry:export FILE`.
- **Limits:** 1,000 registrations a day; 16,384 batches a day per installation
  (`TELEMETRY_DAILY_BATCH_LIMIT`, Terraform `daily_batch_limit`); 30 registrations and 600 uploads a
  minute globally, 120 per installation; 100 requests a second and 32 concurrent per process; bodies at
  most 256 KiB, 1,000 entries and 16 camera contexts. Withdrawal is never blocked by a spent budget.
- **Email:** verify the sender's domain in Resend (DKIM beside, not replacing, inbound records); set
  Terraform `email_api_key` and `email_from` (locally `TELEMETRY_EMAIL_API_KEY` and
  `TELEMETRY_EMAIL_FROM`). Test enrollment with `export DARKGRADE_HOME="$(mktemp -d)"`, then
  `node packages/cli/dist/main.js telemetry opt-in`, `telemetry login you@example.com` and
  `telemetry status --email`; clean up with `telemetry logout`, `telemetry delete`.
- **`/internal`:** set a random `TELEMETRY_ADMIN_KEY` (32+ characters) and sign in as `outpost`.
- **GCP:** Terraform in `telemetry/infra` provisions Cloud Run (one resident instance, at most two) and
  single-zone Cloud SQL with backups, deletion protection, encrypted connections and alerts. Init with
  `terraform init -backend-config=bucket=BUCKET -backend-config=prefix=telemetry` on a private
  versioned bucket; supply `project_id`, `region`, `collector_image` pinned by digest, `public_url`,
  `database_password` and `admin_key` from the environment, never committed or printed. A new registry
  needs `google_artifact_registry_repository.telemetry` applied first and a linux/amd64 image pushed;
  a first default hostname uses `https://pending.invalid` until `collector_url` is known. Check
  `/health`, enrollment, opt-out, withdrawal, `/internal` and a backup restore. The manual
  `telemetry-deploy.yml` workflow updates the service over OIDC from `deploy_ref`; record its digest
  in the Terraform inputs. Production reaches Cloud SQL through its Unix socket; no Postgres port is
  ever public.

## The license and the privacy policy: one place each, never restated or linked

Restating either in a second place exposes Darkgrade to liability, because the copies drift. The
license is `LICENSE` (plus the SPDX `license` field npm requires in each `package.json`). The privacy
policy is `apps/darkgrade.com/app/components/privacy/privacy.tsx`.
- No README, docs page, `skill.md`, help text, interface string, email, code comment or this file
  restates, summarizes, names the terms of, or links to either one. That includes "on by default",
  "never collected", "anonymous", what is kept or for how long, and "each version becomes …".
- Third-party licences are not restated either: name the model or package, not its licence.
- Instructions are fine: which command or switch turns sharing off, opts out or deletes, and the
  strings the product prints.
- A change to what is collected, where it goes, why, or a control changes the policy in the same
  pull request, with its Effective date. Only an explicit user request changes the wording of either
  document: propose and wait.

## Sites, brand and metrics

**Brand.** `apps/darkgrade.com` is the source of truth, and nothing syncs its copies, so a change to
the look, wordmark, type or social images updates every row below in the same batch. The look: Public
Sans for headings and text, Fragment Mono for labels and readings; `--heading-weight: 600`,
`--lockup-weight: 500`; gold `#f5cd8a`, obsidian `#0A0A0B`, bone `#EAE6DC`, one red `#e0483e`; `--gI`
is the one knob for every gold glow.

| Where | Holds | Note |
| --- | --- | --- |
| `apps/darkgrade.com/public` | the ten brand files | source of truth |
| `apps/darkgrade.com/app/press-kit` | draws every social image live | regenerate here, never hand-edit a PNG |
| `apps/darkgrade.com/scripts/make-lockups.ts` | the wordmark in every ink | `bun run lockups`; writes all three folders |
| `apps/darkgrade.com/scripts/make-favicons.ts` | favicon.ico, PNG icons 16–512, apple-touch-icon | `bun run favicons`; into `public` and `apps/docs/assets/favicons` |
| `apps/darkgrade.com/scripts/make-motion-card.ts` | the home page's moving link card (`og:video`) and its first frame as the still | `bun run motion-card` with the dev server up; the camera, drawn by `/press-kit/turntable`, turns over a site's own card (`--card`), written to `--out`; each site keeps its own words |
| `apps/darkgrade.com/drkgrd.co/public` | copies of the brand files, its motion card | its card is drawn by `app/opengraph-image.tsx`; the motion card turns the camera over it |
| `apps/docs/assets` | copies, plus `ks_*` for kevinschaich.com | `docs.json` carries its own `fonts` and `colors` |
| `toolbench`, `voicebench`, `cambench` (separate repos) | `scripts/prerender.ts` | a satori card per route from the shared template |
| `kevinschaich.com` (separate repo) | `ks_*` cards, `public/kit/v1/brand.css`, its home page's motion card | home page mirrors drkgrd.co; its motion card turns the camera over its own `/opengraph.png` |

Social images come from `/press-kit`, which draws the home page's scene: pick the size, download the
PNG. `@kevinschaich/components/og` exports `OgCard`, both marks and the backdrop for cards drawn with
satori (register faces as `body` = Public Sans 400, `heading` = Public Sans 600 and 500, `mono` =
Fragment Mono 400). Programmatic cards (the benches, kevinschaich.com) change in their template, not
their output. A change in another repository is a pull request there; list the repositories still to
update in the darkgrade PR.

**The docs app** (`apps/docs`) reads MDX pages and `docs.json` (settings and navigation, in Mintlify's
schema). `bun run dev` serves http://localhost:3333/docs; `typecheck`, `test` and `build` are the
checks. `dev` and `build` write `.dates.json` from git for the sitemap. The assistant needs
`AWS_BEARER_TOKEN_BEDROCK` in `.env.local`; nothing else does.
- **Readers:** five products: `overview/` and `functionality/` for everyone, `studio/` for creatives,
  `ai/` for AI directors (`/docs/mcp` is the docs' own MCP server), `cli/` for hackers and `slate/` for
  developers. A Studio page never gives a terminal command, environment variable or config file.
- **A page** is `<folder>/<name>.mdx` with frontmatter `title`, a one-sentence `description` (its search
  result, `llms.txt` line and meta description), optional `sidebarTitle` and `eyebrow` (For creatives /
  For AI directors / For hackers / For developers). List it in `docs.json`, or it is missing from the
  sidebar and `llms.txt`. Link root-relative without `/docs`. Never rename or delete a shipped page:
  add a redirect. A new top-level folder goes in `outputFileTracingIncludes` in `next.config.ts`.
  Components are in `components/mdx/index.tsx`; `lower()` in `lib/content.ts` turns each into
  markdown for the `.md` pages, `llms-full.txt` and search, keeping children and dropping
  attributes, so a component with text in an attribute needs a case there. Restart the dev server
  after adding a file. Check a page as HTML, with `.md` on the end and in ⌘K search.
- **Generated pages**, never edited by hand: `slate/ptp-reference/**` (`bun run generate`, from
  Slate's PTP and vendor definitions), `functionality/*.mdx` (`bun run generate:functionality`) and
  `slate/getting_started/camera.mdx` plus `slate/reference/*.mdx`
  (`bun scripts/generate-slate-reference.ts`); the last two take `--check`. Generators never delete a
  page whose source is gone.
- **Hand-written pages** change with the code in the same PR: `studio/` with Studio's own repository,
  `ai/` with `src/runtime/mcp.ts` and Studio's tools, `cli/` with `src/cli`, `slate/` with Slate's
  source. `test:package` compiles the TypeScript in the quickstart, controls, camera-compatibility
  and ptp-ip pages. `skill.md` is hand-written: keep its frontmatter (`name`, a double-quoted
  `description`, `metadata.version`) and update it when an operation, tool, command or page changes.
- **For agents** it serves `/docs/<page>.md`, `llms.txt`, `llms-full.txt`, `search.json`, sitemap,
  `skill.md` (and `/.well-known/agent-skills/`) and the MCP server at `/docs/mcp` (search, read and
  feedback tools). The assistant is Claude Haiku on Bedrock answering only from pages it reads through
  that server; its instructions are `SYSTEM` in `app/api/assistant/route.ts`, and tests never call the
  model. Vercel environment: `AWS_BEARER_TOKEN_BEDROCK`, `AWS_REGION`, `DOCS_ASSISTANT_MODEL`,
  `DOCS_ASSISTANT_PER_MINUTE`, `NEXT_PUBLIC_DOCS_SITE_URL`, `DOCS_DIST`; keep a Vercel Firewall rate
  limit on `/docs/api/assistant`.

**The home page's picture** (`apps/darkgrade.com/app/components/home` and `scenes`) is drawn every frame
by the site's own WebGPU renderer, under a page that moves with it. What it costs is measured, never
judged by eye: `bun run bench` against production builds of the two things compared, each at least
three times and in turn (CPU time on one build swings by half with the cores a run lands on), and
`bun run bench -- --stills` / `--same` to show the picture is the same to the pixel.
- **The page under the picture.** Every style the picture sets on the page each frame goes through
  `setWhenChanged` (home.tsx), which remembers what it set; nothing is read back from the page, and
  nothing that cannot be seen is moved. `watch` (motion.ts) reads where things are only in the frame
  after a scroll, a resize or a new layout, never every frame.
- **Layers.** What is fixed over the picture is a compositor layer of its own (`own-layer`, home.css),
  so the browser does not regroup and repaint it as the page scrolls: that repainting is what made
  the header and the stages flicker. Name `opacity`, not `transform`, which snaps boxes to whole
  pixels. Do not give one to the rising words (`[data-rise]`), the closing words, the first cut's
  playhead or anything holding a blurred backdrop: each was tried and moves pixels (by a fraction of
  a pixel, or by resampling under the laptop's tilt), and the header gives its layer up while the
  closing words show for the same reason.
- **Draw calls and passes.** A scene's draw calls are recorded once (`Painter.record`, a render bundle
  for each layer) and run again while the same drawings are drawn in the same order; a matrix keeps
  its place in the array sent to the GPU so they can be. The GPU's process pays for every render
  pass, whatever is drawn in it (the light's ten were a third of its work at a held chapter): before
  adding one, draw into two targets in a pass that is already there, as the light's streak and glow are.
- **Memory.** A texture that is cleared when its pass begins and thrown away when it ends (the
  four-sample colour and depth) is made with `TRANSIENT_ATTACHMENT`.
- **Tried, and not to be tried again without a new idea:** keeping the light's passes to the tiles
  light can reach (the dust lights every tile a little, and working out a bound on it for each tile
  costs the GPU three times what the pass it would shorten does); the timeline without its backdrop
  blur (the words that pass under it show through); an opaque canvas; the dust in a compute pass, as
  octagons, or its discs at half size.

**drkgrd.co** (`apps/darkgrade.com/drkgrd.co`) is the short address; it sends visitors to darkgrade.com.

**Docs and crawlers.** darkgrade.com/docs is `apps/docs`, our Next.js app (Vercel project `docs`, from
`main`, reached through the rewrites in `apps/darkgrade.com/vercel.json`), with its own
`/docs/robots.txt`, sitemap, `llms.txt` and MCP server (the docs app, above). Crawlers read only the
root `robots.txt` (`apps/darkgrade.com/app/robots.txt/route.ts`): keep its Content-Signal equal to the
docs' and its sitemap list complete. There is no public HTTP API, so no OpenAPI document or API catalog.

**Metrics.** Everything we publish reports to the one PostHog project through `ph.darkgrade.com`, never
a PostHog host directly. A Next app reads `NEXT_PUBLIC_POSTHOG_KEY` and `NEXT_PUBLIC_POSTHOG_HOST` in
`instrumentation-client` (copy `apps/darkgrade.com/instrumentation-client.js`: `defaults: '2025-11-30'`,
autocapture on, session recording, surveys and dead clicks off); the values live in Vercel. A static
page carries the public write-only `phc_` key and host inline. Never put a `phx_` API key in a client.
