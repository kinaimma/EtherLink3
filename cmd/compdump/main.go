// compdump: a piece of the item database as JSON (testing tool, read-only): ship parts, or "weapons" for weapon
// stats, "armor" for armor and clothing, "mining" for Regolith's set (with the mining gear by class name).
//
//	compdump <Data.p4k> [weapons|armor|mining]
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
	default:
		doc = src.ShipParts()
	}
	j, _ := json.Marshal(doc)
	os.Stdout.Write(j)
}
