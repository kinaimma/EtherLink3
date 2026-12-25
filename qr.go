package main

// A small QR code encoder (Ether Link 3.0.0, the phone link's pairing code): byte mode, error correction level M,
// versions 1-10 (up to 213 bytes), standard library only. Written from the QR specification (ISO/IEC 18004), following
// the structure of Project Nayuki's public-domain-style reference generator. Checked against OpenCV's decoder.

import (
	"fmt"
	"strings"
)

// qrM: blocks and error correction codewords per block for level M, versions 1-10
var qrMBlocks = [11]int{0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5}
var qrMECC = [11]int{0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26}

func qrRawCodewords(ver int) int {
	r := (16*ver+128)*ver + 64
	if ver >= 2 {
		na := ver/7 + 2
		r -= (25*na-10)*na - 55
		if ver >= 7 {
			r -= 36
		}
	}
	return r / 8
}

func qrDataCodewords(ver int) int { return qrRawCodewords(ver) - qrMBlocks[ver]*qrMECC[ver] }

func gfMul(x, y byte) byte {
	z := 0
	for i := 7; i >= 0; i-- {
		z = (z << 1) ^ ((z >> 7) * 0x11D)
		z ^= int((y>>uint(i))&1) * int(x)
	}
	return byte(z)
}

func rsDivisor(degree int) []byte {
	r := make([]byte, degree)
	r[degree-1] = 1
	root := byte(1)
	for i := 0; i < degree; i++ {
		for j := 0; j < degree; j++ {
			r[j] = gfMul(r[j], root)
			if j+1 < degree {
				r[j] ^= r[j+1]
			}
		}
		root = gfMul(root, 2)
	}
	return r
}

func rsRemainder(data, div []byte) []byte {
	r := make([]byte, len(div))
	for _, b := range data {
		f := b ^ r[0]
		copy(r, r[1:])
		r[len(r)-1] = 0
		for i := range r {
			r[i] ^= gfMul(div[i], f)
		}
	}
	return r
}

// qrEncode: the module matrix (true = dark) of text, or an error when it doesn't fit version 10.
func qrEncode(text string) ([][]bool, error) {
	data := []byte(text)
	ver := 0
	for v := 1; v <= 10; v++ {
		cc := 8
		if v >= 10 {
			cc = 16
		}
		if 4+cc+len(data)*8 <= qrDataCodewords(v)*8 {
			ver = v
			break
		}
	}
	if ver == 0 {
		return nil, fmt.Errorf("too long for a QR code (%d bytes)", len(data))
	}
	// the bit stream: byte mode, count, data, terminator, padding
	var bits []bool
	put := func(v, n int) {
		for i := n - 1; i >= 0; i-- {
			bits = append(bits, (v>>uint(i))&1 == 1)
		}
	}
	put(4, 4)
	if ver >= 10 {
		put(len(data), 16)
	} else {
		put(len(data), 8)
	}
	for _, b := range data {
		put(int(b), 8)
	}
	capBits := qrDataCodewords(ver) * 8
	put(0, min(4, capBits-len(bits)))
	put(0, (8-len(bits)%8)%8)
	for pad := 0xEC; len(bits) < capBits; pad ^= 0xEC ^ 0x11 {
		put(pad, 8)
	}
	cw := make([]byte, len(bits)/8)
	for i, b := range bits {
		if b {
			cw[i/8] |= 1 << uint(7-i%8)
		}
	}
	// error correction blocks, interleaved
	nb, ecl, raw := qrMBlocks[ver], qrMECC[ver], qrRawCodewords(ver)
	short := nb - raw%nb
	shortLen := raw / nb
	div := rsDivisor(ecl)
	var blocks [][]byte
	k := 0
	for i := 0; i < nb; i++ {
		n := shortLen - ecl
		if i >= short {
			n++
		}
		dat := append([]byte(nil), cw[k:k+n]...)
		k += n
		ecc := rsRemainder(dat, div)
		if i < short {
			dat = append(dat, 0)
		}
		blocks = append(blocks, append(dat, ecc...))
	}
	var all []byte
	for i := range blocks[0] {
		for j, b := range blocks {
			if i != shortLen-ecl || j >= short {
				all = append(all, b[i])
			}
		}
	}

	size := ver*4 + 17
	mod := make([][]bool, size)
	fn := make([][]bool, size)
	for i := range mod {
		mod[i], fn[i] = make([]bool, size), make([]bool, size)
	}
	set := func(x, y int, dark bool) { mod[y][x], fn[y][x] = dark, true }
	for i := 0; i < size; i++ { // timing
		set(6, i, i%2 == 0)
		set(i, 6, i%2 == 0)
	}
	finder := func(cx, cy int) {
		for dy := -4; dy <= 4; dy++ {
			for dx := -4; dx <= 4; dx++ {
				x, y := cx+dx, cy+dy
				if x >= 0 && x < size && y >= 0 && y < size {
					d := max(abs(dx), abs(dy))
					set(x, y, d != 2 && d != 4)
				}
			}
		}
	}
	finder(3, 3)
	finder(size-4, 3)
	finder(3, size-4)
	if ver >= 2 { // alignment patterns
		n := ver/7 + 2
		step := (ver*8 + n*3 + 5) / (n*4 - 4) * 2
		pos := []int{6}
		for p := size - 7; len(pos) < n; p -= step {
			pos = append(pos[:1], append([]int{p}, pos[1:]...)...)
		}
		for i, a := range pos {
			for j, b := range pos {
				if (i == 0 && j == 0) || (i == 0 && j == n-1) || (i == n-1 && j == 0) {
					continue
				}
				for dy := -2; dy <= 2; dy++ {
					for dx := -2; dx <= 2; dx++ {
						set(a+dx, b+dy, max(abs(dx), abs(dy)) != 1)
					}
				}
			}
		}
	}
	format := func(mask int) {
		d := 0<<3 | mask // level M = 00
		r := d
		for i := 0; i < 10; i++ {
			r = (r << 1) ^ ((r >> 9) * 0x537)
		}
		b := (d<<10 | r) ^ 0x5412
		bit := func(i int) bool { return (b>>uint(i))&1 == 1 }
		for i := 0; i <= 5; i++ {
			set(8, i, bit(i))
		}
		set(8, 7, bit(6))
		set(8, 8, bit(7))
		set(7, 8, bit(8))
		for i := 9; i < 15; i++ {
			set(14-i, 8, bit(i))
		}
		for i := 0; i < 8; i++ {
			set(size-1-i, 8, bit(i))
		}
		for i := 8; i < 15; i++ {
			set(8, size-15+i, bit(i))
		}
		set(8, size-8, true) // the dark module
	}
	format(0) // reserves the format areas
	if ver >= 7 {
		r := ver
		for i := 0; i < 12; i++ {
			r = (r << 1) ^ ((r >> 11) * 0x1F25)
		}
		b := ver<<12 | r
		for i := 0; i < 18; i++ {
			dark := (b>>uint(i))&1 == 1
			a, c := size-11+i%3, i/3
			set(a, c, dark)
			set(c, a, dark)
		}
	}
	// data, in the zigzag
	i := 0
	for right := size - 1; right >= 1; right -= 2 {
		if right == 6 {
			right = 5
		}
		for vert := 0; vert < size; vert++ {
			for j := 0; j < 2; j++ {
				x := right - j
				y := vert
				if (right+1)&2 == 0 {
					y = size - 1 - vert
				}
				if !fn[y][x] && i < len(all)*8 {
					mod[y][x] = (all[i>>3]>>uint(7-i&7))&1 == 1
					i++
				}
			}
		}
	}
	maskAt := func(m, x, y int) bool {
		switch m {
		case 0:
			return (x+y)%2 == 0
		case 1:
			return y%2 == 0
		case 2:
			return x%3 == 0
		case 3:
			return (x+y)%3 == 0
		case 4:
			return (x/3+y/2)%2 == 0
		case 5:
			return x*y%2+x*y%3 == 0
		case 6:
			return (x*y%2+x*y%3)%2 == 0
		}
		return ((x+y)%2+x*y%3)%2 == 0
	}
	apply := func(m int) {
		for y := 0; y < size; y++ {
			for x := 0; x < size; x++ {
				if !fn[y][x] && maskAt(m, x, y) {
					mod[y][x] = !mod[y][x]
				}
			}
		}
	}
	best, bestPen := 0, -1
	for m := 0; m < 8; m++ {
		apply(m)
		format(m)
		if p := qrPenalty(mod); bestPen < 0 || p < bestPen {
			best, bestPen = m, p
		}
		apply(m) // undo
	}
	apply(best)
	format(best)
	return mod, nil
}

