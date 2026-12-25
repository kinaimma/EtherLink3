// parsecheck: hash what the game-file parsers make of a sample of Data.p4k, so two builds can be compared
// (testing tool, read-only). parsecheck <Data.p4k> <stride> <dcbstride>
package main

import (
	"crypto/sha256"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"hash"
	"os"
	"sort"
	"strconv"
	"strings"
	"time"

	"sccompanion/internal/anim"
	"sccompanion/internal/dcb"
	"sccompanion/internal/ivo"
	"sccompanion/internal/mtl"
	"sccompanion/internal/p4k"
	"sccompanion/internal/tex"
)

func sum(h hash.Hash) string { return fmt.Sprintf("%x", h.Sum(nil)[:8]) }

func el(h hash.Hash, e *mtl.El) {
	fmt.Fprint(h, "<", e.Tag)
	ks := make([]string, 0, len(e.Attr))
	for k := range e.Attr {
		ks = append(ks, k)
	}
	sort.Strings(ks)
	for _, k := range ks {
		fmt.Fprint(h, " ", k, "=", e.Attr[k])
	}
	for _, k := range e.Kids {
		el(h, k)
	}
	fmt.Fprint(h, ">")
}

func main() {
	t0 := time.Now()
	a, err := p4k.Open(os.Args[1])
	if err != nil {
		fmt.Println("OPEN ERR", err)
		return
	}
	stride, _ := strconv.Atoi(os.Args[2])
	dstride, _ := strconv.Atoi(os.Args[3])
	fmt.Println("entries", len(a.Entries), time.Since(t0).Round(time.Millisecond))
	// datacore
	if e, ok := a.Find("Data/Game2.dcb"); ok {
		raw, err := a.Read(e)
		if err != nil {
			fmt.Println("DCB READ ERR", err)
		} else {
			db, err := dcb.Open(raw)
			if err != nil {
				fmt.Println("DCB OPEN ERR", err)
			} else {
				fmt.Println("dcb records", len(db.Records))
				h := sha256.New()
				for i := 0; i < len(db.Records); i += dstride {
					b, _ := json.Marshal(db.Record(i, 3))
					h.Write(b)
				}
				fmt.Println("dcb hash", sum(h))
			}
		}
	} else {
		fmt.Println("no Game2.dcb")
	}
	cnt := map[string]int{}
	errs := map[string]int{}
	for i := 0; i < len(a.Entries); i += stride {
		e := &a.Entries[i]
		n := strings.ToLower(e.Name)
		dot := strings.LastIndex(n, ".")
		if dot < 0 || e.USize > 96<<20 {
			continue
		}
		ext := n[dot:]
		kind := ""
		switch ext {
		case ".cga", ".cgf", ".skin", ".chr", ".cgam", ".cgfm", ".skinm", ".chrm", ".mtl", ".dba", ".caf", ".dds", ".xml":
			kind = ext
		default:
			continue
		}
		b, err := a.Read(e)
		h := sha256.New()
		if err != nil {
			fmt.Println(kind, e.Name, "READERR", err)
			errs[kind]++
			continue
		}
		h.Write(b)
		res := ""
		switch kind {
		case ".cgam", ".cgfm", ".skinm", ".chrm":
			m, err := ivo.ReadMesh(b)
			if err != nil {
				res = "ERR " + err.Error()
			} else {
				fmt.Fprint(h, m.NV, m.NI, len(m.Subs), m.BMin, m.BMax)
				binary.Write(h, binary.LittleEndian, m.Pos)
				binary.Write(h, binary.LittleEndian, m.Idx)
			}
		case ".cga", ".cgf":
			ns, ms, err := ivo.Nodes(b)
			if err != nil {
				res = "ERR " + err.Error()
			} else {
				fmt.Fprint(h, ns, ms)
			}
			c, err := ivo.Chunks(b)
			fmt.Fprint(h, len(c), err)
		case ".skin", ".chr":
			bs, err := anim.Bones(b)
			if err != nil {
				res = "ERR " + err.Error()
			} else {
				fmt.Fprint(h, bs)
			}
			c, err := ivo.Chunks(b)
			fmt.Fprint(h, len(c), err)
		case ".dba", ".caf":
			A, err := anim.ReadDBA(b, e.Name)
			if err != nil {
				res = "ERR " + err.Error()
			} else {
				ks := make([]string, 0, len(A))
				for k := range A {
					ks = append(ks, k)
				}
				sort.Strings(ks)
				for _, k := range ks {
					fmt.Fprint(h, k, len(A[k]))
					ids := make([]int, 0)
					for id := range A[k] {
						ids = append(ids, int(id))
					}
					sort.Ints(ids)
					for _, id := range ids {
						t := A[k][uint32(id)]
						fmt.Fprint(h, id, t.Rot, t.Pos, t.RT, t.PT)
					}
				}
			}
		case ".mtl", ".xml":
			r, err := mtl.Parse(b)
			if err != nil {
				res = "ERR " + err.Error()
			} else {
				el(h, r)
			}
		case ".dds":
			hd, err := tex.ParseHeader(b)
			if err != nil {
				res = "ERR " + err.Error()
			} else {
				fmt.Fprint(h, hd)
				img, _, err := tex.Load(a, e.Name, true, 128)
				if err != nil {
					res = "LOADERR " + err.Error()
				} else {
					h.Write(img.Pix)
				}
			}
		}
		cnt[kind]++
		if res != "" {
			errs[kind]++
		}
		fmt.Println(kind, e.Name, sum(h), res)
	}
	fmt.Println("counts", cnt, "errors", errs, time.Since(t0).Round(time.Second))
}
