// Package tex reads the game's split DDS textures from Data.p4k and decodes one mip level to RGBA (BC1-5, BC7, R8,
// uncompressed). Used by the p4k-live test viewer so Ether Link's unchanged viewer can show live textures; the real port
// would upload the compressed blocks straight to the GPU instead. Read-only.
package tex

import (
	"encoding/binary"
	"errors"
	"fmt"
	"image"
	"math/bits"
	"strings"

	"sccompanion/internal/p4k"
)

type Format int

const (
	FUnknown Format = iota
	FBC1
	FBC2
	FBC3
	FBC4
	FBC4S
	FBC5
	FBC5S
	FBC7
	FR8
	FRGBA8 // R,G,B,A bytes
	FBGRA8
	FMasked // uncompressed with bit masks
	FRG8
)

type Header struct {
	W, H, Mips int
	Fmt        Format
	FmtName    string
	HeadSize   int
	BPP        int
	Masks      [4]uint32
}

func ParseHeader(b []byte) (Header, error) {
	if len(b) >= 4 && string(b[:4]) != "DDS " {
		b = append([]byte("DDS "), b...) // the split alpha files (.dds.a) leave the magic out
	}
	if len(b) < 128 {
		return Header{}, errors.New("tex: short header")
	}
	u := func(o int) uint32 { return binary.LittleEndian.Uint32(b[o:]) }
	h := Header{H: int(u(12)), W: int(u(16)), Mips: max(1, int(u(28))), HeadSize: 128}
	pf, cc := u(80), string(b[84:88])
	if pf&4 != 0 {
		h.FmtName = strings.TrimRight(cc, "\x00")
		switch cc {
		case "DXT1":
			h.Fmt = FBC1
		case "DXT2", "DXT3":
			h.Fmt = FBC2
		case "DXT4", "DXT5":
			h.Fmt = FBC3
		case "ATI1", "BC4U":
			h.Fmt = FBC4
		case "BC4S":
			h.Fmt = FBC4S
		case "ATI2", "BC5U":
			h.Fmt = FBC5
		case "BC5S":
			h.Fmt = FBC5S
		case "DX10":
			if len(b) < 148 {
				return h, errors.New("tex: short DX10 header")
			}
			h.HeadSize = 148
			d := u(128)
			h.FmtName = fmt.Sprintf("DXGI %d", d)
			switch d {
			case 70, 71, 72:
				h.Fmt = FBC1
			case 73, 74, 75:
				h.Fmt = FBC2
			case 76, 77, 78:
				h.Fmt = FBC3
			case 79, 80:
				h.Fmt = FBC4
			case 81:
				h.Fmt = FBC4S
			case 82, 83:
				h.Fmt = FBC5
			case 84:
				h.Fmt = FBC5S
			case 97, 98, 99:
				h.Fmt = FBC7
			case 61:
				h.Fmt = FR8
			case 49:
				h.Fmt = FRG8
			case 27, 28, 29:
				h.Fmt = FRGBA8
			case 87, 91:
				h.Fmt = FBGRA8
			}
		}
	} else {
		h.BPP = int(u(88))
		h.Masks = [4]uint32{u(92), u(96), u(100), u(104)}
		h.FmtName = fmt.Sprintf("uncompressed %dbpp", h.BPP)
		h.Fmt = FMasked
		if h.BPP == 8 && h.Masks[0] == 0xFF {
			h.Fmt = FR8
		}
		// (stress test 12-20: 0 bpp made every level 0 bytes long, so any size passed and was allocated)
		if h.BPP != 8 && h.BPP != 16 && h.BPP != 24 && h.BPP != 32 {
			return h, fmt.Errorf("tex: %d bits per pixel not supported", h.BPP)
		}
	}
	if h.W < 1 || h.H < 1 || h.W > MaxSide || h.H > MaxSide {
		return h, fmt.Errorf("tex: %dx%d out of range", h.W, h.H)
	}
	return h, nil
}

