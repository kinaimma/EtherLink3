// p4kfind: list Data.p4k entries whose name matches a regexp (testing tool, read-only).
package main

import (
	"fmt"
	"os"
	"regexp"

	"sccompanion/internal/p4k"
)

func main() {
	a, err := p4k.Open(os.Args[1])
	if err != nil {
		panic(err)
	}
	re := regexp.MustCompile("(?i)" + os.Args[2])
	n := 0
	var tot int64
	for _, e := range a.Entries {
		if re.MatchString(e.Name) {
			n++
			tot += e.USize
			if n <= 60 {
				fmt.Println(e.USize, e.Name)
			}
		}
	}
	fmt.Println("matches", n, "bytes", tot)
}
