package main

// Signature reader: finds the scan readout (location-pin icon + number with thousands commas) in a
// captured strip of the game HUD and reads the number. A Go port of the chip reader in sc-signature
// (https://github.com/loggood22/sc-signature, MIT, "SC Signature contributors"): chips.py and digits.py,
// including its digit and icon data (sigdata/). Only the parts that need no OCR engine are ported; every
// number still has to win a vote of several binarizations and pass the thousands-comma check, so an
// unsure reading gives nothing rather than a wrong number. Reads pixels only; the game is never touched.

import (
	"bytes"
	"compress/gzip"
	_ "embed"
	"encoding/binary"
	"errors"
	"io"
	"math"
	"sort"
	"strconv"
	"strings"
	"sync"
)

//go:embed sigdata/sigdigits.bin.gz
var sigDigitsGz []byte

//go:embed sigdata/sigicons.bin.gz
var sigIconsGz []byte

// ---------------------------------------------------------------- planes

type rgbImg struct {
	W, H int
	Pix  []uint8 // RGB, row-major
}

func (a *rgbImg) at(x, y int) (int, int, int) {
	i := (y*a.W + x) * 3
	return int(a.Pix[i]), int(a.Pix[i+1]), int(a.Pix[i+2])
}

func (a *rgbImg) crop(x0, y0, x1, y1 int) *rgbImg {
	x0, y0 = imax(0, x0), imax(0, y0)
	x1, y1 = imin(a.W, x1), imin(a.H, y1)
	if x1 < x0 {
		x1 = x0
	}
	if y1 < y0 {
		y1 = y0
	}
	o := &rgbImg{W: x1 - x0, H: y1 - y0, Pix: make([]uint8, (x1-x0)*(y1-y0)*3)}
	for y := y0; y < y1; y++ {
		copy(o.Pix[(y-y0)*o.W*3:(y-y0+1)*o.W*3], a.Pix[(y*a.W+x0)*3:(y*a.W+x1)*3])
	}
	return o
}

type mask struct {
	W, H int
	B    []bool
}

func newMask(w, h int) *mask         { return &mask{W: w, H: h, B: make([]bool, w*h)} }
func (m *mask) get(x, y int) bool    { return m.B[y*m.W+x] }
func (m *mask) set(x, y int, v bool) { m.B[y*m.W+x] = v }
func (m *mask) any() bool {
	for _, v := range m.B {
		if v {
			return true
		}
	}
	return false
}
func (m *mask) count() int {
	n := 0
	for _, v := range m.B {
		if v {
			n++
		}
	}
	return n
}
func (m *mask) sub(x0, y0, x1, y1 int) *mask {
	x0, y0 = imax(0, x0), imax(0, y0)
	x1, y1 = imin(m.W, x1), imin(m.H, y1)
	if x1 < x0 {
		x1 = x0
	}
	if y1 < y0 {
		y1 = y0
	}
	o := newMask(x1-x0, y1-y0)
	for y := y0; y < y1; y++ {
		copy(o.B[(y-y0)*o.W:(y-y0+1)*o.W], m.B[y*m.W+x0:y*m.W+x1])
	}
	return o
}
func (m *mask) clone() *mask { o := newMask(m.W, m.H); copy(o.B, m.B); return o }

type plane struct {
	W, H int
	V    []int
}

func (p *plane) get(x, y int) int { return p.V[y*p.W+x] }
func (p *plane) sub(x0, y0, x1, y1 int) *plane {
	x0, y0 = imax(0, x0), imax(0, y0)
	x1, y1 = imin(p.W, x1), imin(p.H, y1)
	if x1 < x0 {
		x1 = x0
	}
	if y1 < y0 {
		y1 = y0
	}
	o := &plane{W: x1 - x0, H: y1 - y0, V: make([]int, (x1-x0)*(y1-y0))}
	for y := y0; y < y1; y++ {
		copy(o.V[(y-y0)*o.W:(y-y0+1)*o.W], p.V[y*p.W+x0:y*p.W+x1])
	}
	return o
}

func imax(a, b int) int {
	if a > b {
		return a
	}
	return b
}
func imin(a, b int) int {
	if a < b {
		return a
	}
	return b
}
func pyRound(f float64) int { return int(math.RoundToEven(f)) } // Python's round()

// lum: Rec. 601 luma, brightness only (the HUD colour depends on the ship).
func lum(a *rgbImg) *plane {
	p := &plane{W: a.W, H: a.H, V: make([]int, a.W*a.H)}
	for i := range p.V {
		r, g, b := int(a.Pix[i*3]), int(a.Pix[i*3+1]), int(a.Pix[i*3+2])
		p.V[i] = (299*r + 587*g + 114*b) / 1000
	}
	return p
}

func invert(p *plane) *plane {
	o := &plane{W: p.W, H: p.H, V: make([]int, len(p.V))}
	for i, v := range p.V {
		o.V[i] = 255 - v
	}
	return o
}

func median(v []float64) float64 {
	if len(v) == 0 {
		return math.NaN()
	}
	s := append([]float64(nil), v...)
	sort.Float64s(s)
	n := len(s)
	if n%2 == 1 {
		return s[n/2]
	}
	return (s[n/2-1] + s[n/2]) / 2
}

func percentile(v []float64, q float64) float64 { // numpy 'linear'
	if len(v) == 0 {
		return math.NaN()
	}
	s := append([]float64(nil), v...)
	sort.Float64s(s)
	pos := float64(len(s)-1) * q / 100
	lo := int(math.Floor(pos))
	hi := imin(lo+1, len(s)-1)
	return s[lo] + (s[hi]-s[lo])*(pos-float64(lo))
}

func otsu(hist []int) int {
	total := 0
	sumAll := 0.0
	for i, h := range hist {
		total += h
		sumAll += float64(i * h)
	}
	if total == 0 {
		return 128
	}
	wB := 0
	sumB := 0.0
	bestT, bestVar := 128, -1.0
	for t := 0; t < 256; t++ {
		wB += hist[t]
		if wB == 0 {
			continue
		}
		wF := total - wB
		if wF == 0 {
			break
		}
		sumB += float64(t * hist[t])
		mB := sumB / float64(wB)
		mF := (sumAll - sumB) / float64(wF)
		v := float64(wB) * float64(wF) * (mB - mF) * (mB - mF)
		if v > bestVar {
			bestVar, bestT = v, t
		}
	}
	return bestT
}

// ---------------------------------------------------------------- Pillow-compatible resampling

type rsFilter struct {
	support float64
	f       func(float64) float64
}

var bilinearF = rsFilter{1, func(x float64) float64 {
	if x < 0 {
		x = -x
	}
	if x < 1 {
		return 1 - x
	}
	return 0
}}

func sincF(x float64) float64 {
	if x == 0 {
		return 1
	}
	x *= math.Pi
	return math.Sin(x) / x
}

var lanczosF = rsFilter{3, func(x float64) float64 {
	if -3 <= x && x < 3 {
		return sincF(x) * sincF(x/3)
	}
	return 0
}}

type coeffs struct {
	bounds []int // xmin, xsize per output
	k      [][]int64
}

func precompute(in, out int, flt rsFilter) coeffs {
	scale := float64(in) / float64(out)
	fs := math.Max(scale, 1)
	support := flt.support * fs
	c := coeffs{bounds: make([]int, out*2), k: make([][]int64, out)}
	ss := 1.0 / fs
	for xx := 0; xx < out; xx++ {
		center := (float64(xx) + 0.5) * scale
		xmin := int(center - support + 0.5)
		if xmin < 0 {
			xmin = 0
		}
		xmax := int(center + support + 0.5)
		if xmax > in {
			xmax = in
		}
		xmax -= xmin
		w := make([]float64, xmax)
		ww := 0.0
		for x := 0; x < xmax; x++ {
			w[x] = flt.f((float64(x+xmin) - center + 0.5) * ss)
			ww += w[x]
		}
		k := make([]int64, xmax)
		for x := range w {
			if ww != 0 {
				w[x] /= ww
			}
			v := w[x] * float64(1<<22)
			if w[x] < 0 {
				k[x] = int64(-0.5 + v)
			} else {
				k[x] = int64(0.5 + v)
			}
		}
		c.bounds[xx*2], c.bounds[xx*2+1] = xmin, xmax
		c.k[xx] = k
	}
	return c
}

