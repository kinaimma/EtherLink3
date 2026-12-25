package dcb

import (
	"bytes"
	"encoding/binary"
	"sync"
	"testing"
)

// mkDCB: a v6 file with one struct (parent given), one property (dt, conv), one record of one instance (instWords).
func mkDCB(dt, conv uint16, parent int32, instWords []int32) []byte {
	t1 := []byte("file\x00")
	t2 := []byte("S\x00p\x00S.rec\x00")
	h := make([]byte, 120)
	binary.LittleEndian.PutUint32(h[4:], 6)
	cnt := make([]int32, 26)
	cnt[0], cnt[1], cnt[3], cnt[4] = 1, 1, 1, 1 // structs, props, datamaps, records
	for i, c := range cnt {
		binary.LittleEndian.PutUint32(h[16+4*i:], uint32(c))
	}
	binary.LittleEndian.PutUint32(h[112:], uint32(len(t1)))
	binary.LittleEndian.PutUint32(h[116:], uint32(len(t2)))
	var b bytes.Buffer
	b.Write(h)
	w := func(v any) { binary.Write(&b, binary.LittleEndian, v) }
	w(int32(0))
	w(parent)
	w(uint16(1))
	w(uint16(0))
	w(uint32(len(instWords) * 4)) // struct
	w(int32(2))
	w(uint16(0))
	w(dt)
	w(conv)
	w(uint16(0)) // prop "p" of struct 0
	w(uint32(1))
	w(int32(0)) // datamap: 1 instance of struct 0
	w(int32(4))
	w(int32(0))
	w(int32(0))
	b.Write(bytes.Repeat([]byte{1}, 16))
	w(uint16(0))
	w(uint16(0)) // record
	b.Write(t1)
	b.Write(t2)
	for _, x := range instWords {
		w(x)
	}
	return b.Bytes()
}

// damaged files: a struct holding itself inline, a class array naming its own instance, a struct that is its own
// parent, a huge array count, and an unknown version must all come back (stress test 12-20)
func TestDCBDamaged(t *testing.T) {
	for name, d := range map[string][]byte{
		"inline self":  mkDCB(tClass, 0, -1, []int32{0}),
		"array self":   mkDCB(tClass, 1, -1, []int32{1, 0}),
		"parent cycle": mkDCB(tI32, 0, 0, []int32{7}),
		"array count":  mkDCB(tI32, 1, -1, []int32{50_000_000, 0}),
	} {
		db, err := Open(d)
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		_ = db.Record(0, 3)
	}
	v := mkDCB(tI32, 0, -1, []int32{7})
	binary.LittleEndian.PutUint32(v[4:], 9)
	if _, err := Open(v); err == nil {
		t.Fatal("version 9 opened")
	}
	big := mkDCB(tI32, 0, -1, []int32{7})
	binary.LittleEndian.PutUint32(big[16:], 1_000_000)
	if _, err := Open(big); err == nil {
		t.Fatal("struct count past the file opened")
	}
}

// a good record still reads as before, from several goroutines at once (the property cache is shared)
func TestDCBRecordConcurrent(t *testing.T) {
	db, err := Open(mkDCB(tI32, 0, -1, []int32{7}))
	if err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	for g := 0; g < 8; g++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			r := db.Record(0, 3)
			if r["p"] != int64(7) || r["_record"] != "S.rec" {
				t.Errorf("record: %v", r)
			}
		}()
	}
	wg.Wait()
}
