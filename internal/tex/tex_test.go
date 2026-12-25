package tex

import (
	"encoding/binary"
	"testing"
)

// an uncompressed header with 0 bits per pixel (every level 0 bytes) and a huge side is refused before any
// allocation (stress test 12-20); short files don't panic
func TestTexDamagedHeader(t *testing.T) {
	b := make([]byte, 128)
	copy(b, "DDS ")
	binary.LittleEndian.PutUint32(b[12:], 65535)
	binary.LittleEndian.PutUint32(b[16:], 65535)
	binary.LittleEndian.PutUint32(b[80:], 0x40)
	if _, err := ParseHeader(b); err == nil {
		t.Fatal("0 bpp parsed")
	}
	if _, err := Decode(Header{Fmt: FMasked}, nil, 65535, 65535); err == nil {
		t.Fatal("0 bpp decoded")
	}
	if _, err := Decode(Header{Fmt: FBC1}, make([]byte, 8), 64, 64); err == nil {
		t.Fatal("short level decoded")
	}
	if _, err := ParseHeader([]byte("DD")); err == nil {
		t.Fatal("2 bytes parsed")
	}
	// a 32-bit channel mask no longer overflows
	h := Header{Fmt: FMasked, BPP: 32, Masks: [4]uint32{0xFFFFFFFF}}
	img, err := Decode(h, []byte{0xFF, 0xFF, 0xFF, 0xFF}, 1, 1)
	if err != nil || img.Pix[0] != 255 {
		t.Fatalf("32-bit mask: %v %v", img, err)
	}
}