func clip8(v int64) uint8 {
	v >>= 22
	if v < 0 {
		return 0
	}
	if v > 255 {
		return 255
	}
	return uint8(v)
}

// resample8 resizes an 8-bit image with nc channels the way Pillow does (horizontal pass, then vertical).
func resample8(src []uint8, w, h, nc, nw, nh int, flt rsFilter) []uint8 {
	cur, cw := src, w
	if nw != w {
		c := precompute(w, nw, flt)
		dst := make([]uint8, nw*h*nc)
		for y := 0; y < h; y++ {
			for xx := 0; xx < nw; xx++ {
				xmin, xs := c.bounds[xx*2], c.bounds[xx*2+1]
				for ch := 0; ch < nc; ch++ {
					ss := int64(1 << 21)
					for x := 0; x < xs; x++ {
						ss += int64(cur[(y*cw+xmin+x)*nc+ch]) * c.k[xx][x]
					}
					dst[(y*nw+xx)*nc+ch] = clip8(ss)
				}
			}
		}
		cur, cw = dst, nw
	}
	if nh != h {
		c := precompute(h, nh, flt)
		dst := make([]uint8, cw*nh*nc)
		for yy := 0; yy < nh; yy++ {
			ymin, ys := c.bounds[yy*2], c.bounds[yy*2+1]
			for x := 0; x < cw; x++ {
				for ch := 0; ch < nc; ch++ {
					ss := int64(1 << 21)
					for y := 0; y < ys; y++ {
						ss += int64(cur[((ymin+y)*cw+x)*nc+ch]) * c.k[yy][y]
					}
					dst[(yy*cw+x)*nc+ch] = clip8(ss)
				}
			}
		}
		cur = dst
	}
	if &cur[0] == &src[0] {
		cur = append([]uint8(nil), src...)
	}
	return cur
}

func enlarge(a *rgbImg, k int) *rgbImg {
	if a.W == 0 || a.H == 0 {
		return &rgbImg{}
	}
	return &rgbImg{W: a.W * k, H: a.H * k, Pix: resample8(a.Pix, a.W, a.H, 3, a.W*k, a.H*k, lanczosF)}
}

// ---------------------------------------------------------------- connected components

type comp struct{ x0, y0, x1, y1, area int }

// components: 8-neighbour connected pieces, labelled by runs, in the order a row-major scan finds them.
func components(m *mask) []comp {
	type run struct{ y, s, e int }
	var runs []run
	first := map[int][2]int{}
	for y := 0; y < m.H; y++ {
		row := m.B[y*m.W : (y+1)*m.W]
		a := len(runs)
		for x := 0; x < m.W; {
			if !row[x] {
				x++
				continue
			}
			s := x
			for x < m.W && row[x] {
				x++
			}
			runs = append(runs, run{y, s, x})
		}
		if len(runs) > a {
			first[y] = [2]int{a, len(runs)}
		}
	}
	n := len(runs)
	if n == 0 {
		return nil
	}
	parent := make([]int, n)
	for i := range parent {
		parent[i] = i
	}
	var find func(int) int
	find = func(i int) int {
		for parent[i] != i {
			parent[i] = parent[parent[i]]
			i = parent[i]
		}
		return i
	}
	for y := 0; y < m.H; y++ {
		cur, ok := first[y]
		if !ok {
			continue
		}
		prev, ok := first[y-1]
		if !ok {
			continue
		}
		j, jend := prev[0], prev[1]
		for i := cur[0]; i < cur[1]; i++ {
			s0, e0 := runs[i].s, runs[i].e
			for j < jend && runs[j].e < s0 {
				j++
			}
			for k := j; k < jend && runs[k].s <= e0; k++ {
				ri, rk := find(i), find(k)
				if ri != rk {
					parent[ri] = rk
				}
			}
		}
	}
	type box struct {
		c     comp
		first int
	}
	boxes := map[int]*box{}
	for i, r := range runs {
		root := find(i)
		b := boxes[root]
		if b == nil {
			boxes[root] = &box{comp{r.s, r.y, r.e, r.y + 1, r.e - r.s}, i}
			continue
		}
		if r.s < b.c.x0 {
			b.c.x0 = r.s
		}
		if r.e > b.c.x1 {
			b.c.x1 = r.e
		}
		if r.y+1 > b.c.y1 {
			b.c.y1 = r.y + 1
		}
		b.c.area += r.e - r.s
	}
	list := make([]*box, 0, len(boxes))
	for _, b := range boxes {
		list = append(list, b)
	}
	sort.Slice(list, func(a, b int) bool { return list[a].first < list[b].first })
	out := make([]comp, len(list))
	for i, b := range list {
		out[i] = b.c
	}
	return out
}

// ---------------------------------------------------------------- digits (digits.py)

const (
	sideN        = 16
	aspectWeight = 6
	userWeight   = 3.0
	taughtDist   = 0.7
)

type gbox struct{ x0, y0, x1, y1 int }

func segmentMask(m *mask) []gbox {
	comps := components(m)
	if len(comps) == 0 {
		return nil
	}
	hmax := 0
	for _, c := range comps {
		if c.area >= 6 && c.y1-c.y0 > hmax {
			hmax = c.y1 - c.y0
		}
	}
	if hmax < 8 {
		return nil
	}
	fh := float64(hmax)
	var tall []comp
	for _, c := range comps {
		if float64(c.y1-c.y0) >= 0.55*fh && float64(c.area) >= 0.02*fh*fh {
			tall = append(tall, c)
		}
	}
	sort.SliceStable(tall, func(a, b int) bool { return tall[a].x0 < tall[b].x0 })
	var merged []gbox
	for _, c := range tall {
		if len(merged) > 0 {
			mm := &merged[len(merged)-1]
			ov := imin(mm.x1, c.x1) - imax(mm.x0, c.x0)
			if float64(ov) > 0.5*float64(imin(mm.x1-mm.x0, c.x1-c.x0)) {
				mm.x0, mm.y0, mm.x1, mm.y1 = imin(mm.x0, c.x0), imin(mm.y0, c.y0), imax(mm.x1, c.x1), imax(mm.y1, c.y1)
				continue
			}
		}
		merged = append(merged, gbox{c.x0, c.y0, c.x1, c.y1})
	}
	merged = splitWide(m, merged, hmax)
	for _, c := range comps {
		if float64(c.y1-c.y0) >= 0.55*fh || float64(c.area) < 0.01*fh*fh {
			continue
		}
		cx := float64(c.x0+c.x1) / 2
		for i := range merged {
			mm := &merged[i]
			if float64(mm.x0) <= cx && cx < float64(mm.x1) && c.y0 >= mm.y0-2 && c.y1 <= mm.y1+2 {
				mm.x0, mm.y0, mm.x1, mm.y1 = imin(mm.x0, c.x0), imin(mm.y0, c.y0), imax(mm.x1, c.x1), imax(mm.y1, c.y1)
				break
			}
		}
	}
	return merged
}

