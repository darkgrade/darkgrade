# <a href="https://darkgrade.com" target="_blank"><picture><source media="(prefers-color-scheme: dark)" srcset="../../apps/darkgrade.com/public/darkgrade_combo_dark.svg"><img style="height:30px;" src="../../apps/darkgrade.com/public/darkgrade_combo_light.svg"></picture></a>

Darkgrade Slate package

[darkgrade.com/docs](https://darkgrade.com/docs)

## The Camera API

One `Camera` works the same on every camera that supports an operation. There are no
vendor-named methods: Slate picks the Sony, Canon, Nikon or standard PTP driver when it connects.

```typescript
import { Camera, CameraRefusedError } from '@darkgrade/slate'

const camera = new Camera()
await camera.connect()
try {
    const { controls, operations, lens } = await camera.getCapabilities()
    console.log(controls.whiteBalance?.allowedValues, lens?.focalLengthMillimetres)

    // Each typed setter writes once and resolves to the value the camera read back.
    console.log(await camera.setShutterSpeed('1/250'))
    try {
        await camera.setWhiteBalance('Daylight')
    } catch (error) {
        if (!(error instanceof CameraRefusedError)) throw error // not offered now; nothing changed
    }

    if (operations?.setFocusPoint?.supported) await camera.setFocusPoint(0.5, 0.4)
    const photo = await camera.takePhoto({ destination: 'card' })
    console.log(photo.name, photo.mediaId)
} finally {
    await camera.disconnect()
}
```

- **Operations:** `Camera.discover()`, `connect()`, `disconnect()`, `recover()`, `getInfo()`;
  `getCapabilities()`, `setControl(id, value)`; `autofocus()`, `setFocusPoint(x, y)`,
  `resetFocusPoint()`, `nudgeFocus()`; `zoomTo()`, `startZoom()`, `stopZoom()`;
  `takePhoto({ destination: 'card' | 'computer' })`, `getLiveViewFrame()`; `startRecording()`,
  `stopRecording()`, `getRecordingState()`; `getCardStatus()`, `listMedia()`, `getMediaPreview()`,
  `downloadMedia()`; `getBattery()`, `setClock()`; `on`/`off('settingsChanged' | 'mediaAdded')`.
- **Settings:** 30, each with a typed getter and setter (`setIso()`, `setWhiteBalance()` …) and one
  canonical spelling on every brand. Search aliases (`shutter angle`, `picture control`) resolve
  through `resolveCameraControl` in the browser-safe `@darkgrade/slate/controls`.
- **Errors:** `CameraUnsupportedError` (can't now, nothing sent), `CameraRefusedError` (the camera
  said no, nothing changed), `CameraOutcomeUnknownError` (sent but unconfirmed, never resent).
- **Surfaces:** every operation is also an MCP tool (`camera_take_photo`, from
  `@darkgrade/slate/runtime/mcp`) and a command (`darkgrade camera take-photo`), generated from one
  table, `src/runtime/camera-operations.ts`, by `scripts/generate-camera-operations.ts`.
- **Protocol access:** raw PTP, registries and vendor drivers are on `protocolSession(camera)` from
  the unsupported `@darkgrade/slate/protocol` entry.

## How it is organised

- `src/camera/index.ts`: `Camera` checks arguments and support, queues writes and maps failures to
  the three errors. It never asks which brand it has.
- `src/camera/driver.ts`: `CameraSession`, the one session contract every driver serves.
- `src/vendors/<brand>`: each brand's protocol, codes and quirks. An operation that needs another
  mode holds it with the driver's `withMode(required, action)`, built on `holdModes` in
  `src/vendors/generic/body-mode.ts`, and every change is put back afterwards.
- No vendor SDK on USB. USB and PTP/IP are Slate's own PTP. Sony's Wi-Fi remote is reached only
  through a bridge executable you install with Sony's SDK (`createSonySdkBridge` on `/protocol`);
  no SDK file is in this repository or the package, and `check:guards` enforces it.

[Architecture](docs/architecture.html) draws the layers; [camera controls](docs/camera-controls.md)
is the settings contract.

## Telemetry

Node hosts use `@darkgrade/slate/telemetry/settings`; browser and custom hosts use
`@darkgrade/slate/telemetry`. Each public `Camera` call is one `call` entry with a `callId`, and the
protocol entries made during it carry that `callId`; responses name the command they answer
(`commandCode`). The collector is `@darkgrade/slate/telemetry/server`, with `/telemetry/postgres`
for its database; see [telemetry deployment](telemetry/README.md) and [diagnostics](docs/contribute.md).
The [privacy policy](https://darkgrade.com/privacy) says what is collected and why.

`runDarkgradeCli` from `@darkgrade/slate/cli` is the `darkgrade` command's runner; `packages/cli`
is the thin executable.

## Video shoots

`VideoTake` runs multi-camera takes with verified original transfer ([video shooting](docs/video-shooting.md)).
For a single clip, `camera.startRecording()` and `camera.stopRecording()` are enough.

## Development

`bun run test:package` builds the package and checks its ESM and CommonJS entries, strict consumer
types and the TypeScript examples in this README and the docs, without hardware. Capturing protocol
traces for new cameras is in [protocol recordings](docs/protocol-recordings.md).
