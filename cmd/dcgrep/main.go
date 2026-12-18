// dcgrep: DataCore records whose JSON contains a string (testing tool, read-only).
//
//	dcgrep <Data.p4k> <substring> [depth] [file-regexp]
package main

import (
	"encoding/json"
	"fmt"
	"os"
	"regexp"
	"strconv"
	"strings"

	"sccompanion/internal/dcb"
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
	d := 8
	if len(os.Args) > 3 {
		d, _ = strconv.Atoi(os.Args[3])
	}
	var fre *regexp.Regexp
	if len(os.Args) > 4 {
		fre = regexp.MustCompile("(?i)" + os.Args[4])
	}
	n := 0
	for i := range db.Records {
		f := db.RecordFile(i)
		if fre != nil && !fre.MatchString(f) {
			continue
		}
		j, _ := json.Marshal(db.Record(i, d))
		if strings.Contains(string(j), os.Args[2]) {
			n++
			fmt.Println(db.SName[db.Records[i].Struct], db.RecordName(i), f)
		}
	}
	fmt.Println("matches", n)
}
