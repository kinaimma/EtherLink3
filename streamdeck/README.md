# Ether Link for Stream Deck

Ether Link's own Stream Deck plugin, in Interlink's look. Unofficial and free: not made or endorsed by Cloud Imperium Games
or Roberts Space Industries.

- **What it shows:** your ship (hull, shield faces, fuel), quantum (spool, calibration, target, arrival), flight readouts,
  warning lamps, CrimeStat, location, tracked contract, vitals. From Ether Link: the same telemetry and Game.log that
  Interlink reads.
- **What it sends:** only the ship switches on Interlink's Flight page (NAV/SCM, gear, lights, power, doors, locks, VTOL,
  flight assists, flight ready). Ether Link checks the same list again. Power off takes two presses. The player can turn
  the deck's switches off in Ether Link.
- **What it talks to:** Ether Link on this PC only (`127.0.0.1`, with a key Ether Link makes fresh each run). No internet,
  no account, nothing saved.

## Scenes

Auto keys and dials change with what you're doing: Flight, Combat, Quantum, Landing, On foot. Push a dial and turn it to
pick a scene; it goes back to auto when your situation changes. On a deck with no dials, a Scene key does the same.

Ready-made profiles: Stream Deck +, MK.2, XL, Mini, Neo, + XL, Galleon 100 SD, Mobile. Only the Stream Deck + has been
tried on hardware so far.

## Build

Needs Node.js 22 or later.

```
cd streamdeck
npm install
npm test          # model, scenes, switches, drawing
npm run build     # the plugin folder: manifest, pictures, profiles, bin/plugin.js
npm run pack      # ../dist/xyz.kinaimma.etherlink.streamDeckPlugin (Ether Link's Stream Deck app installs it)
npm run preview   # pictures of whole decks from the demo: node tools/preview.mjs <dir> plus 60 104 dead
```

`test/fake-streamdeck.mjs` runs the built plugin against a stand-in for the Stream Deck app (no hardware).

## Files

- `src/model.ts` reads Ether Link's state into what the deck shows (rules shared with Interlink's `deck.js`).
- `src/control.ts` the switches: approved list, two presses for power off, confirmation by telemetry.
- `src/scenes.ts` which face goes on which key in each scene, per deck.
- `src/draw/` the key faces and touch-strip panels (our own art).
- `src/hub.ts` polls Ether Link, picks the scene, redraws what changed.
- `src/link.ts` the link file and the two requests the plugin makes.
- `tools/` build, profiles, pictures, packing.

Third-party parts and their licences: `xyz.kinaimma.etherlink.sdPlugin/THIRD-PARTY.txt`.
