# Installing on a TV

These steps come from one set: a Hisense 43A5FE, VIDAA U07.51, firmware V0010.09.09A.P0930.
Paths and boot hooks may differ on others.

> **You can break your TV.** This needs root and changes files the set reads at power-on. Back up
> every file before you edit it, keep a way in that does not depend on Vela, and never write to
> `/`, `/usr` or `/opt`: they are covered by verified boot.

## You need

- A **rooted** set with a shell and a script that runs at power-on. Getting there is not covered.
- A **client certificate** for the set's remote service, see [HISENSE.md](HISENSE.md). Without it
  Vela can be opened by hand, but cannot act as the launcher.

## How it works

VIDAA has no setting for a default launcher. Its own home screen always starts first, and Vela
opens over it:

1. The boot script starts `supervisor.sh`, which keeps the server running on port 8352.
2. Vela is registered as a web app that opens `http://127.0.0.1:8352/` in the TV's browser.
3. The server connects to the set's remote service and opens that app. Whenever the set reports
   its own home screen in front, the server opens Vela again.

The stock home screen is therefore visible for a moment after power-on.

## 1. Build and copy

```bash
npm run server       # builds the pages and the ARM binary
deploy/stage.sh      # puts the binary into deploy/vela/bin
```

Copy the contents of `deploy/vela/` to `/APPS/vela` on the TV, and check that `bin/vela` and
`supervisor.sh` are executable. For the binary, a small HTTP server on the PC is far quicker than
pasting through a shell. Compare checksums afterwards.

## 2. Configure

Put the certificate at `/APPS/vela/private/vidaa_client.pem` with mode 600, and edit
`/APPS/vela/vela.conf`:

```sh
VELA_NAME="Living room"
VELA_TV_CERT="/APPS/vela/private/vidaa_client.pem"
VELA_TV_KEY="/APPS/vela/private/vidaa_client.pem"
VELA_LAUNCHER_APP="vela"
```

Then pair, on the TV:

```sh
/APPS/vela/bin/vela pair-tv --data /APPS/vela/data \
  --tv-cert /APPS/vela/private/vidaa_client.pem \
  --tv-key /APPS/vela/private/vidaa_client.pem 127.0.0.1
```

## 3. Register the app

Installed web apps are listed in `/APPS/websdk/Appinfo.json`. Back it up, then add this to its
`AppInfo` array. Keep the file's owner and mode, or the set may no longer be able to read it.

```json
{
  "Id": "vela",
  "AppName": "Vela",
  "Title": "Vela",
  "URL": "http://127.0.0.1:8352/",
  "StartCommand": "http://127.0.0.1:8352/",
  "Type": "Browser",
  "StoreType": "custom",
  "PreInstall": false,
  "RunTimes": 0
}
```

`VELA_LAUNCHER_APP` must match the `Id` or the `AppName`.

## 4. Start at power-on

Call `deploy/autostart`, or `/APPS/vela/supervisor.sh &`, from the set's boot script. Put it
**after** whatever opens your root shell, so a mistake here cannot lock you out.

The firewall drops incoming connections by default, so phones also need port 8352 opened. The
firmware clears added rules from time to time, so the rule has to be put back in a loop:

```sh
(while :; do
  iptables -C INPUT -p tcp --dport 8352 -j ACCEPT 2>/dev/null ||
    iptables -I INPUT 1 -p tcp --dport 8352 -j ACCEPT
  sleep 20
done) &
```

Check the script with `sh -n` before you restart the TV.

## Checking

`/APPS/vela/data/supervisor.log` should show lines like these. The remote service takes about half
a minute to come up after a cold start, and Vela keeps trying until then.

```
remote service connected
launcher: opening "vela" (installed)
```

| Problem | Look at |
| --- | --- |
| Black screen, or "This copy was built without its pages" | The binary was made with a plain `go build`. Use `server/build.sh` |
| The stock home screen stays | `VELA_LAUNCHER_APP`, the certificate, the pairing |
| Phones cannot connect | The firewall rule |
| Vela stops when you close the shell | Start the supervisor with `setsid` |

## Removing it

1. Take the lines out of the boot script, or restore its backup.
2. Restore the backup of `Appinfo.json`.
3. Restart the TV and delete `/APPS/vela`.

To keep Vela installed but give the stock home screen back, set `VELA_LAUNCHER_APP=""` and restart
the supervisor.
