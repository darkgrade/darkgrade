---
name: Darkgrade
description: "Use when building TypeScript applications that control digital
  cameras over USB or Wi-Fi: setting exposure, taking photos, recording video,
  reading live view, managing files, or automating multi-camera rigs. Use when
  an agent needs to operate a camera as an MCP tool or CLI command."
metadata:
  version: "1.0"
---

# Darkgrade Slate

## Product summary

Darkgrade Slate is a TypeScript library for controlling digital cameras (Sony, Canon, Nikon, and other PTP-compatible models) over USB or PTP/IP Wi-Fi. It provides one unified API across all brands—`takePhoto()`, `setIso()`, `getLiveViewFrame()`, `startRecording()`, `listMedia()`—without requiring vendor SDKs. Every operation is also available as an MCP tool (`camera_take_photo`) and CLI command (`darkgrade camera take-photo`). The library is in alpha and not yet on npm; build from the repository or use the published `darkgrade` CLI command directly. Primary docs: https://darkgrade.com/docs/slate

**Key entry points:**
- `@darkgrade/slate` – Camera class and types (Node.js only)
- `@darkgrade/slate/controls` – Setting names and aliases (browser-safe)
- `@darkgrade/slate/protocol` – Raw PTP access for advanced use
- `npx darkgrade cameras` – List attached cameras
- `npx darkgrade camera take-photo` – Take a photo from the terminal

## When to use

Reach for Slate when:
- Building a tethered shooting app or UI that controls a camera from TypeScript
- Automating camera workflows: timelapses, exposure bracketing, multi-camera rigs
- Reading live view frames or recording video programmatically
- Downloading photos or browsing card files from code
- Integrating camera control into an AI agent (every operation is an MCP tool)
- Connecting over Wi-Fi with PTP/IP instead of USB
- You need one code path that works on Sony, Canon, and Nikon without vendor SDKs

Do not use Slate for:
- Cameras that don't support PTP (check compatibility list first)
- Batch processing of existing files (use ffmpeg or ImageMagick instead)
- Controlling multiple cameras simultaneously without writing a loop (Slate is single-camera per instance)

## Quick reference

### Essential Camera API methods

| Task | Method | Returns |
| --- | --- | --- |
| Connect to camera | `await camera.connect()` | void |
| Get camera info | `await camera.getInfo()` | `{ manufacturer, model, firmware, connection }` |
| List capabilities | `await camera.getCapabilities()` | `{ controls, operations, lens }` |
| Take a photo | `await camera.takePhoto()` | `{ mediaId, name, sizeBytes, data? }` |
| Get live view | `await camera.getLiveViewFrame()` | `{ jpeg, focusFrames, overlay? }` |
| Start recording | `await camera.startRecording()` | void |
| Stop recording | `await camera.stopRecording()` | `{ mediaId, name }` |
| List files on card | `await camera.listMedia()` | `MediaItem[]` (newest first) |
| Download file | `await camera.downloadMedia(id)` | `Uint8Array` |
| Get battery | `await camera.getBattery()` | `{ level, minutesLeft, source }` |
| Disconnect | `await camera.disconnect()` | void |

### 30 typed settings (all have get/set methods)

`shutterSpeed`, `aperture`, `iso`, `exposureMode`, `exposureCompensation`, `meteringMode`, `photoVideoMode`, `driveMode`, `whiteBalance`, `colorTemperature`, `pictureStyle`, `pictureProfile`, `focusMode`, `focusArea`, `subjectDetection`, `continuousAutofocus`, `detectionSubject`, `eyeSelection`, `photoFormat`, `photoSize`, `aspectRatio`, `jpegQuality`, `rawCompression`, `flashMode`, `videoFormat`, `videoQuality`, `frameRate`, `audioRecording`, `digitalZoom`, `liveViewQuality`

Example: `await camera.setIso('ISO 800')` → resolves to the value the camera read back.

### Focus and zoom

| Operation | Method | Notes |
| --- | --- | --- |
| Autofocus | `await camera.autofocus()` | Returns `'acquired'`, `'not-acquired'`, or `'unknown'` |
| Set focus point | `await camera.setFocusPoint(x, y)` | x, y are 0–1 from top-left |
| Reset focus point | `await camera.resetFocusPoint()` | Restores default focus area |
| Manual focus step | `await camera.nudgeFocus('near' \| 'far', 'small' \| 'medium' \| 'large')` | Nikon only |
| Zoom to focal length | `await camera.zoomTo(35)` | Returns where lens landed; Sony power-zoom only |
| Start zoom | `await camera.startZoom('in' \| 'out', { speed })` | Holds zoom until `stopZoom()` |

