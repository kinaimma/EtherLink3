package zstd

import (
	"bytes"
	"testing"
)

// a raw-literals frame whose block ends in a zero byte (Number_of_Sequences = 0)
func litFrame(lit string) []byte {
	blk := append([]byte{byte(len(lit) << 3)}, lit...)
	blk = append(blk, 0)
	h := len(blk)<<3 | 2<<1 | 1
	f := []byte{0x28, 0xB5, 0x2F, 0xFD, 0x20, byte(len(lit)), byte(h), byte(h >> 8), byte(h >> 16)}
	return append(f, blk...)
}

func TestZstdLimits(t *testing.T) {
	f := litFrame("hello, world")
	// zero padding after the last frame (encrypted p4k entries) is skipped, the frame's own last zero kept
	out, err := DecodeLimit(nil, append(f, make([]byte, 7)...), 12)
	if err != nil || string(out) != "hello, world" {
		t.Fatalf("padded: %q %v", out, err)
	}
	if _, err := DecodeLimit(nil, f, 11); err == nil {
		t.Fatal("output past the limit")
	}
	// a frame declaring 2 GB, and RLE blocks larger than 128 KB, are refused without allocating them
	if _, err := Decode(nil, []byte{0x28, 0xB5, 0x2F, 0xFD, 0xA0, 0xFF, 0xFF, 0xFF, 0x7F, 0x01, 0x00, 0x00}); err == nil {
		t.Fatal("2 GB frame")
	}
	var g bytes.Buffer
	g.Write([]byte{0x28, 0xB5, 0x2F, 0xFD, 0x00, 0x00})
	h := (1<<21-1)<<3 | 1<<1 | 1
	g.Write([]byte{byte(h), byte(h >> 8), byte(h >> 16), 'A'})
	if _, err := Decode(nil, g.Bytes()); err == nil {
		t.Fatal("2 MB RLE block")
	}
}
