# Ether Link

A Star Citizen companion for Windows, in one `.exe`. Live ship and crew readouts from the game's telemetry, an in-game HUD, a Stream Deck plugin, fleets with your friends, and a toolbox for mining, trading, loadouts and more.

Made by **KinaImma**. Fan-made and non-commercial. For Star Citizen 5.0.

![Interlink, Fleet tab](docs/img/interlink-fleet.webp)

## Get it

1. Download `SCEtherLink.exe` from [Releases](../../releases).
2. Put it in its own folder (not straight from the zip, and not in Program Files). Your settings are saved next to it.
3. Run it. Windows may warn that it's unsigned: **More info › Run anyway**.

Ether Link finds your game and the telemetry passphrase by itself. For FPS, server FPS and ping, turn on **Game Telemetry Debug Info** in the game (Options › Comms, FOIP, VR & Head Tracking).

The first start after a game patch rebuilds part of the game cache, so give it a minute.

## Interlink

Your ship, your character and your crew, live. Every tab is made of panels you can move, resize, hide or add with ✎.

![Interlink, Flight tab](docs/img/interlink-flight.webp)

- **On foot:** you in your own armor, with injuries, gear, medpens and the game's own draw and holster animations.
- **Flight:** switches that work in game: power, NAV/SCM, gear, lights, doors, VTOL and more. The hologram follows your ship, quantum jump included.
- **MFD:** flight assists, HUD and weapon settings.
- **Ground:** a driving page with a compass.
- **Party:** a card for everyone in your party.
- **Fleet:** squads, a battle-group view, a kill feed and a kill log.
- **Custom:** build your own tab from any panel.

| On foot | MFD |
|---|---|
| ![On foot](docs/img/interlink-onfoot.webp) | ![MFD](docs/img/interlink-mfd.webp) |

| Ground | Party |
|---|---|
| ![Ground](docs/img/interlink-ground.webp) | ![Party](docs/img/interlink-party.webp) |

Interlink works in a tall window too: panels stack in one column you scroll.

## HUD

An overlay on top of the game: party, ship status, quantum, location, CrimeStat, contract, performance, a clock and more. Pick a ready-made layout, or place each item yourself and share the layout as a code. Clicks pass through to the game, and it can hide from recordings and streams.

![HUD](docs/img/hud.webp)

## Stream Deck

Ether Link's own plugin, installed from the app. Keys and dials follow what you're doing, ship controls work in game, and the keys animate for quantum, shield hits and alerts. Profiles for each Stream Deck model. Needs the Stream Deck app 7.6 or later.

![Stream Deck](docs/img/streamdeck.webp)

## FrontierNav

Friends and fleets over the internet. See who's online, ask to join a friend's fleet, and get invited when someone joins your in-game party. Optional, and needs an access key from KinaImma.

## Regolith (mining)

Where to mine every ore, by system and by Nyx I biome, plus the signature scanner, mining heads, modules, gadgets and a "Can I crack it?" check.

![Regolith](docs/img/regolith.webp)

## HCN Radio

The HCN stations, with a player that stays at the bottom on every page. **Immersive** mode makes the signal follow where you are, jump tunnels included.

![HCN Radio](docs/img/hcn-radio.webp)

## UEX Lite

Commodity prices, where to buy and sell, and the UEX player marketplace.

![UEX Lite](docs/img/uex.webp)

## Wikelo and Factions

Track Wikelo Emporium projects and the materials they need, and your standing with each faction.

| Wikelo | Factions |
|---|---|
| ![Wikelo](docs/img/wikelo.webp) | ![Factions](docs/img/factions.webp) |

## Also in Ether Link

- **Shipyard:** build and compare ship loadouts in 3D.
- **Ship Intel:** components and critical targets for each ship.
- **Armory:** weapon rankings for FPS and ships.
- **Outfits:** try on armor and clothing.
- **Item Finder and Item Tracker:** where to buy things, and where your own things are.
- **Blueprints and Missions:** crafting blueprints and every contract, with rewards.
- **Cargo:** plan a cargo load for your ship.
- **Star Map:** Stanton, Pyro and Nyx, with your fleet on it.
- **Anti-AFK:** presses Alt+X on a timer while the game is in front. Whether that's OK is up to CIG's rules.

![Anti-AFK](docs/img/anti-afk.webp)

## Interlink Portable

`InterlinkPortable.exe` is Interlink, HUD, Stream Deck and FrontierNav on their own, for people who don't want the whole app. It runs without the game installed: in Ether Link, **Systems › Game folder › Export for Interlink Portable** makes the file it needs.

## Your files

Everything stays next to the exe:

- `ether-link-settings.json`: your settings.
- `wikelo-tracker-save.md`: your Wikelo projects.

The game cache lives in `%LOCALAPPDATA%\SCEtherLink`. To remove Ether Link, delete its folder and that one.

## Building

Releases are built by GitHub Actions: pushing a tag such as `v3.1.0-rc2` or `v3.1.0` builds both exes and the Stream Deck plugin and publishes them ([release.yml](.github/workflows/release.yml), [build.sh](tools/release/build.sh)).

To build on Windows yourself: install [Go](https://go.dev/dl/) and Node, run `npm run pack` in `streamdeck`, then run `build-3.bat`. The exe lands in `dist\`.

## Data and credits

- Ships, armor, missions, mining and most other game data are read from your own game files.
- Mining: [SCMiner](https://scminer.rocks).
- Blueprints, items and shops: [Star Citizen Wiki](https://api.star-citizen.wiki), with [UEX](https://uexcorp.space) prices.
- Radio: [HCN Radio](https://www.hcnradio.com).
- Signature digits: SC Signature contributors (MIT, `sigdata/LICENSE-sc-signature.txt`).
- Font: Barlow Semi Condensed (SIL Open Font License).

Not affiliated with Cloud Imperium Games, Roberts Space Industries, HCN, SCMiner, UEX or the Star Citizen Wiki. Star Citizen® is a trademark of Cloud Imperium Rights LLC.
