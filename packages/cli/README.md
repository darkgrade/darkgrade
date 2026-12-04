# <a href="https://darkgrade.com" target="_blank"><picture><source media="(prefers-color-scheme: dark)" srcset="https://darkgrade.com/darkgrade_combo_dark.svg"><img alt="Darkgrade" height="30" style="height:30px;" src="https://darkgrade.com/darkgrade_combo_light.svg"></picture></a>

**`darkgrade` is the command that runs a Sony, Canon or Nikon camera from your terminal: one command per
camera operation, with `--json` for scripts and cron, and `darkgrade mcp` to hand the camera to Claude or
Cursor.**

Plug in a camera and run (`npx` fetches the command the first time):

```sh
npx darkgrade doctor                     # is this computer and camera ready?
npx darkgrade camera set-iso 'ISO 800'   # prints the value the camera read back
npx darkgrade camera take-photo --destination computer --output photo.jpg
```

Let Claude Code run the camera:

```sh
claude mcp add darkgrade -- npx -y darkgrade mcp
```

Needs Node.js 22.18 or later, on macOS or Linux. Put a Sony's USB mode at **PC Remote**.

| Start here | |
| --- | --- |
| [CLI quickstart](https://darkgrade.com/docs/cli) | Install, first commands, and what a camera needs |
| [Command reference](https://darkgrade.com/docs/cli/commands) | Every command and flag |
| [Scripts and automations](https://darkgrade.com/docs/cli/scripting) | `--json`, exit codes and timelapses |
| [Serve your camera to an AI app](https://darkgrade.com/docs/cli/mcp) | Claude Desktop, Cursor, VS Code and the rest |
| [Will it work on my camera?](https://darkgrade.com/docs/slate/getting_started/camera-compatibility) | Every supported body |

The CLI is one of Darkgrade's products, with [Studio](https://darkgrade.com/docs/studio) (a Mac app),
[MCP](https://darkgrade.com/docs/ai) (camera tools for AI apps) and [Slate](https://darkgrade.com/docs/slate)
(the TypeScript library under all of them). It is in alpha. Questions and camera reports:
[Discord](https://discord.gg/fbDbdJv9dX) or [GitHub issues](https://github.com/darkgrade/darkgrade/issues).

[Fair Core License 1.0, ALv2 future license](https://github.com/darkgrade/darkgrade/blob/main/LICENSE): each
version becomes Apache 2.0 two years after its release.
