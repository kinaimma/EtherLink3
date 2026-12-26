# FrontierNav (Cloudflare Worker)

Ether Link's friends list, fleet invites, party pop-ups and the fleet relay (for hosts nobody can reach directly).
Non-commercial; runs on the Workers Free plan.
Protocol and crypto: [PROTOCOL.md](PROTOCOL.md). Ether Link's side: `internal/fnav`, `app/fnav.go`, `app/web/js/fnav.js`.

## Set up (once, on KinaImma's PC)
1. Install Node.js LTS: `winget install OpenJS.NodeJS.LTS`
2. In this folder: `powershell -ExecutionPolicy Bypass -File setup.ps1`
   - asks once for the Worker's domain and the Cloudflare Access ids and keeps them in `private.toml` on this PC
     (not in git, so the public repo doesn't show where the server is),
   - signs in to Cloudflare in the browser and deploys to that domain,
   - makes the server's secret keys on this PC and stores them as Worker secrets (never shown, never saved),
   - writes the server's public key to `../app/frontiernav-server.txt` for the Ether Link build.
3. Open the admin site (`https://<your domain>/admin`), sign in through Cloudflare Access, scan the authenticator QR.
4. Rebuild Ether Link (build-3). It reads the domain from `private.toml` too. GitHub's release build reads it from the
   `FN_DOMAIN` repository secret (Settings › Secrets and variables › Actions); without it the release stops.

## Updating the server
After a delivery that changes `relay/`: `powershell -ExecutionPolicy Bypass -File deploy.ps1`. It only uploads the new
code; keys and secrets stay as they are (don't run setup.ps1 again for an update).

## Locked out of the admin site

Lost the phone with your authenticator: run `relay\reset-totp.ps1`. It shows a one-time lockout code and stores only
its fingerprint in Cloudflare (the `TOTP_RESET` secret). On the admin site, sign in through Access, click
"Lost your authenticator?", enter the code, and set up a new authenticator. Press Enter in the script to remove the
secret. Owner only; a group admin's authenticator is reset from the Admins panel.

## Debug logs
Both sides log everything FrontierNav does, so a problem can be followed from one PC to the server and back.
- **Ether Link:** `%LOCALAPPDATA%\SCEtherLink\logs\frontiernav.log` (2 MB, then `.1` and `.2`). Interlink › FrontierNav › Debug log
  has the level, a live viewer with a filter, and Open log folder. It covers FrontierNav, party joins, invites, the relay,
  the fleet link and router port opening.
- **Server:** one JSON line per event in Workers Logs (dashboard › Workers & Pages › frontiernav › Logs, 7 days; every field
  can be searched), and live with `powershell -ExecutionPolicy Bypass -File logs.ps1` (add `-Find <text>` to filter).
  The level is `LOG_LEVEL` in wrangler.toml (info; debug adds a line for every message in and out); deploy again after changing it.
- **Following one connection:** each app session sends a random trace id (`trace=3fa9c2d1` in the app log, `"tr":"3fa9c2d1"`
  on the server). Server lines also carry `c` (the connection) and `acct` (the account id shown on the admin site).
- **Never logged** on either side: access keys, backup codes, relay tickets, session keys, signatures, invite contents,
  authenticator codes, cookies, Access tokens, or anyone's IP address on the server. Statuses (in game / online / appear
  offline) show only at the debug level, as fields of the messages that carry them. Messages are logged as
  their type, size and plain fields (handle, error code); everything else by name only.
- **Kept for a day:** the hourly limits on sign-ups and backup-code restores count per address (an IPv4 address or an
  IPv6 /64), so those counters, keyed by the address, are stored for up to 24 hours and then deleted. Nothing else
  about an address is stored.
- **Free plan:** Workers Logs has a daily free allowance; past it, logging stops until the next day and nothing else is
  affected. Keepalive pings aren't logged, and relayed fleets log per stream (open, every 5 minutes, close), not per message.

## Local testing (no Cloudflare account needed)
- `.dev.vars` with throwaway `SERVER_SIGN_KEY`, `VAULT_KEY`, `OWNER_EMAIL` and `DEV_EMAIL` (git-ignored, never deployed).
- `npx wrangler dev --local`, then `FN_TEST_URL=http://127.0.0.1:8787 FN_TEST_PUB=<dev public key> go test ./internal/fnav/ -run Live`
  and `go test . -run FnavInviteLive` from EtherLink3.