func splitWide(m *mask, boxes []gbox, hmax int) []gbox {
	if len(boxes) == 0 {
		return boxes
	}
	fh := float64(hmax)
	var singles []int
	for _, b := range boxes {
		w := float64(b.x1 - b.x0)
		if 0.45*fh <= w && w <= 1.05*fh {
			singles = append(singles, b.x1-b.x0)
		}
	}
	sort.Ints(singles)
	ref := 0.66 * fh
	if len(singles) > 0 {
		ref = float64(singles[len(singles)/2])
	}
	ref = math.Max(ref, 0.55*fh)
	var out []gbox
	for _, b := range boxes {
		w := b.x1 - b.x0
		if float64(w) < 1.6*ref || pyRound(float64(w)/ref) < 2 {
			out = append(out, b)
			continue
		}
		cols := make([]int, w)
		for y := b.y0; y < b.y1; y++ {
			for x := b.x0; x < b.x1; x++ {
				if m.get(x, y) {
					cols[x-b.x0]++
				}
			}
		}
		cutsFor := func(n int) []int {
			var cuts []int
			for k := 1; k < n; k++ {
				centre := int(float64(k*w) / float64(n))
				half := imax(1, int(float64(w)/float64(n)*0.35))
				lo, hi := imax(1, centre-half), imin(w-1, centre+half)
				if hi > lo {
					bi := lo
					for i := lo; i < hi; i++ {
						if cols[i] < cols[bi] {
							bi = i
						}
					}
					cuts = append(cuts, bi)
				}
			}
			return cuts
		}
		type opt struct {
			score, n int
			cuts     []int
			ok       bool
		}
		option := func(n int) opt {
			cuts := cutsFor(n)
			edges := append(append([]int{0}, cuts...), w)
			mw := 1 << 30
			for i := 1; i < len(edges); i++ {
				mw = imin(mw, edges[i]-edges[i-1])
			}
			if n < 2 || len(cuts) != n-1 || float64(mw) < 0.4*fh {
				return opt{}
			}
			mx := 0
			for _, c := range cuts {
				mx = imax(mx, cols[c])
			}
			return opt{mx, n, cuts, true}
		}
		n0 := imax(2, pyRound(float64(w)/(0.8*fh)))
		best := option(n0)
		for _, n := range []int{n0 - 1, n0 + 1} {
			o := option(n)
			if o.ok && (!best.ok || float64(o.score) < 0.5*float64(best.score)) {
				best = o
			}
		}
		if !best.ok {
			out = append(out, b)
			continue
		}
		edges := append(append([]int{0}, best.cuts...), w)
		for i := 1; i < len(edges); i++ {
			a, z := edges[i-1], edges[i]
			if z-a < 2 {
				continue
			}
			r0, r1 := -1, -1
			for y := b.y0; y < b.y1; y++ {
				for x := b.x0 + a; x < b.x0+z; x++ {
					if m.get(x, y) {
						if r0 < 0 {
							r0 = y
						}
						r1 = y
						break
					}
				}
			}
			if r0 >= 0 {
				out = append(out, gbox{b.x0 + a, r0, b.x0 + z, r1 + 1})
			}
		}
	}
	return out
}

func features(m *mask, b gbox) []float32 {
	h, w := b.y1-b.y0, b.x1-b.x0
	scale := float64(sideN) / float64(imax(h, 1))
	nw := imax(1, imin(sideN, pyRound(float64(w)*scale)))
	g := make([]uint8, w*h)
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			if m.get(b.x0+x, b.y0+y) {
				g[y*w+x] = 255
			}
		}
	}
	im := resample8(g, w, h, 1, nw, sideN, bilinearF)
	v := make([]float32, sideN*sideN+aspectWeight)
	off := (sideN - nw) / 2
	nrm := 0.0
	for y := 0; y < sideN; y++ {
		for x := 0; x < nw; x++ {
			f := float32(im[y*nw+x]) / 255
			v[y*sideN+off+x] = f
			nrm += float64(f) * float64(f)
		}
	}
	if nrm > 0 {
		n := float32(math.Sqrt(nrm))
		for i := 0; i < sideN*sideN; i++ {
			v[i] /= n
		}
	}
	asp := float32(math.Min(float64(w)/float64(imax(h, 1)), 1.5) * 0.25)
	for i := 0; i < aspectWeight; i++ {
		v[sideN*sideN+i] = asp
	}
	return v
}

type digitModel struct {
	n, dim int
	X      []float32
	xsq    []float32
	y      []int8
	w      []float32
	user   []bool
}

func loadDigitModel() (*digitModel, error) {
	zr, err := gzip.NewReader(bytes.NewReader(sigDigitsGz))
	if err != nil {
		return nil, err
	}
	b, err := io.ReadAll(zr)
	if err != nil {
		return nil, err
	}
	if len(b) < 12 || string(b[:4]) != "SGD1" {
		return nil, errors.New("bad digit model")
	}
	n, dim := int(binary.LittleEndian.Uint32(b[4:])), int(binary.LittleEndian.Uint32(b[8:]))
	p := 12
	m := &digitModel{n: n, dim: dim, X: make([]float32, n*dim), xsq: make([]float32, n), y: make([]int8, n), w: make([]float32, n), user: make([]bool, n)}
	for i := 0; i < n*dim; i++ {
		m.X[i] = f16(binary.LittleEndian.Uint16(b[p+i*2:]))
	}
	p += n * dim * 2
	for i := 0; i < n; i++ {
		m.y[i] = int8(b[p+i])
		m.w[i] = 1
		if b[p+n+i] == 1 {
			m.w[i], m.user[i] = userWeight, true
		}
		s := float32(0)
		for _, v := range m.X[i*dim : (i+1)*dim] {
			s += v * v
		}
		m.xsq[i] = s
	}
	return m, nil
}

func f16(h uint16) float32 {
	sign := uint32(h>>15) << 31
	exp := int((h >> 10) & 0x1f)
	frac := uint32(h & 0x3ff)
	switch {
	case exp == 0:
		if frac == 0 {
			return math.Float32frombits(sign)
		}
		f := float32(frac) / 1024 * float32(math.Pow(2, -14))
		if sign != 0 {
			f = -f
		}
		return f
	case exp == 31:
		return math.Float32frombits(sign | 0x7f800000 | frac<<13)
	}
	return math.Float32frombits(sign | uint32(exp-15+127)<<23 | frac<<13)
}

// classify: (digit, confidence 0..1, nearest distance, nearest taught agrees)
func (m *digitModel) classify(f []float32) (int, float64, float64, bool) {
	const k = 7
	ff := float32(0)
	for _, v := range f {
		ff += v * v
	}
	// the k nearest samples (insertion into a short sorted list) and the nearest taught one, in one pass
	var kd [k]float64
	var ki [k]int
	cnt := 0
	ju, du := -1, math.Inf(1)
	for i := 0; i < m.n; i++ {
		row := m.X[i*m.dim : (i+1)*m.dim]
		var d0, d1, d2, d3 float32
		j := 0
		for ; j+4 <= len(row); j += 4 {
			d0 += row[j] * f[j]
			d1 += row[j+1] * f[j+1]
			d2 += row[j+2] * f[j+2]
			d3 += row[j+3] * f[j+3]
		}
		for ; j < len(row); j++ {
			d0 += row[j] * f[j]
		}
		dd := math.Sqrt(math.Max(float64(m.xsq[i]+ff-2*(d0+d1+d2+d3)), 0))
		if m.user[i] && dd < du {
			du, ju = dd, i
		}
		if cnt < k || dd < kd[cnt-1] {
			p := cnt
			if cnt < k {
				cnt++
			} else {
				p = k - 1
			}
			for p > 0 && kd[p-1] > dd {
				kd[p], ki[p] = kd[p-1], ki[p-1]
				p--
			}
			kd[p], ki[p] = dd, i
		}
	}
	var scores [10]float64
	near := math.Inf(1)
	for q := 0; q < cnt; q++ {
		scores[m.y[ki[q]]] += float64(m.w[ki[q]]) / (kd[q] + 1e-3)
		near = math.Min(near, kd[q])
	}
	best, second := 0, -1
	for c := 1; c < 10; c++ {
		if scores[c] > scores[best] {
			best = c
		}
	}
	for c := 0; c < 10; c++ {
		if c != best && (second < 0 || scores[c] > scores[second]) {
			second = c
		}
	}
	conf := (scores[best] - scores[second]) / (scores[best] + 1e-9)
	taught := false
	if ju >= 0 && du < taughtDist && int(m.y[ju]) == best {
		taught = true
	}
	return best, conf, near, taught
}

// readMask: the longest run of 3..6 digit-looking glyphs. (value, min confidence, text, all taught, ok)
func (m *digitModel) readMask(mm *mask, boxes []gbox) (int, float64, string, bool, bool) {
	if len(boxes) == 0 {
		return 0, 0, "no glyphs", false, false
	}
	type dg struct {
		d      int
		c      float64
		taught bool
	}
	var runs [][]dg
	var cur []dg
	for _, b := range boxes {
		d, c, dist, t := m.classify(features(mm, b))
		if dist > 0.9 {
			if len(cur) > 0 {
				runs = append(runs, cur)
			}
			cur = nil
			continue
		}
		cur = append(cur, dg{d, c, t})
	}
	if len(cur) > 0 {
		runs = append(runs, cur)
	}
	var best []dg
	for _, r := range runs {
		if len(r) >= 3 && len(r) <= 6 && r[0].d != 0 && len(r) > len(best) {
			best = r
		}
	}
	if best == nil {
		return 0, 0, strconv.Itoa(len(boxes)) + " glyphs, no digit run", false, false
	}
	var sb strings.Builder
	mc, all := 1.0, true
	for _, x := range best {
		sb.WriteByte(byte('0' + x.d))
		mc = math.Min(mc, x.c)
		all = all && x.taught
	}
	v, _ := strconv.Atoi(sb.String())
	return v, mc, sb.String(), all, true
}

