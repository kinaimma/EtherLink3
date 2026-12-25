package mtl

import (
	"bytes"
	"encoding/binary"
	"testing"
)

// cryXml: one or two nodes; kids is the child table node 0 points at
func cryXml(nnode int, kids []uint32) []byte {
	var b bytes.Buffer
	b.WriteString("CryXmlB\x00")
	hdr := make([]byte, 36)
	binary.LittleEndian.PutUint32(hdr[8:], uint32(nnode))
	binary.LittleEndian.PutUint32(hdr[24:], uint32(len(kids)))
	binary.LittleEndian.PutUint32(hdr[32:], 9)
	b.Write(hdr)
	for i := 0; i < nnode; i++ {
		node := make([]byte, 28)
		if i == 0 {
			binary.LittleEndian.PutUint16(node[10:], uint16(len(kids)))
		}
		b.Write(node)
	}
	for _, k := range kids {
		binary.Write(&b, binary.LittleEndian, k)
	}
	b.WriteString("Material\x00")
	return b.Bytes()
}

// a node listing itself or a shared child is refused instead of looping (stress test 12-20); a plain tree reads
func TestMtlCryXmlChildren(t *testing.T) {
	if _, err := Parse(cryXml(1, []uint32{0})); err == nil {
		t.Fatal("self child parsed")
	}
	if _, err := Parse(cryXml(2, []uint32{1, 1})); err == nil {
		t.Fatal("shared child parsed")
	}
	x, err := Parse(cryXml(2, []uint32{1}))
	if err != nil || len(x.Kids) != 1 || x.Tag != "Material" || len(x.Descend("Material")) != 1 {
		t.Fatalf("tree: %v %v", x, err)
	}
	if _, err := Parse([]byte("CryXmlB\x00")); err == nil {
		t.Fatal("short file parsed")
	}
	Parse([]byte("</Material><Material/>")) // an end tag before any start: an error, not a panic
}