### CLI commands

```bash
npx darkgrade cameras                    # List attached cameras
npx darkgrade camera connect             # Open a camera session
npx darkgrade camera get-info            # Print camera model, firmware
npx darkgrade camera get-capabilities    # List all settings and operations
npx darkgrade camera set-iso ISO\ 800    # Set ISO (shell-escaped)
npx darkgrade camera take-photo          # Capture and save to current directory
npx darkgrade camera get-live-view-frame # Save live view JPEG
npx darkgrade camera list-media          # List files on card
npx darkgrade camera download-media ID   # Download a file by ID
npx darkgrade camera watch               # Stream events (settingsChanged, mediaAdded)
```

### Error types

| Error | Meaning | Action |
| --- | --- | --- |
| `CameraUnsupportedError` | Camera can't do it now; check `getCapabilities()` | Nothing was sent; safe to retry |
| `CameraRefusedError` | Camera said no or doesn't offer that value | Nothing changed; check allowed values |
| `CameraOutcomeUnknownError` | Sent but not confirmed; never resent | Check state with a getter; photo/stop never repeat |

## Decision guidance

### When to use USB vs PTP/IP

| Scenario | Use | Notes |
| --- | --- | --- |
| Camera plugged into computer | USB (default) | Faster, more reliable; no Wi-Fi setup needed |
| Camera on Wi-Fi network | PTP/IP with `IPTransport` | Node.js only; camera must enable PTP/IP service; may need approval on screen |
| Isolated network adapter | PTP/IP with `localAddress` binding | Prevents joining camera's AP from breaking your main route |

### When to use `takePhoto` options

| Option | Use when | Trade-off |
| --- | --- | --- |
| `destination: 'card'` (default) | You want the file on the card | Slower; photo must be downloaded separately |
| `destination: 'computer'` | You need the bytes immediately | Photo is on both card and computer |
| `destination: 'computerOnly'` | You don't want the card filled | Nikon/Sony only; photo not saved to card |
| `autofocus: false` | You've already focused manually | Skips AF; faster shutter release |
| `download: false` | You only care that it was taken | Fastest; no bytes transferred; card listing confirms it |

### When to use `getCapabilities()` vs checking the model

| Approach | Use when | Why |
| --- | --- | --- |
| Read `getCapabilities()` | Building a UI or deciding what to do next | Capabilities depend on current mode, lens, firmware, and camera state |
| Check camera model | Logging or debugging | Model name alone doesn't tell you what's available right now |

## Workflow

### Typical task: Connect, set exposure, take a photo, download it

1. **Import and create a Camera instance:**
   ```typescript
   import { Camera } from '@darkgrade/slate'
   const camera = new Camera()
   ```

2. **Connect to the camera:**
   ```typescript
   await camera.connect()
   ```
   Slate auto-discovers the one PTP camera on USB. If multiple cameras are attached, pass a USB filter: `new Camera({ device: { usb: { filters: [{ vendorId: VendorIDs.SONY }] } } })`

3. **Check what the camera can do:**
   ```typescript
   const { controls, operations } = await camera.getCapabilities()
   if (!controls.iso?.writable) throw new Error('ISO not writable')
   if (!operations.takePhoto?.supported) throw new Error('Cannot take photos')
   ```

4. **Set exposure settings:**
   ```typescript
   await camera.setExposureMode('Manual')
   await camera.setShutterSpeed('1/250')
   await camera.setAperture('f/4')
   await camera.setIso('ISO 800')
   ```
   Each setter resolves to the value the camera read back. If the camera doesn't offer a value, `CameraRefusedError` is thrown before anything is sent.

5. **Take a photo:**
   ```typescript
   const photo = await camera.takePhoto({ destination: 'computer' })
   console.log(photo.name, photo.data.byteLength)
   ```

6. **Handle errors:**
   ```typescript
   import { CameraRefusedError, CameraUnsupportedError } from '@darkgrade/slate'
   try {
       await camera.setWhiteBalance('Shade')
   } catch (error) {
       if (error instanceof CameraRefusedError) {
           console.log('Not offered now:', error.message)
       } else if (error instanceof CameraUnsupportedError) {
           console.log('Camera cannot do this')
       } else throw error
   }
   ```

7. **Disconnect:**
   ```typescript
   await camera.disconnect()
   ```
   Restores the camera to its previous state (e.g., turns off keep-alive on Canon).

### Typical task: Read live view in a loop