// ---------------------------------------------------------------- icons

type iconTemplates struct {
	X      [][]float32
	labels []string
}

func loadIcons() (*iconTemplates, error) {
	zr, err := gzip.NewReader(bytes.NewReader(sigIconsGz))
	if err != nil {
		return nil, err
	}
	b, err := io.ReadAll(zr)
	if err != nil {
		return nil, err
	}
	if len(b) < 12 || string(b[:4]) != "SGI1" {
		return nil, errors.New("bad icon data")
	}
	n, dim := int(binary.LittleEndian.Uint32(b[4:])), int(binary.LittleEndian.Uint32(b[8:]))
	p := 12
	t := &iconTemplates{}
	for i := 0; i < n; i++ {
		v := make([]float32, dim)
		for j := range v {
			v[j] = math.Float32frombits(binary.LittleEndian.Uint32(b[p:]))
			p += 4
		}
		t.X = append(t.X, v)
	}
	for i := 0; i < n; i++ {
		l := int(b[p])
		t.labels = append(t.labels, string(b[p+1:p+1+l]))
		p += 1 + l
	}
	return t, nil
}

func maskFeature(m *mask) []float32 {
	x0, y0, x1, y1, n := m.W, m.H, -1, -1, 0
	for y := 0; y < m.H; y++ {
		for x := 0; x < m.W; x++ {
			if m.get(x, y) {
				n++
				x0, y0, x1, y1 = imin(x0, x), imin(y0, y), imax(x1, x), imax(y1, y)
			}
		}
	}
	if n < 10 {
		return nil
	}
	return features(m, gbox{x0, y0, x1 + 1, y1 + 1})
}

func l2(a, b []float32) float64 {
	s := 0.0
	for i := range a {
		d := float64(a[i] - b[i])
		s += d * d
	}
	return math.Sqrt(s)
}

func (t *iconTemplates) classify(m *mask) (string, float64) {
	f := maskFeature(m)
	if f == nil {
		return "?", 9
	}
	bi, bd := 0, math.Inf(1)
	for i, x := range t.X {
		if d := l2(x, f); d < bd {
			bi, bd = i, d
		}
	}
	if bd < 0.55 {
		return t.labels[bi], bd
	}
	return "?", bd
}

func (t *iconTemplates) classifyMargin(m *mask) (string, float64) {
	f := maskFeature(m)
	if f == nil {
		return "?", 9
	}
	best := map[string]float64{}
	var order []string
	for i, x := range t.X {
		d := l2(x, f)
		l := t.labels[i]
		if v, ok := best[l]; !ok {
			best[l] = math.Min(9, d)
			order = append(order, l)
		} else if d < v {
			best[l] = d
		}
	}
	sort.SliceStable(order, func(a, b int) bool { return best[order[a]] < best[order[b]] })
	if best[order[0]] < 0.8 && (len(order) < 2 || best[order[1]]-best[order[0]] >= 0.25) {
		return order[0], best[order[0]]
	}
	return "?", best[order[0]]
}

// ---------------------------------------------------------------- chips (chips.py)

const (
	signatureIcon = "pin"
	chipScale     = 4
	minSignature  = 1000
	minGlyphConf  = 0.65
	tophatK       = 9
	maxRows       = 8
)

func chipMask(a *rgbImg) *mask {
	m := newMask(a.W, a.H)
	for i := 0; i < a.W*a.H; i++ {
		r, g, b := int(a.Pix[i*3]), int(a.Pix[i*3+1]), int(a.Pix[i*3+2])
		lilac := b-g > 35 && b > 120 && b-r > 20 && r > 65
		white := imin(r, imin(g, b)) > 200
		m.B[i] = lilac || white
	}
	return m
}

func locate(a *rgbImg) []gbox {
	m := chipMask(a)
	if !m.any() {
		return nil
	}
	c := m.clone()
	for y := 0; y < m.H; y++ {
		for x := 1; x < m.W; x++ {
			if m.get(x-1, y) {
				c.set(x, y, true)
			}
		}
	}
	c2 := c.clone()
	for y := 1; y < m.H; y++ {
		for x := 0; x < m.W; x++ {
			if m.get(x, y-1) {
				c2.set(x, y, true)
			}
		}
	}
	var out []gbox
	for _, k := range components(c2) {
		w, h := k.x1-k.x0, k.y1-k.y0
		if h >= 8 && float64(w) >= 1.8*float64(h) && w <= 12*h && float64(k.area) >= 0.55*float64(w*h) {
			out = append(out, gbox{k.x0, k.y0, k.x1, k.y1})
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].x0 < out[j].x0 })
	return out
}

func runsOf(flags []bool) [][2]int {
	var out [][2]int
	start := -1
	for i := 0; i <= len(flags); i++ {
		f := i < len(flags) && flags[i]
		if f && start < 0 {
			start = i
		} else if !f && start >= 0 {
			out = append(out, [2]int{start, i})
			start = -1
		}
	}
	return out
}

// splitChip: (digit ink, icon mask, x where the digits start) for one enlarged chip.
func splitChip(rgb *rgbImg) (*mask, *mask, int) {
	hist := make([]int, 256)
	mins := make([]int, rgb.W*rgb.H)
	for i := range mins {
		mins[i] = imin(int(rgb.Pix[i*3]), imin(int(rgb.Pix[i*3+1]), int(rgb.Pix[i*3+2])))
		hist[mins[i]]++
	}
	t := imax(150, otsu(hist))
	white, icon := newMask(rgb.W, rgb.H), newMask(rgb.W, rgb.H)
	for i := range mins {
		r, g, b := int(rgb.Pix[i*3]), int(rgb.Pix[i*3+1]), int(rgb.Pix[i*3+2])
		white.B[i] = mins[i] > t && b-g < 35
		icon.B[i] = b > 215 && r > 140 && b-g > 30 && !white.B[i]
	}
	h, width := rgb.H, rgb.W
	cols := make([]bool, width)
	for x := 0; x < width; x++ {
		n := 0
		for y := 0; y < h; y++ {
			if icon.get(x, y) {
				n++
			}
		}
		cols[x] = n >= imax(2, h/20)
	}
	var merged [][2]int
	for _, r := range runsOf(cols) {
		if len(merged) > 0 && r[0]-merged[len(merged)-1][1] <= imax(3, h/8) {
			merged[len(merged)-1][1] = r[1]
		} else {
			merged = append(merged, r)
		}
	}
	iconEnd := 0
	if len(merged) > 0 && merged[0][0] < width/2 {
		iconEnd = merged[0][1]
	}
	start := 0
	if iconEnd > 0 {
		start = iconEnd + imax(2, h/12)
	}
	digits := white.clone()
	im := icon.clone()
	for y := 0; y < h; y++ {
		for x := 0; x < width; x++ {
			if x < start {
				digits.set(x, y, false)
			}
			if x >= iconEnd {
				im.set(x, y, false)
			}
		}
	}
	return digits, im, start
}

func violetMask(a *rgbImg) *mask {
	m := newMask(a.W, a.H)
	for i := 0; i < a.W*a.H; i++ {
		r, g, b := float64(a.Pix[i*3]), float64(a.Pix[i*3+1]), float64(a.Pix[i*3+2])
		mx, mn := math.Max(r, math.Max(g, b)), math.Min(r, math.Min(g, b))
		d := mx - mn + 1e-6
		var h float64
		switch {
		case mx == r:
			h = math.Mod((g-b)/d, 6)
			if h < 0 {
				h += 6
			}
		case mx == g:
			h = (b-r)/d + 2
		default:
			h = (r-g)/d + 4
		}
		h *= 60
		s := d / (mx + 1e-6)
		m.B[i] = h >= 240 && h <= 290 && s >= 0.15 && mx >= 170
	}
	return m
}