// MaxSide: the largest texture side read (DirectX 11's limit is 16384).
const MaxSide = 1 << 15

func (h Header) LevelSize(l int) (w, ht, n int) {
	w, ht = max(1, h.W>>l), max(1, h.H>>l)
	return w, ht, h.bytes(w, ht)
}

// bytes: the size of a w x ht level in this format (0: a format Decode doesn't read)
func (h Header) bytes(w, ht int) (n int) {
	bw, bh := (w+3)/4, (ht+3)/4
	switch h.Fmt {
	case FBC1, FBC4, FBC4S:
		n = bw * bh * 8
	case FBC2, FBC3, FBC5, FBC5S, FBC7:
		n = bw * bh * 16
	case FR8:
		n = w * ht
	case FRG8:
		n = w * ht * 2
	case FRGBA8, FBGRA8:
		n = w * ht * 4
	case FMasked:
		n = w * ht * h.BPP / 8
	}
	return
}

// Level reads mip level l of a texture (base path ends in ".dds"; alpha = the gloss split ".dds.a").
// It picks the smallest level index whose larger side is <= maxDim.
func Load(a *p4k.Archive, base string, alpha bool, maxDim int) (*image.NRGBA, Header, error) {
	suffix := func(k int) string {
		if alpha {
			if k == 0 {
				return base + ".a"
			}
			return fmt.Sprintf("%s.%da", base, k)
		}
		if k == 0 {
			return base
		}
		return fmt.Sprintf("%s.%d", base, k)
	}
	be, ok := a.Find(suffix(0))
	if !ok {
		return nil, Header{}, errors.New("tex: not in archive: " + suffix(0))
	}
	head, err := a.Read(be)
	if err != nil {
		return nil, Header{}, err
	}
	magicless := !strings.HasPrefix(string(head[:min(4, len(head))]), "DDS ")
	h, err := ParseHeader(head)
	if err != nil {
		return nil, h, err
	}
	hs := h.HeadSize
	if magicless {
		hs -= 4
	}
	n := 0
	for {
		if _, ok := a.Find(suffix(n + 1)); !ok {
			break
		}
		n++
	}
	l := 0
	for l < h.Mips-1 && max(h.W>>l, h.H>>l) > maxDim {
		l++
	}
	w, ht, size := h.LevelSize(l)
	var data []byte
	if l < n {
		e, _ := a.Find(suffix(n - l))
		data, err = a.Read(e)
		if err != nil {
			return nil, h, err
		}
	} else {
		off := hs
		for k := n; k < l; k++ {
			_, _, s := h.LevelSize(k)
			off += s
		}
		if off+size > len(head) {
			return nil, h, fmt.Errorf("tex: level %d out of range", l)
		}
		data = head[off : off+size]
	}
	if len(data) < size {
		return nil, h, fmt.Errorf("tex: level %d is %d bytes, want %d", l, len(data), size)
	}
	img, err := Decode(h, data[:size], w, ht)
	return img, h, err
}

