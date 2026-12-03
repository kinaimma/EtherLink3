// Command winres turns an icon (.ico, or a .png/.jpg picture) into a Windows
// resource object (.syso) that `go build` links into the .exe, so the
// program shows that icon in Explorer and the taskbar. Standard library only.
//
//	go run ./tools/winres -icon my-icon.png -out rsrc_windows_amd64.syso
package main

import (
	"bytes"
	"encoding/binary"
	"flag"
	"fmt"
	"image"
	"image/color"
	"image/draw"
	_ "image/jpeg"
	"image/png"
	"os"
	"path/filepath"
	"strings"
)

type iconImage struct {
	w, h int // 0 means 256
	bpp  int
	data []byte
}

func main() {
	in := flag.String("icon", "", "icon file: .ico, .png or .jpg (square, 256 px or larger works best)")
	out := flag.String("out", "rsrc_windows_amd64.syso", "output .syso file")
	flag.Parse()
	if *in == "" {
		fmt.Fprintln(os.Stderr, "usage: winres -icon file.png|file.ico [-out rsrc_windows_amd64.syso]")
		os.Exit(2)
	}
	var imgs []iconImage
	var err error
	if strings.EqualFold(filepath.Ext(*in), ".ico") {
		imgs, err = readICO(*in)
	} else {
		imgs, err = fromPicture(*in)
	}
	if err == nil {
		err = os.WriteFile(*out, buildSyso(imgs), 0o644)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "winres:", err)
		os.Exit(1)
	}
	fmt.Printf("winres: wrote %s with %d icon sizes\n", *out, len(imgs))
}

func readICO(path string) ([]iconImage, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	if len(b) < 6 || binary.LittleEndian.Uint16(b[2:]) != 1 {
		return nil, fmt.Errorf("%s isn't an .ico file", path)
	}
	n := int(binary.LittleEndian.Uint16(b[4:]))
	var out []iconImage
	for i := 0; i < n; i++ {
		e := b[6+16*i:]
		size := int(binary.LittleEndian.Uint32(e[8:]))
		off := int(binary.LittleEndian.Uint32(e[12:]))
		if off+size > len(b) {
			return nil, fmt.Errorf("%s is damaged", path)
		}
		bpp := int(binary.LittleEndian.Uint16(e[6:]))
		if bpp == 0 {
			bpp = 32
		}
		out = append(out, iconImage{w: int(e[0]), h: int(e[1]), bpp: bpp, data: b[off : off+size]})
	}
	if len(out) == 0 {
		return nil, fmt.Errorf("%s has no images", path)
	}
	return out, nil
}

// fromPicture makes 256, 128, 64, 48, 32 and 16 px PNG icons from any
// picture, padding it to a square so it isn't stretched.
func fromPicture(path string) ([]iconImage, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	src, _, err := image.Decode(f)
	if err != nil {
		return nil, fmt.Errorf("couldn't read %s as a picture: %v", path, err)
	}
	b := src.Bounds()
	side := b.Dx()
	if b.Dy() > side {
		side = b.Dy()
	}
	sq := image.NewNRGBA(image.Rect(0, 0, side, side))
	draw.Draw(sq, image.Rect((side-b.Dx())/2, (side-b.Dy())/2, (side-b.Dx())/2+b.Dx(), (side-b.Dy())/2+b.Dy()), src, b.Min, draw.Src)
	var out []iconImage
	for _, s := range []int{256, 128, 64, 48, 32, 16} {
		var buf bytes.Buffer
		if err := png.Encode(&buf, resize(sq, s)); err != nil {
			return nil, err
		}
		w := s
		if s == 256 {
			w = 0
		}
		out = append(out, iconImage{w: w, h: w, bpp: 32, data: buf.Bytes()})
	}
	return out, nil
}

// resize uses area averaging (good for shrinking) with premultiplied alpha.
func resize(src *image.NRGBA, n int) *image.NRGBA {
	dst := image.NewNRGBA(image.Rect(0, 0, n, n))
	sw := src.Bounds().Dx()
	scale := float64(sw) / float64(n)
	for y := 0; y < n; y++ {
		y0, y1 := int(float64(y)*scale), int(float64(y+1)*scale)
		if y1 <= y0 {
			y1 = y0 + 1
		}
		for x := 0; x < n; x++ {
			x0, x1 := int(float64(x)*scale), int(float64(x+1)*scale)
			if x1 <= x0 {
				x1 = x0 + 1
			}
			var r, g, bl, a, cnt float64
			for yy := y0; yy < y1 && yy < sw; yy++ {
				for xx := x0; xx < x1 && xx < sw; xx++ {
					c := src.NRGBAAt(xx, yy)
					al := float64(c.A)
					r += float64(c.R) * al
					g += float64(c.G) * al
					bl += float64(c.B) * al
					a += al
					cnt++
				}
			}
			if a > 0 {
				dst.SetNRGBA(x, y, color.NRGBA{uint8(r/a + .5), uint8(g/a + .5), uint8(bl/a + .5), uint8(a/cnt + .5)})
			}
		}
	}
	return dst
}

