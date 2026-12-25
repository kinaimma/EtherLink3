package main

import (
	"archive/zip"
	"bytes"
	"io"
	"os"
	"path/filepath"
	"testing"
)

// The ship pack is appended to the exe by tools/packoverlay (zip.Writer.SetOffset at the exe's end);
// openOverlay must find it behind the program bytes and read entries back unchanged.
func TestM3DOverlayAppended(t *testing.T) {
	p := filepath.Join(t.TempDir(), "app.exe")
	exe := bytes.Repeat([]byte("MZ program bytes "), 5000)
	want := bytes.Repeat([]byte{1, 2, 3, 250}, 300000)
	f, err := os.Create(p)
	if err != nil {
		t.Fatal(err)
	}
	f.Write(exe)
	zw := zip.NewWriter(f)
	zw.SetOffset(int64(len(exe)))
	w, _ := zw.CreateHeader(&zip.FileHeader{Name: "m3d/mesh/Test_Ship.m3d.gz", Method: zip.Store})
	w.Write(want)
	zw.Close()
	f.Close()

	m := openOverlay(p)
	zf := m["mesh/Test_Ship.m3d.gz"]
	if zf == nil {
		t.Fatalf("entry not found; have %d entries", len(m))
	}
	rc, err := zf.Open()
	if err != nil {
		t.Fatal(err)
	}
	got, _ := io.ReadAll(rc)
	rc.Close()
	if !bytes.Equal(got, want) {
		t.Fatalf("entry changed: %d bytes, want %d", len(got), len(want))
	}
	// an exe with nothing appended has no overlay
	q := filepath.Join(t.TempDir(), "plain.exe")
	os.WriteFile(q, exe, 0o644)
	if openOverlay(q) != nil {
		t.Fatal("plain exe reported an overlay")
	}
}

func TestImageTypeSniff(t *testing.T) {
	avif := append([]byte{0, 0, 0, 28}, []byte("ftypavif\x00\x00\x00\x00")...)
	if got := imageType(avif); got != "image/avif" {
		t.Fatalf("avif sniffed as %s", got)
	}
	if got := imageType([]byte("RIFF\x10\x00\x00\x00WEBPVP8 ")); got != "image/webp" {
		t.Fatalf("webp sniffed as %s", got)
	}
	if got := imageType([]byte{1, 2}); got != "image/webp" {
		t.Fatalf("short input sniffed as %s", got)
	}
}
