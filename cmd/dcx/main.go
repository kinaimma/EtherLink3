// dcx: DataCore records as JSON, following references (testing tool, read-only).
//
//	dcx <Data.p4k> <depth> <follow> <record name or regexp:...>...
//
// follow: how many levels of {"_ref": guid} references are replaced by the record they point at.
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

var db *dcb.DB

func follow(v any, depth, n int) any {
	switch x := v.(type) {
	case map[string]any:
		if g, ok := x["_ref"].(string); ok && n > 0 {
			if i, ok := db.ByGUID[strings.ToLower(g)]; ok {
				return follow(db.Record(i, depth), depth, n-1)
			}
		}
		for k, e := range x {
			x[k] = follow(e, depth, n)
		}
	case []any:
		for i, e := range x {
			x[i] = follow(e, depth, n)
		}
	}
	return v
}

func main() {
	a, err := p4k.Open(os.Args[1])
	if err != nil {
		panic(err)
	}
	e, _ := a.Find("Data/Game2.dcb")
	raw, _ := a.Read(e)
	db, err = dcb.Open(raw)
	if err != nil {
		panic(err)
	}
	depth, _ := strconv.Atoi(os.Args[2])
	fol, _ := strconv.Atoi(os.Args[3])
	for _, q := range os.Args[4:] {
		var idx []int
		if strings.HasPrefix(q, "regexp:") {
			re := regexp.MustCompile("(?i)" + q[7:])
			for i := range db.Records {
				if re.MatchString(db.RecordName(i)) {
					idx = append(idx, i)
				}
			}
		} else if i, ok := db.ByName[q]; ok {
			idx = []int{i}
		}
		for _, i := range idx {
			b, _ := json.Marshal(follow(db.Record(i, depth), depth, fol))
			fmt.Println(string(b))
		}
	}
}