// buildSyso writes a COFF object holding a .rsrc section with RT_ICON
// entries and one RT_GROUP_ICON (ID 1), like the Windows resource compiler.
func buildSyso(imgs []iconImage) []byte {
	const rtIcon, rtGroupIcon, lang = 3, 14, 0x0409
	le := binary.LittleEndian
	// group directory
	grp := new(bytes.Buffer)
	binary.Write(grp, le, [3]uint16{0, 1, uint16(len(imgs))})
	for i, im := range imgs {
		grp.Write([]byte{byte(im.w), byte(im.h), 0, 0})
		binary.Write(grp, le, uint16(1))
		binary.Write(grp, le, uint16(im.bpp))
		binary.Write(grp, le, uint32(len(im.data)))
		binary.Write(grp, le, uint16(i+1))
	}
	type leaf struct {
		typ, id uint16
		data    []byte
	}
	var leaves []leaf
	for i, im := range imgs {
		leaves = append(leaves, leaf{rtIcon, uint16(i + 1), im.data})
	}
	leaves = append(leaves, leaf{rtGroupIcon, 1, grp.Bytes()})

	// layout: root dir, type dirs, name dirs (one per leaf), data entries, data
	dirSize := func(n int) int { return 16 + 8*n }
	nIcons := len(imgs)
	rootOff := 0
	typeIconOff := rootOff + dirSize(2)
	typeGroupOff := typeIconOff + dirSize(nIcons)
	nameOff := typeGroupOff + dirSize(1)
	dataEntOff := nameOff + dirSize(1)*len(leaves)
	dataOff := dataEntOff + 16*len(leaves)
	sec := new(bytes.Buffer)
	entry := func(id uint16, off int, sub bool) {
		o := uint32(off)
		if sub {
			o |= 0x80000000
		}
		binary.Write(sec, le, uint32(id))
		binary.Write(sec, le, o)
	}
	// IMAGE_RESOURCE_DIRECTORY: Characteristics, TimeDateStamp, Major/Minor (2x u16), NumberOfNamedEntries, NumberOfIdEntries (u16 each)
	dir := func(n int) {
		binary.Write(sec, le, uint32(0))
		binary.Write(sec, le, uint32(0))
		binary.Write(sec, le, [2]uint16{0, 0})
		binary.Write(sec, le, [2]uint16{0, uint16(n)})
	}
	dir(2)
	entry(rtIcon, typeIconOff, true)
	entry(rtGroupIcon, typeGroupOff, true)
	dir(nIcons)
	for i := 0; i < nIcons; i++ {
		entry(uint16(i+1), nameOff+dirSize(1)*i, true)
	}
	dir(1)
	entry(1, nameOff+dirSize(1)*nIcons, true)
	for i := range leaves {
		dir(1)
		entry(lang, dataEntOff+16*i, false)
	}
	// data entries (OffsetToData is an RVA: relocated against the section)
	var relocs []uint32
	pos := dataOff
	var blobs []byte
	for _, l := range leaves {
		relocs = append(relocs, uint32(sec.Len()))
		binary.Write(sec, le, [4]uint32{uint32(pos), uint32(len(l.data)), 0, 0})
		blobs = append(blobs, l.data...)
		pad := (8 - len(l.data)%8) % 8
		blobs = append(blobs, make([]byte, pad)...)
		pos += len(l.data) + pad
	}
	sec.Write(blobs)

	// COFF file: header, one section header, raw data, relocations, symbols, string table
	out := new(bytes.Buffer)
	rawOff := 20 + 40
	relOff := rawOff + sec.Len()
	symOff := relOff + 10*len(relocs)
	binary.Write(out, le, uint16(0x8664)) // AMD64
	binary.Write(out, le, uint16(1))
	binary.Write(out, le, uint32(0))
	binary.Write(out, le, uint32(symOff))
	binary.Write(out, le, uint32(1))
	binary.Write(out, le, uint16(0))
	binary.Write(out, le, uint16(0))
	out.Write([]byte(".rsrc\x00\x00\x00"))
	binary.Write(out, le, [4]uint32{0, 0, uint32(sec.Len()), uint32(rawOff)})
	binary.Write(out, le, uint32(relOff))
	binary.Write(out, le, uint32(0))
	binary.Write(out, le, uint16(len(relocs)))
	binary.Write(out, le, uint16(0))
	binary.Write(out, le, uint32(0x40000040)) // initialized data, readable
	out.Write(sec.Bytes())
	for _, r := range relocs {
		binary.Write(out, le, r)
		binary.Write(out, le, uint32(0)) // symbol 0: the section
		binary.Write(out, le, uint16(3)) // IMAGE_REL_AMD64_ADDR32NB
	}
	out.Write([]byte(".rsrc\x00\x00\x00"))
	binary.Write(out, le, uint32(0))
	binary.Write(out, le, uint16(1))
	binary.Write(out, le, uint16(0))
	out.Write([]byte{3, 0}) // static storage class, no aux records
	binary.Write(out, le, uint32(4))
	return out.Bytes()
}
