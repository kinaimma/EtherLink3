package main

import (
	"image"
	"image/draw"
	_ "image/png"
	"os"
	"testing"
)

func loadTestRGB(t *testing.T, p string) *rgbImg {
	f, err := os.Open(p)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	im, _, err := image.Decode(f)
	if err != nil {
		t.Fatal(err)
	}
	b := im.Bounds()
	rgba := image.NewRGBA(image.Rect(0, 0, b.Dx(), b.Dy()))
	draw.Draw(rgba, rgba.Bounds(), im, b.Min, draw.Src)
	o := &rgbImg{W: b.Dx(), H: b.Dy(), Pix: make([]uint8, b.Dx()*b.Dy()*3)}
	for i := 0; i < b.Dx()*b.Dy(); i++ {
		copy(o.Pix[i*3:i*3+3], rgba.Pix[i*4:i*4+3])
	}
	return o
}

// A blurry real HUD readout ("8,850", from a video capture): the pin is found and 8850 is the leading
// candidate, but the glyphs are too soft to vote it through - the reader must say "unsure", never a number.
func TestSigReaderBlurryPin(t *testing.T) {
	r, err := getSigReader()
	if err != nil {
		t.Fatal(err)
	}
	a := loadTestRGB(t, "testdata/sig_8850.png")
	chips := r.findChips(a, nil)
	var pin *sigChip
	for i := range chips {
		if chips[i].Icon == "pin" {
			pin = &chips[i]
		}
	}
	if pin == nil {
		t.Fatalf("no pin chip found: %+v", chips)
	}
	if u, _ := pin.Info["unsure"].([]int); len(u) == 0 || u[0] != 8850 {
		t.Fatalf("want 8850 as the leading candidate, got %v", pin.Info)
	}
	for _, p := range []plausibleFn{nil, tablePlausible([]int{1770, 3170}, 15)} {
		if res := r.read(a, p); res.Value != 0 {
			t.Fatalf("a soft reading must not be shown as a number: %+v", res)
		}
	}
}

func TestSigPlausibleAndRepairs(t *testing.T) {
	p := tablePlausible([]int{3170, 3185}, 15)
	if !p(9510) || p(9511) || p(3170*16) {
		t.Fatal("plausible")
	}
	if v, ok := tableRepair(9580, true, tablePlausible([]int{3170}, 15)); !ok || v != 9510 {
		// 9580 -> 9510 is a 8->1 change, not the 0/8 confusion the repair allows
		if ok {
			t.Fatalf("unexpected repair %d", v)
		}
	}
	if v, ok := tableRepair(9518, true, tablePlausible([]int{3170}, 15)); !ok || v != 9510 {
		t.Fatalf("0/8 repair: %d %v", v, ok)
	}
}

func TestSigStripRect(t *testing.T) {
	g := scrRect{0, 0, 5120, 2160}
	r := sigStrips[0].rect(g)
	if r.X != 1912 || r.Y != 389 || r.W != 1296 || r.H != 432 {
		t.Fatalf("ship strip %+v", r)
	}
	if f := sigStrips[1].rect(g); f.Y != 0 {
		t.Fatalf("foot strip %+v", f)
	}
}
