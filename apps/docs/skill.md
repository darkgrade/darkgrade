---
name: darkgrade
description: "Use when someone wants to run a Sony, Canon or Nikon camera
  from a computer over USB or Wi-Fi: change settings, focus, take photos, read
  live view, record video or copy files off the card. Covers all four Darkgrade
  products: Studio (Mac desktop app), the camera_ MCP tools for Claude and other
  AI apps, the darkgrade CLI for scripts, and Slate (@darkgrade/slate), the
  TypeScript library."
metadata:
  version: "2.0"
---

# Darkgrade

Darkgrade runs real cameras from a computer: Sony, Canon and Nikon bodies over USB, or over Wi-Fi with PTP/IP on Canon, Nikon and Sony. It reads and changes settings, focuses, takes photos, reads live view, records video, and lists and copies the files on the card. It never deletes or modifies a file on the card.

It works with Sony, Canon and Nikon cameras. The list, with a search box: https://darkgrade.com/docs/slate/getting_started/camera-compatibility.

Docs: https://darkgrade.com/docs/overview. Every page list: https://darkgrade.com/docs/llms.txt. Add `.md` to any page address for its markdown.

## Pick the product first

There are four products. Each is written for one kind of person. Work out which one the person is before you answer, and stay in that product's terms.

| Product | For | What it is | Start here |
| --- | --- | --- | --- |
| **Studio** | Creatives | The Mac desktop app: live picture, settings, shutter, record, card, voice | https://darkgrade.com/docs/studio |
| **MCP** | AI directors | `camera_` tools that let Claude, Cursor or any MCP app direct the camera, served by Studio, by one CLI command or by your own server | https://darkgrade.com/docs/ai |
| **CLI** | Hackers | The `darkgrade` command for scripts, cron and home automations | https://darkgrade.com/docs/cli |
| **Slate** | Developers | `@darkgrade/slate`, the TypeScript library with every control | https://darkgrade.com/docs/slate |

How to tell:

- They talk about a Mac app, a window, a button, their voice, "my camera", a shoot: **Studio**. They are not technical.
- They want Claude (or Cursor, an agent) to operate the camera for them: **MCP**.
- They mention a terminal, a script, cron, a Raspberry Pi, Home Assistant, `jq`: **CLI**.
- They write TypeScript or JavaScript, import a package, build an app or a rig: **Slate**.
- You cannot tell and the answer differs by product: ask one short question.

Rules that follow from it:

- **Never give a creative a terminal command, an environment variable or a config file.** Tell them what to click in Studio. If Studio cannot do it, say so and name the product that can.
- Slate is the library. Studio, the MCP tools and the CLI all run on Slate, so do not describe "the library" as a fifth thing.
- Never invent a method, tool, command, flag, setting or value. Look it up (the [Camera API](https://darkgrade.com/docs/slate/getting_started/camera), the [tool reference](https://darkgrade.com/docs/ai/tools), the [command reference](https://darkgrade.com/docs/cli/commands)) or read it from the camera with `getCapabilities`.

## One vocabulary, four products

Every camera operation has one name, and each product spells it its own way:

| Slate method | MCP tool | CLI command |
| --- | --- | --- |
| `camera.takePhoto()` | `camera_take_photo` | `darkgrade camera take-photo` |
| `camera.setIso('ISO 800')` | `camera_set_iso` with `value` | `darkgrade camera set-iso "ISO 800"` |
| `camera.getCapabilities()` | `camera_get_capabilities` | `darkgrade camera get-capabilities` |
| `Camera.discover()` | `camera_discover` | `darkgrade cameras` |

The rule: the method in camelCase, `camera_` plus snake_case for the tool, `darkgrade camera` plus kebab-case for the command. The one exception is `darkgrade cameras`. Inputs have the same names everywhere; on the CLI a required input is positional and an optional one is a flag (`--destination computer`, `--no-autofocus`).

Three behaviours hold in every product:

1. **Read capabilities before you write.** `getCapabilities` lists every setting with its `value`, `allowedValues`, `writable` and `enabled`, each operation with `supported` and a `reason` when it is not, and the lens. It reflects the camera's mode, lens and state right now, so read it again after switching between photo and video. A value that is not in `allowedValues` is refused before anything is sent.
2. **A setter answers with what the camera read back**, not with what you sent.
3. **A command is sent once and never resent.** If the result cannot be confirmed you are told so. Read the camera again (the card, the recording state, the setting) before deciding to retry. Never repeat a photo or a record command blindly.

Values are Slate's spellings, the same on every brand: `'1/250'`, `'f/2.8'`, `'ISO 800'`, `'Manual'`, `'Daylight'`, `'AF-C'`. Colour temperature and audio level are numbers (`5600`). A brand's own word (picture control, creative look, drive, EV) is an alias for a setting, listed in the [vocabulary](https://darkgrade.com/docs/slate/getting_started/vocabulary).

## Darkgrade Studio (for creatives)

Studio is a Mac app for Apple silicon. It is in alpha and its download is not public yet: someone who does not have it asks for a build on Discord (https://discord.com/invite/fbDbdJv9dX). Its page: https://darkgrade.com/docs/studio.

- Plug in a Sony, Canon or Nikon camera over USB and switch it on. Studio connects by itself and shows the live picture. On a Sony, set USB Connection Mode to PC Remote on the camera first.
- **Return** takes a photo. **F** focuses. Click the picture to focus there. Settings are in the sidebar.
- Photos you take are saved to the **Darkgrade Studio** folder in Pictures, and stay on the camera's card.
- Click the microphone and say what you want: "set ISO to 800", "take a photo", "a bit brighter", "undo that".
- To let Claude or another AI app run the camera Studio has open: **Settings** (⌘,) → **Let AI apps control the camera**.

Pages: [quickstart](https://darkgrade.com/docs/studio), [connect a camera](https://darkgrade.com/docs/studio/connect), [the window](https://darkgrade.com/docs/studio/window), [photos and video](https://darkgrade.com/docs/studio/shooting), [live view and scopes](https://darkgrade.com/docs/studio/live-view), [card and downloads](https://darkgrade.com/docs/studio/card), [voice](https://darkgrade.com/docs/studio/voice), [shortcuts](https://darkgrade.com/docs/studio/shortcuts), [let Claude direct Studio](https://darkgrade.com/docs/studio/claude).

## Darkgrade MCP (for AI directors)

The camera tools are served in one of three ways: Studio (a Mac app, no code), one CLI command, or your own server written with Slate.

**From Studio.** If the person already has Studio: turn on **Let AI apps control the camera** in Studio's Settings. Studio then serves MCP over HTTP at `http://127.0.0.1:7461/mcp`, to apps on the same Mac, for the camera it has open. Settings shows the address and the command for Claude Code:

```bash
claude mcp add --transport http darkgrade-studio http://127.0.0.1:7461/mcp
```

Studio serves every `camera_` tool except `camera_discover`, `camera_connect`, `camera_disconnect` and `camera_recover` (Studio holds the connection itself), with no `camera` argument. It adds tools of its own: `adjust_exposure` (brighter or darker by stops), `adjust_color_temperature` (warmer or cooler), `undo_last_change`, `analyze_frame` (histogram, clipping, colour cast and sharpness of the live picture), `get_frame` (the live picture as an image), `set_live_view`, `set_studio_view`, `set_camera_display_overlay` and `get_shooting_guidance`.

**From one CLI command.** `darkgrade mcp` serves the camera tools over stdio and holds the one attached camera itself: no Studio and no code. Add it to Claude Code:

```bash
claude mcp add darkgrade -- npx -y darkgrade mcp
```

In any other app that starts MCP servers as a command, the command is `npx` with the arguments `-y darkgrade mcp`. The server opens the camera the first time a tool needs it, so the tools take no `camera` argument and there is no `camera_connect` or `camera_disconnect`. Photos taken to the computer and downloads are saved in `Pictures/Darkgrade` (`--output <folder>` changes it; `--camera VID:PID` picks one of several cameras). Studio's own tools (`adjust_exposure`, `undo_last_change` and the rest) are not included. See [serve your camera to an AI app](https://darkgrade.com/docs/cli/mcp).

**From your own process.** `createCameraMcpServer` from `@darkgrade/slate/runtime/mcp` serves the same `camera_` tools for a `CameraRuntime`, for several cameras, over HTTP or with your own rules. Served this way every tool except `camera_discover` also takes `camera`, the identity the host gives the camera. See [serve the tools yourself](https://darkgrade.com/docs/ai/server).

When you are the agent holding these tools:

- Call `camera_get_capabilities` first. Only values in a setting's `allowedValues` are accepted.
- `camera_take_photo` and `camera_start_recording` write a new file to the card. Every `get`, `list` and `download` tool only reads, and is marked read-only so an AI app can run it without asking.
- `camera_stop_recording` and `camera_stop_zoom` are always allowed and never wait behind other camera work.
- An unconfirmed result is reported, never resent. Inspect the camera before retrying. A busy camera is not a reason to replug or power-cycle it.
- A tool cannot be found by the word you expected? Each description lists the other words for it ("shoot", "release shutter").

Pages: [quickstart](https://darkgrade.com/docs/ai), [connect your AI app](https://darkgrade.com/docs/ai/clients), [what to ask](https://darkgrade.com/docs/ai/prompts), [tool reference](https://darkgrade.com/docs/ai/tools), [serve the tools yourself](https://darkgrade.com/docs/ai/server), [one command, no Studio](https://darkgrade.com/docs/cli/mcp), [docs for coding agents](https://darkgrade.com/docs/ai/docs).

## Darkgrade CLI (for hackers)

`darkgrade` needs Node.js 22.18 or later. Run it with `npx darkgrade`, or `npm install -g darkgrade` and drop the `npx`.

```bash
npx darkgrade doctor                          # is this computer and camera ready?
npx darkgrade cameras                         # what is attached (opens nothing)
npx darkgrade camera get-capabilities --json  # settings, choices, what works now
npx darkgrade camera set-iso "ISO 800"        # prints the value read back
npx darkgrade camera set-control iso "ISO 800"  # any setting by id or alias
npx darkgrade camera set-focus-point 0.5 0.4  # 0-1 from the top-left
npx darkgrade camera take-photo --destination computer --output photo.jpg
npx darkgrade camera start-recording --duration 10s --json
npx darkgrade camera list-media --json
npx darkgrade camera download-media <id> --output clip.mp4
npx darkgrade camera watch                    # a line per setting change or new file
```

- Each `darkgrade camera` command opens the attached camera, does one thing and closes it. `connect` and `disconnect` only open and close.
- Every setting has `get-<setting>` and `set-<setting>` (`get-iso`, `set-white-balance`, `set-photo-video-mode`). `darkgrade help camera` lists them all.
- `--json` prints one JSON document on standard output. Progress, warnings and errors go to standard error. A failed or unconfirmed command exits non-zero.
- With several cameras attached, pick one with `--camera VID:PID` or `DARKGRADE_CAMERA=VID:PID`.
- `start-recording` holds the foreground until Ctrl-C or `--duration`, then stops, waits for the finished clip and prints it. `start-zoom` holds the same way.
- Global flags: `-q`/`--quiet`, `--no-color`, `--no-input`, `--no-progress`, `-h`/`--help`, `-V`/`--version`.
- Also: `darkgrade completions bash|zsh|fish`, `darkgrade man`, `darkgrade help <command>`, and `darkgrade telemetry` (`benchmark`, `status`, `opt-in`, `opt-out`, `delete`, `whoami`, `login`, `logout`).

Pages: [quickstart](https://darkgrade.com/docs/cli), [install and setup](https://darkgrade.com/docs/cli/install), [scripts and automations](https://darkgrade.com/docs/cli/scripting), [serve your camera to an AI app](https://darkgrade.com/docs/cli/mcp), [output and exit codes](https://darkgrade.com/docs/cli/output), [benchmark and sharing](https://darkgrade.com/docs/cli/telemetry), [command reference](https://darkgrade.com/docs/cli/commands).

## Darkgrade Slate (for developers)

`@darkgrade/slate` runs in Node.js 22.18 or later. Install it with `npm install @darkgrade/slate`; [Install Slate](https://darkgrade.com/docs/slate/getting_started/installation) has the camera and computer setup.

```typescript
import { Camera, CameraRefusedError } from '@darkgrade/slate'

const camera = new Camera() // the one camera on USB
await camera.connect()
try {
    const { controls, operations } = await camera.getCapabilities()
    console.log(controls.iso?.value, controls.iso?.allowedValues)

    await camera.setExposureMode('Manual')
    await camera.setShutterSpeed('1/250')
    console.log(await camera.setIso('ISO 800')) // the value read back

    if (operations?.takePhoto?.supported) {
        const photo = await camera.takePhoto({ destination: 'computer' })
        console.log(photo.name, photo.data.byteLength)
    }
} catch (error) {
    if (error instanceof CameraRefusedError) console.log(error.message)
    else throw error
} finally {
    await camera.disconnect() // puts the camera back the way it was
}
```

### Entry points

| Import | Use it for |
| --- | --- |
| `@darkgrade/slate` | `Camera`, its errors and types. Node.js only. |
| `@darkgrade/slate/controls` | Setting ids, labels, aliases and value types, safe in a browser. |
| `@darkgrade/slate/runtime` | `CameraRuntime`, `HttpCameraClient`: one process holds the camera and serves it to others. |
| `@darkgrade/slate/runtime/mcp` | `createCameraMcpServer`: the `camera_` MCP tools. |
| `@darkgrade/slate/protocol` | Raw PTP: `protocolSession(camera)`, `IPTransport`, `VendorIDs`. For experts; names can change. |
| `@darkgrade/slate/cli` | `runDarkgradeCli`, the runner behind the `darkgrade` command. |

### Camera operations

| Task | Method | Resolves to |
| --- | --- | --- |
| List attached cameras | `Camera.discover()` | `{ vendorId, productId, serialNumber?, manufacturer?, model? }[]` |
| Open, close | `connect({ observeOnly? })`, `disconnect()` | `void` |
| Identify | `getInfo()` | `{ manufacturer, model, firmware, serialNumber?, lensMount?, connection }` |
| What it can do now | `getCapabilities()` | `{ controls, operations, lens?, … }` |
| Any setting by id | `setControl(id, value)` | The setting's state (`value`, `allowedValues`, …), read back |
| Focus once | `autofocus()` | `'acquired' \| 'not-acquired' \| 'unknown'` |
| Focus on a point | `setFocusPoint(x, y, { autofocus? })`, `resetFocusPoint()` | `void`; x and y are 0–1 from the top-left |
| Manual focus step | `nudgeFocus('near' \| 'far', 'small' \| 'medium' \| 'large')` | `{ atLimit }` |
| Zoom to a focal length | `zoomTo(35)` | Millimetres where the lens landed |
| Zoom like a rocker | `startZoom('in' \| 'out', { speed })`, `stopZoom()` | `void`; `speed` is `'slow' \| 'medium' \| 'fast'` and required |
| Take a photo | `takePhoto(options?)` | `{ destination, mediaId?, name, sizeBytes, data?, info? }` |
| Live view | `getLiveViewFrame({ overlay? })` | `{ jpeg, focusFrames, overlay? }` |
| Record | `startRecording()`, `stopRecording()`, `getRecordingState()` | `void`; `{ mediaId, name, sizeBytes? }`; `'idle' \| 'starting' \| 'recording' \| 'stopping' \| 'unknown'` |
| Card | `getCardStatus()`, `listMedia()` | Per slot: state, free space, photos and seconds left; files newest first |
| Files | `getMediaPreview(id, 'thumbnail' \| 'preview')`, `downloadMedia(id, { onProgress?, signal? })` | `Uint8Array` |
| Battery, clock | `getBattery()`, `setClock(date?)` | `{ percent?, level?, minutesRemaining?, powerSource, batteryPresent? }`; `void` |
| Events | `on(event, handler)`, `off(event, handler?)` | `'settingsChanged'` and `'mediaAdded'` |
| Recover a stuck camera | `recover(options?)` | A report of each software step; call `connect()` after |

`takePhoto` options: `autofocus` (default `true`), `destination` (`'card'` by default; `'computer'` saves to the card and returns the bytes; `'computerOnly'` never saves to the card, so there is no `mediaId`), `download` (`false` keeps every byte on the camera; only with `'card'`), `rawCompression` (for this photo only), `includeInfo`. `getCapabilities().operations.takePhoto.options` says which the camera supports now.

### The 40 settings

33 have a typed getter and setter (`getIso()`, `setIso(value)`) and work with `setControl(id, value)`:

`shutterSpeed`, `aperture`, `iso`, `exposureMode`, `exposureCompensation`, `meteringMode`, `photoVideoMode`, `driveMode`, `whiteBalance`, `colorTemperature`, `pictureStyle`, `pictureProfile`, `focusMode`, `focusArea`, `subjectDetection`, `continuousAutofocus`, `imageStabilization`, `audioLevel`, `shutterType`, `detectionSubject`, `eyeSelection`, `photoFormat`, `photoSize`, `aspectRatio`, `jpegQuality`, `rawCompression`, `flashMode`, `videoFormat`, `videoQuality`, `frameRate`, `audioRecording`, `digitalZoom`, `liveViewQuality`

Seven are written with `setControl(id, value)` only and read from `getCapabilities().controls`: `isoControlMode` (Sony), `colorMode`, `windFilter` and `microphoneLevelMode` (Canon), `digitalStabilization` and `cameraFocusView` (Nikon), `silentShooting` (Sony, Canon).

A camera reports only the settings it has. Shutter speed also takes an angle with the real frame rate: `setShutterSpeed('180°', { framesPerSecond: 25 })`.

### Errors

| Error | Meaning | What to do |
| --- | --- | --- |
| `CameraUnsupportedError` | This camera cannot do it right now. Nothing was sent. | Read `getCapabilities()`; `operations[name].reason` says why. |
| `CameraRefusedError` | The camera said no, or the value is not one it offers now. Nothing changed. | Pick a value from `allowedValues`, or change mode first. |
| `CameraOutcomeUnknownError` | Sent, but the result could not be confirmed. Never resent. | Read the camera again before retrying. |
| `CameraClipNotFoundError` | A `CameraOutcomeUnknownError`: recording stopped but no new clip appeared in time. | `listMedia()` later; any footage is still on the card. |

Each carries `operation` (the method or setting id) and, when mapped from a protocol error, `cause`.

Pages: [install](https://darkgrade.com/docs/slate/getting_started/installation), [quickstart](https://darkgrade.com/docs/slate/getting_started/quickstart), [settings and values](https://darkgrade.com/docs/slate/getting_started/controls), [Wi-Fi with PTP/IP](https://darkgrade.com/docs/slate/getting_started/ptp-ip), [Camera API](https://darkgrade.com/docs/slate/getting_started/camera), [vocabulary](https://darkgrade.com/docs/slate/getting_started/vocabulary), [errors and recovery](https://darkgrade.com/docs/slate/guides/errors), [events](https://darkgrade.com/docs/slate/guides/events), [choose a camera](https://darkgrade.com/docs/slate/guides/multiple-cameras), [what is PTP?](https://darkgrade.com/docs/slate/getting_started/what-is-ptp), and the generated PTP reference under `/slate/ptp-reference/`.

## For everyone: what a camera can do

These pages show each job in Studio, MCP, the CLI and Slate side by side:

| Topic | Page |
| --- | --- |
| Find a camera, connect, capabilities, recover | https://darkgrade.com/docs/functionality/connection |
| Shutter speed, aperture, ISO, mode, compensation, metering | https://darkgrade.com/docs/functionality/exposure |
| Autofocus, focus point, manual focus, focus settings | https://darkgrade.com/docs/functionality/focus |
| Zoom and stabilisation | https://darkgrade.com/docs/functionality/zoom |
| Taking photos, drive, flash, format, size, quality | https://darkgrade.com/docs/functionality/photos |
| Live view | https://darkgrade.com/docs/functionality/live-view |
| Recording video, format, quality, frame rate, sound | https://darkgrade.com/docs/functionality/video |
| White balance, colour temperature, look, picture profile | https://darkgrade.com/docs/functionality/color |
| Card status, listing, previews, downloads | https://darkgrade.com/docs/functionality/media |
| Battery and clock | https://darkgrade.com/docs/functionality/power |

Also: [introduction](https://darkgrade.com/docs/overview), [how it works](https://darkgrade.com/docs/overview/how-it-works), [camera compatibility](https://darkgrade.com/docs/slate/getting_started/camera-compatibility), [what you can build](https://darkgrade.com/docs/overview/use-cases).

## Common gotchas

- **One program holds a camera's USB connection at a time.** Close the maker's utility (EOS Utility, Imaging Edge, NX Tether) and anything else using the camera. Studio, a `darkgrade` command and your own Slate process each open the camera themselves, so run one of them at a time on a given camera. An AI app that connects to Studio's MCP server shares Studio's connection; `darkgrade mcp` holds the camera itself, so it cannot share a camera with Studio or another `darkgrade` command.
- **macOS claims a PTP camera when it is plugged in.** Studio, every `darkgrade camera` command and Slate's `connect()` over USB stop the system's camera service for as long as they hold the camera. With a `transport` or `usb` of your own in Slate, call `killMacCameraDaemons()` from `@darkgrade/slate/runtime` about once a second while you use the camera. `darkgrade doctor` says what is in the way.
- **Sony needs USB Connection Mode set to PC Remote** (Remote Shooting on some bodies), not Mass Storage. Canon and Nikon usually need nothing.
- **`autofocus()` can answer `'unknown'`** (Canon's timed hold, Sony in movie mode). Only `'acquired'` is confirmed focus.
- **A photo is refused while the camera records.** Stop the recording first. `stopRecording` and `stopZoom` are always allowed.
- **`startZoom` stops by itself after 10 seconds.** `zoomTo` needs a power-zoom lens that reports its focal length.
- **Media ids survive a reconnect** while the file stays on the card.
- **`Camera` and `IPTransport` are Node.js only.** In a browser, import `@darkgrade/slate/controls`, or talk to a `CameraRuntime` with `HttpCameraClient`.
- **Wi-Fi is set up in Slate.** Canon and Nikon use PTP/IP through `IPTransport` from `@darkgrade/slate/protocol`; Sony uses the experimental `connectSonyWifiCamera` PTP/IP connector. A paired host can first call `requestSonyWifi` for a saved access point. Studio and the CLI connect over USB. See the [PTP/IP guide](https://darkgrade.com/docs/slate/getting_started/ptp-ip) for pairing and limits.
- **Several cameras: one `Camera` each**, selected with a USB filter (`new Camera({ device: { usb: { filters: [{ vendorId, serialNumber }] } } })`). A filter must match exactly one camera.
- **Diagnostics sharing** in Slate and the CLI is turned off with `darkgrade telemetry opt-out`, `DARKGRADE_CONTRIBUTIONS=0` or `DO_NOT_TRACK=1`.

## Checklist before you hand over code or instructions

- [ ] The answer is in the person's product: clicks for Studio, prompts and tools for MCP, commands for the CLI, TypeScript for Slate.
- [ ] No terminal command, environment variable or config file was given to a creative.
- [ ] Every method, tool, command, flag and value appears in the docs or in `getCapabilities`.
- [ ] Capabilities are read before a write, and again after a mode change.
- [ ] `disconnect()` runs in a `finally` block.
- [ ] `takePhoto`, `startRecording` and `stopRecording` are never retried on `CameraOutcomeUnknownError` without reading the camera first.
- [ ] `'unknown'` from `autofocus()` or `getRecordingState()` is not treated as success or idle.

## Use these docs as an agent

- Page list: https://darkgrade.com/docs/llms.txt. The guides in one file: https://darkgrade.com/docs/llms-full.txt. One product in one file: `/docs/studio/llms-full.txt`, `/docs/ai/llms-full.txt`, `/docs/cli/llms-full.txt`, `/docs/slate/llms-full.txt`.
- Any page as markdown: add `.md` (https://darkgrade.com/docs/functionality/photos.md), or ask for the page with `Accept: text/markdown`. Cite the page's own address (the `url` in the markdown's frontmatter), not the `.md` copy.
- The docs' own MCP server, named Darkgrade Docs: `https://darkgrade.com/docs/mcp`, with `search_darkgrade` (search), `query_docs_filesystem_darkgrade` (read pages with `cat`, `head`, `rg`, `tree`; a page at `/cli/commands` is `/cli/commands.mdx`) and `submit_feedback` (report a page that is wrong or missing something). This is not the camera's MCP server.

---

> For additional documentation and navigation, see: https://darkgrade.com/docs/llms.txt
