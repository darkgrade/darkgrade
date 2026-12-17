# <a href="https://darkgrade.com" target="_blank"><picture><source media="(prefers-color-scheme: dark)" srcset="https://darkgrade.com/darkgrade_combo_dark.svg"><img alt="Darkgrade" height="30" style="height:30px;" src="https://darkgrade.com/darkgrade_combo_light.svg"></picture></a>

**Darkgrade is software that runs Sony, Canon and Nikon cameras from a computer: settings, focus, photos,
live view, video and the files on the card.** It comes as four products:

| Product | For | What it is | Start here |
| --- | --- | --- | --- |
| **Studio** | Creatives | A Mac app: live view, every setting, photos, video and the card on one screen, by mouse, keyboard or voice. No code. | [Studio quickstart](https://darkgrade.com/docs/studio) |
| **MCP** | AI directors | A tool for every camera operation, so Claude, Cursor or any MCP app can set the camera, focus and shoot when you ask. | [MCP quickstart](https://darkgrade.com/docs/ai) |
| **CLI** | Hackers | The `darkgrade` command: one command per camera operation, with `--json` for scripts and cron. | [CLI quickstart](https://darkgrade.com/docs/cli) |
| **Slate** | Developers | The TypeScript library, `@darkgrade/slate`, that the other three are built on. | [Slate quickstart](https://darkgrade.com/docs/slate/getting_started/quickstart) |

Plug the camera in over USB; put a Sony's USB mode at **PC Remote**.
[Will it work on my camera?](https://darkgrade.com/docs/slate/getting_started/camera-compatibility) lists
every supported body.

## Studio

Needs a Mac with Apple silicon. Studio is in alpha: ask for a build on [Discord](https://discord.com/invite/fbDbdJv9dX).

## MCP

Let Claude Code run the camera. [Other AI apps](https://darkgrade.com/docs/cli/mcp) take the same command.

```sh
claude mcp add darkgrade -- npx -y darkgrade mcp
```

## CLI

`npx` fetches the command the first time. [Every command and flag](https://darkgrade.com/docs/cli/commands)

```sh
npx darkgrade doctor                     # is this computer and camera ready?
npx darkgrade camera set-iso 'ISO 800'   # prints the value the camera read back
npx darkgrade camera take-photo --destination computer --output photo.jpg
```

## Slate

The same code for every brand, over USB or PTP/IP, with no manufacturer SDK.
[Sony PC Remote over Wi-Fi](https://darkgrade.com/docs/slate/getting_started/ptp-ip#sony-pc-remote) is experimental in Slate. A paired Sony can use a saved access point while the computer stays online.
[Every method, setting and error](https://darkgrade.com/docs/slate/getting_started/camera)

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

## Requirements and help

MCP, the CLI and Slate need Node.js 22.18 or later, on macOS or Linux. Darkgrade is in alpha: names and
behaviour can change between releases. Questions and camera reports:
[Discord](https://discord.com/invite/fbDbdJv9dX) or [GitHub issues](https://github.com/darkgrade/darkgrade/issues).
