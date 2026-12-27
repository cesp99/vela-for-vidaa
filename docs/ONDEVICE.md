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
`supervisor.sh` are executable. When you update a running copy, stop it first, see
[Stopping and restarting](#stopping-and-restarting), and keep the `vela.conf` that is on the TV.

For the binary, a small HTTP server on the PC is far quicker than pasting through a shell. Anyone on
the network can read what it serves, so give it a new folder that holds only the binary, never one
with the certificate in it. Stop the server as soon as the copy is done, and compare checksums.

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

Installed web apps are listed in `/APPS/websdk/Appinfo.json`. The set must be able to read the file
afterwards, so note its owner and mode, and keep a backup:

```sh
ls -ln /APPS/websdk/Appinfo.json
cp -p /APPS/websdk/Appinfo.json /APPS/websdk/Appinfo.json.vela-bak
```

Copy the file to the PC and add this to its `AppInfo` array:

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

Check the edited file on the PC. A stray comma is enough to break the set's app list:

```bash
python3 -m json.tool Appinfo.json > /dev/null && echo fine
```

Copy it to the TV as `/APPS/vela/Appinfo.new`, compare checksums, and write it into the old file
rather than over it, which keeps the owner and mode:

```sh
cat /APPS/vela/Appinfo.new > /APPS/websdk/Appinfo.json
ls -ln /APPS/websdk/Appinfo.json     # same owner and mode as before
rm /APPS/vela/Appinfo.new
```

Do not restart the TV until both checks are right.

## 4. Start at power-on

Add this line to the set's boot script. Put it **after** whatever opens your root shell, so a mistake
here cannot lock you out.

```sh
/bin/toybox_selinux setsid /APPS/vela/supervisor.sh >/dev/null 2>&1 &
```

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

## Stopping and restarting

After a change to `vela.conf` or a new binary, on the TV:

```sh
/APPS/vela/supervisor.sh stop
/bin/toybox_selinux setsid /APPS/vela/supervisor.sh >/dev/null 2>&1 &
```

`stop` takes the pid from `/APPS/vela/data/supervisor.pid`, makes sure it still is the supervisor,
and waits until it and Vela are gone. Starting a second supervisor is refused, so always stop the
first one. Without `setsid` it ends when you close the shell.

> **Never pick processes to kill by searching `/proc/*/cmdline`.** One wrong match stops the TV's own
> system processes, and Vela's entry there can be empty anyway.

## Checking

`/APPS/vela/data/supervisor.log` should show lines like these. The remote service takes about half
a minute to come up after a cold start, and Vela keeps trying until then.

```
remote service connected
launcher: opening "vela" (installed)
```

The log is kept to about 1 MB, plus one older copy in `supervisor.log.1`.

| Problem | Look at |
| --- | --- |
| Black screen, or "This copy was built without its pages" | The binary was made with a plain `go build`. Use `server/build.sh` |
| The stock home screen stays | `VELA_LAUNCHER_APP`, the certificate, the pairing |
| Phones cannot connect | The firewall rule |
| Vela stops when you close the shell | Start the supervisor with `setsid`, as above |
| The log says "already running" | [Stop the first one](#stopping-and-restarting) |
| The log says "vela exited" again and again | The lines just above it. The wait grows to a minute |
| You forgot the password | `/APPS/vela/bin/vela reset --data /APPS/vela/data` |

The YouTube tile opens the set's own YouTube app.

## Removing it

1. Take Vela's lines out of the boot script, the firewall loop included.
2. Stop the supervisor: `/APPS/vela/supervisor.sh stop`.
3. Take the `vela` entry, and nothing else, out of a fresh copy of `Appinfo.json`. Check it and write
   it back as in [step 3](#3-register-the-app). Do not restore the old backup: the set changes this
   file too, and you would lose every app added since.
4. Restart the TV. When it is up, delete `/APPS/vela`, which also holds the certificate and the
   pairing, and `/APPS/websdk/Appinfo.json.vela-bak`.

To keep Vela installed but give the stock home screen back, set `VELA_LAUNCHER_APP=""` in
`vela.conf` and restart the supervisor.
