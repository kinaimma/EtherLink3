# FrontierNav protocol, version 1

Ether Link (EL3, Go standard library) talks to the FrontierNav Worker (Cloudflare, TypeScript) over one WebSocket.
Everything is encrypted twice: TLS, then a session layer that only the real FrontierNav server can complete.
Access keys and backup codes never cross the wire.

## Endpoints
- `wss://<host>/v1/ws`: the app connection (binary frames). Not behind Cloudflare Access.
- `https://<host>/admin` and `/admin/api/*`: the admin and group-admin website. Behind Cloudflare Access + the Worker's own authenticator check.
- `wss://<host>/v1/relay`: the fleet relay (below), with `Authorization: Bearer <ticket>`.
- `https://<host>/v1/health`: `{"ok":true,"v":1}`.

## Keys
| Name | Type | Where |
|---|---|---|
| Server identity | Ed25519 | private: Worker secret `SERVER_SIGN_KEY` (PKCS8, base64). public: `internal/fnav/server-public.txt` in EL3 (raw 32 bytes, base64) |
| Vault key | AES-256 | Worker secret `VAULT_KEY` (32 bytes, base64). Encrypts stored access keys and authenticator secrets |
| Account | Ed25519 | made by EL3 on first link, kept in the settings file. The public key is the account ID |
| Account box | X25519 | made with the account; its public half is signed by the account key and given to friends for sealed invites |
| Access key | text `FNU-XXXX-XXXX-XXXX` / `FNG-…` | made on the admin site. Never sent. EL3 derives a key pair from it (below) |
| Backup code | text `XXXX-XXXX-XXXX-XXXX-XXXX` | made by EL3. Never sent. Unlocks an encrypted copy of the account keys stored on the server |

Text keys are normalised before use: upper case, `0`→`O`, `1`→`I`, everything but `A–Z 2–9` and `-` removed.
(The alphabet avoids 0/O and 1/I/L so codes read cleanly.)

Derived values (HKDF-SHA256, empty salt unless shown):
- access key pair: `seed = HKDF(ikm = normalised key, salt = "FrontierNav key v1", info = "ed25519", 32)` → Ed25519 private key from seed.
- backup lookup ID: `hex(HKDF(code, "FrontierNav backup v1", "id", 16))`.
- backup wrap key: `HKDF(code, "FrontierNav backup v1", "wrap", 32)`; blob = `nonce(12) || AES-GCM(wrapKey, nonce, json{acct, box}, aad "FN1-backup")`.

## Handshake
1. Client → text frame: `{"t":"hello","v":1,"tr":"3fa9c2d1","app":"3.1.0","ce":B64(client ephemeral X25519 pub),"cn":B64(16 random bytes)}`
   (`tr`: a random trace id for this session, only so the app's and the server's debug logs can be matched up)
2. Server → text frame: `{"t":"hi","v":1,"se":B64(server eph X25519),"sn":B64(16),"sig":B64(Ed25519 sig),"min":"3.1.0","after":unixSecOrNull}`
   - `sig` signs `"FN1-hi" || ce || cn || se || sn` (raw bytes) with the server identity key.
   - The client checks it against its pinned server public key and closes on any mismatch. TLS interception or an impostor fails here.
3. Both: `shared = X25519(eph)`, `h = SHA-256("FN1" || ce || cn || se || sn)`,
   `kc2s = HKDF(shared, salt = h, info = "FN1 c2s", 32)`, `ks2c = HKDF(shared, salt = h, info = "FN1 s2c", 32)`.
4. From here every frame is binary: `seq (8 bytes, big endian) || AES-256-GCM(key, iv = 4 zero bytes || seq, plaintext JSON, aad = "FN1")`.
   Each direction counts from 0 and must go up by exactly 1. Anything else closes the connection.

## Signing in
- `→ {"t":"auth","acct":B64(pub),"box":B64(x25519 pub),"bsig":B64(sig over "FN1-box"||box),"sig":B64(sig over "FN1-auth"||h)}`
  - known account → `← {"t":"me", …}`; unknown → `← {"t":"err","code":"NEED_KEY"}`
- `→ {"t":"register","handle":"…","kpub":B64(access key pub),"ksig":B64(sig by access key over "FN1-reg"||h||acct)}` (after a NEED_KEY auth on the same session)
  - errors: `BAD_KEY` (no such key), `KEY_USED` (user key already bound), `KEY_RETIRED`, `BANNED`, `NO_HANDLE`, `HANDLE_BANNED`.
- `auth` and `register` may carry `handle` (from Game.log). A banned handle answers `err HANDLE_BANNED` and closes the
  connection. (12-21) An account keeps the handle it was registered with: the handle sent later is only the game's
  handle now (`gh`), kept beside it. The account is **verified** (`v`) while the two match. Only the owner can change
  an account's handle (admin "Set handle", when RSI changed it).
- `→ {"t":"restore","id":"<backup lookup id>"}` (before auth) → `← {"t":"backup","blob":B64}` or `err NOT_FOUND`. Rate-limited per connecting IP.
- `→ {"t":"backup","id":"…","blob":B64}` (signed in): store or replace the backup.
- Versions: if the app is older than `min` and `after` has passed (or is null with `crit`), the server sends `{"t":"err","code":"UPDATE","min":"…"}` and closes.

