# <a href="https://darkgrade.com" target="_blank"><picture><source media="(prefers-color-scheme: dark)" srcset="apps/darkgrade.com/public/darkgrade_combo_dark.svg"><img alt="Darkgrade" height="30" style="height:30px;" src="apps/darkgrade.com/public/darkgrade_combo_light.svg"></picture></a>

**Darkgrade is software that runs Sony, Canon and Nikon cameras from a computer: settings, focus, photos,
live view, video and the files on the card.** It works with
[97 Sony, Canon and Nikon cameras](https://darkgrade.com/docs/slate/getting_started/camera-compatibility)
(30 Sony, 52 Canon, 15 Nikon) and comes as four products:

| Product | For | What it is |
| --- | --- | --- |
| [**Darkgrade Studio**](https://darkgrade.com/docs/studio) | Creatives | A Mac app: live view, every setting, photos, video and the card on one screen, by mouse, keyboard or voice. |
| [**Darkgrade MCP**](https://darkgrade.com/docs/ai) | AI directors | Camera tools for Claude, Cursor and any MCP app: ask in your own words and it sets the camera, focuses and shoots. |
| [**Darkgrade CLI**](https://darkgrade.com/docs/cli) | Hackers | The `darkgrade` command: every camera operation in one line, with `--json` for scripts and cron. |
| [**Darkgrade Slate**](https://darkgrade.com/docs/slate) | Developers | The TypeScript library, `@darkgrade/slate`, that the other three are built on. |

**Status: alpha.** [darkgrade.com](https://darkgrade.com) · [Docs](https://darkgrade.com/docs/overview) ·
[Is my camera supported?](https://darkgrade.com/docs/slate/getting_started/camera-compatibility) ·
[Discord](https://discord.gg/fbDbdJv9dX)

## Try it

Plug in a camera, switch it on, and run (Node.js 22.18 or later, macOS or Linux; nothing to install):

```sh
npx darkgrade doctor                     # is this computer and camera ready?
npx darkgrade camera set-iso 'ISO 800'   # prints the value the camera read back
npx darkgrade camera take-photo --destination computer --output photo.jpg
```

To let Claude Code run the camera, with no Studio and no code:

```sh
claude mcp add darkgrade -- npx -y darkgrade mcp
```

One click adds the same server to an editor: [add to Cursor](https://cursor.com/en/install-mcp?name=darkgrade&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsImRhcmtncmFkZSIsIm1jcCJdfQ%3D%3D) ·
[add to VS Code](https://vscode.dev/redirect?url=vscode%3Amcp%2Finstall%3F%257B%2522name%2522%253A%2522darkgrade%2522%252C%2522command%2522%253A%2522npx%2522%252C%2522args%2522%253A%255B%2522-y%2522%252C%2522darkgrade%2522%252C%2522mcp%2522%255D%257D).
[Serve your camera to an AI app](https://darkgrade.com/docs/cli/mcp) has each app's configuration.

The MCP tools can be served three ways: by Studio (Mac, no code), by that one command, or by
[your own server](https://darkgrade.com/docs/ai/server) written with Slate.

## The four products

### Studio: one tap & we’re rolling

A Mac app that sets your camera, takes orders by voice and, soon, hands you a first cut.

- Your camera, set in one tap
- Works with the Sony, Canon and Nikon cameras you already own
- Voice control for your camera
- Next: a first cut soon after you stop recording

Studio is in alpha and needs an Apple silicon Mac: ask for a build on
[Discord](https://discord.gg/fbDbdJv9dX), or [run it from source](#run-locally).

### MCP: Claude and Cursor direct the camera

Every camera operation is an MCP tool (`camera_set_iso`, `camera_take_photo`), so an AI app can set
exposure, focus, shoot and record by being asked. [MCP quickstart](https://darkgrade.com/docs/ai).

### CLI: the `darkgrade` command

The same operations as terminal commands (`darkgrade camera set-iso 'ISO 800'`), published on npm as
[`darkgrade`](https://www.npmjs.com/package/darkgrade). [CLI quickstart](https://darkgrade.com/docs/cli).

### Slate: your camera takes requests now

A library that lets your app, script or local model run your camera. Open source and free to use.

- Control your camera from your own app
- Sony, Canon and Nikon through one API
- Local models drive it over MCP
- Next: more camera brands

`@darkgrade/slate` is not on npm yet: until it is, [build it from source](packages/slate/README.md#use-it-today).
Slate was previously called Link (`@darkgrade/link`).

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

Camera control, speech recognition and text models run on your machine by default.
See [which cameras work](https://darkgrade.com/docs/slate/getting_started/camera-compatibility)
and [the Slate docs](https://darkgrade.com/docs/slate).

## Run locally

```sh
bun install
bun run studio
```

Needs an Apple silicon Mac.

Slate also owns the [telemetry client and server](packages/slate/telemetry/README.md).
The server is an explicit `@darkgrade/slate/telemetry/server` entry, with a separate
Postgres adapter; importing camera or browser APIs does not start it.
