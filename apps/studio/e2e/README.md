# Studio end-to-end walk

Launches the built Studio with Playwright's Electron support, waits for the camera and walks the
feature list: battery and card readouts and the camera display switch, every setting row (changed,
read back from the camera, restored, each under its section: Exposure, Colour, Focus, Lens, Recording),
click-to-focus then Focus (button and F), take photo, record then stop, the card browser's search,
selection, thumbnail, preview and download, the sidebar's switches, the Camera menu (each item presses
its toolbar button) and Settings › Shortcuts (one recorded and cleared, then put back). Each step checks the UI and
the value the camera reports through Studio's main process (`window.studio`), fails on camera errors
in Studio's log, and saves a screenshot to `e2e/results/<VID-PID>/`.

It takes two photos and two short clips on the card (the toolbar's and the Camera menu's) and leaves
them there; it never deletes or formats. Studio numbers a download whose name is already in the folder
(`name (2).jpg`); the walk removes the copy it made and no other.

```sh
bun run --cwd apps/studio build          # the walk runs out/main/index.js
bun run --cwd apps/studio e2e            # once per attached camera, each inside the camera lease
DARKGRADE_CAMERA=054c:0e78 bun run --cwd apps/studio e2e   # one body
DARKGRADE_E2E_VISION=1 bun run --cwd apps/studio e2e       # also flip Depth Pro and SAM 3 (may download models)
bun run --cwd apps/studio typecheck:e2e
```

The walk launches Studio in the background (`STUDIO_E2E_BACKGROUND=1`, the runner's default): no Dock icon,
and its windows are never shown or focused, so it does not take the keyboard from whoever is using the
Mac; screenshots are taken all the same. It then skips the one step that needs Studio's window in front
(Camera › Voice). `STUDIO_E2E_BACKGROUND=0` runs it in front.

Quit Studio first: the lease refuses to start while it runs. Each camera needs PC Remote mode, a card
with room for one photo and a clip, and Studio's own handling of `DARKGRADE_CAMERA` to pick the body.
