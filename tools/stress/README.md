# Stress and abuse drills (12-20)

How the 12-20 worst-case tests were run, so they can be run again before a release. The results, with expected and
actual behavior, severity and pass/fail for every case, are in the "Ether Link 3 + FrontierNav abuse test checklist"
sheet. All of these run against throwaway copies: never against your real settings, cache or the live FrontierNav.

## A throwaway headless copy

    go build -o /tmp/el/el . && cd /tmp/el
    SCC_HEADLESS=1 SCC_WEBDIR=<repo>/web ./el      # prints the URL with its token: that's ELURL

Give it its own HOME / XDG_CACHE_HOME / XDG_CONFIG_HOME (Linux) or run it from its own folder, so it gets its own app
data folder. On Linux `unshare -rn` gives it a private network too, so it can't find a real copy on 47321.

## The drills

| Drill | How | What it checks |
| --- | --- | --- |
| Chaos clicker | `ELURL=… python3 chaos.py <seed> 300` (Playwright) | random clicks, bursts of up to 15, junk typing (script, 20k chars, emoji), page switches, resizes; reports page errors, script that ran, memory, and any step over 20 s |
| Local API abuse | `ELURL=… python3 api.py` | tokens, Host header (DNS rebinding), 9 MB bodies, junk JSON on every route, path tricks, open-external / popout / radio proxy / telemetry address rules, 60 parallel settings writes, 40 parallel saves, 400 half-open sockets, a 2000-request storm, rebuild spam |
| Model data pulled mid-load | `ELURL=… M3D_LINK=<copy>/m3d-data python3 killmodels.py` | loads fail cleanly, nothing stays missing once the data is back, 40 parallel loads while the data flaps |
| Two copies at once | start 5 copies at the same moment; or freeze one (`kill -STOP`), start another, kill the first | one copy runs, the others hand over; a launch while the old copy closes takes over |
| FrontierNav normal flows | `FN_TEST_URL=http://127.0.0.1:8788 FN_TEST_PUB=<dev key> go test ./internal/fnav -run LiveFrontierNav` and `go test . -run 'FnavInviteLive\|FnavRelayLive'` | link, friends, presence, invites, groups, bans, fleet join through the relay |
| Outage drill | the same plus `OUTAGE_PIDS="<workerd pids>" OUTAGE_KILL="kill <wrangler pids>" OUTAGE_RESTART=tools/stress/fn-restart.sh go test ./internal/fnav -run OutageDrill -v` | server frozen 100 s (black hole / sleep), then killed for 60 s and restarted: the app reconnects by itself and keeps its account |
| Event drill | the same plus `FN_DRILL=1 go test ./internal/fnav -run EventDrill -v` | 40 players of one org behind one address link, then all reconnect at once |
| Server floods | Node scripts against `wrangler dev`: connect floods from one address, sockets that never say hello, 500 frames before and after sign-in | per-address and signing-in caps, deadlines, message rate limits |
| Old app vs new server | build the previous release's tree and run the live tests against the new server | old copies in the field keep working |
| Parsers on real data | `go run ./cmd/parsecheck <Data.p4k> 150 7` and `./cmd/parsecheck2 <Data.p4k> 3`, built from the old and the new tree, then diff the outputs | same results on real game files (models, meshes, skeletons, animations, materials, textures; datacore records at the depths the app reads them) |
| Parser fuzzers | `go test ./tools/stress/fuzz -run X -fuzz=FuzzZstd -fuzztime=60s -parallel=2` (and the other Fuzz functions) | damaged game files never crash, hang or allocate gigabytes |
| Every route (12-21) | `ELURL=… ELERR=<stderr file> python3 routes.py` | every local route × 6 methods × 9 odd queries × 12 junk bodies, no/wrong token, foreign Host, 40 MB body: reports 5xx, hangs, path escapes and panics (502 from /api/telemetry/actions only means the game isn't running) |
| User abuse (12-21) | `ELURL=… python3 ui.py` (about 20 min) | every app and view: odd text in every box (right-to-left, accent towers, zero-width, 1e309, 50,000 characters, pasted markup), zoom 25 % and 500 %, keyboard only, held keys, dropdown spam, timezone and language changed, offline and back |
| Two windows (12-21) | `ELURL=… python3 twowindows.py` | two windows saving settings at once and one after the other: nothing lost after a reload |
| Hostile fleet member (12-21) | host a fleet in the copy, then `python3 hostile_member.py <fleet port> <code> 900` and `ELURL=… python3 xss_pages.py` | script-shaped text in every field a member can send; every app and the HUD page are opened and checked for script that ran |
| Infrastructure nightmare (12-21) | start the copy with `SCC_WIKI_BASE=http://127.0.0.1:9/ SCC_UEX_BASE=http://127.0.0.1:9/`, then `ELURL=… ELPID=<pid> python3 nightmare.py 300` | 25 fleet members syncing every second, 3 windows switching pages that need the dead Wiki/UEX, the cache cleared every 30 s; memory, threads and open files during and after |
| Fleet host drill (12-21) | `go test -run TestFleetHostDrill .` | 800 idle connections, junk on every fleet route, a 1,000-deep status, out-of-order calls, replayed and kicked tokens, 40 joins at once, no token leaks, no goroutines left |
| More fuzzers (12-21) | `go test -run X -fuzz=FuzzGameLogLine -fuzztime=60s .` (also FuzzCleanName, FuzzSanitizeStatus); `SCC_FUZZ_SEED=<a Game.log>` adds its lines as seeds | Game.log lines, fleet names and shared status |
| Race detector | `go test -race -count=1 ./...` (12-21: run it with -count=5; a test that fails only sometimes shows up there) | the crash-class races (friend status vs page, FPS page vs cache build, Game.log double poll) stay fixed |

The local FrontierNav server for these: `cd relay && npx wrangler dev --port 8788 --ip 127.0.0.1 --local`, with the
throwaway keys in `relay/.dev.vars` (never deployed, never committed).
