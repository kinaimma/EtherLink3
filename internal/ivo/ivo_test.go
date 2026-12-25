package ivo

import (
	"encoding/binary"
	"testing"
)

// counts read off a damaged file are checked against its length before they size anything (stress test 12-20)
func TestIvoDamagedCounts(t *testing.T) {
	b := make([]byte, 16)
	copy(b, "#ivo")
	binary.LittleEndian.PutUint32(b[8:], 40_000_000)
	if _, err := Chunks(b); err == nil {
		t.Fatal("40M chunks in a 16-byte file")
	}
	// one NodeMeshCombo chunk claiming 10M nodes
	c := make([]byte, 16+16+64)
	copy(c, "#ivo")
	binary.LittleEndian.PutUint32(c[8:], 1)
	binary.LittleEndian.PutUint32(c[12:], 16)
	binary.LittleEndian.PutUint32(c[16:], chNodeMeshCombo)
	binary.LittleEndian.PutUint32(c[24:], 32)
	binary.LittleEndian.PutUint32(c[36:], 10_000_000)
	if _, _, err := Nodes(c); err == nil {
		t.Fatal("10M nodes")
	}
	if MtlName(c) != "" {
		t.Fatal("material name")
	}
}