```typescript
const camera = new Camera()
await camera.connect()
try {
    for (let i = 0; i < 10; i++) {
        const { jpeg, focusFrames } = await camera.getLiveViewFrame()
        fs.writeFileSync(`frame-${i}.jpg`, jpeg)
        console.log(`Frame ${i}: ${focusFrames.length} focus areas`)
    }
} finally {
    await camera.disconnect()
}
```

Each call waits for the camera's next frame, so the loop never outruns the camera.

### Typical task: Record video

```typescript
await camera.startRecording()
// ... wait or do other work ...
const clip = await camera.stopRecording()
console.log(`Recorded: ${clip.name} (${clip.mediaId})`)
```

`startRecording()` switches to video mode and resolves once recording starts. `stopRecording()` is always allowed and resolves to the finished clip.

## Common gotchas

- **Only one program can hold the camera's USB session.** Close other apps (Photo Booth, Finder, Canon EOS Utility, Sony Imaging Edge) before connecting. On macOS, Studio kills `ptpcamerad` automatically; if a connection still fails, use the "Free camera" button.

- **Put the camera in PC Remote mode first.** Sony: Setup → USB → USB Connection Mode → Remote Shoot (PC Remote). Canon and Nikon: usually automatic, but check your manual.

- **`getCapabilities()` reflects the current mode.** If you switch from photo to video mode, read it again. Settings available in one mode may not exist in another.

- **Settings resolve to what the camera read back, not what you sent.** If you set ISO to 800 but the camera only offers 400, 1600, 3200, it may round or refuse. Always check the return value or catch `CameraRefusedError`.

- **`autofocus()` returns `'unknown'` on Sony in movie mode.** Only `'acquired'` means focus was confirmed. Don't treat `'unknown'` as success.

- **Media IDs survive a reconnect.** You can disconnect, reconnect, and still download a file by its old ID. Slate never deletes or modifies the card.

- **`takePhoto` is never sent twice.** If `CameraOutcomeUnknownError` is thrown, the photo may have been taken. Check the card or call `listMedia()` to confirm, don't retry.

- **`stopRecording` is always allowed.** Even if `startRecording` failed or the camera is already idle, calling `stopRecording` won't error. It waits for the finished clip and puts the camera back.

- **PTP/IP (Wi-Fi) is Node.js only.** The browser entry point `@darkgrade/slate/controls` is safe to import in a browser, but `Camera` and `IPTransport` require Node.

- **Vendor-specific words are aliases only.** `'picture control'`, `'film simulation'`, and `'creative look'` all resolve to `pictureStyle`, but they don't make the operation available on a camera that doesn't support it. Use `getCapabilities()` to check.

- **Shutter angle needs frame rate.** Converting between `'180°'` and duration requires the real frame rate: `await camera.setShutterSpeed('180°', { framesPerSecond: 25 })`.

- **`nudgeFocus` is Nikon only.** Sony and Canon don't support manual focus steps; use `setFocusPoint()` instead.

- **Telemetry is on by default.** Each call is recorded with a `callId` for debugging. Opt out with `npx darkgrade telemetry opt-out` or check the privacy policy.

## Verification checklist

Before submitting code that uses Slate:

- [ ] Camera is in PC Remote mode (or equivalent for your brand)
- [ ] No other app is holding the camera's USB session
- [ ] `connect()` is called before any operation and `disconnect()` is called in a `finally` block
- [ ] `getCapabilities()` is called to check if an operation is supported before using it
- [ ] All three error types (`CameraUnsupportedError`, `CameraRefusedError`, `CameraOutcomeUnknownError`) are handled or allowed to propagate
- [ ] Settings are checked against `allowedValues` or the setter is wrapped in a try-catch
- [ ] `takePhoto` is not retried if `CameraOutcomeUnknownError` is thrown
- [ ] Live view loop does not outrun the camera (each `getLiveViewFrame()` waits for the next frame)
- [ ] Media IDs are used consistently across reconnects (not assumed to change)
- [ ] For PTP/IP: camera has PTP/IP enabled and `IPTransport` is configured with the correct host and `localAddress`
- [ ] For multi-camera: each camera has its own `Camera` instance and USB filter

## Resources

- **Comprehensive page listing:** https://darkgrade.com/docs/llms.txt
- **Camera API reference:** https://darkgrade.com/docs/slate/getting_started/camera – Every method, option, and error type
- **Camera compatibility:** https://darkgrade.com/docs/slate/getting_started/camera-compatibility – Which cameras work and what each brand supports
- **Quickstart:** https://darkgrade.com/docs/slate/getting_started/quickstart – Connect, set exposure, take a photo in 10 lines

---

> For additional documentation and navigation, see: https://darkgrade.com/docs/llms.txt