// minmax: separable k×k min or max filter, edges padded.
func minmax(p *plane, k int, isMin bool) *plane {
	r := k / 2
	pick := func(a, b int) int {
		if isMin == (a < b) {
			return a
		}
		return b
	}
	t := &plane{W: p.W, H: p.H, V: make([]int, len(p.V))}
	for y := 0; y < p.H; y++ {
		for x := 0; x < p.W; x++ {
			v := p.V[y*p.W+imin(p.W-1, imax(0, x-r))]
			for dx := -r + 1; dx <= r; dx++ {
				v = pick(v, p.V[y*p.W+imin(p.W-1, imax(0, x+dx))])
			}
			t.V[y*p.W+x] = v
		}
	}
	o := &plane{W: p.W, H: p.H, V: make([]int, len(p.V))}
	for y := 0; y < p.H; y++ {
		for x := 0; x < p.W; x++ {
			v := t.V[imin(p.H-1, imax(0, y-r))*p.W+x]
			for dy := -r + 1; dy <= r; dy++ {
				v = pick(v, t.V[imin(p.H-1, imax(0, y+dy))*p.W+x])
			}
			o.V[y*p.W+x] = v
		}
	}
	return o
}

func tophat(p *plane, k int) *plane {
	op := minmax(minmax(p, k, true), k, false)
	o := &plane{W: p.W, H: p.H, V: make([]int, len(p.V))}
	for i := range p.V {
		o.V[i] = p.V[i] - op.V[i]
	}
	return o
}

// sideMin: min over the r pixels on one side of every pixel (side -1 left/up, +1 right/down), edge padded.
func sideMin(p *plane, r int, horizontal bool, side int) []int {
	out := make([]int, len(p.V))
	for y := 0; y < p.H; y++ {
		for x := 0; x < p.W; x++ {
			v := 1 << 30
			for s := 1; s <= r; s++ {
				xx, yy := x, y
				if horizontal {
					xx = imin(p.W-1, imax(0, x+side*s))
				} else {
					yy = imin(p.H-1, imax(0, y+side*s))
				}
				v = imin(v, p.V[yy*p.W+xx])
			}
			out[y*p.W+x] = v
		}
	}
	return out
}

// strokeInk: a thin stroke brighter than both its sides (left and right, or above and below).
func strokeInk(L *plane, floor int) *mask {
	r := imax(2, tophatK/2)
	l, rr := sideMin(L, r, true, -1), sideMin(L, r, true, 1)
	u, d := sideMin(L, r, false, -1), sideMin(L, r, false, 1)
	m := newMask(L.W, L.H)
	for i, v := range L.V {
		lim := v - floor
		m.B[i] = (l[i] <= lim && rr[i] <= lim) || (u[i] <= lim && d[i] <= lim)
	}
	return m
}

type anchor struct {
	box      gbox
	digitsX  int
	row      gbox
	icon     *mask
	polarity int
	boxEnd   int
	iconAlt  *mask
}

func sigRows(ink *mask) []gbox {
	var glyphs []gbox
	for _, c := range components(ink) {
		h, w := c.y1-c.y0, c.x1-c.x0
		if h >= 7 && h <= 40 && w <= 6*h && c.area >= 6 {
			glyphs = append(glyphs, gbox{c.x0, c.y0, c.x1, c.y1})
		}
	}
	sort.Slice(glyphs, func(i, j int) bool {
		a, b := glyphs[i], glyphs[j]
		if a.x0 != b.x0 {
			return a.x0 < b.x0
		}
		if a.y0 != b.y0 {
			return a.y0 < b.y0
		}
		if a.x1 != b.x1 {
			return a.x1 < b.x1
		}
		return a.y1 < b.y1
	})
	var rows [][]gbox
	for _, g := range glyphs {
		h := g.y1 - g.y0
		placed := false
		for i := range rows {
			last := rows[i][len(rows[i])-1]
			lh := last.y1 - last.y0
			mn := float64(imin(h, lh))
			if math.Abs(float64(g.y1-last.y1)) <= 0.25*mn && float64(imax(h, lh)) <= 1.6*mn &&
				-2 <= g.x0-last.x1 && float64(g.x0-last.x1) <= 1.0*mn {
				rows[i] = append(rows[i], g)
				placed = true
				break
			}
		}
		if !placed {
			rows = append(rows, []gbox{g})
		}
	}
	count := func(row []gbox) int {
		n := 0
		for _, g := range row {
			n += imax(1, pyRound(float64(g.x1-g.x0)/(0.75*float64(g.y1-g.y0))))
		}
		return n
	}
	trim := func(row []gbox) []gbox {
		for len(row) >= 2 {
			var hs []int
			for _, g := range row[1:] {
				hs = append(hs, g.y1-g.y0)
			}
			sort.Ints(hs)
			med := float64(hs[len(hs)/2])
			first, nxt := row[0], row[1]
			if float64(first.y1-first.y0) > 1.15*med || float64(nxt.x0-first.x1) > 0.65*med {
				row = row[1:]
			} else {
				break
			}
		}
		return row
	}
	var out []gbox
	for _, r := range rows {
		r = trim(r)
		if count(r) >= 3 {
			b := gbox{r[0].x0, r[0].y0, r[len(r)-1].x1, r[0].y1}
			for _, g := range r {
				b.y0, b.y1 = imin(b.y0, g.y0), imax(b.y1, g.y1)
			}
			out = append(out, b)
		}
	}
	return out
}

type iconHit struct {
	cx0, cy0, cx1, cy1 int
	parts              []comp
}

func iconIn(m *mask, rh int) *iconHit {
	all := components(m)
	frh := float64(rh)
	var main *comp
	for i, c := range all {
		if float64(c.area) >= 0.25*frh*frh && (main == nil || c.area > main.area) {
			main = &all[i]
		}
	}
	if main == nil {
		return nil
	}
	var parts []comp
	for _, c := range all {
		if float64(c.area) >= 0.05*frh*frh &&
			float64(imin(c.x1, main.x1)-imax(c.x0, main.x0)) >= 0.5*float64(imin(c.x1-c.x0, main.x1-main.x0)) {
			parts = append(parts, c)
		}
	}
	h := &iconHit{1 << 30, 1 << 30, -1, -1, parts}
	for _, c := range parts {
		h.cx0, h.cy0, h.cx1, h.cy1 = imin(h.cx0, c.x0), imin(h.cy0, c.y0), imax(h.cx1, c.x1), imax(h.cy1, c.y1)
	}
	if float64(h.cx1-h.cx0) > 2.0*frh || float64(h.cy1-h.cy0) < 0.9*frh {
		return nil
	}
	return h
}

func overlaps(b, c gbox) bool {
	ix := imin(b.x1, c.x1) - imax(b.x0, c.x0)
	iy := imin(b.y1, c.y1) - imax(b.y0, c.y0)
	if ix <= 0 || iy <= 0 {
		return false
	}
	return float64(ix*iy) >= 0.3*float64(imin((b.x1-b.x0)*(b.y1-b.y0), (c.x1-c.x0)*(c.y1-c.y0)))
}

func anchors(a *rgbImg) []anchor {
	var out []anchor
	base := lum(a)
	for _, floor := range []int{40, 20} {
		for _, pol := range []int{1, -1} {
			if len(out) > 0 {
				return out
			}
			L := base
			if pol < 0 {
				L = invert(base)
			}
			ink := strokeInk(L, floor)
			for _, an := range anchorsIn(a, L, ink, pol) {
				ok := true
				for _, o := range out {
					if overlaps(an.box, o.box) {
						ok = false
						break
					}
				}
				if ok {
					out = append(out, an)
				}
			}
		}
	}
	return out
}

