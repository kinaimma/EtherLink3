// foldscan <Data.p4k> [regexp]: every ship's Mannequin fragments that look like a hull deploy (cargo, landing modes,
// arms...), not the landing gear or wings: the survey behind the fold rule (test tool, read-only)
package main

import (
	"bytes"
	"compress/gzip"
	"encoding/json"
	"fmt"
	"os"
	"regexp"
	"strings"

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
	if len(os.Args) > 2 && os.Args[2] == "paints" { // foldscan <p4k> paints: the paint audit, every ship
		var list []map[string]any
		if zr, err := gzip.NewReader(bytes.NewReader(src.ShipList(nil))); err == nil {
			_ = json.NewDecoder(zr).Decode(&list)
		}
		for _, x := range list {
			id, _ := x["id"].(string)
			for _, l := range src.PaintAudit(id) {
				fmt.Printf("%-30s %s\n", id, l)
			}
			src.Release(id)
		}
		return
	}
	if len(os.Args) > 2 && os.Args[2] == "rule" { // foldscan <p4k> rule: every ship that folds, and its clip
		var list []map[string]any
		if zr, err := gzip.NewReader(bytes.NewReader(src.ShipList(nil))); err == nil {
			_ = json.NewDecoder(zr).Decode(&list)
		}
		for _, x := range list {
			id, _ := x["id"].(string)
			if c, ok := src.FoldClip(id); ok {
				fmt.Printf("%-30s %s\n", id, c)
			}
		}
		return
	}
	re := regexp.MustCompile(`(?i)deploy|cargo|fold|extend|open`)
	if len(os.Args) > 2 {
		re = regexp.MustCompile("(?i)" + os.Args[2])
	}
	var list []map[string]any
	if zr, err := gzip.NewReader(bytes.NewReader(src.ShipList(nil))); err == nil {
		_ = json.NewDecoder(zr).Decode(&list)
	}
	for _, x := range list {
		id, _ := x["id"].(string)
		var hits []string
		for _, f := range src.AllFragments(id) {
			t := strings.ToLower(strings.SplitN(f, "/", 2)[0])
			if t == "landing_gear" || t == "wings" {
				continue
			}
			if re.MatchString(f) {
				hits = append(hits, f)
			}
		}
		if len(hits) > 0 {
			fmt.Printf("%-34s %s\n", id, strings.Join(hits, " | "))
		}
	}
}