func abs(x int) int {
	if x < 0 {
		return -x
	}
	return x
}

// qrPenalty: the specification's mask score (runs, 2×2 blocks, finder-like runs, dark balance).
func qrPenalty(m [][]bool) int {
	n, p := len(m), 0
	line := func(get func(i int) bool) {
		run, prev := 0, false
		var hist []bool
		for i := 0; i < n; i++ {
			c := get(i)
			hist = append(hist, c)
			if i > 0 && c == prev {
				run++
			} else {
				if run >= 5 {
					p += 3 + run - 5
				}
				run = 1
			}
			prev = c
		}
		if run >= 5 {
			p += 3 + run - 5
		}
		pat := []bool{true, false, true, true, true, false, true}
		for i := 0; i+7 <= n; i++ {
			ok := true
			for k := 0; k < 7; k++ {
				ok = ok && hist[i+k] == pat[k]
			}
			if ok {
				before := i >= 4 && !hist[i-1] && !hist[i-2] && !hist[i-3] && !hist[i-4]
				after := i+11 <= n && !hist[i+7] && !hist[i+8] && !hist[i+9] && !hist[i+10]
				if before || after {
					p += 40
				}
			}
		}
	}
	for y := 0; y < n; y++ {
		line(func(i int) bool { return m[y][i] })
	}
	for x := 0; x < n; x++ {
		line(func(i int) bool { return m[i][x] })
	}
	dark := 0
	for y := 0; y < n; y++ {
		for x := 0; x < n; x++ {
			if m[y][x] {
				dark++
			}
			if x+1 < n && y+1 < n && m[y][x] == m[y][x+1] && m[y][x] == m[y+1][x] && m[y][x] == m[y+1][x+1] {
				p += 3
			}
		}
	}
	k := abs(dark*20-n*n*10) / (n * n) // 5 % steps from half
	return p + k*10
}

// qrSVG: the code as an SVG (dark modules on white, a 4-module quiet zone).
func qrSVG(text string) (string, error) {
	m, err := qrEncode(text)
	if err != nil {
		return "", err
	}
	n := len(m) + 8
	var b strings.Builder
	fmt.Fprintf(&b, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 %d %d" shape-rendering="crispEdges"><rect width="%d" height="%d" fill="#fff"/><path fill="#000" d="`, n, n, n, n)
	for y, row := range m {
		for x, dark := range row {
			if dark {
				fmt.Fprintf(&b, "M%d %dh1v1h-1z", x+4, y+4)
			}
		}
	}
	b.WriteString(`"/></svg>`)
	return b.String(), nil
}
