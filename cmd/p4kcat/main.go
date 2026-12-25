// p4kcat <Data.p4k> <regexp> [grep]: prints matching entries as XML (CryXmlB or text), or just their lines containing grep
// (testing tool, read-only).
package main

import (
	"fmt"
	"os"
	"regexp"
	"sort"
	"strings"

	"sccompanion/internal/mtl"
	"sccompanion/internal/p4k"
)

func dump(e *mtl.El, d int, sb *strings.Builder) {
	ks := make([]string, 0, len(e.Attr))
	for k := range e.Attr {
		ks = append(ks, k)
	}
	sort.Strings(ks)
	sb.WriteString(strings.Repeat("  ", d) + "<" + e.Tag)
	for _, k := range ks {
		fmt.Fprintf(sb, " %s=%q", k, e.Attr[k])
	}
	sb.WriteString(">\n")
	for _, k := range e.Kids {
		dump(k, d+1, sb)
	}
}

func main() {
	a, err := p4k.Open(os.Args[1])
	if err != nil {
		panic(err)
	}
	re := regexp.MustCompile("(?i)" + os.Args[2])
	for i := range a.Entries {
		e := &a.Entries[i]
		if !re.MatchString(e.Name) {
			continue
		}
		b, err := a.Read(e)
		if err != nil {
			continue
		}
		if len(os.Args) > 3 && os.Args[3] == "-raw" {
			os.Stdout.Write(b)
			continue
		}
		fmt.Println("==", e.Name)
		x, err := mtl.Parse(b)
		if err != nil {
			fmt.Println(string(b[:min(len(b), 4000)]))
			continue
		}
		var sb strings.Builder
		dump(x, 0, &sb)
		for _, l := range strings.Split(sb.String(), "\n") {
			if len(os.Args) < 4 || strings.Contains(strings.ToLower(l), strings.ToLower(os.Args[3])) {
				fmt.Println(l)
			}
		}
	}
}
