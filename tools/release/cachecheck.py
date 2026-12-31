#!/usr/bin/env python3
"""Game cache check before a release (the same check build-3.ps1 asks about).

Compares the cache builder files with their fingerprints in cacheversions.lock and lists the cache sets that
should get a version bump in cacheversions.go (so players' caches rebuild on the new release).
  python3 tools/release/cachecheck.py            report only (exit 1 when a bump looks needed)
  python3 tools/release/cachecheck.py --bump     bump the recommended sets and save the new fingerprints
  python3 tools/release/cachecheck.py --accept   save the new fingerprints without bumping (the changes don't need a rebuild)
"""
import hashlib, json, os, re, sys

HERE = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
READERS = ["internal/ivo", "internal/anim", "internal/mtl", "internal/tex", "internal/p4k", "internal/dcb", "internal/zstd"]
MODEL_SETS = ["ships", "cargo", "intel", "weapons", "fps", "outfits", "paints", "gamedata"]
SET_FILES = {   # keep in step with build-3.ps1
    "ships": ["internal/live/live.go", "internal/live/subparts.go", "internal/live/gear.go", "internal/live/fold.go", "internal/live/ships.go", "internal/live/interior.go", "internal/live/hardpoints.go", "internal/live/openings.go", "internal/live/subgeo.go", "internal/live/selection.go", "app/gamedata/live/openings.json", "app/gamedata/live/ships.json"],
    "cargo": ["internal/live/cargo.go", "internal/live/crates.go"], "intel": ["internal/live/hull.go"],
    "weapons": ["internal/live/library.go", "internal/live/selection.go"], "fps": ["internal/live/fps.go", "internal/live/selection.go"],
    "outfits": ["internal/live/outfit.go"], "paints": ["internal/live/paints.go"],
    "gamedata": ["internal/live/wikelo.go", "internal/live/mining.go", "internal/live/keybinds.go", "internal/live/factions.go", "internal/live/uiasset.go", "internal/live/loot.go", "internal/live/starmap.go", "internal/live/components.go", "internal/live/weaponstats.go", "internal/live/armor.go", "internal/live/places.go", "internal/live/station.go", "internal/live/stationlo.go"],
    "pictures": ["app/web/js/m3d/viewer.js", "app/web/js/m3d/mat2.js", "app/web/js/m3d/meshworker.js", "app/web/js/core.js#ShipPics"],
}
PIC_SETS = ["pictures", "itempics", "outfitpics"]

def fhash(rel):
    if rel == "app/web/js/core.js#ShipPics":       # only the picture-drawing part of core.js
        t = open(os.path.join(HERE, "app/web/js/core.js"), encoding="utf-8-sig").read()
        a, b = t.find("const ShipPics = {"), t.find("const GameCache = {")
        part = t if a < 0 or b <= a else t[a:b]
        return hashlib.sha256(part.encode("utf-8")).hexdigest()
    p = os.path.join(HERE, rel)
    if not os.path.exists(p): return "missing"
    # git on Windows checks files out with CRLF; fingerprints are of the bytes as build-3.ps1 saw them
    return hashlib.sha256(open(p, "rb").read()).hexdigest()

def main():
    files = []
    for d in READERS:
        files += sorted(f"{d}/{n}" for n in os.listdir(os.path.join(HERE, d)) if n.endswith(".go") and not n.endswith("_test.go"))
    for k in SET_FILES:
        files += [f for f in SET_FILES[k] if f not in files]
    now = {f: fhash(f) for f in files}
    lock_p = os.path.join(HERE, "cacheversions.lock")
    old = json.load(open(lock_p, encoding="utf-8-sig")) if os.path.exists(lock_p) else {}
    changed = [f for f in now if old and old.get(f) != now[f]]
    rec = []
    for f in changed:
        if any(f.startswith(r + "/") for r in READERS): rec += [s for s in MODEL_SETS if s not in rec]
        for k, fs in SET_FILES.items():
            if f in fs: rec += [s for s in (PIC_SETS if k == "pictures" else [k]) if s not in rec]
    ver_p = os.path.join(HERE, "app", "cacheversions.go"); vt = open(ver_p, encoding="utf-8").read()
    vers = {m.group(1): int(m.group(2)) for m in re.finditer(r'"(\w+)":\s*(\d+),', vt)}
    print("Game cache versions:", " | ".join(f"{k} {v}" for k, v in vers.items()))
    if not changed: print("No builder code changed since the last bump: no cache rebuild needed."); return 0
    print("Builder code changed since the last bump:"); [print("   ", f) for f in changed]
    print("Recommended bump:", ", ".join(rec))
    if "--bump" in sys.argv or "--accept" in sys.argv:
        if "--bump" in sys.argv:
            for s in rec:
                vt = re.sub(r'("' + s + r'":\s*)\d+,', lambda m: m.group(1) + str(vers[s] + 1) + ",", vt)
            open(ver_p, "w", encoding="utf-8").write(vt); print("Bumped:", ", ".join(rec))
        with open(lock_p, "w", encoding="utf-8") as fh: json.dump(now, fh, indent=4); fh.write("\n")
        print("Saved the new fingerprints in cacheversions.lock"); return 0
    return 1

sys.exit(main())
