# Architecture

Vela is two web pages and one Go program.

```
  phone browser                    the television
 ┌──────────────┐   Wi-Fi   ┌──────────────────────────────────┐
 │ remote.html  │◄─────────►│ vela (Go, port 8352)             │
 └──────────────┘ WebSocket │   ▲ WebSocket       │ MQTT, UPnP │
                            │   ▼                 ▼            │
                            │ index.html     the set's own     │
                            │ (its browser)  remote services   │
                            └──────────────────────────────────┘
```

- **The launcher** (`index.html`, `src/`) is what the TV shows.
- **The remote** (`remote.html`, `src/remote/`) is what a phone shows.
- **The server** (`server/`) serves both pages, carries messages between them, and controls
  the television. The built pages are embedded in its binary, so there is one file to install.

The launcher also works as a plain web page without the server. It then has no phone remote.

## Where things are

| Folder | What is in it |
| --- | --- |
| `src/core/` | Springs, remote input, page handling, clock, preferences, fitting the frame to the screen |
| `src/home/` | The home screen: the sea, the tiles, daylight, launch transitions |
| `src/features/` | Settings, search, quick panel, phone pairing, the rest state |
| `src/data/` | The tiles and pages (`catalog.ts`) and their marks (`marks.ts`) |
| `src/bridge/` | The boundary between the screens and the television |
| `src/link/` | The TV's side of the phone link, and the message types |
| `src/remote/` | The phone remote |
| `server/internal/web` | HTTP, sign-in endpoints, request checks |
| `server/internal/hub` | Messages between TV, phones and driver |
| `server/internal/auth` | Password, setup code, sessions, rate limits |
| `server/internal/tv` | The driver interface |
| `server/internal/hisense` | The driver for VIDAA sets |
| `server/internal/lan` | Finds the address a phone can open |
| `deploy/` | What goes on the TV, and a test that runs it under QEMU |
| `tools/check/` | Browser and end-to-end checks |
| `tools/render/` | Blender and Python scripts that made the images and the font subset |

## Rules the code keeps

**Nothing pretends.** A screen never talks to the television directly. It asks a
`LauncherBridge` (`src/bridge/bridge.ts`), where a capability that is `null` does not exist
and the screens leave it out. On a computer a mock bridge answers for everything; on a TV
only what really works is offered, and a name or model it cannot find out is left out. The phone
follows the same rule through `caps`.

**Only `transform` and `opacity` move.** The TV has a slow processor and an old browser.
All motion runs through one spring loop (`src/core/spring.ts`), which stops when nothing
moves. Springs can be interrupted and keep their speed.

**Old engines only.** Both pages are built for Chrome 87. That rules out newer APIs such as
`:has()`, container queries, `structuredClone` and `Array.prototype.at`. The bundler lowers
syntax, not missing APIs.

**One layout.** Everything is placed on a 1920 × 1080 frame, scaled to fit the window.

**Daylight needs no location.** Sunrise and sunset are estimated from the date for a fixed
latitude of 43° north (`src/home/daylight.ts`). Settings can also pin one sea.

## Building

`npm run build` writes the pages to `dist/`, with a copy of `THIRD_PARTY_NOTICES.md` beside them.
`server/build.sh` copies them into the server and builds three binaries: `vela` for this machine,
`vela-arm` (ARMv7) and `vela-arm64`.

The pages are only embedded with the Go build tag `pages`. A plain `go build` compiles, but
serves a placeholder that says so. Always use `server/build.sh` for anything that goes on a TV.

## Checks

`npm run check` builds into a temporary folder and runs the Go tests, the browser checks and
an end-to-end run with the real server. Two more are run by hand:

- `deploy/test/emu-test.sh` runs the ARM binaries under QEMU, with the supervisor.
- `tools/check/cr88.mjs` measures the launcher in a real Chromium 88 with a slowed processor.
