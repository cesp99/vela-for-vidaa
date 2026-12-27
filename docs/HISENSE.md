# Controlling a Hisense TV

The driver in `server/internal/hisense` uses the network services a VIDAA set already runs for
Hisense's own phone app. It was tested on a 43A5FE.

Vela contacts a television only when the server is started with `--tv-host`, or when you run
`vela pair-tv <ip>`.

## What works with what

| | Address only | Certificate and pairing |
| --- | --- | --- |
| Volume, mute | yes | yes |
| Arrow keys, select, back, home | | yes |
| Power | | yes |
| Inputs | | yes |
| YouTube | | yes |
| Being the launcher | | yes |

Once a set has been paired, the certificate is needed for volume too: Vela uses it to recognise
the set.

AirPlay is started from the other device, and there is no single app that is "Music", so the
driver opens neither.

## Volume: UPnP

The set is a UPnP media renderer on port 38400 or 18400. Volume and mute go through its
`RenderingControl` service and need no sign-in.

A set that has been idle for long can accept a change and do nothing, so the driver checks
whether the value moved and sends it once more if not.

If the set's address changes, the driver looks for it by its device id. After a pairing, a new
address must also present the pinned certificate. That check is made on the port of the remote
service, 36669. The volume commands themselves go over plain HTTP, which proves nothing about who
answers.

## Everything else: MQTT

The set runs an MQTT 3.1.1 broker over TLS on port 36669. It accepts only clients that present a
certificate it knows.

The constants in the login come from the published notes and logs of
[pyvidaa](https://github.com/warrenrees/pyvidaa) by Warren Rees (MIT), and the tests compare the
login with those logs.

### The client certificate

**This repository does not include one.** You need a PEM
client certificate and key that your set accepts. One file may hold both.

```bash
vela --tv-host <ip> --tv-cert client.pem --tv-key client.pem
```

Keep the file private (`chmod 600`). `.gitignore` excludes `*.pem`, `*.p12` and `*.key`.

### Pairing

Pair once, with the TV on:

```bash
vela pair-tv --tv-cert client.pem --tv-key client.pem <ip>
```

The TV shows four digits for about half a minute. Type them in before they disappear. If you
miss them, run the command again for a new code.

Use the same `--data` folder for pairing and for running the server. Its `tv` subfolder gets:

- `hisense-pairing.json`: the access and refresh tokens, and the fingerprint of the set's
  certificate. **This is a secret.**
- `hisense-seen.json`: the set's last address and device id.

Tokens are renewed at half their life. The set signs its own certificate, so Vela pins the one it
saw while pairing and refuses any other. After a factory reset, delete `hisense-pairing.json` and
pair again.

### Troubleshooting

| Message | Likely cause |
| --- | --- |
| The television refused our client certificate | It is not one this set accepts |
| The television refused the login | Wrong certificate generation, or the TV's clock is wrong |
| The television presented a different certificate | The set was reset or updated, or this is another set |
| The television closed the code | The digits were not entered in time |

After a refused login the driver waits longer each time and then stops until something changes,
because each refusal can put a notice on the screen.

## Options

| Option | What it does |
| --- | --- |
| `--tv-host` | Address of the set, `127.0.0.1` when running on it |
| `--tv-cert`, `--tv-key` | The client certificate and its key |
| `--launcher-app` | Id or name of the VIDAA app to keep in front, see [ONDEVICE.md](ONDEVICE.md) |
