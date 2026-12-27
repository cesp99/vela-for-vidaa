# Vela for VIDAA

A quiet home screen for Hisense VIDAA TVs, and a phone remote to go with it.

![The TV and the phone remote side by side](docs/images/demo.webp)

A sailing boat on an open sea, ten tiles, and nothing else: no ads, no
recommendations, no rows of apps you never installed. The light follows the time of
day, from dawn to night. Leave it alone for a few minutes and the tiles sink away.

|  |  |
| --- | --- |
| ![Home screen by day](docs/images/home-day.webp) | ![Home screen at night](docs/images/home-night.webp) |

## What it does

- **One press to what you use.** Live TV, HDMI 1 to 3, AV and YouTube, in any order you like.
  The YouTube tile opens the TV's own YouTube app.
- **Your phone is a remote.** Scan the code on the TV: swipe to move, tap to select, type on
  its keyboard, change the volume. There is no app to install and no account.
- **Smooth on a slow TV.** Interruptible springs that only move `transform` and `opacity`,
  written for the Chromium 87 generation of TV browsers.
- **Small.** Plain TypeScript with no runtime dependencies, served by one Go program that
  runs on the TV itself.
- **Local.** The launcher and the server talk to your TV and your phone, and nobody else.

![The phone remote](docs/images/remote.webp)

## Status

Vela runs as the launcher on one television: a **Hisense 43A5FE** (VIDAA U07.51). Other
VIDAA sets speak the same protocols but are untested.

- Installing it on the TV needs **root**. This repository does not cover getting it.
- Inputs, apps, keys and power need a **client certificate** that is not included. Without
  it you still get volume and mute. See [docs/HISENSE.md](docs/HISENSE.md).
- The TV's own home screen shows briefly at power-on before Vela opens.
- The AirPlay and Music tiles do not open anything on the TV yet, and picture settings only
  work in the preview.

## Try it on a computer

You need Node 20.11 or newer. No TV required.

```bash
npm install
npm run dev
```

Open the printed address, which only works on this computer. The arrow keys move, Enter selects,
and Esc or Backspace goes back. Press **T** to play a whole day in twelve seconds, or add
`?t=21:30` to pin the clock.

To try the phone remote as well, you need Go 1.26 or newer:

```bash
npm run server       # builds the pages and the server, for this PC and for ARM
server/bin/vela      # then open http://localhost:8352, which plays the TV
```

Go to Settings, Phone remote, and scan the code with a phone on the same network. Choose a
password you use nowhere else: the connection is plain HTTP.

## Put it on a TV

[docs/ONDEVICE.md](docs/ONDEVICE.md) has the steps for a rooted set.

You can also run the server on another computer and only control the TV from there:

```bash
server/bin/vela --tv-host <address of the TV>
```

`server/bin/vela --help` lists every option.

## Documentation

- [ARCHITECTURE.md](docs/ARCHITECTURE.md): how the pieces fit, and where to find things
- [REMOTE.md](docs/REMOTE.md): the phone remote, its messages and its security
- [HISENSE.md](docs/HISENSE.md): how Vela controls the television
- [ONDEVICE.md](docs/ONDEVICE.md): installing it on a rooted set

## Development

```bash
npx playwright-core install firefox   # once, for the browser checks
npm run check                         # everything, in parallel, about a minute
npm run typecheck
npm run build                         # into dist/
```

## Credits

- [Inter](https://rsms.me/inter/) by Rasmus Andersson, under the
  [SIL Open Font License](src/assets/fonts/LICENSE-inter.txt)
- [Lucide](https://lucide.dev) icons, some of which come from
  [Feather](https://feathericons.com) by Cole Bemis, see the
  [third-party notices](THIRD_PARTY_NOTICES.md)
- [pyvidaa](https://github.com/warrenrees/pyvidaa) by Warren Rees (MIT), whose published protocol
  notes and logs the TV login is tested against
- The sea and the boat were rendered in Blender, see `tools/render/`

Vela is an independent project, not affiliated with, endorsed by or sponsored by Hisense, VIDAA,
Google or Apple. The YouTube name and logo belong to Google. Hisense, VIDAA, AirPlay and HDMI are
trademarks of their owners. Names are used only to say what Vela works with.

## License

[MIT](LICENSE) for Vela's own code and artwork. The Inter font and the Lucide icons keep their own
licenses, which are in the [third-party notices](THIRD_PARTY_NOTICES.md).