func anchorsIn(a *rgbImg, L *plane, ink *mask, pol int) []anchor {
	H, W := a.H, a.W
	var out []anchor
	rows := sigRows(ink)
	sort.SliceStable(rows, func(i, j int) bool {
		return math.Abs(float64(rows[i].x0+rows[i].x1)/2-float64(W)/2) < math.Abs(float64(rows[j].x0+rows[j].x1)/2-float64(W)/2)
	})
	if len(rows) > maxRows {
		rows = rows[:maxRows]
	}
	for _, row := range rows {
		rx0, ry0, rx1, ry1 := row.x0, row.y0, row.x1, row.y1
		rh := ry1 - ry0
		frh := float64(rh)
		var ch [3][]float64
		nb := 0
		for y := ry0; y < ry1; y++ {
			for x := rx0; x < rx1; x++ {
				if !ink.get(x, y) {
					r, g, b := a.at(x, y)
					ch[0], ch[1], ch[2] = append(ch[0], float64(r)), append(ch[1], float64(g)), append(ch[2], float64(b))
					nb++
				}
			}
		}
		if nb < 10 {
			continue
		}
		own := [3]float64{median(ch[0]), median(ch[1]), median(ch[2])}
		lo, hi := imax(0, int(float64(ry0)-0.15*frh)), imin(H, int(float64(ry1)+0.15*frh)+1)
		up0, dn1 := imax(0, int(float64(ry0)-0.7*frh)), imin(H, int(float64(ry1)+0.7*frh)+1)
		xEnd := rx1
		wx_1 := imin(W, rx1+5*rh)
		near := newMask(W, H)
		sx := imax(0, rx1-rh)
		if wx_1 > sx && dn1 > up0 {
			si := strokeInk(L.sub(sx, up0, wx_1, dn1), 20)
			for y := up0; y < dn1; y++ {
				for x := rx1; x < wx_1; x++ {
					near.set(x, y, si.get(x-sx, y-up0))
				}
			}
		}
		cs := components(near.sub(rx1, lo, wx_1, hi))
		sort.Slice(cs, func(i, j int) bool {
			a, b := cs[i], cs[j]
			if a.x0 != b.x0 {
				return a.x0 < b.x0
			}
			if a.y0 != b.y0 {
				return a.y0 < b.y0
			}
			if a.x1 != b.x1 {
				return a.x1 < b.x1
			}
			if a.y1 != b.y1 {
				return a.y1 < b.y1
			}
			return a.area < b.area
		})
		rowsAny := func(y0, y1, c0, c1 int) int {
			n := 0
			for y := imax(0, y0); y < imin(H, y1); y++ {
				for x := imax(0, c0); x < imin(W, c1); x++ {
					if near.get(x, y) {
						n++
						break
					}
				}
			}
			return n
		}
		for _, c := range cs {
			c0, c1 := rx1+c.x0, rx1+c.x1
			if float64(c0-xEnd) > 0.9*frh {
				break
			}
			if float64(c.y1-c.y0) < 0.5*frh {
				continue
			}
			if float64(c1-c0) <= 0.35*frh && float64(rowsAny(up0, lo, c0, c1)) >= 0.4*frh && float64(rowsAny(hi, dn1, c0, c1)) >= 0.4*frh {
				break
			}
			xEnd = imax(xEnd, c1)
		}
		rx1 = xEnd
		boxEnd := rx1
		var betweenL, inks []float64
		for y := ry0; y < ry1; y++ {
			for x := rx0; x < rx1; x++ {
				if ink.get(x, y) {
					inks = append(inks, float64(L.get(x, y)))
				} else {
					betweenL = append(betweenL, float64(L.get(x, y)))
				}
			}
		}
		ownL := median(betweenL)
		wx0, wx1 := imax(0, int(float64(rx0)-2.4*frh)), imax(0, int(float64(rx0)-0.2*frh))
		wy0, wy1 := imax(0, int(float64(ry0)-0.5*frh)), imin(H, int(float64(ry1)+0.45*frh))
		if wx1-wx0 < rh {
			continue
		}
		step := 60.0
		if len(inks) > 0 {
			step = median(inks) - ownL
		}
		step = math.Max(20, math.Min(step, 120))
		ww, wh := wx1-wx0, wy1-wy0
		mOwn := newMask(ww, wh)
		for y := 0; y < wh; y++ {
			for x := 0; x < ww; x++ {
				r, g, b := a.at(wx0+x, wy0+y)
				diff := math.Max(math.Abs(float64(r)-own[0]), math.Max(math.Abs(float64(g)-own[1]), math.Abs(float64(b)-own[2])))
				br := float64(L.get(wx0+x, wy0+y)) - ownL
				mOwn.set(x, y, diff >= 0.6*step && br >= 0.35*step)
			}
		}
		k := int(2.2*frh) | 1
		lx0, ly0 := imax(0, wx0-rh), imax(0, wy0-rh)
		th := tophat(L.sub(lx0, ly0, imin(W, wx1+rh), imin(H, wy1+rh)), k)
		mTop := newMask(ww, wh)
		for y := 0; y < wh; y++ {
			for x := 0; x < ww; x++ {
				mTop.set(x, y, float64(th.get(wx0-lx0+x, wy0-ly0+y)) >= 0.35*step)
			}
		}
		var m *mask
		var got *iconHit
		isOwn := false
		if got = iconIn(mOwn, rh); got != nil {
			m, isOwn = mOwn, true
		} else if got = iconIn(mTop, rh); got != nil {
			m = mTop
		} else {
			continue
		}
		ix0, iy0, iy1 := wx0+got.cx0, wy0+got.cy0, wy0+got.cy1
		pad := imax(2, pyRound(0.45*frh))
		box := gbox{imax(0, ix0-pad), imax(0, imin(iy0, ry0)-pad), imin(W, rx1+pad), imin(H, imax(iy1, ry1)+pad)}
		keepOf := func(mm *mask, parts []comp) *mask {
			kk := newMask(mm.W, mm.H)
			for _, c := range parts {
				for y := c.y0; y < c.y1; y++ {
					for x := c.x0; x < c.x1; x++ {
						if mm.get(x, y) {
							kk.set(x, y, true)
						}
					}
				}
			}
			return kk
		}
		icon := newMask(box.x1-box.x0, box.y1-box.y0)
		keep := keepOf(m, got.parts)
		for y := got.cy0; y < got.cy1; y++ {
			for x := got.cx0; x < got.cx1; x++ {
				if keep.get(x, y) {
					yy, xx := wy0+y-box.y0, wx0+x-box.x0
					if yy >= 0 && yy < icon.H && xx >= 0 && xx < icon.W {
						icon.set(xx, yy, true)
					}
				}
			}
		}
		var alt *mask
		if isOwn {
			if g2 := iconIn(mTop, rh); g2 != nil {
				alt = newMask(icon.W, icon.H)
				kk := keepOf(mTop, g2.parts)
				for y := 0; y < kk.H; y++ {
					for x := 0; x < kk.W; x++ {
						if kk.get(x, y) {
							yy, xx := y+wy0-box.y0, x+wx0-box.x0
							if yy >= 0 && yy < alt.H && xx >= 0 && xx < alt.W {
								alt.set(xx, yy, true)
							}
						}
					}
				}
			}
		}
		out = append(out, anchor{box, rx0, gbox{rx0, ry0, rx1, ry1}, icon, pol, imax(rx1, boxEnd), alt})
	}
	return out
}

type namedMask struct {
	name string
	m    *mask
}

type band struct{ y0, y1, x1 int }