// Decode one mip level of w x h pixels.
func Decode(h Header, d []byte, w, ht int) (*image.NRGBA, error) {
	if w < 1 || ht < 1 || w > MaxSide || ht > MaxSide {
		return nil, fmt.Errorf("tex: %dx%d out of range", w, ht)
	}
	if h.Fmt == FMasked && h.BPP != 8 && h.BPP != 16 && h.BPP != 24 && h.BPP != 32 {
		return nil, fmt.Errorf("tex: %d bits per pixel not supported", h.BPP)
	}
	// the level's bytes must all be there before its pixels are allocated
	if n := h.bytes(w, ht); n == 0 {
		return nil, fmt.Errorf("tex: format %s not supported", h.FmtName)
	} else if len(d) < n {
		return nil, fmt.Errorf("tex: %d bytes for a %dx%d level, want %d", len(d), w, ht, n)
	}
	img := image.NewNRGBA(image.Rect(0, 0, w, ht))
	set := func(x, y int, c [4]uint8) {
		if x < w && y < ht {
			copy(img.Pix[y*img.Stride+x*4:], c[:])
		}
	}
	bw, bh := (w+3)/4, (ht+3)/4
	var px [16][4]uint8
	switch h.Fmt {
	case FBC1, FBC2, FBC3, FBC4, FBC4S, FBC5, FBC5S, FBC7:
		bs := 16
		if h.Fmt == FBC1 || h.Fmt == FBC4 || h.Fmt == FBC4S {
			bs = 8
		}
		for by := 0; by < bh; by++ {
			for bx := 0; bx < bw; bx++ {
				blk := d[(by*bw+bx)*bs:]
				switch h.Fmt {
				case FBC1:
					color(blk, &px, true)
				case FBC2:
					color(blk[8:], &px, false)
					for i := 0; i < 16; i++ {
						a := (blk[i/2] >> (4 * (i % 2))) & 0xF
						px[i][3] = a * 17
					}
				case FBC3:
					color(blk[8:], &px, false)
					var a [16]uint8
					alpha(blk, &a, false)
					for i := range px {
						px[i][3] = a[i]
					}
				case FBC4, FBC4S:
					var r [16]uint8
					alpha(blk, &r, h.Fmt == FBC4S)
					for i := range px {
						px[i] = [4]uint8{r[i], r[i], r[i], 255}
					}
				case FBC5, FBC5S:
					var r, g [16]uint8
					alpha(blk, &r, h.Fmt == FBC5S)
					alpha(blk[8:], &g, h.Fmt == FBC5S)
					for i := range px {
						px[i] = [4]uint8{r[i], g[i], 0, 255}
					}
				case FBC7:
					bc7(blk, &px)
				}
				for i := 0; i < 16; i++ {
					set(bx*4+i%4, by*4+i/4, px[i])
				}
			}
		}
	case FR8:
		for i := 0; i < w*ht; i++ {
			v := d[i]
			copy(img.Pix[i*4:], []uint8{v, v, v, 255})
		}
	case FRG8:
		for i := 0; i < w*ht; i++ {
			copy(img.Pix[i*4:], []uint8{d[i*2], d[i*2+1], 0, 255})
		}
	case FRGBA8, FBGRA8:
		for i := 0; i < w*ht; i++ {
			p := d[i*4:]
			if h.Fmt == FRGBA8 {
				copy(img.Pix[i*4:], p[:4])
			} else {
				copy(img.Pix[i*4:], []uint8{p[2], p[1], p[0], p[3]})
			}
		}
	case FMasked:
		bpp := h.BPP / 8
		for i := 0; i < w*ht; i++ {
			var v uint32
			for k := 0; k < bpp; k++ {
				v |= uint32(d[i*bpp+k]) << (8 * k)
			}
			var c [4]uint8
			for ch := 0; ch < 4; ch++ {
				m := h.Masks[ch]
				if m == 0 {
					c[ch] = 255
					if ch < 3 {
						c[ch] = 0
					}
					continue
				}
				sh := bits.TrailingZeros32(m)
				x := (v & m) >> sh
				mx := m >> sh
				c[ch] = uint8((uint64(x)*255 + uint64(mx/2)) / uint64(mx)) // 64-bit: a 32-bit mask overflows x*255
			}
			copy(img.Pix[i*4:], c[:])
		}
	default:
		return nil, fmt.Errorf("tex: format %s not supported", h.FmtName)
	}
	return img, nil
}

func rgb565(v uint16) [3]int {
	r, g, b := int(v>>11)&31, int(v>>5)&63, int(v)&31
	return [3]int{r<<3 | r>>2, g<<2 | g>>4, b<<3 | b>>2}
}

