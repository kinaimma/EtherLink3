package main

import (
	"image"
	"image/color"
	"image/png"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// structure checks; QR_OUT=<dir> also writes PNGs to decode with another reader
func TestQREncode(t *testing.T) {
	cases := []string{"1", "HELLO WORLD", "etherlink://pair?h=192.168.1.20:47660&c=123456&f=98dd85e94086edab710b4b6a6ef68f4f",
		strings.Repeat("x", 100), strings.Repeat("Ether Link ", 19)}
	for i, s := range cases {
		m, err := qrEncode(s)
		if err != nil {
			t.Fatal(s, err)
		}
		n := len(m)
		if (n-17)%4 != 0 || n < 21 || n > 57 {
			t.Fatalf("size %d", n)
		}
		// the three finder patterns' centres are dark, their rings light
		for _, c := range [][2]int{{3, 3}, {n - 4, 3}, {3, n - 4}} {
			if !m[c[1]][c[0]] || m[c[1]][c[0]+2] {
				t.Fatalf("%q: finder at %v", s, c)
			}
		}
		if d := os.Getenv("QR_OUT"); d != "" {
			sc := 8
			img := image.NewGray(image.Rect(0, 0, (n+8)*sc, (n+8)*sc))
			for y := range img.Bounds().Dy() {
				for x := range img.Bounds().Dx() {
					mx, my := x/sc-4, y/sc-4
					c := uint8(255)
					if mx >= 0 && my >= 0 && mx < n && my < n && m[my][mx] {
						c = 0
					}
					img.SetGray(x, y, color.Gray{c})
				}
			}
			f, _ := os.Create(filepath.Join(d, "qr"+string(rune('0'+i))+".png"))
			_ = png.Encode(f, img)
			f.Close()
			_ = os.WriteFile(filepath.Join(d, "qr"+string(rune('0'+i))+".txt"), []byte(s), 0o644)
		}
	}
	if _, err := qrEncode(strings.Repeat("y", 300)); err == nil {
		t.Fatal("300 bytes fitted version 10")
	}
	if svg, err := qrSVG("hi"); err != nil || !strings.HasPrefix(svg, "<svg") {
		t.Fatal(err)
	}
}