## Signed in
Server → client:
- `me`: `{handle, v, gh, key: {kind, hint} | null, hasBackup, settings, group: {name, admins[], members, online, joined, hint} | null, friends: [F], reqIn: [R], reqOut: [R], blocked: [handle]}`
  - `F = {h, s: "game"|"online"|"off", v, seen, auto, box, bsig, pub}` (`v`: verified, see Signing in) (`box`, `bsig` null when the pair isn't allowed; `pub` is the friend's account key, for pinning); `R = {h, at}`.
  - friend requests nobody answers go after 30 days.
- `pres`: `{h, s, v, seen}`: a friend's status (or verified badge) changed.
  (12-24) `host`: `{f, n}` (fleet name, size) while that friend hosts a fleet and shows it, else null. `g`: their player id while online. Friends only.
- `res`: `{id, list: [{h, s, rel: "friend"|"sent"|"incoming"|"none"}]}`: search results.
- `who`: `{id, list: [{h, on: bool, rel, v, box, bsig, pub}]}`: which of these handles (from your in-game party) are on FrontierNav.
  `on` is false for a player you can't see (not allowed, or their `find` setting hides them from you); then the rest is null.
- `inv`: `{id, from, fleet, box, exp, auto}`: a fleet invite. `box` is sealed to your box key (below).
- `invr`: `{id, from, ok}`: the answer to an invite you sent.
- `freq`: `{h}` someone asked to be friends · `facc`: `{h}` they accepted · `fgone`: `{h}` removed/blocked/out of reach.
- `err`: `{code, msg?, ref?}`; `ok`: `{ref}`; `bye`: `{why}` (deleted, banned, group reset…).

Client → server (each may carry `ref` for the reply):
- `status`: `{s: "game"|"online"}` · `set`: `{appearOffline, find: "all"|"group"|"none", requests: "all"|"group"|"none", autoNonFriends}`
- `search`: `{id, q}` (≥ 2 characters) · `who`: `{id, h: [handles]}`
- `freq` / `facc` / `fdec` / `fcancel` / `fremove` / `block` / `unblock`: `{h}` · `auto`: `{h, on}`
  (`fdec`, `fcancel`, `fremove`, `block`, `unblock` answer `ok` whether or not the handle exists; the other player gets `fgone` only when something between you changed)
- `host`: `{fleet, n}` or `{off: true}`: (12-24) hosting a fleet (or not, or hidden). Friends get it in `pres` and `me`. No answer.
- `jreq`: `{h}`: (12-24) ask friend `h`, who is hosting and showing it, to let you in. `ok {exp}` (2 min); errors NOT_FOUND, NOT_HOSTING, WAIT (already asked), RATE. They get `jreq {h, exp}` and answer with `inv` (your app accepts it by itself) or `jdec`.
- `jdec`: `{h}`: (12-24) turn down `h`'s ask. They get `jdec {h}`.
- `geid`: `{g}`: (12-24) my player id from Game.log (digits). Friends get it as `g` in `pres` and `me` while I show as online, so their Ether Link can tell who formed an in-game party with them (party markers carry only ids). No answer.
- `gh`: `{handle}`: (12-21) the game is signed in with this handle now. `ok`; `me` and friends' `pres` follow when the badge changes.
- `inv`: `{to, fleet, box, auto, fid?}` → server answers `{t:"ok"}` or `err` (`OFFLINE`, `NOT_ALLOWED`, `BAD`: `box` over 4096 characters); expires after 120 s.
  A non-friend who appears offline counts as offline.
- `invr`: `{id, ok}` → `{t:"ok", ticket?}`: (12-21) accepting in time an invite that offered the relay (`fid`) returns
  this player's relay ticket for that fleet (12 hours, for reconnects). Declined or expired: no ticket.
- `leave` (leave group) · `delete` (delete my account)
- `relay`: `{fid}` → `{t:"relay", ticket}`: the host's relay ticket for the fleet it has open (1 hour, asked again for each
  connection to the relay). `fid`: 16 hex characters, new each time the host opens a fleet.
- `rt`: (before 12-21) answers `err UPDATE`: tickets come with an accepted invite now.

