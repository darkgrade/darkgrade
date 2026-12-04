# <a href="https://darkgrade.com" target="_blank"><picture><source media="(prefers-color-scheme: dark)" srcset="apps/darkgrade.com/public/darkgrade_combo_dark.svg"><img alt="Darkgrade" height="30" style="height:30px;" src="apps/darkgrade.com/public/darkgrade_combo_light.svg"></picture></a>

Control your Sony, Canon or Nikon camera from a desktop app, AI agents over MCP, a CLI, or TypeScript.

Darkgrade runs a camera from a computer over USB: settings, focus, photos, live view, video and the
files on the card. It comes as four products, built on the same library, so a setting has the same name
and the same values in all of them, on every brand.

| Product | For | What it is | Start here |
| --- | --- | --- | --- |
| **Studio** | Creatives | A Mac app: live view, every setting, photos, video and the card on one screen, by mouse, keyboard or voice. No code. | [Studio quickstart](https://darkgrade.com/docs/studio) |
| **MCP** | AI directors | A tool for every camera operation, so Claude, Cursor or any MCP app can set the camera, focus and shoot when you ask. | [MCP quickstart](https://darkgrade.com/docs/ai) |
| **CLI** | Hackers | The `darkgrade` command: one command per camera operation, with `--json` for scripts and cron. | [CLI quickstart](https://darkgrade.com/docs/cli) |
| **Slate** | Developers | The TypeScript library, `@darkgrade/slate`, that the other three are built on. | [Slate quickstart](https://darkgrade.com/docs/slate/getting_started/quickstart) |

Darkgrade is in alpha: names and behaviour can change between releases.
[Docs](https://darkgrade.com/docs/overview) ·
[Is my camera supported?](https://darkgrade.com/docs/slate/getting_started/camera-compatibility) ·
[Discord](https://discord.gg/fbDbdJv9dX)

## Studio

For creatives. Plug in the camera and see what it sees: live view with scopes, every setting in one
sidebar, photos, recording, and the files on the card. You can also say what you want out loud.

Studio needs a Mac with Apple silicon. Its download is not public yet: ask for a build on
[Discord](https://discord.gg/fbDbdJv9dX), or [run it from source](#run-locally).
[Studio quickstart](https://darkgrade.com/docs/studio).

## MCP

For AI directors. Every camera operation is an MCP tool (`camera_set_iso`, `camera_take_photo`), so
an AI app sets exposure, focuses, shoots and records when you ask in your own words. The tools can be
served three ways: by Studio, by one CLI command, or by
[your own server](https://darkgrade.com/docs/ai/server) written with Slate.

To let Claude Code run the camera with no Studio and no code:

```sh
claude mcp add darkgrade -- npx -y darkgrade mcp
```

The same server in an editor: [add to Cursor](https://cursor.com/en/install-mcp?name=darkgrade&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsImRhcmtncmFkZSIsIm1jcCJdfQ%3D%3D) ·
[add to VS Code](https://vscode.dev/redirect?url=vscode%3Amcp%2Finstall%3F%257B%2522name%2522%253A%2522darkgrade%2522%252C%2522command%2522%253A%2522npx%2522%252C%2522args%2522%253A%255B%2522-y%2522%252C%2522darkgrade%2522%252C%2522mcp%2522%255D%257D).
[MCP quickstart](https://darkgrade.com/docs/ai) ·
[setup for each app](https://darkgrade.com/docs/ai/clients).

## CLI

For hackers. Each command opens the camera, does one thing and exits, so it fits in a shell script, a
cron job or a home automation. It is on npm as [`darkgrade`](https://www.npmjs.com/package/darkgrade)
and runs with nothing installed (Node.js 22.18 or later, macOS or Linux):

```sh
npx darkgrade doctor                     # is this computer and camera ready?
npx darkgrade camera set-iso 'ISO 800'   # prints the value the camera read back
npx darkgrade camera take-photo --destination computer --output photo.jpg
```

[CLI quickstart](https://darkgrade.com/docs/cli) ·
[scripts and automations](https://darkgrade.com/docs/cli/scripting).

## Slate

For developers. One `Camera` class for Sony, Canon and Nikon, speaking the camera's own protocol
(PTP) with no manufacturer SDK to install. Your code gets every control, each photo's bytes, live-view
frames and the camera's events.

```typescript
import { Camera } from '@darkgrade/slate'

const camera = new Camera()
await camera.connect()
try {
    console.log(await camera.setIso('ISO 800')) // the value the camera read back
    const photo = await camera.takePhoto()
    console.log(photo.name)
} finally {
    await camera.disconnect()
}
```

`@darkgrade/slate` is not on npm yet: until it is,
[build it from source](packages/slate/README.md#use-it-today).
[Slate quickstart](https://darkgrade.com/docs/slate/getting_started/quickstart) ·
[API reference](https://darkgrade.com/docs/slate/getting_started/camera).

## Cameras

Sony, Canon and Nikon, over USB. [Camera compatibility](https://darkgrade.com/docs/slate/getting_started/camera-compatibility)
lists every model and what each brand supports. Slate can also connect to some cameras
[over Wi-Fi](https://darkgrade.com/docs/slate/getting_started/ptp-ip).

## Run locally

```sh
bun install
bun run studio
```

Needs an Apple silicon Mac.

Slate also owns the [telemetry client and server](packages/slate/telemetry/README.md).
The server is an explicit `@darkgrade/slate/telemetry/server` entry, with a separate
Postgres adapter; importing camera or browser APIs does not start it.
