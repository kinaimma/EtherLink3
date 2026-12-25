// recdump: every DataCore record whose file matches a regexp, one JSON object per line (testing tool, read-only).
//
//	recdump <Data.p4k> <file-regexp> [depth] > out.jsonl
package main

import (
	"bufio"
	"encoding/json"
	"os"
	"regexp"
	"strconv"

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
	re := regexp.MustCompile(os.Args[2])
	d := 10
	if len(os.Args) > 3 {
		d, _ = strconv.Atoi(os.Args[3])
	}
	w := bufio.NewWriterSize(os.Stdout, 1<<20)
	defer w.Flush()
	for i := range db.Records {
		f := db.RecordFile(i)
		if !re.MatchString(f) {
			continue
		}
		j, _ := json.Marshal(map[string]any{"name": db.RecordName(i), "file": f, "rec": db.Record(i, d)})
		w.Write(j)
		w.WriteByte('\n')
	}
}
