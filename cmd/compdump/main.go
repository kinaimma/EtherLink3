// compdump: a piece of the item database as JSON (testing tool, read-only): ship parts, or "weapons" for weapon
// stats, "armor" for armor and clothing, "mining" for Regolith's set (with the mining gear by class name).
//
//	compdump <Data.p4k> [weapons|armor|mining|fpssel]
package main

import (
	"encoding/json"
	"os"

	"sccompanion/internal/dcb"
	"sccompanion/internal/live"
	"sccompanion/internal/p4k"
)

func main() {
	a, err := p4k.Open(os.Args[1])
	if err != nil {
		panic(err)
	}
	e, _ := a.Find("Data/Game2.dcb")
	raw, _ := a.Read(e)
	db, err := dcb.Open(raw)
	if err != nil {
		panic(err)
	}
	src := live.New(a, db)
	var doc map[string]any
	what := ""
	if len(os.Args) > 2 {
		what = os.Args[2]
	}
	switch what {
	case "weapons":
		doc = src.WeaponStats()
	case "armor":
		doc = src.ArmorStats()
	case "mining":
		doc = src.Mining()
	case "fps": // fps <class> <kind>: build one FPS item live and list its files (a check that it builds)
		f, err := src.Fps(os.Args[3], os.Args[4])
		if err != nil {
			panic(err)
		}
		doc = map[string]any{"doc": len(f.Doc), "meshes": f.Meshes, "textures": len(f.Textures)}
	case "fpssel": // the FPS library rule's picks (what the cache build adds to gamedata/live/fpssel.json)
		doc = map[string]any{}
		for k, v := range src.SelRule("fps") {
			doc[k] = v
		}
	default:
		doc = src.ShipParts()
	}
	j, _ := json.Marshal(doc)
	os.Stdout.Write(j)
}
