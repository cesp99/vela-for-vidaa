# The phone remote

A phone opens a page from the Vela server, signs in once, and becomes the remote.

## Signing in

1. On the TV, open Settings, Phone remote. It shows a QR code and six digits.
2. Scan it, or open the address and type the digits.
3. Choose a password of at least eight characters. Very common ones are refused. The setup code
   then stops working.

Other phones sign in with that password. The TV lists every phone and can sign each one out. A
phone signed out this way can come back if it knows the password, so to keep somebody out for
good, reset and choose a new one.

Forgotten the password? Choose Reset on the TV, or run `vela reset` on the machine the server is
on. That erases the password, signs every phone out and shows a new code. If the server was
started with `--data`, give `reset` the same folder. On a TV installed as in
[ONDEVICE.md](ONDEVICE.md):

```sh
/APPS/vela/bin/vela reset --data /APPS/vela/data
```

If the folder holds no password, the command says so and exits with status 1.

## Who gets a key press

| Key | Where it goes |
| --- | --- |
| Volume, mute | The television, if the driver can |
| Power | The television, if the driver can |
| Arrows, select, back | Vela. While an input or app has the screen: the television, if the driver can |
| Home | Vela. While an input or app has the screen, the television as well |
| Menu | Vela |

The set's own Home key leads to the maker's home screen, so it is never pressed while Vela is
showing.

## Security

The connection is plain HTTP, because a TV on a home network has no certificate a phone would
trust. Anyone who can watch the network can read the password and the session cookie. Use a
password you use nowhere else, and do not forward the port to the internet.

Within that limit, the server does the following:

- **Local only.** Connections from outside the private, link-local and loopback address ranges
  are closed before anything is read. Only the range is checked, so other private networks that
  can reach the server may connect. So may anything from the internet that your router forwards
  under its own address.
- **Host check.** Requests must name an IP address, `localhost` or a `.local` name, which stops
  pages on the internet from reaching the server through DNS rebinding.
- **Origin check.** Every WebSocket and every request that changes something must say it comes
  from Vela's own page. This binds browsers only: any other program can claim what it likes.
- **Only the TV is the TV.** The launcher and its WebSocket are served to the machine the server
  runs on, plus addresses named with `--screen`. Everybody else is sent to the remote. There is
  no password for this, so it includes every program on that machine and whoever holds a
  `--screen` address. It also includes everybody who comes through a reverse proxy on the same
  machine, so do not put one in front of Vela.
- **Password storage.** PBKDF2-SHA256 with a random salt. The iteration count is measured on
  the machine to take about 250 ms, between 30,000 and 600,000.
- **Setup code.** Six random digits, replaced every ten minutes and after five wrong guesses. One
  replaced because of its age works for two more minutes, for somebody still typing.
- **Limit for each address.** After five wrong guesses an address waits 30 seconds, doubling up to
  15 minutes. That is about 100 guesses a day. In IPv6 a whole /64 network counts as one address.
- **Limit for all addresses together.** Addresses the server does not know share 20 wrong guesses,
  and get one back every two minutes: about 740 on the first day and 720 on each day after, for
  the setup code as for the password. When none is left, they all have to wait.
- **Known addresses.** An address that a signed-in phone has used does not wait for the others, so
  somebody guessing cannot keep your phones out. It still has its own limit. The server knows the
  last 32 such addresses, until it stops or is reset, and learns them again as signed-in phones
  connect.
- **Sessions.** An `HttpOnly`, `SameSite=Strict` cookie that lasts 180 days from the last use,
  for at most 32 phones.
- **Content Security Policy.** The pages can load only their own files.

What remains: somebody who keeps guessing from several addresses can make a phone that is new to
the server wait, and before the first password is chosen every phone is new. Phones that are
signed in are not affected. Take the guessing device off the network, then sign in.

State is kept in the `--data` folder, in files only their owner can read. The folder itself is
closed to other users when the server starts, if the server's user owns it and it holds no other
folders than Vela's.

## HTTP

| Request | Body | Answer |
| --- | --- | --- |
| `GET /api/session` | | `{signedIn, needsSetup, name}` |
| `POST /api/setup` | `{code, password}` | 204, 403 wrong code, 409 already set up, 422 too short or too common, 429 locked |
| `POST /api/login` | `{password}` | 204, 403 wrong password, 409 not set up, 429 locked |
| `POST /api/logout` | | 204 |
| `GET /ws/phone` | | WebSocket, needs the session cookie |
| `GET /ws/tv` | | WebSocket, for the TV only |

A 429 carries `{retry}`, in seconds.

## Messages

Each message is one JSON object in one text frame, and `t` names its kind. Receivers ignore
kinds and fields they do not know, so either side can be newer than the other.
[`src/link/protocol.ts`](../src/link/protocol.ts) has every field.

| From → to | Kinds |
| --- | --- |
| Phone → server | `key`, `open`, `text`, `order` |
| Server → phone | `hello`, `tv`, `state`, `bye` |
| Server → TV | `key`, `open`, `text`, `order`, `pair` |
| TV → server | `state`, `do`, `report`, `forget`, `reset` |

- `state` is always sent whole, never as a difference.
- `caps` says what the driver can do right now: `volume`, `power`, `source`, `app`. The phone
  hides whatever is missing.
- `report` describes the TV's browser and how smoothly it draws. It is written to the server's
  log and goes nowhere else.
