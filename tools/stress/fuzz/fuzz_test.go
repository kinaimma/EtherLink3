// Fuzzers for the game-file parsers (stress test 12-20): go test ./tools/stress/fuzz -run X -fuzz=FuzzZstd -fuzztime=60s -parallel=2
// (also FuzzP4kOpen, FuzzDCB, FuzzIvo, FuzzAnim, FuzzMtl, FuzzTex). A plain go test runs only the seeds.
package fuzz

import (
	"os"
	"path/filepath"
	"runtime/debug"
	"testing"

	"sccompanion/internal/anim"
	"sccompanion/internal/dcb"
	"sccompanion/internal/ivo"
	"sccompanion/internal/mtl"
	"sccompanion/internal/p4k"
	"sccompanion/internal/tex"
	"sccompanion/internal/zstd"
)

func init() { debug.SetMaxStack(64 << 20) }

// ordinary panics are recovered at the app's boundaries: only fatal errors (stack overflow, OOM, hangs) matter here
func guard(f func()) {
	defer func() { recover() }()
	f()
}

func FuzzZstd(f *testing.F) {
	f.Add([]byte{0x28, 0xB5, 0x2F, 0xFD, 0x20, 0x05, 0x29, 0x00, 0x00, 'h', 'e', 'l', 'l', 'o'})
	f.Fuzz(func(t *testing.T, b []byte) {
		guard(func() {
			out, err := zstd.Decode(nil, b)
			if err == nil && len(out) > 64<<20 {
				t.Logf("big output %d from %d", len(out), len(b))
			}
		})
	})
}

func FuzzP4kOpen(f *testing.F) {
	f.Add([]byte("PK\x05\x06" + string(make([]byte, 18))))
	dir := f.TempDir()
	f.Fuzz(func(t *testing.T, b []byte) {
		p := filepath.Join(dir, "x.p4k")
		os.WriteFile(p, b, 0o644)
		guard(func() {
			a, err := p4k.Open(p)
			if err != nil {
				return
			}
			defer a.Close()
			for i := range a.Entries {
				if i > 4 {
					break
				}
				e := &a.Entries[i]
				if e.CSize < 1<<20 && e.USize < 1<<24 && e.CSize >= 0 && e.USize >= 0 {
					a.Read(e)
				}
			}
		})
	})
}

func FuzzDCB(f *testing.F) {
	f.Add(make([]byte, 200))
	f.Fuzz(func(t *testing.T, b []byte) {
		guard(func() {
			db, err := dcb.Open(b)
			if err != nil {
				return
			}
			for i := range db.Records {
				if i > 4 {
					break
				}
				guard(func() { db.Record(i, 3) })
			}
		})
	})
}

func FuzzIvo(f *testing.F) {
	f.Add([]byte("#ivo\x00\x00\x00\x00\x01\x00\x00\x00\x10\x00\x00\x00\xDA\x7F\x69\x70\x00\x00\x00\x00\x20\x00\x00\x00"))
	f.Fuzz(func(t *testing.T, b []byte) {
		guard(func() { ivo.MtlName(b) })
		guard(func() { ivo.Nodes(b) })
		guard(func() { ivo.NodeTable(b) })
		guard(func() { ivo.NodeBoxes(b) })
		guard(func() {
			m, err := ivo.ReadMesh(b)
			if err == nil {
				ivo.BuildStatic(b, m, nil)
			}
		})
	})
}

func FuzzAnim(f *testing.F) {
	f.Add([]byte("#dba\x01\x00\x55\xAA\x00\x00\x00\x00"))
	f.Add([]byte("#ivo\x00\x00\x00\x00\x01\x00\x00\x00\x10\x00\x00\x00\x11\x11\x01\xC2\x00\x00\x00\x00\x20\x00\x00\x00"))
	f.Fuzz(func(t *testing.T, b []byte) {
		guard(func() {
			A, err := anim.ReadDBA(b, "x.caf")
			if err != nil {
				return
			}
			guard(func() {
				r, err := anim.NewRig(b)
				if err != nil {
					return
				}
				for _, c := range A {
					W := r.World(r.Tracks(c), 1)
					_ = W
					r.SkinMats(r.Tracks(c), 0.5)
				}
			})
		})
		guard(func() { anim.Weights(b, 4) })
	})
}

func FuzzMtl(f *testing.F) {
	f.Add([]byte(`<Material><SubMaterials><Material Name="a"><Textures><Texture Map="TexSlot1" File="a.dds"/></Textures><MatLayers><Layer Path="l.mtl"/></MatLayers></Material></SubMaterials></Material>`))
	f.Add([]byte("CryXmlB\x00" + string(make([]byte, 64))))
	f.Fuzz(func(t *testing.T, b []byte) {
		guard(func() {
			l := &mtl.Loader{Read: func(string) []byte { return b }, Exists: func(string) bool { return true }, Names: map[string]string{}}
			l.Load("x.mtl")
		})
	})
}

func FuzzTex(f *testing.F) {
	h := make([]byte, 128+64)
	copy(h, "DDS ")
	h[12], h[16], h[80] = 4, 4, 4
	copy(h[84:], "DXT1")
	f.Add(h)
	f.Fuzz(func(t *testing.T, b []byte) {
		guard(func() {
			hd, err := tex.ParseHeader(b)
			if err != nil {
				return
			}
			w, ht, n := hd.LevelSize(0)
			if w*ht > 1<<22 { // the 0-bpp case allocates without data (reported separately)
				return
			}
			if n >= 0 && hd.HeadSize+n <= len(b) {
				tex.Decode(hd, b[hd.HeadSize:hd.HeadSize+n], w, ht)
			}
		})
	})
}
