// parsecheck2: hash datacore records at the depths the app really reads them, and the largest node tables of the
// game's .cga files, so two builds can be compared (testing tool, read-only). parsecheck2 <Data.p4k> <stride>
package main

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"os"
	"strconv"
	"strings"
	"time"

	"sccompanion/internal/dcb"
	"sccompanion/internal/ivo"
	"sccompanion/internal/p4k"
)

func main() {
	t0 := time.Now()
	a, err := p4k.Open(os.Args[1])
	if err != nil {
		fmt.Println("OPEN ERR", err)
		return
	}
	stride, _ := strconv.Atoi(os.Args[2])
	e, _ := a.Find("Data/Game2.dcb")
	raw, err := a.Read(e)
	if err != nil {
		fmt.Println("DCB READ ERR", err)
		return
	}
	db, err := dcb.Open(raw)
	if err != nil {
		fmt.Println("DCB OPEN ERR", err)
		return
	}
	biggest := map[int]int{}
	for i := range db.Records {
		f := strings.ToLower(db.RecordFile(i))
		depth := 0
		switch {
		case strings.Contains(f, "/weapons/") || strings.Contains(f, "/scitem/"):
			depth = 16 // weaponHold reads weapons at 16
		case strings.Contains(f, "loot") || strings.Contains(f, "harvest"):
			depth = 12
		case i%stride == 0:
			depth = 9
		default:
			continue
		}
		b, _ := json.Marshal(db.Record(i, depth))
		if len(b) > biggest[depth] {
			biggest[depth] = len(b)
		}
		fmt.Printf("rec %d d%d %x %d\n", i, depth, sha256.Sum256(b), len(b))
	}
	fmt.Println("biggest record JSON by depth", biggest, time.Since(t0).Round(time.Second))
	maxNN, over, n := 0, 0, 0
	for i := range a.Entries {
		e := &a.Entries[i]
		if !strings.HasSuffix(strings.ToLower(e.Name), ".cga") {
			continue
		}
		b, err := a.Read(e)
		if err != nil {
			continue
		}
		_, nn, _, err := ivo.NodeTable(b)
		if err != nil {
			continue
		}
		n++
		if nn > maxNN {
			maxNN = nn
			fmt.Println("cga nodes", nn, e.Name)
		}
		if nn > 4096 {
			over++
		}
	}
	fmt.Println("cga files", n, "max nodes", maxNN, "over 4096:", over, time.Since(t0).Round(time.Second))
}
