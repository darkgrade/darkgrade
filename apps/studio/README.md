# Darkgrade Studio

**Darkgrade Studio is a Mac app for tethered shooting: it controls a Sony, Canon or Nikon camera over
USB, with live view, every setting, photos, video and the card on one screen, by mouse, keyboard or
voice.** It works with
[Sony, Canon and Nikon cameras](https://darkgrade.com/docs/slate/getting_started/camera-compatibility).

[Studio docs](https://darkgrade.com/docs/studio) · [Discord](https://discord.gg/fbDbdJv9dX)

Studio is one of four Darkgrade products: Studio (for creatives), [MCP](https://darkgrade.com/docs/ai)
(for AI directors: Claude and Cursor direct the camera), the [CLI](https://darkgrade.com/docs/cli)
(for hackers: the `darkgrade` command) and [Slate](https://darkgrade.com/docs/slate) (for developers:
the TypeScript library Studio is built on).

One tap & we’re rolling: Studio sets your camera, takes orders by voice and, soon, hands you a first
cut. Camera control, speech recognition and text models run on your own machine.

## How it works

Plug in a Sony, Nikon or Canon camera over USB and Studio connects to it. From one screen you can set
exposure, focus and white balance, watch live view, take a photo or record, and download what’s on the
card. Return takes a photo and F focuses; the Camera menu has a key for every toolbar button, and
Settings › Shortcuts sets keys that work from any app (Voice starts as ⌃⌥⌘V). With several cameras
attached, choose the one Studio controls from the camera pill above the picture.
`DARKGRADE_CAMERA=VID:PID` (as for the `darkgrade` CLI, e.g. `054c:0e78`) narrows Studio to one
model, and `VID:PID:SERIAL` to one of two of the same model.

Press **Voice** and say what you want: *“set ISO to 800”*, *“take a photo”*, *“start recording”*.

To let an assistant like Claude run the camera, turn on **Let AI apps control the camera** in
Settings. Only apps on your Mac can connect. The [MCP quickstart](https://darkgrade.com/docs/ai)
has the steps for each AI app.

## Run locally

```bash
bun install
bun run studio
```

Needs an Apple silicon Mac. Voice downloads its
speech model, Underdog Bark 3.0 Plus (CC BY-NC 4.0), on first use. `bun run studio:bundle` builds the
Mac app.

## End-to-end walk

`bun run --cwd apps/studio e2e` launches the built Studio (`bun run --cwd apps/studio build` first)
with Playwright's Electron support, once per attached camera inside the camera lease, and walks the
feature list. That covers readouts, every setting row (changed, read back from the camera,
restored), focus, photo, recording, the card browser, the sidebar switches, the Camera menu and
Settings › Shortcuts. Each step checks the UI and the value the camera reports through
`window.studio`, fails on camera errors in Studio's log, and saves a screenshot to
`e2e/results/<VID-PID>/`.

- **What it leaves:** two photos and two short clips stay on the card. It never deletes or formats,
  and it removes only the download copy it made itself.
- **Options:** `DARKGRADE_CAMERA=054c:0e78` walks one body. `DARKGRADE_E2E_VISION=1` also flips
  Depth Pro and SAM 3 (which may download models). `bun run --cwd apps/studio typecheck:e2e`
  type-checks the walk.
- **Background:** it runs in the background by default (`STUDIO_E2E_BACKGROUND=1`: no Dock icon,
  windows never shown or focused) and skips the one step that needs the window in front, Camera ›
  Voice. `STUDIO_E2E_BACKGROUND=0` runs it in front.
- **Before you start:** quit Studio first, since the lease refuses to start while it runs. Each
  camera needs PC Remote mode and a card with room for a photo and a clip.