func color(b []byte, px *[16][4]uint8, bc1 bool) {
	c0, c1 := binary.LittleEndian.Uint16(b), binary.LittleEndian.Uint16(b[2:])
	e0, e1 := rgb565(c0), rgb565(c1)
	var pal [4][4]uint8
	for k := 0; k < 3; k++ {
		pal[0][k], pal[1][k] = uint8(e0[k]), uint8(e1[k])
	}
	pal[0][3], pal[1][3], pal[2][3], pal[3][3] = 255, 255, 255, 255
	if c0 > c1 || !bc1 {
		for k := 0; k < 3; k++ {
			pal[2][k] = uint8((2*e0[k] + e1[k]) / 3)
			pal[3][k] = uint8((e0[k] + 2*e1[k]) / 3)
		}
	} else {
		for k := 0; k < 3; k++ {
			pal[2][k] = uint8((e0[k] + e1[k]) / 2)
			pal[3][k] = 0
		}
		pal[3][3] = 0
	}
	idx := binary.LittleEndian.Uint32(b[4:])
	for i := 0; i < 16; i++ {
		px[i] = pal[(idx>>(2*i))&3]
	}
}

// alpha: a BC3 alpha / BC4 / BC5 channel block. Signed blocks come out as 0..255 (-1 -> 0, 0 -> 128ish, 1 -> 255).
func alpha(b []byte, out *[16]uint8, signed bool) {
	var e0, e1 int
	if signed {
		e0, e1 = int(int8(b[0])), int(int8(b[1]))
		if e0 == -128 {
			e0 = -127
		}
		if e1 == -128 {
			e1 = -127
		}
	} else {
		e0, e1 = int(b[0]), int(b[1])
	}
	var pal [8]int
	pal[0], pal[1] = e0, e1
	if e0 > e1 {
		for k := 1; k < 7; k++ {
			pal[k+1] = ((7-k)*e0 + k*e1) / 7
		}
	} else {
		for k := 1; k < 5; k++ {
			pal[k+1] = ((5-k)*e0 + k*e1) / 5
		}
		if signed {
			pal[6], pal[7] = -127, 127
		} else {
			pal[6], pal[7] = 0, 255
		}
	}
	var idx uint64
	for k := 0; k < 6; k++ {
		idx |= uint64(b[2+k]) << (8 * k)
	}
	for i := 0; i < 16; i++ {
		v := pal[(idx>>(3*i))&7]
		if signed {
			v += 128 // as Pillow
		}
		out[i] = uint8(v)
	}
}

/* ---------------- BC7 ---------------- */

var bc7Modes = [8]struct{ ns, pb, rb, isb, cb, ab, epb, spb, ib, ib2 int }{
	{3, 4, 0, 0, 4, 0, 1, 0, 3, 0},
	{2, 6, 0, 0, 6, 0, 0, 1, 3, 0},
	{3, 6, 0, 0, 5, 0, 0, 0, 2, 0},
	{2, 6, 0, 0, 7, 0, 1, 0, 2, 0},
	{1, 0, 2, 1, 5, 6, 0, 0, 2, 3},
	{1, 0, 2, 0, 7, 8, 0, 0, 2, 2},
	{1, 0, 0, 0, 7, 7, 1, 0, 4, 0},
	{2, 6, 0, 0, 5, 5, 1, 0, 2, 0},
}

// 2 bits per pixel: the subset of each pixel
var part2 = [64]uint32{0x50505050, 0x40404040, 0x54545454, 0x54505040, 0x50404000, 0x55545450, 0x55545040, 0x54504000, 0x50400000, 0x55555450, 0x55544000, 0x54400000, 0x55555440, 0x55550000, 0x55555500, 0x55000000,
	0x55150100, 0x00004054, 0x15010000, 0x00405054, 0x00004050, 0x15050100, 0x05010000, 0x40505054, 0x00404050, 0x05010100, 0x14141414, 0x05141450, 0x01155440, 0x00555500, 0x15014054, 0x05414150,
	0x44444444, 0x55005500, 0x11441144, 0x05055050, 0x05500550, 0x11114444, 0x41144114, 0x44111144, 0x15055054, 0x01055040, 0x05041050, 0x05455150, 0x14414114, 0x50050550, 0x41411414, 0x00141400,
	0x00041504, 0x00105410, 0x10541000, 0x04150400, 0x50410514, 0x41051450, 0x05415014, 0x14054150, 0x41050514, 0x41505014, 0x40011554, 0x54150140, 0x50505500, 0x00555050, 0x15151010, 0x54540404}
