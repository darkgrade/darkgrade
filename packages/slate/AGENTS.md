# Slate

Read the root [`AGENTS.md`](../../AGENTS.md) first: its rules apply here too, and this file only adds
to them.

Notes for work inside `packages/slate`. The repository-wide rules are in the root `AGENTS.md`;
telemetry and collector rules are in `packages/slate/src/telemetry/AGENTS.md`.

## Where things live

The telemetry server lives in `src/telemetry/server`, exported through
`@darkgrade/slate/telemetry/server`; `/telemetry/postgres` alone needs the optional database
driver. Deployment assets are in `telemetry/`, and server tests in `tests/telemetry` run
with `test:telemetry` or the full suite. Do not create another telemetry app or package.

Diagnostics live in `packages/slate/src/contribute` and are exported as
`@darkgrade/slate/telemetry` and `/telemetry/{application,batch,protocol,schema,settings,installation-store}`
(the `/contribute/*` aliases and the v1 `createContributions` client were removed on 2026-11-26).
Use `@contribute/*` for imports inside Slate. Node settings stay separate from browser clients.
The Node diagnostics tests live in `packages/slate/tests/contribute` and run in Slate's full
test suite or with `bun run --cwd packages/slate test:contribute`.

The shared camera runtime (operation ordering, leases, the common MCP tools) lives in
`packages/slate/src/runtime` and is imported as `@darkgrade/slate/runtime` (`/browser`, `/mcp`,
`/ownership`). There is no `packages/runtime`: put new camera code in Slate. Its tests run under
Bun (`bun run --cwd packages/slate test:runtime`, which builds first) because they check package
resolution with Bun's bundler; Vitest excludes `tests/runtime`. Hosts that load it by path
(Test Bench) use `packages/slate/src/runtime/index.ts` and `mcp.ts`. A host hands the runtime its
Camera (`CameraProvider.camera(id)`, with `discover`, `assertAllowed` and optional `saveFile` and
`benchmark`) and the runtime runs every operation through that Camera; HTTP hosts serve
`POST /api/cameras/<id>/operations/<name>`, `/api/cameras/discover` and
`/api/cameras/<id>/benchmark`. Hosts keep no vendor tables and no tool list of their own.
DeviceInfo carries numeric lists as `operationsSupportedRaw`, `eventsSupportedRaw` and
`devicePropertiesSupported`; there is no `operationsSupported` or `devicePropertiesSupportedRaw`.
Two recoveries read fields that do not exist and their tests faked them. Build test replies with
the real codec.

## Tests and the attached camera

Release CI belongs in the Matrix application on Outpost. Simulation and physical
qualification share that app's tracked workflow; hardware goes through Fleet Bench's
native Test Bench job against the exact PR commit. Do not add another standalone
Matrix worker or a copied engine. Inspect the existing Matrix, Fleet and Test Bench
paths before changing a gate. Preserve current-head checks, first-attempt failures,
native camera leases, cleanup receipts and the existing `matrix/*` check names.
An infrastructure error is not a camera regression, and a skipped camera is not a pass.
Hardware qualification loads the pinned source entries; distribution and type checks stay in
GitHub CI. Retain staging logs with the receipt and reinstall discarded dependencies when
resuming partial qualification.
Per-capture RAW fixtures must reuse Slate's existing photo-mode capture and restoration
scope, rather than pre-writing a photo-only control from a movie-mode inventory. Refuse
before the shutter if idle cannot be confirmed, and verify the returned original's bytes.

