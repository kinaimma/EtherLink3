package live

import (
	"encoding/binary"
	"math"
	"testing"
	"time"
)

// a damaged node table of many nodes, each a parent chain link or a misfit, is read in moments (stress test 12-20:
// the parent search and the cycle check were quadratic)
func TestGearNodeRigLarge(t *testing.T) {
	const nn = 20000
	o := 32
	cga := make([]byte, o+64+nn*208)
	copy(cga, "#ivo")
	binary.LittleEndian.PutUint32(cga[8:], 1)
	binary.LittleEndian.PutUint32(cga[12:], 16)
	binary.LittleEndian.PutUint32(cga[16:], 0x70697FDA) // NodeMeshCombo
	binary.LittleEndian.PutUint32(cga[24:], uint32(o))
	binary.LittleEndian.PutUint32(cga[o+4:], nn)
	one := math.Float32bits(1)
	for i := 0; i < nn; i++ {
		p := o + 64 + i*208
		for _, m := range []int{0, 48} { // world and local identity: every node fits under any other
			for _, d := range []int{0, 5, 10} {
				binary.LittleEndian.PutUint32(cga[p+m+4*d:], one)
			}
		}
		if i%2 == 1 { // odd nodes: the local matrix moved, so only the search can place them
			binary.LittleEndian.PutUint32(cga[p+48+12:], math.Float32bits(1))
		}
		binary.LittleEndian.PutUint16(cga[p+116:], uint16((i+1)%nn)) // a parent after the child: one long chain
	}
	t0 := time.Now()
	newNodeRig(cga, &clipRef{name: "x.caf", clip: "x"})
	if d := time.Since(t0); d > 20*time.Second {
		t.Fatalf("took %v", d)
	}
}
