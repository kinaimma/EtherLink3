// fpsik <Data.p4k> class ...: prints each FPS item's doc as JSON. fpsik <Data.p4k> -rig file ...: the weapon, hand and IK
// bones of rig files (.chr / .skin) with their bind matrices. Testing tool, read-only.
package main

import (
	"bytes"
	"compress/gzip"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"strings"

	"sccompanion/internal/anim"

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
	db, _ := dcb.Open(raw)
	src := live.New(a, db)
	out := map[string]any{}
	if os.Args[2] == "-addtest" { // dba-base clip-base dba-add clip-add: hands through an additive clip on a stance
		rd := func(f string) map[string]map[uint32]*anim.Track {
			e, ok := a.Find(f)
			if !ok {
				fmt.Println("no", f)
				os.Exit(1)
			}
			b, _ := a.Read(e)
			A, err := anim.ReadDBA(b, f)
			if err != nil {
				panic(err)
			}
			return A
		}
		e, _ := a.Find("Data/Objects/Characters/Human/male_v7/export/bhm_skeleton_v7.chr")
		sb, _ := a.Read(e)
		R, _ := anim.NewRig(sb)
		base, add := R.Tracks(anim.Pick(rd(os.Args[3]), os.Args[4])), R.Tracks(anim.Pick(rd(os.Args[5]), os.Args[6]))
		end := anim.End(add)
		idx := map[string]int{}
		for i, b := range R.B {
			idx[b.Name] = i
		}
		for _, ord := range []bool{false, true} {
			for _, f := range []float64{0, end * .25, end * .5, end * .75, end} {
				W := R.WorldAdd(base, add, 0, f, ord)
				p := func(n string) string {
					m := W[idx[n]]
					return fmt.Sprintf("%s(%.2f %.2f %.2f)", n[:5], m[3], m[7], m[11])
				}
				fmt.Println("addFirst", ord, "f", f, p("RightWeaponBone"), p("RightHand"), p("LeftHand"))
			}
		}
		return
	}
	if os.Args[2] == "-grip" { // -grip stance class...: the left hand's distance from each gun's grip target, before and after the IK
		st := os.Args[3]
		for _, cls := range os.Args[4:] {
			for _, fem := range []bool{false, true} {
				b, a, ok := src.GripCheck(fem, st, cls)
				fmt.Printf("%-8s %-36s female=%-5v before %.3f m  after %.3f m  ok %v\n", st, cls, fem, b, a, ok)
			}
		}
		return
	}
	if os.Args[2] == "-holds" { // weapons' stances from gear names
		it := src.GearNames()["items"].(map[string]any)
		by := map[string][]string{}
		for k, v := range it {
			if strings.Contains(k, "hmg") || strings.Contains(k, "special") || strings.Contains(k, "launcher") {
				fmt.Println("  ", k, v)
			}
			e := v.([]string)
			if len(e) > 2 {
				by[e[2]] = append(by[e[2]], k)
			}
		}
		for h, l := range by {
			fmt.Println(h, len(l), strings.Join(l, " "))
		}
		return
	}
	if os.Args[2] == "-rig" { // bone names of rig files (.chr / .skin)
		for _, f := range os.Args[3:] {
			e, ok := a.Find(f)
			if !ok {
				fmt.Println("no", f)
				continue
			}
			b, _ := a.Read(e)
			R, err := anim.NewRig(b)
			if err != nil {
				fmt.Println(f, err)
				continue
			}
			fmt.Println("==", f, len(R.B))
			for i, bn := range R.B {
				if strings.Contains(strings.ToLower(bn.Name), "weapon") || strings.Contains(strings.ToLower(bn.Name), "hand") && !strings.Contains(bn.Name, "Hand") || strings.Contains(strings.ToLower(bn.Name), "ik") {
					fmt.Println("  ", bn.Name, "parent", bn.Parent, R.Wb[i])
				}
			}
		}
		return
	}
	for _, cls := range os.Args[2:] {
		f, err := src.Fps(cls, "")
		if err != nil {
			fmt.Fprintln(os.Stderr, cls, err)
			continue
		}
		r, _ := gzip.NewReader(bytes.NewReader(f.Doc))
		b, _ := io.ReadAll(r)
		var d map[string]any
		json.Unmarshal(b, &d)
		out[cls] = d
	}
	j, _ := json.Marshal(out)
	os.Stdout.Write(j)
}
