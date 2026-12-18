# <a href="https://darkgrade.com" target="_blank"><picture><source media="(prefers-color-scheme: dark)" srcset="https://darkgrade.com/darkgrade_combo_dark.svg"><img alt="Darkgrade" height="30" style="height:30px;" src="https://darkgrade.com/darkgrade_combo_light.svg"></picture></a>

**Darkgrade Slate (`@darkgrade/slate`) is the TypeScript library that runs Sony, Canon and Nikon cameras
from Node.js: settings, focus, photos, live view, video and the files on the card, over USB or PTP/IP,
with the same code for every brand and no manufacturer SDK.**

```sh
npm install @darkgrade/slate
```

```typescript
import { Camera } from '@darkgrade/slate'

const camera = new Camera()
await camera.connect() // finds the camera on USB and picks its driver
try {
    console.log(await camera.setShutterSpeed('1/250')) // the value the camera read back
    await camera.setIso('ISO 800')
    const photo = await camera.takePhoto({ destination: 'computer' })
    fs.writeFileSync(photo.name, photo.data)
} finally {
    await camera.disconnect()
}
```

For a settings UI, `getCapabilities()` groups the observed controls; [camera events](https://darkgrade.com/docs/slate/guides/events) tell you when to refresh them and the battery, cards and recording state. For a cached file list, subscribe to `mediaInventoryChanged`, not `cardChanged`.

Needs Node.js 22.18 or later, on macOS or Linux. Put a Sony's USB mode at **PC Remote**.
For [Sony PC Remote over Wi-Fi](https://darkgrade.com/docs/slate/getting_started/ptp-ip#sony-pc-remote), start with the experimental
`connectSonyWifiCamera` in `@darkgrade/slate/protocol`. It returns a regular `Camera`.
For a paired body on a saved network, call `requestSonyWifi` first to request remote control over Bluetooth.
Pass `enableWifi: true` only with permission to leave Wi-Fi Connect on. The host handles pairing and network discovery.

For [Canon over Wi-Fi](https://darkgrade.com/docs/slate/getting_started/ptp-ip#canon-over-ptpip), use
`discoverCanonWifiCameras` and `connectCanonWifiCamera` from `@darkgrade/slate/protocol` with the camera’s EOS Utility profile.
The returned `Camera` uses the same methods as USB. Check `getCapabilities()` for available operations.

| Start here | |
| --- | --- |
| [Quickstart](https://darkgrade.com/docs/slate/getting_started/quickstart) | Your first photo, then a tour of `Camera` |
| [Will it work on my camera?](https://darkgrade.com/docs/slate/getting_started/camera-compatibility) | Every supported body, and what each brand can do |
| [Camera API](https://darkgrade.com/docs/slate/getting_started/camera) | Every method, setting and error |
| [Build with an AI agent](https://darkgrade.com/docs/ai/docs) | Give Claude Code or Cursor these docs while it writes your code |

Slate is the library under Darkgrade's other products: [Studio](https://darkgrade.com/docs/studio) (a Mac
app), [MCP](https://darkgrade.com/docs/ai) (camera tools for AI apps) and the
[CLI](https://darkgrade.com/docs/cli) (`npx darkgrade`). It is in alpha: names and behaviour can change
between releases. Questions and camera reports: [Discord](https://discord.com/invite/fbDbdJv9dX) or
[GitHub issues](https://github.com/darkgrade/darkgrade/issues).