Sealed box (invites): `epk(32) || nonce(12) || AES-GCM(HKDF(X25519(eph, recipientBox), salt = epk || recipientBox, info = "FN1 box", 32), nonce, json, aad "FN1-box")`.
The sealed JSON is `{p, sig}`: `p` is the invite `{addr, port, code, fp, relayed?, to, fleet, exp, auto}` (fleet address,
port, join code, host certificate fingerprint, whether the relay is offered; then the recipient's handle, the fleet name, the expiry and the
auto flag, so the server's copies of those can't be swapped), and `sig` is the host's account signature over `"FN1-inv" || p`.
`addr` may be empty while the host's internet address isn't known; then the relay is the only way in.
The receiver checks the signature against the sender's `fpub`, and refuses an invite whose `to` isn't its own handle
(`BAD_INVITE`) or whose `exp` has passed (`EXPIRED`, with 5 minutes' clock slack). An old invite without these fields can
still be accepted by hand but never joins by itself. Joining by itself also needs the receiver's own opt-in: Auto-invite
on for that friend, or "allow automatic invites from non-friends"; the server's `auto` flag alone isn't enough.

## Relay (relay.ts)
For members who can't reach the host directly (a router that won't open the port, CGNAT, a blocked network).
The member tries the host directly for about 4 s first; the host's relay connection opens with its first invite.
- **Only bytes pass.** EL3 runs the normal fleet link through it: TLS with the host certificate from the invite,
  then `etherlink-fleet/2`. The relay sees sizes and timing, nothing else.
- **Tickets** are `b64url(JSON {r, k: "h"|"m", a, e, f, i?}) "." b64url(HMAC-SHA256)`, keyed by `HKDF(VAULT_KEY, "FrontierNav relay v1", "ticket")`.
  `r` (the room) is an HMAC of the host's account id, so a reconnecting host gets the same room. (12-21) `f` is the
  fleet: a member's ticket opens the room only while the host's ticket names the same fleet, so a ticket ends with
  its fleet. `i` is the invite it came with.
- **Host socket** (one per room; a new one replaces the old and ends its members' streams), binary frames
  `type(1) sid(4 BE) payload`: `1` OPEN (relay → host, payload `{a}`), `2` DATA (both ways), `3` CLOSE (both ways), `4` REVOKE (host → relay,
  sid 0, payload `{a}`: that player was removed or turned away; their streams end and their tickets for this fleet are
  refused, kept in the relay's storage until the host opens another fleet).
- **Member socket:** each binary message is bytes of its one stream. Close = stream ended.
- Text `p` → `o` is answered by Cloudflare without waking the object (keepalive every 30 s).
- **Close codes:** 4002 host gone · 4003 account banned / deleted / out of FrontierNav · 4005 host replaced · 4029 over the limit (the stream's or the whole room's) · 1009 message too big.
  The host's relay connection doesn't reconnect after 4003 or 4005.
- **HTTP answers to the upgrade:** 403 bad ticket, a ticket for another fleet, or a removed player · 404 host not connected · 429 fleet relay full.

## Fleet link version 2 (EL3 ↔ EL3, direct or relayed)
`Upgrade: etherlink-fleet/2` on `GET /fleet/live`; a host with only version 1 answers 426 and the member uses version 1.
Same length-prefixed JSON frames as version 1, inside a `compress/flate` stream flushed after each frame, and:
- members aren't sent their own status back;
- status (`st {d}`) and member entries (`u {p: [{id, …}]}`) go as merge patches of what changed (`null` removes a key);
- one combined update per second (every 3 s when relayed); a Ready / Down / AFK change and fleet log lines go at once.

## Who can see and reach whom
`allowed(a, b)` is false when any of these hold:
- either blocked the other;
- either is banned from a group that the other belongs to *through that group's key* (members on a user key are global users);
- either account is banned from FrontierNav.

On top of that, for a player who isn't a friend:
- search shows `b` to `a` only if `b.find` is `all`, or `group` and they share a group;
- friend requests from `a` reach `b` only if `b.requests` is `all`, or `group` and they share a group.

Status shows as `off` when `appearOffline` is on, or when the pair isn't allowed.

## Limits
- Per account: search 12/min · who 20/min · me 30/min · set 20/min · status changes 30/min (past that friends hear the next one) ·
  fdec / fcancel / fremove / block / unblock / auto 30/min together · friend requests 20/hour · invites 30/hour ·
  relay tickets 60/hour each kind · backups 12/hour · handle changes 4/day.
- Per address (IPv4, or IPv6 /64): 24 connections at once, 40 new ones a minute (HTTP 429, `Retry-After: 30`, `X-FN-Limit: conn`) ·
  restore 5/hour · register 10/hour.
- Per connection: 10 frames a second, bursts of 30; past that `err RATE` (with `ref`), and one that keeps going gets
  `bye {why: "RATE"}` and close 4029. Before signing in, at most 6 encrypted frames (same close).
- Sign-in deadlines: `hello` within 10 s, signed in within 30 s, else close 4008. At most 300 connections may be signing in
  at once and 4000 in all (HTTP 503, `Retry-After`).
- One account signed in from more than 4 places: the oldest gets `bye {why: "TOO_MANY"}` and close 4009.
- Admin site: actions 120/min; 5 wrong authenticator codes in 15 minutes lock that email's codes for the rest of the 15 minutes (`LOCKED`).
- Relay: 12 members per fleet (up to 4 streams each); 64 KB per message; per member stream 4 MB and 1200 messages per minute (both ways together);
  per room 16 MB and 6000 messages per minute (all streams together).
- Over a limit: `err RATE` with `ref`.
- Cloudflare's daily free-plan limit hit: the Worker answers HTTP 503 / closes with reason `BUSY`; EL3 shows "busy until 00:00 UTC".
