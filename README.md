# <a href="https://darkgrade.com" target="_blank"><picture><source media="(prefers-color-scheme: dark)" srcset="apps/darkgrade.com/public/darkgrade_combo_dark.svg"><img alt="Darkgrade" height="30" style="height:30px;" src="apps/darkgrade.com/public/darkgrade_combo_light.svg"></picture></a>

**Darkgrade is software that runs Sony, Canon and Nikon cameras from a computer: settings, focus, photos,
live view, video and the files on the card.** It comes as four products:

| Product | For | What it is | Start here |
| --- | --- | --- | --- |
| **Studio** | Creatives | A Mac app: live view, every setting, photos, video and the card on one screen, by mouse, keyboard or voice. No code. | [Studio quickstart](https://darkgrade.com/docs/studio) |
| **MCP** | AI directors | A tool for every camera operation, so Claude, Cursor or any MCP app can set the camera, focus and shoot when you ask. | [MCP quickstart](https://darkgrade.com/docs/ai) |
| **CLI** | Hackers | The `darkgrade` command: one command per camera operation, with `--json` for scripts and cron. | [CLI quickstart](https://darkgrade.com/docs/cli) |
| **Slate** | Developers | The TypeScript library, `@darkgrade/slate`, that the other three are built on. | [Slate quickstart](https://darkgrade.com/docs/slate/getting_started/quickstart) |

## Studio

A Mac app for creatives: live view, every setting, photos, video and the card on one screen, by mouse, keyboard or voice. [Studio quickstart](https://darkgrade.com/docs/studio)

## MCP

Camera tools for AI directors: Claude, Cursor or any MCP app sets the camera, focuses and shoots when you ask. [MCP quickstart](https://darkgrade.com/docs/ai)

```sh
claude mcp add darkgrade -- npx -y darkgrade mcp
```

## CLI

The `darkgrade` command for hackers: one command per camera operation, with `--json` for scripts and cron. [CLI quickstart](https://darkgrade.com/docs/cli)

```sh
npx darkgrade camera set-iso 'ISO 800'
npx darkgrade camera take-photo
```

## Slate

The TypeScript library for developers, `@darkgrade/slate`, that the other three are built on. [Slate quickstart](https://darkgrade.com/docs/slate/getting_started/quickstart)

```typescript
import { Camera } from '@darkgrade/slate'

const camera = new Camera()
await camera.connect()
try {
    await camera.setIso('ISO 800')
    const photo = await camera.takePhoto()
    console.log(photo.name)
} finally {
    await camera.disconnect()
}
```