To check the public API on real cameras, run `bun run --cwd packages/slate camera:api-check`
(every attached Sony, Canon and Nikon, in parallel; `-- --only canon` for one brand). It calls every
public `Camera` method once through the library: connect, info, capabilities, events, every typed
setting (write another advertised choice, then restore the original with `setControl`), focus, zoom,
live view, a photo to the card with list, preview and download, a short recording, battery, clock,
`recover` and reconnect. Each step is `pass`, `unsupported` (and `getCapabilities` agrees),
`read-only` or `fail`; a step advertised as supported that answers unsupported is a `fail`. Results
go to `/tmp/camera-api-check.json`, one entry per camera, and `camera:parity` reads it to list what
each vendor is missing against Sony, Studio's gaps first. A run takes 1–2 minutes a camera: run it
once, fix, re-run only the affected brand, and run no other suite meanwhile. Close Studio first. It
adds one photo and one clip per camera and restores every setting; never format or delete card
contents. Results depend on the body's mode and lens, so record them with the result (a Canon EOS
R6 Mark III with its lever at Movie takes no stills over USB).

`bun run --cwd packages/slate test` never opens a camera: hardware tests run only with
`SLATE_HARDWARE_TESTS=1`, and without it native USB enumeration reports no devices
(`tests/setup/`). Anything that opens a USB camera runs under the shared lease:
`bun run --cwd packages/slate camera:lease -- <command>` waits for exclusive use across every
checkout and worktree (`~/.darkgrade/leases`), stops the macOS camera daemons while it runs, sets
the variable and always releases. `check:guards` (in `test` and
`test:package`) is strict: it fails on any vendor-named main-entry export or Camera member (raw
access is `protocolSession(camera)` from `@darkgrade/slate/protocol`), on a file whose
`any`/`as never`/`as unknown as` count differs from its budget (lower it with `-- --update`), and
on a Camera method missing from the generated operation list, without a doc comment, or a list
that is out of date. The MCP tools (`src/runtime/mcp.ts`) and `darkgrade camera <command>`s
(`src/cli/commands.ts`) are generated from Camera's signatures and doc comments
(`scripts/generate-camera-operations.ts`, committed as `src/runtime/camera-operations.ts`, since
Matrix and the bench CI build `src` alone; refresh it with `generate:operations`) through
`src/runtime/operations.ts`: document a method's inputs on Camera, never add a tool by hand.

Names come from `src/camera/vocabulary.ts` (root `AGENTS.md`, One vocabulary): look a new name's words up
with `findCameraTerm` first and extend the existing term's aliases rather than adding a method, hook,
tool or command. `check:guards` enforces it for Camera methods, `CameraSession` members, MCP tools and
CLI commands; MCP descriptions, CLI suggestions for an unknown command and the docs' vocabulary page
(`generate:operations` writes it) all read the same table.

## Driver invariants

No vendor SDK in Slate or for USB (root `AGENTS.md`, Vendor SDKs): `transport/usb`, `transport/ip`,
`ptp` and the native drivers in `vendors` never import `vendors/sony/sdk-*` or `transport/sony-remote`,
and no SDK file is tracked; `check:guards` enforces both, with no allowlisted import. A transport
names its own connection (`connectionKind()`; the SDK transport says `wifi`), so native code never asks
which transport it has. `SonyWifiCamera` has no USB connect: USB is native PTP only.
The Camera façade must open USB through the driver's existing `connectTransport` lifecycle.
Opening the raw transport bypasses event subscription, channel reset and per-connection
diagnostic/identity cleanup. Test disconnect/connect and recover/connect on the same Camera,
not only fresh objects. Nikon control writes refresh the requested descriptor and its live
mode/availability guards; do not reread unrelated descriptors or admit writes from a cache.
Studio preserves last observations after a failed refresh with choices disabled, clears them
on disconnect, and replaces them only after a successful inventory.
`setControl()` returns confirmed observations; consumers display those values instead of
optimistically applying requests or repeating admission/readback in each host. Shutter speed
is the public control name; exposure time and shutter angle resolve to it as search aliases.
Recording transitions use existing vendor state observations and the shared host queue;
missing telemetry never proves idle. Confirmation polls reads, never replays a command.
Keep Stop available and preserve the connection/mode if stopping cannot be confirmed.
On Nikon reconnect, a fresh recording observation preserves the known interrupted PTP
session. Closing that session first restores photo/application modes and can make Stop
hang. Reuse the existing recording-status parser; unreadable or unknown ownership must
preserve the session and report an error rather than closing it or inventing its id.
Nikon still captures need a bounded readout allowance after a 30-second exposure.
Poll readiness without replaying the release, and test delayed completion before RAW
or photo/movie mode restoration rather than asserting success at the shutter response.
Sony native movie states 2 and 3 mean recording failure and interval-recording waiting,
not starting/stopping or idle. Card-present status does not prove free movie capacity.
Interpret a readable zero remaining-movie-time only in an observed recognized movie
mode or during recording; Sony's virtual PTP storage byte capacity is not card free space.
Recording preparation uses advertised generic mode controls, keeps the original mode,
and restores only after confirmed idle. Never format or delete existing footage to
make tests green; owned test artifacts require complete verified backups and exact targets.
Sony's shipped exposure-mode sample admits bounded idempotent reconciliation. Explicit
mode preparation allows one extra mode selection only after typed confirmation failure
and fresh idle, unchanged old mode, writable status and advertised choices. Generic control
writes and Record/Stop/capture remain single-attempt. Unknown outcomes and transport errors
never admit reconciliation; retain the first failure and require observed equality.
Detach discarded driver telemetry before constructing its replacement. Internal transport
lifecycle helpers must stay absent from packed public declarations.

