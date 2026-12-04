# Darkgrade CLI

**`darkgrade`, the Darkgrade CLI, is a command-line tool that controls a Sony, Canon or Nikon camera
over USB, on macOS or Linux with Node.js 22.18 or later.** Every camera operation is one command:
change a setting, focus, take a photo, record a clip, copy files off the card. Add `--json` and a
command prints one JSON document, for shell scripts, cron jobs and home automations.

Plug in a camera, switch it on, and run (nothing to install: `npx` fetches the CLI the first time):

```sh
npx darkgrade doctor                     # is this computer and camera ready?
npx darkgrade camera set-iso 'ISO 800'   # prints the value the camera read back
npx darkgrade camera take-photo --destination computer --output photo.jpg
```

It works with [Sony, Canon and Nikon cameras](https://darkgrade.com/docs/slate/getting_started/camera-compatibility).
A Sony needs its USB mode set to **PC Remote**.

[CLI docs](https://darkgrade.com/docs/cli) ·
[Command reference](https://darkgrade.com/docs/cli/commands) ·
[Is my camera supported?](https://darkgrade.com/docs/slate/getting_started/camera-compatibility) ·
[Discord](https://discord.gg/fbDbdJv9dX)

## Let Claude or Cursor run the camera

`darkgrade mcp` serves the camera [MCP](https://darkgrade.com/docs/ai) tools over stdio and holds the
attached camera itself: no Studio and no code. One line adds it to Claude Code:

```sh
claude mcp add darkgrade -- npx -y darkgrade mcp
```

Then ask: *“What camera is connected?”* In any other app that starts MCP servers as a command
(Claude Desktop, Cursor), the command is `npx` with the arguments `-y darkgrade mcp`.

- It opens the one attached camera the first time a tool needs it and closes it when the app
  disconnects. With several cameras attached, pass `--camera VID:PID`.
- A photo taken to the computer, or a file downloaded from the card, is saved in `Pictures/Darkgrade`
  in your home folder, or in the folder `--output` names. Nothing is overwritten.
- It holds the camera while the app is connected, so quit Studio and don't run other
  `darkgrade camera` commands at the same time.

One click adds the same server to an editor: [add to Cursor](https://cursor.com/en/install-mcp?name=darkgrade&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsImRhcmtncmFkZSIsIm1jcCJdfQ%3D%3D) ·
[add to VS Code](https://vscode.dev/redirect?url=vscode%3Amcp%2Finstall%3F%257B%2522name%2522%253A%2522darkgrade%2522%252C%2522command%2522%253A%2522npx%2522%252C%2522args%2522%253A%255B%2522-y%2522%252C%2522darkgrade%2522%252C%2522mcp%2522%255D%257D).
[Serve your camera to an AI app](https://darkgrade.com/docs/cli/mcp) has each app's configuration.

## The four Darkgrade products

| Product | For | What it is |
| --- | --- | --- |
| [Studio](https://darkgrade.com/docs/studio) | Creatives | A Mac app: live view, every setting, photos, video and the card on one screen. |
| [MCP](https://darkgrade.com/docs/ai) | AI directors | Camera tools for Claude, Cursor and any MCP app, served by Studio, by `darkgrade mcp`, or by your own server. |
| [CLI](https://darkgrade.com/docs/cli) | Hackers | This package: the `darkgrade` command. |
| [Slate](https://darkgrade.com/docs/slate) | Developers | The TypeScript library, `@darkgrade/slate`, that the other three are built on. |

## Commands at a glance

```sh
darkgrade                      # the commands on one screen
darkgrade help camera          # every camera command
darkgrade doctor               # is this computer and camera ready?
darkgrade cameras              # what is attached
darkgrade camera set-iso 'ISO 800'  # operate the attached camera
darkgrade mcp                  # serve the camera tools to an AI app
darkgrade telemetry benchmark  # run every check on the attached camera
darkgrade telemetry status     # is sharing on?
```

With `npm install -g darkgrade` the command is `darkgrade` without `npx`, with tab completion and
`man darkgrade`.

## Finding your way

- `darkgrade`, `darkgrade --help`, `-h` and `darkgrade help` print the same help and exit 0.
  `darkgrade help <command>`, `<command> --help` and a bare group such as `darkgrade telemetry`
  print help for that command, with examples.
- `darkgrade --version`, `-V` and `darkgrade version` print `darkgrade <version>`.
  `darkgrade version --json` adds the Node version and platform.
- `darkgrade man` opens the manual page (and prints its roff source when piped). A global
  install also registers it, so `man darkgrade` works.
- `darkgrade completions bash|zsh|fish` prints a completion script for commands and flags:

  ```sh
  darkgrade completions zsh > ~/.zfunc/_darkgrade      # with ~/.zfunc on fpath
  darkgrade completions bash > ~/.local/share/bash-completion/completions/darkgrade
  darkgrade completions fish > ~/.config/fish/completions/darkgrade.fish
  ```

- A mistyped command or flag is answered with the closest one (`Unknown command "telemtry".
  Did you mean "telemetry"?`). Nothing is run on a guess.

## Output, colour, animation and questions

Results go to standard output; progress, questions, warnings and errors go to standard error.
A command that was not understood exits 1 and prints nothing on standard output.

| Flag or variable | Effect |
| --- | --- |
| `--json` (where listed) | One JSON document on standard output |
| `-q`, `--quiet` | Results only, no progress |
| `--no-color`, `NO_COLOR` | No colour. `FORCE_COLOR` keeps it when piped; `--no-color` wins over both |
| `--no-progress`, `DARKGRADE_NO_SPINNER` | No spinner; one plain line for each step |
| `--no-input` | Never ask; commands run as they do when piped |
| `CI`, `TERM=dumb` | No spinner and no questions |
| `DARKGRADE_CAMERA=VID:PID` | The camera to use when several are attached (`VID:PID:SERIAL` names one of two alike); `--camera` wins |
| `DARKGRADE_DEBUG` | Print the stack trace of a failure |

Global flags may appear anywhere before `--`; every word after `--` is a value, so a value that
starts with `-` can be passed (`darkgrade camera set-control <id> -- -value`). Colour, the
spinner and questions are used only on a terminal, so pipes and scripts get plain, stable output:

- The spinner shows what a slow step is doing: looking for cameras, connecting, each
  benchmark check with a running count and elapsed time, and network requests.
- `telemetry benchmark` asks which camera to use when several are attached (arrows or a
  number, Enter to choose, Esc to cancel). Without a terminal it lists them for `--camera`.
- `telemetry login` asks for the address when it is left out.
- `telemetry delete` asks for confirmation; `--yes` skips it. Without a terminal it runs
  as before, so existing scripts keep working.
- `telemetry status` prints a short table on a terminal and the same JSON as before when
  piped or with `--json`.

## Commands

- `cameras`: list each attached camera with its USB id and whether it is ready or attached
  in another USB mode. It enumerates USB only; no session is opened. Tab-separated when piped;
  `--json` for scripts.
- `doctor`: check the Node version, the settings folder, the USB driver and the attached
  cameras, and say how to fix what it finds. A missing camera is a warning (exit 0); a failed
  check exits 1. The home folder is written as `~`, so the output can be pasted into an issue.
  `--json` prints `{ version, healthy, checks }`.

### `darkgrade camera`

One command per public Camera operation, named after the library method in kebab-case
(`takePhoto` is `take-photo`), with the same inputs as the library and the `camera_` MCP tools:
required inputs are positional and the rest are flags. Each command opens the attached camera,
does one thing and closes it again. All of them take `--camera VID:PID` (or `VID:PID:SERIAL`, to name one of two bodies of a model) and `--json`.

```sh
darkgrade camera get-info
darkgrade camera get-capabilities --json      # every setting, its choices, and what works now
darkgrade camera set-shutter-speed 1/250      # prints the value the camera read back
darkgrade camera get-white-balance
darkgrade camera set-control iso "ISO 800"    # any setting by id or alias
darkgrade camera set-focus-point 0.5 0.4      # 0-1 from the top-left
darkgrade camera zoom-to 35
darkgrade camera take-photo --destination computer --output photo.jpg
darkgrade camera take-photo --raw-compression Lossless --no-download
darkgrade camera start-recording --duration 10s
darkgrade camera list-media --json
darkgrade camera download-media <id> --output clip.mp4
```

Every setting has `get-<setting>` and `set-<setting>` (`get-iso`, `set-photo-video-mode`,
`set-video-quality` …); `darkgrade help camera` lists them all. Values are Slate's canonical
names (`'f/2.8'`, `'ISO 800'`, `Manual`), and a value the camera does not offer now is refused
before anything is sent. A command is sent once: an unconfirmed result is reported and exits
non-zero, never resent. `start-recording` stays in the foreground holding the session and stops
on Ctrl-C or after `--duration`; `start-zoom` holds the same way and then runs `stop-zoom`. When a
stop cannot be confirmed, `start-recording` and `stop-recording` report the error and do not close
the session, because closing it under a take that may still be running can leave the camera in
another mode. Every command connects itself, so `connect` and `disconnect` only open and close the
camera. `recover` is the software recovery and does not connect first. `watch` streams the
library's events, a line each time a setting changes on the camera or a new photo or clip lands,
until Ctrl-C or `--duration`; it only reads. Inputs are checked against the operation table before
the camera is opened; a wrong one is a usage error.

### `darkgrade mcp`

Serve the camera tools to an AI app over stdio; see
[Let Claude or Cursor run the camera](#let-claude-or-cursor-run-the-camera). Flags: `--camera VID:PID`
and `--output <folder>`. Standard output carries the protocol only.

### `darkgrade telemetry`

The rest are under `darkgrade telemetry`. What is collected and why is in the [privacy policy](https://darkgrade.com/privacy).

- `whoami`: print the persistent random diagnostic ID, never its secret.
- `status`: show the sharing preference and endpoint configuration without contacting the service.
- `login EMAIL`: request a Resend confirmation link to identify your telemetry contributions.
  Open the link within 2 hours; it can be used once.
- `status --email`: read the confirmed email association from the collector, or `contact: null`
  while no email is submitted. Submitted addresses show `verified: false`; a pending replacement
  is returned as `pendingEmail` while the previous verified address stays current. This is an explicit network request.
- `logout`: remove the email association without changing the sharing preference.
- `opt-out`: stop future cloud uploads; local diagnostics are still written.
- `opt-in`: enable sharing again. After deletion this starts a new cloud identity.
- `delete`: disable sharing and delete cloud data; failed deletion remains retryable.
- `benchmark`: find the attached camera and run the full benchmark: identity, storage, every
  readable property, one photo capture/transfer and one live-view frame. Then it prints a short
  summary (model, firmware, properties read, capture/live result, saved profile, upload).
  Capture can write a file on the camera. No format/delete/reset/power operation is included.
  - No camera found: it explains how to connect (Sony USB mode "PC Remote", Fujifilm
    "USB Tether Shooting", not card-reader/mass-storage modes) and exits 1.
  - Several cameras: it uses the only camera-maker device; otherwise it asks on a terminal and
    lists them elsewhere. Choose one with `--camera VID:PID` or `DARKGRADE_CAMERA`.
  - `--no-photo` / `--no-live-view` skip the photo or live-view frame (the older `--no-capture` / `--no-live` still work); `--json` prints the full result.
    `--capture` and `--live` are still accepted and change nothing.

Benchmarks use Slate's existing drivers and bounded transaction deadlines, report each
selected check separately, and always attempt disconnect. A returned media payload proves
a transfer, not independent image decoding or complete model qualification. The initial
benchmark does not test every vendor setting or automatically change exposure settings.
It respects opt-out. On managed test
benches, use the bench/runtime ownership mechanism before opening a camera; do not run a
second direct session over an existing owner.

CLI and Studio share `~/.darkgrade/settings.json`. Set `DARKGRADE_TELEMETRY_URL` to the
collector origin. Email linking is optional and requires sharing to be enabled when requested;
logout still works after opting out. Studio Settings provides
sharing, Copy diagnostic ID, Delete cloud data and the same read-only Check camera run.
The explicit capture/live CLI options remain camera operations, not background telemetry.

Submitting a different address is allowed immediately (up to five confirmations a day).
Verifying the latest address reassigns the installation's entire retained history; previous
links cannot undo it. Private support lookup is in Outpost **Telemetry → Contributors**.
See `packages/slate/docs/telemetry-email-enrollment.md` in the source repository for a test walkthrough.

## Development

Every change to the CLI or Slate on `main` publishes a new build,
and both the `latest` and `alpha` tags point at it.
For local development, build Slate and CLI and run `node packages/cli/dist/main.js`.

This package is a thin executable wrapper. Command parsing, help, completions, the manual
page, preference actions and camera benchmark orchestration live in Slate and are also
available to Node consumers through `runDarkgradeCli` from `@darkgrade/slate/cli`. The
published executable bundles that runner, preserving standalone `npx darkgrade` installation.
The wrapper passes its own version and writes `dist/darkgrade.1` at build time.