var part3 = [64]uint32{0xaa685050, 0x6a5a5040, 0x5a5a4200, 0x5450a0a8, 0xa5a50000, 0xa0a05050, 0x5555a0a0, 0x5a5a5050, 0xaa550000, 0xaa555500, 0xaaaa5500, 0x90909090, 0x94949494, 0xa4a4a4a4, 0xa9a59450, 0x2a0a4250,
	0xa5945040, 0x0a425054, 0xa5a5a500, 0x55a0a0a0, 0xa8a85454, 0x6a6a4040, 0xa4a45000, 0x1a1a0500, 0x0050a4a4, 0xaaa59090, 0x14696914, 0x69691400, 0xa08585a0, 0xaa821414, 0x50a4a450, 0x6a5a0200,
	0xa9a58000, 0x5090a0a8, 0xa8a09050, 0x24242424, 0x00aa5500, 0x24924924, 0x24499224, 0x50a50a50, 0x500aa550, 0xaaaa4444, 0x66660000, 0xa5a0a5a0, 0x50a050a0, 0x69286928, 0x44aaaa44, 0x66666600,
	0xaa444444, 0x54a854a8, 0x95809580, 0x96969600, 0xa85454a8, 0x80959580, 0xaa141414, 0x96960000, 0xaaaa1414, 0xa05050a0, 0xa0a5a5a0, 0x96000000, 0x40804080, 0xa9a8a9a8, 0xaaaaaa44, 0x2a4a5254}
var anchor2 = [64]int{15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 2, 8, 2, 2, 8, 8, 15, 2, 8, 2, 2, 8, 8, 2, 2, 15, 15, 6, 8, 2, 8, 15, 15, 2, 8, 2, 2, 2, 15, 15, 6, 6, 2, 6, 8, 15, 15, 2, 2, 15, 15, 15, 15, 15, 2, 2, 15}
var anchor3a = [64]int{3, 3, 15, 15, 8, 3, 15, 15, 8, 8, 6, 6, 6, 5, 3, 3, 3, 3, 8, 15, 3, 3, 6, 10, 5, 8, 8, 6, 8, 5, 15, 15, 8, 15, 3, 5, 6, 10, 8, 15, 15, 3, 15, 5, 15, 15, 15, 15, 3, 15, 5, 5, 5, 8, 5, 10, 5, 10, 8, 13, 15, 12, 3, 3}
var anchor3b = [64]int{15, 8, 8, 3, 15, 15, 3, 8, 15, 15, 15, 15, 15, 15, 15, 8, 15, 8, 15, 3, 15, 8, 15, 8, 3, 15, 6, 10, 15, 15, 10, 8, 15, 3, 15, 10, 10, 8, 9, 10, 6, 15, 8, 15, 3, 6, 6, 8, 15, 3, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 3, 15, 15, 8}

var w2 = []int{0, 21, 43, 64}
var w3 = []int{0, 9, 18, 27, 37, 46, 55, 64}
var w4 = []int{0, 4, 9, 13, 17, 21, 26, 30, 34, 38, 43, 47, 51, 55, 60, 64}

func weights(n int) []int {
	switch n {
	case 2:
		return w2
	case 3:
		return w3
	}
	return w4
}

type bitr struct {
	b   []byte
	pos int
}

func (r *bitr) get(n int) int {
	v := 0
	for i := 0; i < n; i++ {
		bit := int(r.b[r.pos>>3]>>(r.pos&7)) & 1
		v |= bit << i
		r.pos++
	}
	return v
}

