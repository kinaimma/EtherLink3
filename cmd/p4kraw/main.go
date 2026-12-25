// p4kraw <Data.p4k> <out dir> <regexp>: writes each matching entry's raw (compressed) bytes to <out dir>, and says whether
// our decoder reads it (a check tool for the zstd reader).
package main

import (
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"

	"sccompanion/internal/p4k"
)

func main() {
	a, err := p4k.Open(os.Args[1])
	if err != nil {
		panic(err)
	}
	re := regexp.MustCompile("(?i)" + os.Args[3])
	if os.Args[2] == "-stress" { // decode the matches over and over on 8 goroutines
		var es []*p4k.Entry
		for i := range a.Entries {
			if re.MatchString(a.Entries[i].Name) {
				es = append(es, &a.Entries[i])
			}
		}
		var wg sync.WaitGroup
		var bad atomic.Int64
		for g := 0; g < 8; g++ {
			wg.Add(1)
			go func(g int) {
				defer wg.Done()
				for r := 0; r < 20; r++ {
					for k := range es {
						e := es[(k+g*7)%len(es)]
						if _, err := a.Read(e); err != nil {
							bad.Add(1)
							fmt.Println("FAIL", e.Name, err)
						}
					}
				}
			}(g)
		}
		wg.Wait()
		fmt.Println("entries", len(es), "failures", bad.Load())
		return
	}
	for i := range a.Entries {
		e := &a.Entries[i]
		if !re.MatchString(e.Name) {
			continue
		}
		raw, err := a.Raw(e)
		if err != nil {
			fmt.Println("raw", e.Name, err)
			continue
		}
		_, derr := p4k.Decode(e, raw)
		n := strings.NewReplacer("/", "_", "\\", "_").Replace(e.Name)
		_ = os.WriteFile(filepath.Join(os.Args[2], n), raw, 0o644)
		fmt.Printf("%s method %d raw %d size %d decode err %v\n", e.Name, e.Method, len(raw), e.USize, derr)
	}
}
