# SC · Ether Link (Star Citizen 4.10.3)

A portable Star Citizen toolbox in one `.exe`. It grew out of the Wikelo Tracker.

Created by **KinaImma**.

| Feature | Color | What it does |
|---|---|---|
| Wikelo Tracker | blue | Same tracker as before: projects, combined materials, storage notes, markdown save/export/import |
| Regolith | yellow/black | Where to mine every ore, ore by location, signature scanner, mining heads, modules and gadgets (click any to see where to buy it), loadouts, "Can I crack it?" |
| HCN Radio | gold/tan | HCN station list plus a player bar that stays at the bottom on every tab |
| Blueprints | purple | Live blueprint search: ingredients, minimum quality, craft time and which missions drop each blueprint |
| Missions | magenta | Every contract in the game: giver, where it's offered, pay, reputation, cargo and blueprint drop odds |
| Item Finder | emerald | Live item search: every shop that sells it, cheapest first, with location and report date |
| Telemetry | orange | The "Driver's Log": a second-screen HUD from the game's own local telemetry API (party view planned for 5.0) |
| Armory | lime | FPS and ship weapon DPS and alpha rankings (ship weapons by size), by range and fight length; click a weapon for where to buy it |
| Shipyard | rose | Loadout builder: swap and compare components, power and cooling budget, and a cart that plans the fewest shop stops |
| UEX Lite | teal | Live commodity prices (Market Watch), where to sell or buy each commodity, and the UEX player marketplace |
| Systems | steel | Anti-AFK (Alt+X on a timer), settings, files, credits |

The ☰ button (top-left) switches features. Each feature keeps its own menu on the left.

## Run it
1. Extract `SCEtherLink.exe` to a permanent folder (not straight from the zip window, or your saves end up in a temp folder that gets wiped). **Coming from the Wikelo Tracker?** Put it in the same folder as
   `wikelo-tracker-save.md` and your projects carry over.
2. Double-click. It opens in a chromeless Microsoft Edge window (built into Windows 10/11; Chrome or your
   default browser is the fallback).
3. If SmartScreen says "Windows protected your PC", choose **More info → Run anyway**. The exe isn't code-signed.

