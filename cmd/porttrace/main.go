// porttrace (testing): why each top-level loadout entry of a ship is or is not drawn; "-rigs": every ship's skinned
// loadout parts outside the folding ships.
//
//	porttrace <Data.p4k> <ship id>... | -rigs | -variants | -canary
package main

import (
	"encoding/json"
	"fmt"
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
	if len(os.Args) > 2 && os.Args[2] == "-ships" {
		j, _ := json.Marshal(src.ShipScan())
		os.Stdout.Write(j)
		return
	}
	if len(os.Args) > 2 && os.Args[2] == "-selrule" {
		out := map[string]any{}
		for _, p := range []string{"wpn", "cmp", "fps"} {
			out[p] = src.SelRule(p)
		}
		j, _ := json.Marshal(out)
		os.Stdout.Write(j)
		return
	}
	if len(os.Args) > 2 && os.Args[2] == "-sel" {
		j, _ := json.Marshal(src.SelScan())
		os.Stdout.Write(j)
		return
	}
	if len(os.Args) > 2 && os.Args[2] == "-canary" {
		fmt.Println("dcb version", db.Version, "canary:", src.Canary())
		return
	}
	if len(os.Args) > 2 && os.Args[2] == "-variants" {
		for _, l := range src.VariantScan() {
			fmt.Println(l)
		}
		return
	}
	if len(os.Args) > 2 && os.Args[2] == "-rigs" {
		for _, l := range src.RigScan() {
			fmt.Println(l)
		}
		return
	}
	for _, id := range os.Args[2:] {
		fmt.Println("==", id)
		for _, l := range src.PortTrace(id) {
			fmt.Println(" ", l)
		}
	}
}
