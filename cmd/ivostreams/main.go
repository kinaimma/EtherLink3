// ivostreams: the vertex streams in IVO mesh files (testing). ivostreams <Data.p4k> <name regexp> [max]
package main

import (
	"encoding/binary"
	"fmt"
	"os"
	"regexp"
	"sort"
	"strconv"
	"strings"

	"sccompanion/internal/p4k"
)

func main() {
	a, err := p4k.Open(os.Args[1])
	if err != nil {
		panic(err)
	}
	re := regexp.MustCompile("(?i)" + os.Args[2])
	max := 400
	if len(os.Args) > 3 {
		max, _ = strconv.Atoi(os.Args[3])
	}
	sets := map[string][]string{}
	n := 0
	for i := range a.Entries {
		e := &a.Entries[i]
		if !re.MatchString(e.Name) || strings.Contains(strings.ToLower(e.Name), "_lod") {
			continue
		}
		if n++; n > max {
			break
		}
		b, err := a.Read(e)
		if err != nil || len(b) < 16 || string(b[:4]) != "#ivo" {
			continue
		}
		le := binary.LittleEndian
		cnt, toff := int(le.Uint32(b[8:])), int(le.Uint32(b[12:]))
		for k := 0; k < cnt; k++ {
			t := le.Uint32(b[toff+16*k:])
			o := int(le.Uint64(b[toff+16*k+8:]))
			if t != 0xB8757777 && t != 0xB875B2D9 {
				continue
			}
			nv, ni, nsub := int(le.Uint32(b[o+8:])), int(le.Uint32(b[o+12:])), int(le.Uint32(b[o+16:]))
			p := o + 168 + nsub*48
			var tags []string
			for p < len(b)-8 {
				typ, bpe := le.Uint32(b[p:]), int(le.Uint32(b[p+4:]))
				if bpe == 0 || bpe > 64 {
					p += 4
					if len(tags) > 0 {
						break
					}
					continue
				}
				c := nv
				if typ == 0xEECDC168 {
					c = ni
				}
				tags = append(tags, fmt.Sprintf("%08X/%d", typ, bpe))
				p += 8 + c*bpe
				p = (p + 7) &^ 7
			}
			k := strings.Join(tags, " ")
			sets[k] = append(sets[k], e.Name)
		}
	}
	var ks []string
	for k := range sets {
		ks = append(ks, k)
	}
	sort.Slice(ks, func(i, j int) bool { return len(sets[ks[i]]) > len(sets[ks[j]]) })
	for _, k := range ks {
		fmt.Printf("%4d  %s   e.g. %s\n", len(sets[k]), k, sets[k][0])
	}
}