## Files (all next to the exe)
Upgrading from SC Companion: drop `SCEtherLink.exe` into the same folder. Your Wikelo save carries over and the old
`sc-companion-settings.json` is picked up automatically (it's saved as `ether-link-settings.json` from then on).

- `wikelo-tracker-save.md`: Wikelo progress (plus a `.bak` copy from the last start)
- `ether-link-settings.json`: everything else (radio links and favorites, tracked blueprints, saved items, mining calculator, AFK settings)
- `exports\`: Wikelo exports
- `credits-art.<ext>`: your own credits picture or video, if you picked one
- The web cache for Blueprints, Item Finder, Shipyard and UEX Lite lives in `%LOCALAPPDATA%\SCEtherLink\cache` (works offline after a lookup), along with `uex-history.json`, the saved price history

## Anti-AFK
Systems → Anti-AFK → **Start**, then Alt+Tab into Star Citizen. Every N minutes (default 5) the app presses
**Alt+X** using ordinary Windows keyboard input (SendInput with scan codes). It doesn't hook into, read or modify the game.
- "Only when Star Citizen is focused" is on by default, so presses are skipped while another window is in front.
- If Star Citizen runs as administrator, Windows blocks input from normal programs. Run both the same way.
- Keep Ether Link open (minimized is fine). Closing it stops Anti-AFK.
- Whether AFK-avoidance is acceptable is up to CIG's rules. Use at your own discretion.

## HCN Radio
Stations play from HCN's stream server by default: `https://hcnradio.ddns.me/stream/1/` through `/6/`, in station
order (Radio One 1, Radio Two 2, Investigative 3, Beats 4, Classical 5, Roadhouse 6). The first time you play a
station without a custom link, the app quickly checks hcnradio.com for newer links (this check is skipped for a week
after it finds nothing) and otherwise uses the default. You can type your own link per station under **Stream Setup**;
**Reset** goes back to the default. If a stream won't play, the app offers HCN's own player in a small window or a
field to paste a different link. Music keeps playing while you switch features.

### Signal quality
Choose a mode under **HCN Radio → Signal**, or click the signal-bars button in the player bar to cycle through them:
**Direct** (no effects), **High**, **Medium**, **Low**, and **Immersive**. The effects play through a simulated receiver:
band limiting, cabin-speaker tone, soft static, slow fading and short dropouts. As the signal weakens, the audio
also gets crunchier (lower bit depth, sample-rate grit and harder drive). Static only plays while a station is playing. The stream is relayed through
the app on your own PC (127.0.0.1) so the effects can be applied to it.

**Immersive** sets the signal from where you are in the game, and changes it gradually (3, 8 or 15 seconds):

| Where | Signal |
|---|---|
| Quantum travel | Low |
| Jump tunnel | Alien, warbling distortion that cuts in and out |
| Stanton cities, orbital stations, close to Hurston / Crusader / ArcCorp / microTech | High |
| Stanton moons | Medium-high |
| Stanton planetary space farther out, rest stops | Medium |
| Stanton dead space between planets | Medium-low |
| Pyro near a station / everywhere else | Low-medium / Low |
| Nyx: Levski / stations / everywhere else | High / Medium-high / Low-medium |

Your location comes from **Game.log**, which the app only reads (jurisdiction notices, armistice zones, inventory
locations and quantum destinations). It finds the log automatically in the usual install folders, or once Star Citizen
has been the active window; you can also set the path yourself. Telemetry is optional: with it on, quantum travel is
detected from your speed, and the signal fades with your altitude above planets and moons.

## Armory (FPS and ship weapon rankings)
**Ship weapons** are ranked size by size (S1, S2, S3… tabs, or all sizes at once) by burst DPS, 60-second sustained DPS
(the game's figure, with overheating and ammo included) or alpha. You can filter by damage type and weapon type;
weapons that can't reach the target range are greyed out. Each chart can show the top 15, 25 or 50, or everything.
Weapons the game locks to one vehicle (the Wiki's `required_tags`, such as the Nova tank's Slayer cannon) are hidden
unless you tick **Vehicle-locked**.

**FPS weapons:** top FPS weapons by **DPS** or **alpha** at any range (0–2,500 m) over a **burst**, a **10 second fight** or a
**sustained** fight, as a bar chart plus a sortable table. You can filter by weapon type, search, or show buyable
weapons only. Paint finishes are grouped under their weapon, and so are special editions with their own name
when their damage, fire rate, magazine and reach are identical (the P8AR Akuma is listed under the P8-AR). Rocket, missile and grenade launchers and tools such as the
fire extinguisher are hidden unless you tick **Launchers & tools**. Click any weapon to open it in Item Finder and see
where to buy it, or whether it's loot only.

The stats come from the Star Citizen Wiki API (game data). DPS is alpha × rate of fire in the weapon's strongest
fire mode, and damage drops with range using the game's falloff values. The 10 s and sustained fights include a reload of
4.95 s, which you can change under Armory → Settings. The method and that reload figure follow
[Citizen Starter Guide's FPS DPS calculator](https://citizen-starter-guide.com/star-citizen-fps-weapon-dps-calculator/).
Their page also covers climate and best-crafted numbers, which the game data here doesn't include.

## Shipyard
Search a ship or vehicle to load its stock loadout from the Star Citizen Wiki. Click any slot to see every component
that fits it in a sortable table. You can filter by class (Military, Stealth…), grade (A–D), damage or weapon type,
or buyable only. Each part shows its price, or whether it's loot only or craft only. **Install in all matching slots**
swaps every power plant (or shield, or cooler…) at once.

- **Stats:** damage (DPS, sustained, alpha, missiles), shields, quantum drive and signatures update as you swap.
- **Power and cooling budget:** pips and coolant made by your power plants and coolers, against what the components
  want at idle and at full power, with a warning when you're short. Thrusters and other fixed systems aren't counted,
  and the game's pip allocation isn't simulated.
- **Hangar:** save loadouts, rename them, and share them as a code (`ETHER1:…`) that loads in anyone's Ether Link.
- **Cart:** **Add non-stock parts to cart** adds every swapped-in part. By default the cart buys everything with the
  fewest shop stops, then the lowest total, and tells you what buying each part at its cheapest shop would cost
  instead. You can limit it to one system, pick a different shop for any line, reorder the route, and copy the list.

The data comes from the Star Citizen Wiki API, which is built from the game files for every patch and tagged with the
game build, so new patches show up without an app update. Prices are UEX community reports.

**Mining ships:** the Prospector, Golem and MOLE show a **Mining** section with each laser head and its module slots.
Swapping a head gives it that head's number of module slots. **Test in Regolith's crack calculator** adds the ship to
Regolith's fleet. In Regolith, **Add from Shipyard** picks any mining loadout you've built or saved, and each fleet ship
has **Open in Shipyard** and **Save to Shipyard hangar**.

## Missions
Search every contract by title, or **Browse** all of them by system, type, legality and **Awards blueprints**. A
contract page shows who offers it, the pay, reputation earned and needed, time limit, cooldown, CrimeStat range, where
it's offered, the cargo for hauling and mining orders, item rewards (linked to Item Finder), and every blueprint it can
drop with the odds. Click a blueprint
to open its recipe, or a cargo material to see where to get it. Mission links in Blueprints and the **Contract details**
button in Wikelo open here instead of a web page. Data: the Star Citizen Wiki API, from the game files.

## Factions
Every reputation faction in the game with its career ladders (rank names, reputation needed, perks), what each rank
unlocks, and its contracts with the reputation they pay. **My standings** holds the factions you work for: set your
current rank once per career (Game.log never writes your standing, so it's in mobiGlas → Reputation), and contracts
you finish are added from Game.log automatically when the game files say exactly what they're worth. The **Contract
log** lists this session's finished contracts with their reputation, a hand-entry form for contracts whose reputation
the game works out on the fly, and a history with Undo. The Wikelo Tracker's reputation filter can follow your
"Barter & Trade" rank from here.

Data: extracted from the game files by `SCUnpacked/tools/factions_build.py` (factions, careers, ranks, 1,100+ career
contracts and their fixed reputation), built into the exe; a newer `factions-data.json.gz` next to the exe overrides it.
Faction logos and rank icons are the game's own art, so they're never built in: run `ui_assets.py <StarCitizen\LIVE>`
in SCUnpacked (writes `SCUnpacked/app-assets`), or put that folder next to the exe as `game-assets`. Without it the
pages show initials.

## Outfits
Put an outfit together slot by slot (helmet, core, arms, legs, undersuit, backpack, and clothing), see the combined
protection (damage reduction by type, temperature range, radiation, storage, mass, EM signature, G tolerance), pick
colours, compare up to 4 pieces side by side, and save outfits. Each worn piece shows its best drop site; ⌖ opens it in
Item Finder. Data: the Star Citizen Wiki API; pictures from starcitizen.tools (CC BY-SA 4.0). 2D for now, 3D is planned.

## Menu and pop-out windows
The ☰ menu groups features and has a search box (**Ctrl+K**, Enter opens the first match). ☆ pins a feature to the top.
⧉ opens a feature in its own window, and **Pop out this page** opens exactly the page you're on, so two features can sit
side by side. Windows keep their settings in sync, and the app keeps running until the last window closes.

## Loot locations (Item Finder)
Expanding an item shows **Where it drops**: every named site where it can spawn as loot (Onyx Facilities, asteroid bases,
outposts, derelicts, distribution centres…), with the planet or moon, system, number of spawn spots and the chance per pick.
It also lists NPCs that carry it. The data is extracted from the game files by the scripts in `G:\SC Ether Link\SCUnpacked\tools`
(read-only on the game install), compressed into `lootdata/loot.min.json.gz` and built into the exe. After a patch, run
`python3 tools/refresh.py <StarCitizen\LIVE>` there and copy `loot/loot.min.json.gz` next to the exe as `loot-data.json.gz`
(it's used instead of the built-in copy) or into `Source/lootdata/` before the next build. Spots whose loot preset can't be
traced (mostly Pyro rest stops) are marked "estimate". Loot Verse and Citizen Starter Guide stay linked as a cross-check.

## Clickable names
Materials, ores and items are links across the app: in Tracked Blueprints, recipes, the Wikelo manifest, inventory and
storage, and mission cargo. Anything minable opens Regolith's Where to Mine (which has **Where to sell / buy** buttons
for UEX Lite); anything else opens Item Finder. Recommended heads and gadgets in Regolith, and the heads, modules and
gadgets in the crack calculator, open Item Finder.

## Wikelo
- **Stored at** is a dropdown: every city, station, planet and moon by system, plus "On my ship" and "Carried with me".
  Cities and stations come from UEX (so new ones appear after a patch). Temporary sites like Onyx facilities and ASD
  labs are left out. A location you typed in an older version stays selected.
- **Reputation filter** (Browse): set your Wikelo reputation and contracts that need more (Very Good Customer, Very Best
  Customer) are hidden.

## UEX Lite
Data comes from the [UEX Corp API](https://uexcorp.space/api/documentation/). No account or key is needed.
- **Market Watch** shows a scrolling ticker, top movers and a sortable list or heat map of every commodity. It refreshes on
  its own every 5 minutes (you can change this under UEX Lite → Settings). Prices that changed flash and count to their
  new value. UEX doesn't publish price changes, so the app saves an hourly snapshot of each commodity's average price on
  your PC (7 days). Until it has a day of history, changes are compared with UEX's 15-day average.
- **Where to Sell / Where to Buy** list every terminal for a commodity, best price first. You can filter by system, see
  demand or stock and inventory level, and enter your cargo (SCU) to see the total. Buy also shows the margin against
  the best sell price anywhere.
- **Marketplace** searches active player listings (UEX's API returns the newest ones). On a listing you can show every
  other listing for the same item. Deals are started on UEX: the **Open on UEX to start a deal** button opens the
  listing there. Ether Link doesn't send offers or messages.

## Credits art
Under **About → Credits**, click **Use my own credits art** and pick a picture or video (MP4, WebM, GIF, PNG, JPG). It's
saved next to the exe as `credits-art.<ext>` and shown with the credits in a see-through box on its right side. If you
move the app to another folder, copy that file with it. **Back to the cloud sea** removes it.

## Start-up, news ticker and About
- **Start-up animation:** each launch plays a short ship-computer boot sequence themed for a random manufacturer:
  the screen powering up, an emblem, a boot log, power bars and "systems online". Each of the 13 makers has its own look
  and its own synthesized start-up sound: Aegis (military radar sweep), Anvil (combat HUD), ARGO (hazard stripes and a
  cargo grid), Consolidated Outland (clean electric, hovering on anti-grav rings), Crusader (an airliner flight display
  levelling out, with the cabin chime), Drake (grungy and flickering), Esperia (red alien hull dropping its cloak),
  Kruger (hot-rod chrome and speed lines, an engine rev), MISC (brushed steel and metallic pings), Origin (soft gold
  luxury), Aopoa (green Xi'an spores), Gatac (purple Banu crystal facets) and RSI (wedges locking together, a synth
  fanfare). Click or press any key to skip. In **Systems →
  Settings & Files** you can pick one maker, turn it off, mute the power-up sound, or preview it. The emblems are
  original designs, not the manufacturers' logos.
- **HCN news ticker:** headlines from [hcnradio.com/news](https://www.hcnradio.com/news) scroll under the top bar and
  refresh every 15 minutes. Click it to open HCN's news page in your browser. You can turn it off in Settings.
- **About** is now its own entry in the main menu, with Credits and a Features tour.
- Scrollbars stay hidden: a thin one shows only while you hover over something you can scroll.

## Personal build (your own credits art and icon)
`build-custom.ps1` builds one self-contained exe with your credits art and exe icon compiled in. In that build the
art can't be swapped from inside the app.

1. Install Go from <https://go.dev/dl/> (once).
2. Open `build-custom.ps1` in Notepad and set `$ArtFile` (picture or video) and `$IconFile` (`.ico`, or a square
   `.png`/`.jpg` of 256 px or more). `$BoxRight`, `$BoxTop` and `$BoxWidth` move and size the credits box on your art.
3. Double-click `build-custom.bat`. The exe appears in `dist\`.

The script works on a temporary copy, so the source folder stays as it is. The icon is converted by `tools/winres`,
which uses only Go's standard library, so nothing extra is downloaded.

## Telemetry (4.10.3, read-only)
Run `setx GRPC_CLIENT_SERVER_ENABLED true`, fully quit the RSI Launcher (tray icon too), restart it, launch the game,
spawn in, then press **Connect**. In the 5.0 PTU it's usually on already; otherwise add `server.game.telemetry.enabled = 1` to `USER.cfg`.
The app reads `127.0.0.1:2942` (gRPC) using the game's published schema. It never triggers game actions.

## Data
- Wikelo: Star Citizen Wiki (4.10.3). Edit or add projects in-app under Custom Projects.
- Mining: SCMiner (scminer.rocks), 4.10.3. The crack calculator is an estimate calibrated to SCMiner's head table.
- Blueprints / items / shop prices: Star Citizen Wiki API (api.star-citizen.wiki), with UEX community prices. Live, needs internet.
- Telemetry schema: github.com/SpartanWolf723/sc-telemetry-api

Fan-made. Not affiliated with CIG/RSI, HCN, SCMiner, Regolith, UEX or the Star Citizen Wiki.

## Building from source
Go 1.24+, standard library only:
```
GOOS=windows GOARCH=amd64 go build -trimpath -ldflags "-H windowsgui -s -w" -o SCEtherLink.exe .
```
- `web/` holds the UI (embedded in the exe). Each feature is one file: `web/js/f-*.js`. Its data is in `data-*.js`.
- `afk.go` + `input_windows.go` cover Anti-AFK. `telemetry.go` is the gRPC client and protobuf decoder (schema in
  `telemetry_schema.json`, regenerate from CIG's official files with
  `python3 tools/proto2json.py tools/proto/sc/game/telemetry/v1/types.proto tools/proto/sc/game/telemetry/v1/api.proto telemetry_schema.json`).
  `proxy.go` handles the wiki cache and radio stream detection.
- Party telemetry later: `/api/telemetry/state` already returns the full snapshot a relay would share.

## Outfit pictures (built in)
`outfitart/` holds our own renders of every armour piece (2,472 items, ~71 MB WebP): `<id>_i.webp` menu snapshot (256 px) and `<id>.webp` worn render (480×760, on the Sabine undersuit; undersuits alone), plus `index.json` (Wiki uuid → id, slot, family). `outfitart.go` embeds the folder and serves `/api/outfitart?n=`; an `outfit-art` folder next to the exe overrides it (newer pack after a patch, no rebuild). Outfits uses them for slot and catalogue pictures, the worn view in Try on, and Compare; pieces without one fall back to the Wiki's pictures. The app is personal and never published, so the pictures are built in (KinaImma, 2026-11-25).
Rebuild the pack: `SCUnpacked/m3d-proto` render pipeline → container `build_outfitart.py <manifest_skel.json> <out>` → copy into `Source/outfitart/`.
