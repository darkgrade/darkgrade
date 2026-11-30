# Protocol traces and recordings

Contributor tooling for capturing a camera's PTP exchanges as replayable evidence. Applications don't need any of this.

## Collecting replay evidence over USB

Construct `USBTransport(logger, { maxBulkReadBytes: 16384 })` from `@darkgrade/slate/protocol`, or pass the same option
to `TransportFactory.createUSBTransport()`, while recording Linux usbmon traffic.
The transport reassembles complete PTP containers across these smaller reads;
ordinary connections retain their existing transfer sizes. The bounded
`bench:probe` uses this setting automatically.

This addresses captures whose IN completion has a nonzero transfer length but
`flag_data='D'` and no payload. Linux's
[`mon_bin_get_data`](https://github.com/torvalds/linux/blob/master/drivers/usb/mon/mon_bin.c)
cannot copy IOMMU-coalesced scatter/gather buffers. Its
[`usbfs` submission path](https://github.com/torvalds/linux/blob/master/drivers/usb/core/devio.c)
uses 16 KiB segments and avoids scatter/gather for a one-segment transfer.
This makes new captures possible; it cannot recover bytes absent from an old trace.
Check the resulting capture for complete command, data and response phases before
importing it as camera evidence.

For a reusable protocol snapshot, explicitly run `bun run bench:profile --camera
VID:PID --output /absolute/new-file.json` from this package. Acquire the bench's
camera lease first and release it afterwards. This opens a standard session,
reads DeviceInfo and advertised numeric control descriptors, and closes the
session; it never starts recording, and takes a photo only with `--take-photo` (which needs
`--initialize` and `--autofocus true|false`): that still is `Camera.takePhoto` with destination
`computer`, the card file's bytes kept with the profile. Use `--serial` when a USB
model is ambiguous. Defaults are 128 properties and a 60-second collection bound.

`--initialize` uses the vendor session and polls its property/event state. Sony
initialization skips host-priority and save-destination changes. Canon enters and
leaves remote/event mode. `--live-view` additionally opts into live-view activation
and requires initialization; disconnect performs the library's normal cleanup.
Automatic USB resets are disabled: the caller's leased bench workflow owns recovery.

The `darkgrade.ptp-trace/v1` JSON contains complete request/response exchanges,
per-check outcomes, revision and firmware. DeviceInfo serial bytes are removed.
Authentication, media, private text and opaque payloads are omitted and marked;
they must not be replayed as complete exchanges. Safe Canon event records and
Sony numeric descriptors are retained separately as `observations`, preserving
their original bytes for explicitly scoped derived profiles. Sony `0x9202`
capability-list framing is checked against libgphoto2's
`ptp_sony_get_vendorpropcodes` before retention. The file is created privately and
never overwrites an existing capture. Opening an application does not invoke this
hardware command.


## Private encrypted recording bundles

The bench profile workflow writes version 2 bundles when `--recording-directory` is requested. Supply `DARKGRADE_RECORDING_KEY` (canonical base64 for 32 random bytes) and `DARKGRADE_RECORDING_KEY_ID` through the host's secret store. Programmatic callers can pass `{ id, key }` as the fourth argument to `createRecordingBundle`. No key is generated beside the data, and missing keys fail before recording starts. Preserve old keys while their recordings are retained.

Payloads, journal records, provenance and the final trace use AES-256-GCM with independent nonces and bundle/file associated data. The public manifest contains key ID, bundle ID, state and ciphertext hashes, without camera/contributor identity. The encrypted metadata authenticates provenance and file references. This detects tampering for a holder of the decryption key; it is not a public author-attestation signature.

An initial incomplete manifest and fsynced append journal exist before camera operations begin. Blob files are atomically installed and synced before their journal entry. Completion atomically replaces the manifest only after all writes settle. A crash can lose queued/in-flight entries; the inspector recovers committed rows and always labels an unfinished bundle incomplete. It does not extract plaintext onto disk. Data and journal bounds leave room inside the 512 MiB archive limit.

`bench:inspect-recording DIRECTORY NEW_SUMMARY` reads the injected key; `inspectRecording(directory, { [keyId]: keyBytes })` accepts a key ring. Existing version 1 recordings remain readable. Archivers must support the v2 manifest/ciphertext file index before this writer is deployed into an older archive pipeline; do not convert it to plaintext as a compatibility workaround. The existing Matrix archive validator currently accepts v1 and will reject v2 until that consumer is upgraded. These changes do not automatically enable full recordings or send them through metadata contributions.