func digitMasks(big *rgbImg, start int, bd *band, pol int) []namedMask {
	inside := newMask(big.W, big.H)
	if bd != nil {
		for y := imax(0, bd.y0); y < imin(big.H, imax(0, bd.y1)); y++ {
			for x := start; x < imin(big.W, imax(start, bd.x1)); x++ {
				inside.set(x, y, true)
			}
		}
	} else {
		for y := 0; y < big.H; y++ {
			for x := start; x < big.W; x++ {
				inside.set(x, y, true)
			}
		}
	}
	L := lum(big)
	if pol < 0 {
		L = invert(L)
	}
	var out []namedMask
	if bd != nil && inside.any() {
		var vals []float64
		for i, in := range inside.B {
			if in {
				vals = append(vals, float64(L.V[i]))
			}
		}
		own := median(vals)
		top := percentile(vals, 99)
		strongN := 0
		var sr, sg, sb []float64
		for i, in := range inside.B {
			if in && float64(L.V[i]) >= own+0.8*(top-own) {
				strongN++
				sr, sg, sb = append(sr, float64(big.Pix[i*3])), append(sg, float64(big.Pix[i*3+1])), append(sb, float64(big.Pix[i*3+2]))
			}
		}
		if strongN >= 20 {
			ink := [3]float64{median(sr), median(sg), median(sb)}
			vals = vals[:0]
			for i, in := range inside.B {
				if !in {
					continue
				}
				d := 0.0
				for c := 0; c < 3; c++ {
					d = math.Max(d, math.Abs(float64(big.Pix[i*3+c])-ink[c]))
				}
				if d > 80 {
					inside.B[i] = false
				} else {
					vals = append(vals, float64(L.V[i]))
				}
			}
		}
		hist := make([]int, 256)
		for _, v := range vals {
			hist[imin(255, imax(0, int(v)))]++
		}
		t := otsu(hist)
		if top-own >= 12 {
			for _, f := range []float64{0.65, 0.5} {
				m := newMask(big.W, big.H)
				for i, in := range inside.B {
					m.B[i] = in && float64(L.V[i]) >= own+f*(top-own)
				}
				out = append(out, namedMask{"own" + strconv.Itoa(int(f*100+0.5)), m})
			}
		}
		m := newMask(big.W, big.H)
		for i, in := range inside.B {
			m.B[i] = in && L.V[i] > t
		}
		out = append(out, namedMask{"white", m})
	} else {
		dm, _, _ := splitChip(big)
		m := newMask(big.W, big.H)
		for i := range m.B {
			m.B[i] = dm.B[i] && inside.B[i]
		}
		out = append(out, namedMask{"white", m})
	}
	th := tophat(L, tophatK*chipScale|1)
	var pos []float64
	for i, in := range inside.B {
		if !in {
			th.V[i] = 0
		} else if th.V[i] > 0 {
			pos = append(pos, float64(th.V[i]))
		}
	}
	top := 0.0
	if len(pos) > 0 {
		top = percentile(pos, 99)
	}
	if top >= 12 {
		for _, f := range []float64{0.65, 0.5} {
			m := newMask(big.W, big.H)
			for i, v := range th.V {
				m.B[i] = float64(v) >= f*top
			}
			out = append(out, namedMask{"local" + strconv.Itoa(int(f*100+0.5)), m})
		}
	}
	return out
}

// commaOK: every number of four or more digits is written with thousands commas (2,000 / 11,700).
func commaOK(m *mask, boxes []gbox) bool {
	if len(boxes) == 0 {
		return false
	}
	hmax, base := 0, 0
	for _, b := range boxes {
		hmax, base = imax(hmax, b.y1-b.y0), imax(base, b.y1)
	}
	fh := float64(hmax)
	xFirst, xLast := boxes[0].x0, boxes[len(boxes)-1].x1
	var commas []float64
	for _, c := range components(m) {
		h := c.y1 - c.y0
		cx := float64(c.x0+c.x1) / 2
		inBox := false
		for _, b := range boxes {
			if float64(b.x0) <= cx && cx < float64(b.x1) {
				inBox = true
				break
			}
		}
		if float64(h) < 0.5*fh && float64(c.y1) >= float64(base)-0.15*fh && float64(c.y0) > float64(base)-0.6*fh &&
			xFirst < c.x0 && c.x1 < xLast && float64(c.area) >= 0.01*fh*fh && !inBox {
			commas = append(commas, cx)
		}
	}
	need := (len(boxes) - 1) / 3
	if need > 0 && len(commas) == 0 {
		if need != 1 {
			return false
		}
		at := len(boxes) - 4
		var bottoms []int
		for _, b := range boxes {
			bottoms = append(bottoms, b.y1)
		}
		sort.Ints(bottoms)
		baseMed := bottoms[len(bottoms)/2]
		var below []int
		for i, b := range boxes {
			if float64(b.y1-baseMed) >= 0.08*fh {
				below = append(below, i)
			}
		}
		if len(below) > 0 {
			return len(below) == 1 && (below[0] == at || below[0] == at+1)
		}
		gaps := make([]int, len(boxes)-1)
		mx := -1 << 30
		for i := range gaps {
			gaps[i] = boxes[i+1].x0 - boxes[i].x1
			mx = imax(mx, gaps[i])
		}
		var others []int
		for i, g := range gaps {
			if i != at {
				others = append(others, g)
			}
		}
		sort.Ints(others)
		om := 0
		if len(others) > 0 {
			om = others[len(others)/2]
		}
		return float64(gaps[at]) >= math.Max(2, 1.3*float64(om)) && gaps[at] == mx
	}
	if len(commas) != need {
		return false
	}
	for _, cx := range commas {
		n := 0
		for _, b := range boxes {
			if float64(b.x0) > cx {
				n++
			}
		}
		if n%3 != 0 {
			return false
		}
	}
	return true
}

var confusable = map[byte]string{'1': "47", '4': "1", '7': "1", '0': "86", '8': "0369", '3': "8", '5': "6", '6': "58", '9': "8"}

func repairs(v int) []int {
	s := strconv.Itoa(v)
	var out []int
	for i := 0; i < len(s); i++ {
		for _, alt := range confusable[s[i]] {
			if i == 0 && alt == '0' {
				continue
			}
			n, _ := strconv.Atoi(s[:i] + string(alt) + s[i+1:])
			out = append(out, n)
		}
	}
	return out
}

type plausibleFn func(int) bool

func tableRepair(v int, ok bool, plausible plausibleFn) (int, bool) {
	if !ok || plausible == nil || plausible(v) {
		return v, ok
	}
	raw := strconv.Itoa(v)
	fixed := map[int]bool{}
	for _, c := range repairs(v) {
		if !plausible(c) {
			continue
		}
		cs := strconv.Itoa(c)
		hit := false
		for i := 0; i < len(raw) && i < len(cs); i++ {
			a, b := raw[i], cs[i]
			if a != b && (a == '0' || a == '8') && (b == '0' || b == '8') {
				hit = true
			}
		}
		if hit {
			fixed[c] = true
		}
	}
	if len(fixed) == 1 {
		for c := range fixed {
			return c, true
		}
	}
	return 0, false
}

type sigReader struct {
	digits *digitModel
	icons  *iconTemplates
}

var (
	sigOnce sync.Once
	sigR    *sigReader
	sigErr  error
)

func getSigReader() (*sigReader, error) {
	sigOnce.Do(func() {
		d, err := loadDigitModel()
		if err != nil {
			sigErr = err
			return
		}
		ic, err := loadIcons()
		if err != nil {
			sigErr = err
			return
		}
		sigR = &sigReader{d, ic}
	})
	return sigR, sigErr
}

// readDigits: each binarization is one vote (taught glyphs 1.5). A value needs >= 2 votes from >= 2 kinds
// of mask, no rival with 2, and twice the votes of everything else together.
func (s *sigReader) readDigits(big *rgbImg, start int, bd *band, pol int, plausible plausibleFn, info map[string]any) (int, bool, map[int]float64) {
	votes := map[int]float64{}
	var order []int
	families := map[int]map[string]bool{}
	repaired := 0
	decided := func() (int, bool) {
		if len(votes) == 0 {
			return 0, false
		}
		ranked := append([]int(nil), order...)
		sort.SliceStable(ranked, func(i, j int) bool { return votes[ranked[i]] > votes[ranked[j]] })
		top := ranked[0]
		score := votes[top]
		rest, second := 0.0, 0.0
		for i, v := range ranked[1:] {
			rest += votes[v]
			if i == 0 {
				second = votes[v]
			}
		}
		if score >= 2 && second < 2 && score >= 2*rest && len(families[top]) >= 2 {
			return top, true
		}
		return 0, false
	}
	for _, nm := range digitMasks(big, start, bd, pol) {
		boxes := segmentMask(nm.m)
		v, conf, text, taught, ok := s.digits.readMask(nm.m, boxes)
		complete := ok && len(text) == len(boxes) && commaOK(nm.m, boxes)
		if ok && !complete {
			raw := v
			var fixed []int
			if plausible != nil && raw >= 7000 {
				seen := map[int]bool{}
				for _, r := range repairs(raw) {
					if plausible(r) && !seen[r] {
						seen[r] = true
						fixed = append(fixed, r)
					}
				}
			}
			if len(fixed) == 1 {
				v = fixed[0]
				text += " -> " + strconv.Itoa(v) + " (repaired)"
				repaired = raw
			} else if plausible != nil && plausible(raw) {
				text += " (comma merged; exact signature candidate)"
			} else {
				text += " (comma: glyphs split or merged)"
				ok = false
			}
		} else if ok && conf < minGlyphConf {
			text += " (a glyph not sure)"
			ok = false
		}
		if ok {
			raw := v
			v, ok = tableRepair(v, ok, plausible)
			if !ok {
				text += " (not in signature table)"
			} else if v != raw {
				text += " -> " + strconv.Itoa(v) + " (table repair)"
				repaired = raw
			}
		}
		if info != nil {
			t := ""
			if taught {
				t = ", taught"
			}
			info[nm.name] = text + "(" + strconv.FormatFloat(conf, 'f', 2, 64) + t + ")"
		}
		if ok {
			w := 1.0
			if taught {
				w = 1.5
			}
			if _, seen := votes[v]; !seen {
				order = append(order, v)
			}
			votes[v] += w
			fam := strings.TrimRight(nm.name, "0123456789")
			if families[v] == nil {
				families[v] = map[string]bool{}
			}
			families[v][fam] = true
			if votes[v] >= 3 && repaired == 0 {
				if d, dok := decided(); dok && d == v {
					return v, true, votes
				}
			}
		}
	}
	value, vok := decided()
	if repaired != 0 {
		if info != nil {
			info["repaired"] = repaired
		}
		if repaired >= 7000 {
			return value, vok, votes
		}
		return 0, false, votes
	}
	return value, vok, votes
}

