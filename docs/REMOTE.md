# The phone remote

A phone opens a page from the Vela server, signs in once, and becomes the remote.

## Signing in

1. On the TV, open Settings, Phone remote. It shows a QR code and six digits.
2. Scan it, or open the address and type the digits.
3. Choose a password of at least six characters. The setup code then stops working.

Other phones sign in with that password. The TV lists every phone and can sign each one out.

Forgotten the password? Reset it on the TV, or run `vela reset` on the machine the server is
on. That erases the password, signs every phone out and shows a new code.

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

- **Local only.** Connections from outside private, link-local and loopback addresses are
  closed before anything is read.
- **Host check.** Requests must name an IP address, `localhost` or a `.local` name, which stops
  pages on the internet from reaching the server through DNS rebinding.
- **Origin check.** Every WebSocket and every request that changes something must come from
  Vela's own page.
- **Only the TV is the TV.** The launcher and its WebSocket are served to the machine the server
  runs on, plus addresses named with `--screen`. Everybody else is sent to the remote.
- **Password storage.** PBKDF2-SHA256 with a random salt. The iteration count is measured on
  the machine to take about 250 ms, between 30,000 and 600,000.
- **Setup code.** Six random digits, replaced every ten minutes and after five wrong guesses.
- **Rate limits.** After five wrong guesses an address waits 30 seconds, doubling up to
  15 minutes. There is also a limit across all addresses.
- **Sessions.** An `HttpOnly`, `SameSite=Strict` cookie that lasts 180 days from the last use,
  for at most 32 phones.
- **Content Security Policy.** The pages can load only their own files.

State is kept in the `--data` folder, readable by its owner only.

## HTTP

| Request | Body | Answer |
| --- | --- | --- |
| `GET /api/session` | | `{signedIn, needsSetup, name}` |
| `POST /api/setup` | `{code, password}` | 204, 403 wrong code, 409 already set up, 422 too short, 429 locked |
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