## Bench findings

Sony originals over 4 GiB (2026-11-14): ObjectInfo reports 0xffffffff. Support is read from
DeviceInfo `operationsSupportedRaw` (there is no `operationsSupported` field; a test that fakes
one proves nothing). The bench FX2 advertises GetObjectPropDesc but answers 0x2005; its size
comes from GetObjectPropList for the exact handle and ObjectSize, typed UINT64. A 5,101,088,166
byte FX2 original was sized, transferred, collected and fully decoded. The a6700 splits at 4 GB.
EOS R6 Mark III with its lever at Movie cannot be put in still mode over PTP: Canon's SDK
reference (6.9.5) requires the hardware in still position, and on firmware 1.0.1 every tried
route left FixedMovie at 1 (MovieSelectSwitchOff, writing 0xd1c2, remote modes 0x11/0x15, AE
mode writes under dial override). Do not spend more bench time on it without new information.
Focus refusals say what the body reported: a Sony focus timeout includes the last focus status
and a Canon refusal names the SDK reason. Sony bodies in movie mode stayed at UNLOCK on a
half-press in bench tests, so focus confirmation was never obtained there.

Public API hardware check (darkgrade01, 2026-11-25: a6700 2.00, Z5 II V1.00, R8 Mark II 3-1.0.0, USB).
What a focus point changes (focus area, Sony subject detection, Nikon AF-area mode) is kept per body by
serial number (`vendors/generic/body-mode.ts`) and put back by resetFocusPoint and disconnect,
also from a later Camera on the same body (Test Bench opens one per idle period), only where the body
still shows Slate's value. A Z5 II in auto-area AF accepts ChangeAfArea and shows its frame at (0, 0):
Slate switches an advertised FocusMeteringMode (0x501C, libgphoto2's Nikon values) to Single-point, or
refuses from LiveViewObject afModeState 2 when the body has none (the Z5 II does not advertise 0x501C;
its own AF-area property and values are not known here). Right after power-on the Z5 II refused
StartLiveView and the clearing release with HardwareError while WarningStatus stayed 1: that is "not
ready yet", a refusal. The release is never repeated; live view then sends only StartLiveView again (after
1, 2, 4, then every 8 s, 90 s in all: the gate's cold Z5 II on 07a2f28 was asked 50 s after power-on) and
gives the same refusal if the body is still not ready. FNumber 0 then is no aperture. 0xD061 value 5 is AF-A. Shutter
choices are named in Slate's spelling on every vendor; a write sends the camera's own choice. ISO BMFF
atoms of size 0 and 1 are legal (R8 Mark II MP4s). A name table's missing word is unrecognized, not a choice.
The full sweep the same day: the Sony card index answers oldest first, at most 1000 contents a
query, so it is paged (2 s overlap, merged by content id); newest-first follows the camera's own
numbering (DCF folder and file number, Sony content id), never its clock (a Z5 II's had reset to
2025) nor the object handle (a Nikon handle's top byte is the file type: JPG 0x29…, MOV 0x59…, so a
Z6 III's new NEF listed below older files; names outside DCF are merged in by capture time); a Sony computer photo
is the card file, not the reduced 0xFFFFC001 host copy; a Z5 II answers the standard InitiateCapture
with GeneralError, so a Nikon with 0x9207 focuses through it (OutOfFocus is a refusal); card slots
are numbered in GetStorageIDs order (Canon's SD is 0x0002 on a one-slot R8 Mark II). EOS setClock
writes UTCTime 0xD17C as libgphoto2 does; it has not run on hardware yet, so safe-probe it on the
bench before claiming Canon clock support.
The darkgrade01 acceptance run the same day (Test Bench 31bbe67): a Z5 II in AF-A uses auto-area with no
AF-area setting, so getCapabilities judges setFocusPoint from a running live view's afModeState, as the call
does, and leaves it unreported while live view is off rather than starting it. Sony zoomTo (rewritten after
the a6700 + E PZ 16-50mm II landed 20 to 28 for 25, fw 2.00, traces df92ae65…057ebf9b): ZoomDistance 0xD00B
is whole millimetres (whatever its descriptor says), changes every 160–250 ms and trails the lens about
0.25 s; speed 1 is 12–13 mm/s (about 20 near tele) and coasts 2–4 mm after the stop, speed 4 35–55 mm/s and
7–9 mm. So a movement stops on an estimate (`vendors/sony/zoom-motion.ts`: the newest reading carried
forward by the measured rate over the lag, plus the coast; dead reckoning before the first change), learns
the coast and lag per lens, speed and way from each landing, ends with slow movements from one side (a lens
past the target backs off and comes again), accepts ±1 mm and, after six movements, fails with
CameraOutcomeUnknownError naming where it is. A stopped-before-it-showed movement must hold its reading
800 ms before it counts as unmoved. Slate 86e6e9c's exact 35 and 23 were not precision: its zoomTo 23 started
at 23 (it returned in 498 ms) and its 35 was settled on two equal reads 60 ms apart, which the 160–250 ms
update cadence makes the value at the stop. The a6700 also lists Camera Remote SDK ZoomPositionSetting
(0xE040, SDK 700, writable, 0) and ZoomPositionCurrentValue (0xE041, 5180, enabled flag 2): an absolute
lens-position zoom not tried on hardware, so not used. 23 ms after Auto to Manual the
a6700 still showed Auto's shutter and aperture read-only: a Sony exposure mode resolves once the settings it
hands over are writable (at most 1.5 s, re-read on SDIE_DevicePropChanged). Back from Movie Manual to Manual
the a6700 showed them writable, read-only again about 100 ms later, then writable: a Sony photo/video switch
resolves once they have stayed writable on every read for 400 ms (at most 3 s). A value the camera does not
offer is refused (CameraRefusedError) before writability is judged, so the same input gets the same answer
while a control is read-only for a moment; an offered value on a read-only control is CameraUnsupportedError.
Sony focus waits latch AF_S_FOCUSED/AF_C_FOCUSED (0x02/0x06, "[AF-C] Focused State" in Sony's FocusIndication
table): an inventory read in flight that still says AF_C_TRACKING (0x05) no longer takes back an SDIE_AFStatus
that reported focus.
darkgrade02 the same day (FX2 1.01, R6 Mark III 3-1.0.1, Z6 III V2.00): Camera.discover lists PTP
interfaces from USB descriptors without opening them, so a body already open in the process (or
claimed elsewhere) is still listed, without its strings. The FX2 pads its live-view JPEG with 0xFF
to a multiple of 512 bytes, and the R6 Mark III its GetThumb with zeros and a 12-byte trailer: a
picture (live view or preview) is returned through the end marker its segments and scan lead to, and
one without it is read once more (live view) or reported, never returned. After a download a Sony
body stays in content-transfer mode and answers card-index reads (list, preview) with
CameraStatusError 0xA106: they leave it first. The FX2's card index is ordered by its clock, which
was set back during the session: lookups take only contents numbered above the last one, reading
the whole index once when the time window shows none. Colour temperature 0 (any vendor), and an unnamed
value that is disabled or has nothing to choose (FX2 drive mode 0x0 in movie mode, a Nikon's f/0), do
not apply: `withoutInapplicableValues` (`camera/controls.ts`, on PTP and Sony SDK observations alike)
reports them `enabled: false` with no `value` and no choices, the raw reading in `unrecognized.value`,
and the getter answers CameraUnsupportedError (the FX2 in Auto reported "0", which failed the bench's
spelling check); the R6 Mark III offers movie
sound 0 and 1, and its clip at 0 has audio, so 0 is On there.

Canon sessions send advertised KeepDeviceOn automatically every ten seconds through the
existing serialized event loop. Camera({keepAlive:false}) disables this session heartbeat;
no saved body power setting is rewritten. Explicit KeepDeviceOn rejects non-OK responses.
Nikon USB reference Z5_2UsbMtpE_01 §2.2 says PC connection disables meter auto-off already.
Its §11.7.5 documents one release command to clear a recoverable WarningStatus bit-0
sequence error. Slate retries live-view startup once only after that exact warning,
idle movie/buffer state, advertised operations and fresh clearing readback. Other
hardware errors remain errors. SDK documents stay private; attribution in the workspace
camera-keepalive-2026-11-13 report must remain. Physical user actions can race warning
reads; recovery may release a shutter if someone clears the warning first.

Canon movie workflows prepare a camera-advertised card destination before movie selection,
restoring prior host routing after safe cleanup. This follows the Canon EDSDK sample and
libgphoto2 card-target enumeration; it is not proof of the R8 Mark II failure's root cause.
Numeric Canon property-write telemetry retains intent, transaction and response separately
from observed state. Deploy the matching collector and Matrix contract before rolling out
this Slate candidate. Preserve real versus simulated evidence.
A Z5 II nudge in AF-A (acceptance, 2026-11-25) drove the lens to its end stop: MfDrive answered OK and
DeviceReady then MfDriveStepEnd (0xA00C). That is a completed nudge, `{ atLimit: true }`, as is 0xA00C
straight from MfDrive (already at that end); the AF-S hint goes only with InvalidStatus (0xA004).
Sony takePhoto to the card, on a body whose DeviceInfo advertises SDIE_ContentInfoListChanged
(0xC234), waits for that announcement and then reads SDIO_GetContentInfoList (0x923C) for the new
file; no announcement in time is CameraOutcomeUnknownError, and the card is never scanned instead.
From a movie program it selects that program's photo counterpart, or the first advertised still
mode when there is none (Movie Flexible Exposure became Program Auto on the FX2), and puts the movie
program back afterwards (`withSonyPhotoMode`, `vendors/sony/photo-mode.ts`). In a dim room that
Program Auto chose 10" at ISO 1250 (darkgrade02 FX2, Matrix CI 929eafe3, DSC00245.JPG), and with
the long-exposure noise-reduction dark frame the image came after the fixed 15 s wait, so every
restoration ran while the body was still exposing. captureImage now reads ShutterSpeed with S1
held and waits 15 s plus twice that exposure; Bulb or an unreadable value keeps 15 s, and the
timeout names the wait it used. A Sony stopZoom after a zoom Slate started resolves once the focal
length holds still (the lens coasts on and ZoomDistance trails it by up to 0.4 s).

## Protocol traces

For a usbmon capture, construct `USBTransport(logger, { maxBulkReadBytes: 16384 })` (or pass the
option to `TransportFactory.createUSBTransport()`): Linux usbmon cannot copy IOMMU-coalesced
scatter/gather buffers, and 16 KiB reads avoid them. The transport reassembles full containers;
`bench:probe` sets it automatically. It cannot recover bytes missing from an old trace, so check
a capture has command, data and response phases before importing it as evidence.
`bun run bench:profile --camera VID:PID --output /absolute/new-file.json` (under the camera lease)
writes a `darkgrade.ptp-trace/v1` profile: DeviceInfo and up to 128 numeric control descriptors in
60 s, serial removed, private payloads omitted and marked, never overwriting a file. `--initialize`
uses the vendor session, `--live-view` needs it, `--take-photo` needs it and `--autofocus
true|false`, and `--serial` picks among identical models. Automatic USB resets are off: the leased
bench workflow owns recovery.

## Private camera recordings

`recordFullTransport` wraps the chosen transport before Camera construction and records all
sent/received bytes, events, operation timing and failures. It does not open another session.
`createRecordingBundle` requires an external 32-byte AES key/key ID (or injected
DARKGRADE_RECORDING_KEY base64 plus DARKGRADE_RECORDING_KEY_ID) and writes v2 encrypted
blobs, encrypted provenance, a durable journal and an initial incomplete manifest.
Never store the key in a recording bundle. Inspection can recover interrupted durable
entries without plaintext extraction and always reports those runs incomplete;
storage loss invalidates completeness without preventing camera cleanup. Full traces can contain
private image/identity metadata. Never commit the blobs or publish them through Matrix.

Use the existing `bench:profile` command with `--recording-directory NEW_DIRECTORY` for an
explicit recording. `--initialize --take-photo --autofocus true|false --live-view` requests a still
and live frame as well as the profile; this writes a photo and requires normal bench ownership.
The profile output stays sanitized. The private recording stays separate and requires independent
media decoding before asserting image validity. A complete recording can include failed operations:
completeness describes preservation of evidence, not camera compatibility. Never run on page open.
Outpost's private recording utility archives/restores these bundles through the existing Drive
connector. Keep contributor/source attribution attached, and do not infer a lender or person.

## Fuzz checks

Run `bun run --cwd packages/slate test:fuzz` for reproducible PTP input mutation checks.
The fixed seed `0x4d415452` covers standard/Sony descriptors and Canon/Nikon event records,
including truncated views into larger buffers, invalid offsets and string length boundaries.
These synthetic parser checks neither contact hardware nor certify model support. Matrix keeps
independent copies of the wire seeds in its fixed candidate harness so driver changes cannot
silently weaken their own regression gate.

## Recorded exceptions

The rules in the root `AGENTS.md` have these recorded exceptions. Exposure settings read and write
canonical names, except:

- Canon's AE mode, metering and compensation are plain UINT16 codecs, so their canonical tables
  live in `src/vendors/canon/control-properties.ts` (from libgphoto2 and EDSDK) rather than in
  `createEnumCodec` names; moving them would change the numeric codes `exposureProgram`, recording
  preparation and Studio compare. Only simulated Canon replies cover them.
- `exposureProgram` stays a public control carrying the camera's own shooting-mode word until
  photoVideoMode replaces its consumers; until then `exposure program` resolves to it by name
  rather than as an alias of `exposureMode`.
- A ranged property keeps a range behind a canonical name only when the name is an exact number
  on its wire scale (ExposureIndex and NikonMovieISO: `ISO 800` is 800; FNumber and
  NikonMovieFNumber: `f/2.8` is 280). Off-step or out-of-range writes are refused, never rounded;
  other ranged canonical controls stay read-only.
- Canon's 0x0000, 0xffff and 0x00b0 apertures read as `Auto`, which Slate never offers or writes.
  Aperture input takes exact spellings only (`F4.0` is `f/4`; `f/2.83` is refused).
- Sony ISO switches gain mode to make itself writable (see the root `AGENTS.md`).
- The Sony SDK session writes a setting once and polls the canonical readback, so an ignored
  write is a `CameraConfirmationError`.