type sigChip struct {
	Box   gbox
	Icon  string
	Value int
	OK    bool
	Info  map[string]any
}

func (s *sigReader) findChips(a *rgbImg, plausible plausibleFn) []sigChip {
	colour := locate(a)
	type cand struct {
		b  gbox
		an *anchor
	}
	var found []cand
	for _, b := range colour {
		found = append(found, cand{b, nil})
	}
	ans := anchors(a)
	for i := range ans {
		an := &ans[i]
		var keep []cand
		for _, c := range found {
			if !overlaps(an.box, c.b) {
				keep = append(keep, c)
			}
		}
		found = append(keep, cand{an.box, an})
	}
	sort.SliceStable(found, func(i, j int) bool { return found[i].b.x0 < found[j].b.x0 })
	var out []sigChip
	for _, c := range found {
		x0, y0, x1, y1 := c.b.x0, c.b.y0, c.b.x1, c.b.y1
		an := c.an
		pad := imax(1, (y1-y0)/8)
		cx0, cy0 := imax(0, x0-pad), imax(0, y0-pad)
		big := enlarge(a.crop(cx0, cy0, x1+pad, y1+pad), chipScale)
		if big.W == 0 {
			continue
		}
		_, imask, start := splitChip(big)
		if an != nil {
			start = imax(0, (an.digitsX-cx0)*chipScale-2*chipScale)
		}
		chip := sigChip{Box: c.b, Icon: "?", Info: map[string]any{}}
		tries := []*mask{imask}
		if an != nil {
			pre := []*mask{an.icon}
			if an.iconAlt != nil {
				pre = append(pre, an.iconAlt)
			}
			tries = append(pre, tries...)
		}
		vm := violetMask(big)
		for y := 0; y < vm.H; y++ {
			for x := start; x < vm.W; x++ {
				vm.set(x, y, false)
			}
		}
		tries = append(tries, vm)
		for _, m := range tries {
			if chip.Icon, _ = s.icons.classify(m); chip.Icon != "?" {
				break
			}
		}
		if chip.Icon == "?" && an != nil {
			for _, m := range tries[:2] {
				var d float64
				if chip.Icon, d = s.icons.classifyMargin(m); chip.Icon != "?" {
					chip.Info["icon"] = "by margin " + strconv.FormatFloat(d, 'f', 2, 64)
					break
				}
			}
		}
		if chip.Icon == "?" {
			chip.Info["not read"] = "no known icon"
			out = append(out, chip)
			continue
		}
		var bd *band
		pol := 1
		if an != nil {
			rh := an.row.y1 - an.row.y0
			m := imax(2, rh/3)
			xStop := an.row.x1 + imax(1, pyRound(0.15*float64(rh)))
			bd = &band{(an.row.y0 - m - cy0) * chipScale, (an.row.y1 + m - cy0) * chipScale, (xStop - cx0) * chipScale}
			pol = an.polarity
		}
		var votes map[int]float64
		chip.Value, chip.OK, votes = s.readDigits(big, start, bd, pol, plausible, chip.Info)
		if an != nil && (!chip.OK || chip.Info["repaired"] != nil) {
			for _, cb := range colour {
				if !overlaps(an.box, cb) {
					continue
				}
				lpad := imax(1, (cb.y1-cb.y0)/8)
				lbig := enlarge(a.crop(cb.x0-lpad, cb.y0-lpad, cb.x1+lpad, cb.y1+lpad), chipScale)
				_, _, ls := splitChip(lbig)
				li := map[string]any{}
				if v, ok, lv := s.readDigits(lbig, ls, nil, 1, plausible, li); ok {
					chip.Value, chip.OK, votes = v, true, lv
					chip.Info["colour-box fallback"] = li
					delete(chip.Info, "repaired")
					break
				}
			}
		}
		if !chip.OK && len(votes) > 0 {
			var u []int
			for v := range votes {
				u = append(u, v)
			}
			sort.Slice(u, func(i, j int) bool { return votes[u[i]] > votes[u[j]] })
			if len(u) > 3 {
				u = u[:3]
			}
			chip.Info["unsure"] = u
		}
		out = append(out, chip)
	}
	return out
}

// sigResult is what one look at a strip found.
type sigResult struct {
	Value  int            `json:"value,omitempty"`
	How    string         `json:"how"`
	Chips  int            `json:"chips"`
	Unsure []int          `json:"unsure,omitempty"`
	Info   map[string]any `json:"info,omitempty"`
}

// read: the number on the scan (pin) chip nearest the strip's centre, or nothing.
func (s *sigReader) read(a *rgbImg, plausible plausibleFn) sigResult {
	chips := s.findChips(a, plausible)
	var pins []sigChip
	cluttered := false
	for _, c := range chips {
		if c.Icon == signatureIcon {
			pins = append(pins, c)
		}
		if c.Icon == "?" {
			cluttered = true
		}
	}
	_ = cluttered
	if len(pins) == 0 {
		how := "none"
		if len(chips) > 0 {
			how = "no-scan-chip"
		}
		return sigResult{How: how, Chips: len(chips)}
	}
	dist := func(c sigChip) float64 {
		dx := float64(c.Box.x0+c.Box.x1-a.W) / 2
		dy := float64(c.Box.y0+c.Box.y1-a.H) / 2
		return math.Hypot(dx, dy)
	}
	sort.SliceStable(pins, func(i, j int) bool { return dist(pins[i]) < dist(pins[j]) })
	pin := pins[0]
	if len(pins) > 1 && (pins[1].Value != pin.Value || pins[1].OK != pin.OK) && dist(pins[1])-dist(pin) < float64(pin.Box.y1-pin.Box.y0)/2 {
		return sigResult{How: "ambiguous", Chips: len(chips)}
	}
	// without a second (OCR) reader, a number outside the signature table is never shown
	if pin.OK && plausible != nil && !plausible(pin.Value) {
		pin.Info["not in signature table"] = pin.Value
		pin.OK = false
	}
	if pin.OK && pin.Value < minSignature {
		pin.Info["not a signature"] = pin.Value
		pin.OK = false
	}
	if !pin.OK {
		r := sigResult{How: "unsure", Chips: len(chips), Info: pin.Info}
		if u, ok := pin.Info["unsure"].([]int); ok {
			r.Unsure = u
		}
		return r
	}
	how := "chip"
	if pin.Info["repaired"] != nil {
		how = "repaired"
	}
	return sigResult{Value: pin.Value, How: how, Chips: len(chips), Info: pin.Info}
}

// tablePlausible: an exact multiple (1..maxN) of one of the table's signatures.
func tablePlausible(bases []int, maxN int) plausibleFn {
	if len(bases) == 0 {
		return nil
	}
	return func(v int) bool {
		for _, b := range bases {
			if b > 0 && v%b == 0 && v/b >= 1 && v/b <= maxN {
				return true
			}
		}
		return false
	}
}