func bc7(b []byte, px *[16][4]uint8) {
	r := &bitr{b: b}
	mode := 0
	for mode < 8 && r.get(1) == 0 {
		mode++
	}
	if mode == 8 {
		for i := range px {
			px[i] = [4]uint8{}
		}
		return
	}
	M := bc7Modes[mode]
	part := r.get(M.pb)
	rot := r.get(M.rb)
	isb := r.get(M.isb)
	ns := M.ns
	var ep [3][2][4]int
	for c := 0; c < 3; c++ {
		for s := 0; s < ns; s++ {
			for e := 0; e < 2; e++ {
				ep[s][e][c] = r.get(M.cb)
			}
		}
	}
	if M.ab > 0 {
		for s := 0; s < ns; s++ {
			for e := 0; e < 2; e++ {
				ep[s][e][3] = r.get(M.ab)
			}
		}
	}
	cb, ab := M.cb, M.ab
	if M.epb > 0 {
		for s := 0; s < ns; s++ {
			for e := 0; e < 2; e++ {
				p := r.get(1)
				for c := 0; c < 4; c++ {
					ep[s][e][c] = ep[s][e][c]<<1 | p
				}
			}
		}
		cb++
		if ab > 0 {
			ab++
		}
	}
	if M.spb > 0 {
		for s := 0; s < ns; s++ {
			p := r.get(1)
			for e := 0; e < 2; e++ {
				for c := 0; c < 4; c++ {
					ep[s][e][c] = ep[s][e][c]<<1 | p
				}
			}
		}
		cb++
		if ab > 0 {
			ab++
		}
	}
	expand := func(v, n int) int {
		if n >= 8 {
			return v
		}
		v <<= 8 - n
		return v | v>>n
	}
	for s := 0; s < ns; s++ {
		for e := 0; e < 2; e++ {
			for c := 0; c < 3; c++ {
				ep[s][e][c] = expand(ep[s][e][c], cb)
			}
			if M.ab > 0 {
				ep[s][e][3] = expand(ep[s][e][3], ab)
			} else {
				ep[s][e][3] = 255
			}
		}
	}
	subset := func(i int) int {
		switch ns {
		case 2:
			return int(part2[part]>>(2*i)) & 3
		case 3:
			return int(part3[part]>>(2*i)) & 3
		}
		return 0
	}
	isAnchor := func(i int) bool {
		if i == 0 {
			return true
		}
		switch ns {
		case 2:
			return i == anchor2[part]
		case 3:
			return i == anchor3a[part] || i == anchor3b[part]
		}
		return false
	}
	var idx1, idx2 [16]int
	for i := 0; i < 16; i++ {
		n := M.ib
		if isAnchor(i) {
			n--
		}
		idx1[i] = r.get(n)
	}
	if M.ib2 > 0 {
		for i := 0; i < 16; i++ {
			n := M.ib2
			if i == 0 {
				n--
			}
			idx2[i] = r.get(n)
		}
	}
	for i := 0; i < 16; i++ {
		s := subset(i)
		var c [4]int
		ci, ai := idx1[i], idx1[i]
		cw, aw := weights(M.ib), weights(M.ib)
		if M.ib2 > 0 {
			ai, aw = idx2[i], weights(M.ib2)
			if isb == 1 {
				ci, ai = idx2[i], idx1[i]
				cw, aw = weights(M.ib2), weights(M.ib)
			}
		}
		for k := 0; k < 3; k++ {
			c[k] = ((64-cw[ci])*ep[s][0][k] + cw[ci]*ep[s][1][k] + 32) >> 6
		}
		c[3] = ((64-aw[ai])*ep[s][0][3] + aw[ai]*ep[s][1][3] + 32) >> 6
		switch rot {
		case 1:
			c[0], c[3] = c[3], c[0]
		case 2:
			c[1], c[3] = c[3], c[1]
		case 3:
			c[2], c[3] = c[3], c[2]
		}
		px[i] = [4]uint8{uint8(c[0]), uint8(c[1]), uint8(c[2]), uint8(c[3])}
	}
}
