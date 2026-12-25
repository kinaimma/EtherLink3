package anim

import (
	"encoding/binary"
	"testing"
)

// damaged animation data (stress test 12-20): bones sharing one key block can't make gigabytes of keys, a weights tag
// at the very end and an empty skin don't panic
func TestAnimDamaged(t *testing.T) {
	const n, rk = 200, 65535
	ctl := 12 + n*4
	b := make([]byte, ctl+n*24+6*rk+64)
	copy(b, "#dba")
	binary.LittleEndian.PutUint16(b[4:], n)
	for j := 0; j < n; j++ {
		e := ctl + j*24
		binary.LittleEndian.PutUint32(b[12+4*j:], uint32(j))
		binary.LittleEndian.PutUint16(b[e:], rk)
		binary.LittleEndian.PutUint32(b[e+8:], uint32(ctl+n*24-e)) // every bone's keys at the same place
	}
	if _, err := ReadDBA(b, "x.caf"); err == nil {
		t.Fatal("13M keys from a 400 KB file")
	}
	Weights([]byte{0, 0, 0, 0, 0x08, 0x37, 0xCA, 0x6E}, 1)
	if out := Skin(nil, [][3]float32{{1, 2, 3}}, [][8]int{{0}}, [][8]float64{{1}}); len(out) != 1 {
		t.Fatal(out)
	}
}
