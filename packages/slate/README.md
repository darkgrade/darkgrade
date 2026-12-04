# <a href="https://darkgrade.com" target="_blank"><picture><source media="(prefers-color-scheme: dark)" srcset="../../apps/darkgrade.com/public/darkgrade_combo_dark.svg"><img alt="Darkgrade" height="30" style="height:30px;" src="../../apps/darkgrade.com/public/darkgrade_combo_light.svg"></picture></a>

**Darkgrade Slate (`@darkgrade/slate`) is a TypeScript library that controls Sony, Canon and Nikon
cameras over PTP, on USB or PTP/IP, with no manufacturer SDK to install.**

Plug in a camera and change its settings, focus, take photos, read live view, record video and pull
files off the card, with the same code for every brand. Slate works with
[Sony, Canon and Nikon cameras](https://darkgrade.com/docs/slate/getting_started/camera-compatibility)
and is the library the other three Darkgrade products are built on:
[Studio](https://darkgrade.com/docs/studio) (a Mac app, for creatives),
[MCP](https://darkgrade.com/docs/ai) (camera tools for Claude and Cursor, for AI directors) and the
[CLI](https://darkgrade.com/docs/cli) (the `darkgrade` command, for hackers).
Slate was previously called Link (`@darkgrade/link`).

[Docs](https://darkgrade.com/docs/slate) ·
[Will it work on my camera?](https://darkgrade.com/docs/slate/getting_started/camera-compatibility) ·
[Quickstart](https://darkgrade.com/docs/slate/getting_started/quickstart) ·
[Discord](https://discord.gg/fbDbdJv9dX)

```typescript
import { Camera } from '@darkgrade/slate'

const camera = new Camera()
await camera.connect() // finds the camera on USB and picks its driver
try {
    console.log(await camera.setShutterSpeed('1/250')) // the value the camera read back
    await camera.setIso('ISO 800')
    const photo = await camera.takePhoto({ destination: 'computer' })
    fs.writeFileSync(photo.name, photo.data) // DSC01234.JPG, also saved on the card
} finally {
    await camera.disconnect()
}
```

Or try it from a terminal, with the camera plugged in:

```sh
npx darkgrade cameras                    # what is attached
npx darkgrade camera get-capabilities    # every setting and what it can be set to now
npx darkgrade camera take-photo
```

> **Alpha.** The API may still change. `@darkgrade/slate` is not on npm yet: see
> [Use it today](#use-it-today). The `darkgrade` command is published.

## Will it work on my camera?

Search the [camera compatibility page](https://darkgrade.com/docs/slate/getting_started/camera-compatibility)
for your model. The page also shows what each brand supports, side by side.

A camera that isn't listed may still work: a Sony, Canon or Nikon gets its brand's driver, every other
camera that speaks PTP over USB opens with the standard driver for the basics, and
`getCapabilities()` tells you exactly what it offers. If yours doesn't work,
[open an issue](https://github.com/darkgrade/darkgrade/issues) or ask in
[Discord](https://discord.gg/fbDbdJv9dX).

## What you can build

- **Tethered shooting.** Shoot from a laptop, get each photo the moment it's taken, and set exposure
  from your own UI instead of the camera's menus.
- **Timelapse and automation.** A loop that takes a frame every ten seconds, brackets exposure, or
  raises ISO as the light falls.
- **Multi-camera rigs.** Open every attached camera at once and fire them together, for
  photogrammetry, product turntables or multi-angle video.
- **Live-view apps.** Read frames as JPEGs for a monitor, a focus aid, or a vision model watching
  the scene.
- **Agents that drive a camera.** Every operation is also an MCP tool, so an agent can set, focus
  and shoot with the same calls your code makes.
- **A camera app of your own.** [Darkgrade Studio](https://darkgrade.com/docs/studio) is built on Slate.

A timelapse is a loop:

```typescript
for (let frame = 0; frame < 360; frame++) {
    const photo = await camera.takePhoto({ destination: 'computer', autofocus: false })
    fs.writeFileSync(`timelapse-${String(frame).padStart(4, '0')}-${photo.name}`, photo.data)
    await new Promise((resolve) => setTimeout(resolve, 10_000))
}
```

A rig is one `Camera` per body:

```typescript
import { Camera } from '@darkgrade/slate'

const cameras = (await Camera.discover()).map(
    ({ vendorId, productId, serialNumber }) =>
        new Camera({ device: { usb: { filters: [{ vendorId, productId, serialNumber }] } } })
)
await Promise.all(cameras.map((each) => each.connect()))
const photos = await Promise.all(cameras.map((each) => each.takePhoto()))
console.log(photos.map((photo) => photo.name))
await Promise.all(cameras.map((each) => each.disconnect()))
```

## Use it today

Slate needs **Node.js 22.18** or later. Until the package is on npm, build it from this repository
and install the tarball:

```sh
git clone https://github.com/darkgrade/darkgrade.git && cd darkgrade
bun install --frozen-lockfile --ignore-scripts
bun run --cwd packages/slate build
cd packages/slate && npm pack        # writes darkgrade-slate-0.1.0.tgz
cd ~/your-project && npm install /path/to/darkgrade/packages/slate/darkgrade-slate-0.1.0.tgz
```

Put the camera in its USB remote-control mode (**PC Remote** on Sony) and close other apps that
use it. The [quickstart](https://darkgrade.com/docs/slate/getting_started/quickstart) walks through
the rest.

On each system:

- **macOS** hands a plugged-in camera to its own camera service (`ptpcamerad`; `PTPCamera` on older
  versions; `mscamerad` for a camera in mass-storage mode). `camera.connect()` over USB stops that
  service and keeps it stopped until `disconnect()`, so nothing needs doing by hand. Pass
  `new Camera({ stopMacCameraDaemons: false })` to leave it running; a Camera given its own
  `transport` or `usb` never stops it.
- **Linux**: your user needs permission to open the camera's USB device (a udev rule for the
  camera maker's USB vendor ID, or membership of the group that owns the device).
- **Windows** has not been tested.

## The API

One `Camera` works the same on every camera that supports an operation. There are no vendor-named
methods: Slate picks the Sony, Canon, Nikon or standard PTP driver when it connects.

| Area | Methods |
| --- | --- |
| **Connect** | `Camera.discover()`, `connect()`, `disconnect()`, `recover()`, `getInfo()` |
| **Settings** | `getCapabilities()`; a typed getter and setter for each of 33 settings (`setIso()`, `setAperture()`, `setWhiteBalance()` …); `setControl(id, value)` |
| **Photos** | `takePhoto({ destination: 'card' \| 'computer' \| 'computerOnly', autofocus, download, rawCompression, includeInfo })` |
| **Focus and zoom** | `autofocus()`, `setFocusPoint(x, y)`, `resetFocusPoint()`, `nudgeFocus()`, `zoomTo(mm)`, `startZoom()`, `stopZoom()` |
| **Live view** | `getLiveViewFrame()`: a JPEG, with focus frames where the camera reports them |
| **Video** | `startRecording()`, `stopRecording()`, `getRecordingState()` |
| **Card files** | `getCardStatus()`, `listMedia()`, `getMediaPreview()`, `downloadMedia()` |
| **Body** | `getBattery()`, `setClock()` |
| **Events** | `on('settingsChanged' \| 'mediaAdded', handler)`, `off()` |

The [Camera API](https://darkgrade.com/docs/slate/getting_started/camera) page has every method and option.

**Ask the camera, not the model name.** What a body offers depends on its firmware, mode and lens.
`getCapabilities()` returns each setting's current value and the values allowed right now, and
whether each operation is possible now, with the reason when it isn't, so a UI never shows a control
the camera can't use:

```typescript
const { controls, operations } = await camera.getCapabilities()
console.log(controls.aperture?.value, controls.aperture?.allowedValues) // f/4 [ 'f/2.8', 'f/4', … ]
if (operations?.zoomTo?.supported) console.log(await camera.zoomTo(35)) // where the lens landed, in mm
```

**One spelling everywhere.** Values read the way people say them: `'1/250'`, `'f/4'`, `'ISO 1600'`,
`'Daylight'`. A Sony Creative Look, a Canon Picture Style and a Nikon Picture Control are all
`setPictureStyle()`. Setters are typed from each vendor's codecs, so a value no camera can take
doesn't compile. Search aliases (`shutter angle`, `picture control`) resolve through
`resolveCameraControl` in the browser-safe `@darkgrade/slate/controls`.

**Three ways to fail, never a guess.** Each call resolves once the camera shows the result. When it
can't, it throws one of three errors:

- `CameraUnsupportedError`: this camera can't do it right now. Nothing was sent.
- `CameraRefusedError`: the camera said no. Nothing changed.
- `CameraOutcomeUnknownError`: sent, but not confirmed. It is never resent, so a shutter release or
  a Stop never repeats by accident.

```typescript
import { CameraRefusedError } from '@darkgrade/slate'

try {
    await camera.setWhiteBalance('Shade')
} catch (error) {
    if (!(error instanceof CameraRefusedError)) throw error
    console.log('Not offered in this mode:', error.message)
}
```

**Modes are handled for you.** If a photo needs still mode or a recording needs video mode, Slate
switches, does the work, and puts the camera back.

## How it works

Cameras already speak a standard protocol over USB: **PTP**, the Picture Transfer Protocol
(ISO 15740). It defines operations (take a picture, read a file), properties (ISO, aperture) and
events (a new file is on the card), and each manufacturer extends it with its own codes for live
view, focus, video and most settings. Slate implements PTP and those extensions in TypeScript on
the `usb` package: no manufacturer SDK to install, nothing closed-source in between.
The same protocol runs over a network as [PTP/IP](https://darkgrade.com/docs/slate/getting_started/ptp-ip).

Each brand's codes and quirks live in its own driver (`src/vendors/<brand>`) behind one session
contract, and `Camera` never asks which brand it has. [What is PTP?](https://darkgrade.com/docs/slate/getting_started/what-is-ptp)
explains the protocol, the [PTP reference](https://darkgrade.com/docs/slate/ptp-reference/property-definitions)
lists every code Slate knows by vendor, and [Architecture](docs/architecture.html) draws the layers.
Experts get raw PTP from `protocolSession(camera)` in the unsupported `@darkgrade/slate/protocol`.

## Library, MCP tools and CLI

Every operation has the same name on three surfaces, generated from `Camera`'s own signatures and
doc comments:

| Library | MCP tool | Command |
| --- | --- | --- |
| `camera.takePhoto()` | `camera_take_photo` | `darkgrade camera take-photo` |
| `camera.setIso('ISO 800')` | `camera_set_iso` | `darkgrade camera set-iso 'ISO 800'` |

The MCP tools can be served three ways:

- **Studio** (Mac, no code): turn on **Let AI apps control the camera** in its settings.
- **One command**, with no Studio and no code: `darkgrade mcp` serves the tools over stdio and holds
  the attached camera itself. Add it to Claude Code with

  ```sh
  claude mcp add darkgrade -- npx -y darkgrade mcp
  ```

  [Serve your camera to an AI app](https://darkgrade.com/docs/cli/mcp) has the flags.
- **Your own server**: `createCameraMcpServer` from `@darkgrade/slate/runtime/mcp`, served by the
  process that holds the camera (`CameraRuntime` from `@darkgrade/slate/runtime`), for several cameras,
  HTTP or your own rules. [Serve the tools yourself](https://darkgrade.com/docs/ai/server) walks
  through it.

The `darkgrade` command is on npm, and `npx darkgrade doctor` checks that your computer and camera
are ready.

Each operation has one name on every brand; a brand's own word (Canon's RemoteRelease, Nikon's
InitiateCapture, "shoot") is an alias of it, listed in the tool's description and on the
[vocabulary](https://darkgrade.com/docs/slate/getting_started/vocabulary) page.

## Use it with an AI agent

Point your agent at
[darkgrade.com/docs/llms.txt](https://darkgrade.com/docs/llms.txt) (every page, as Markdown), or add
the docs' MCP server, `https://darkgrade.com/docs/mcp`, so it can search them. Then ask for what you
want:

```text
Add camera control to this project with Darkgrade Slate (@darkgrade/slate).
Read https://darkgrade.com/docs/llms.txt and the Slate quickstart first.
Write a script that connects to the camera over USB, prints its capabilities,
sets ISO to a value the camera offers, takes a photo to the computer and saves it.
Use only the Camera API; handle CameraRefusedError and CameraUnsupportedError.
```

## More

- **Multi-camera video takes:** `VideoTake` records on several cameras together and collects
  verified originals ([video shooting](docs/video-shooting.md)). For one clip, `startRecording()`
  and `stopRecording()` are enough.
- **Telemetry:** Slate shares camera diagnostics by default, under a random installation id, so
  support for new cameras improves. Turn it off with `npx darkgrade telemetry opt-out` or
  `DARKGRADE_CONTRIBUTIONS=0`. The [privacy policy](https://darkgrade.com/privacy) says what is
  collected; [diagnostics](docs/contribute.md) and [telemetry deployment](telemetry/README.md) cover
  the client and the collector.

## Contributing

Camera reports help most: the body, firmware and what `npx darkgrade doctor` prints. To work on Slate:

```sh
bun install --frozen-lockfile --ignore-scripts
bun run --cwd packages/slate test          # unit tests; never opens a camera
bun run --cwd packages/slate test:package  # packed ESM/CommonJS, strict types, README and docs examples
```

Read the repository's [`AGENTS.md`](../../AGENTS.md) and [this package's](AGENTS.md) first: they hold
the rules for the public API, drivers and tests. [Protocol recordings](docs/protocol-recordings.md)
covers capturing traces for a new camera.

## License

[Fair Core License 1.0, ALv2 future license](../../LICENSE) (`FCL-1.0-ALv2`): each version becomes
Apache 2.0 two years after it is released.
