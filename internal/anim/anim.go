// Package anim reads Star Citizen animation data: #ivo animation databases (.dba / .caf), IVO skeletons (.skin) and
// per-vertex bone weights (.skinm), and poses them. A Go port of m3d-proto's dba.py, skel.py and skinpose.py (own code;
// layouts worked out from the files).
//
// dba block: "#dba" u16 boneCount u16 0xAA55 u32 size, u32 hash[boneCount], controller[boneCount] (24 B):
//
//	u16 rotKeys u16 rotFmt u32 rotTime u32 rotData | u16 posKeys u16 posFmt u32 posTime u32 posData
//
// fmt low byte = time format: 0x40 u8 per key, 0x41 u16 per key, 0x42 bitmap (u16 start, u16 end, bits)
// rot fmt 0x82xx: 48-bit smallest-three quaternion per key
// pos fmt 0xc0xx: float3 per key; 0xc1xx / 0xc2xx: f32[3] scale (FLT_MAX = channel static), f32[3] base, then u16 values:
// c1 key by key (x y z, x y z, ...); c2 channel by channel.
package anim

import (
	"bytes"
	"encoding/binary"
	"errors"
	"hash/crc32"
	"math"
	"path"
	"regexp"
	"strconv"
	"strings"
)

// Track: one bone's keys (rotation x,y,z,w; position), with their frame times.
type Track struct {
	Rot    [][4]float64
	Pos    [][3]float64
	RT, PT []float64
}

func u16(b []byte, o int) int     { return int(binary.LittleEndian.Uint16(b[o:])) }
func u32(b []byte, o int) uint32  { return binary.LittleEndian.Uint32(b[o:]) }
func f32(b []byte, o int) float64 { return float64(math.Float32frombits(u32(b, o))) }

func quat48(b []byte, o int) [4]float64 {
	var v uint64
	for i := 0; i < 6; i++ {
		v |= uint64(b[o+i]) << (8 * i)
	}
	idx := int(v>>46) & 3
	var f [3]float64
	s := 1.0
	for i := 0; i < 3; i++ {
		f[i] = (float64((v>>(15*i))&0x7FFF) - 16383.5) / 23170.0
		s -= f[i] * f[i]
	}
	w := math.Sqrt(math.Max(0, s))
	var q [4]float64
	k := 0
	for i := 0; i < 4; i++ {
		if i == idx {
			q[i] = w
		} else {
			q[i] = f[k]
			k++
		}
	}
	return q
}

func times(b []byte, o, fmt, n int) []float64 {
	switch fmt & 0xFF {
	case 0x40:
		out := make([]float64, n)
		for i := range out {
			out[i] = float64(b[o+i])
		}
		return out
	case 0x41:
		out := make([]float64, n)
		for i := range out {
			out[i] = float64(u16(b, o+2*i))
		}
		return out
	case 0x42:
		a, e := u16(b, o), u16(b, o+2)
		bits := b[o+4:]
		var out []float64
		for i := 0; i <= e-a; i++ {
			if i>>3 < len(bits) && bits[i>>3]>>(i&7)&1 == 1 {
				out = append(out, float64(a+i))
			}
		}
		if len(out) >= n {
			return out[:n]
		}
		return out
	}
	out := make([]float64, n)
	for i := range out {
		out[i] = float64(i)
	}
	return out
}

const fltMax = 3.4028234663852886e38

func posKeys(b []byte, o, fmt, n int) [][3]float64 {
	k := fmt >> 8
	out := make([][3]float64, n)
	if k == 0xC0 {
		for i := range out {
			out[i] = [3]float64{f32(b, o+12*i), f32(b, o+12*i+4), f32(b, o+12*i+8)}
		}
		return out
	}
	var sc, base [3]float64
	var act []int
	for i := 0; i < 3; i++ {
		sc[i], base[i] = f32(b, o+4*i), f32(b, o+12+4*i)
		if sc[i] < fltMax*0.99 {
			act = append(act, i)
		}
	}
	na := len(act)
	val := func(j, c int) float64 {
		if k == 0xC1 {
			return float64(u16(b, o+24+2*(j*na+c)))
		}
		return float64(u16(b, o+24+2*(c*n+j)))
	}
	for j := range out {
		p := base
		for ai, a := range act {
			p[a] = base[a] + val(j, ai)*sc[a]
		}
		out[j] = p
	}
	return out
}

var reCaf = regexp.MustCompile(`[\w/\\.]{6,}\.caf`)

// ReadDBA: every animation in a database (or a lone .caf, named name) -> bone hash -> track.
func ReadDBA(b []byte, name string) (out map[string]map[uint32]*Track, err error) {
	defer func() {
		if r := recover(); r != nil {
			err = errors.New("anim: damaged animation file")
		}
	}()
	var names []string
	for _, x := range reCaf.FindAll(b, -1) {
		names = append(names, string(x))
	}
	if len(names) == 0 {
		names = []string{name}
	}
	var starts []int
	for i := 0; i+4 <= len(b); {
		j := bytes.Index(b[i:], []byte("#"))
		if j < 0 {
			break
		}
		p := i + j
		if p+4 <= len(b) && (string(b[p:p+4]) == "#dba" || string(b[p:p+4]) == "#caf") {
			starts = append(starts, p)
		}
		i = p + 1
	}
	out = map[string]map[uint32]*Track{}
	// keys decoded in all: bones can point at the same key data, so the counts alone could ask for gigabytes from a
	// small file (stress test 12-20). Real files spend 6 bytes or more on each rotation key.
	keys := len(b) + 1<<16
	for i, p := range starts {
		n := u16(b, p+4)
		bones := map[uint32]*Track{}
		for j := 0; j < n; j++ {
			h := u32(b, p+12+4*j)
			e := p + 12 + n*4 + j*24
			rk, rf, rt, rd := u16(b, e), u16(b, e+2), int(u32(b, e+4)), int(u32(b, e+8))
			pk, pf, pt, pd := u16(b, e+12), u16(b, e+14), int(u32(b, e+16)), int(u32(b, e+20))
			if keys -= rk + pk; keys < 0 {
				return nil, errors.New("anim: more keys than the file holds")
			}
			t := &Track{}
			if rk > 0 {
				t.Rot = make([][4]float64, 0, rk)
			}
			for k := 0; k < rk; k++ {
				t.Rot = append(t.Rot, quat48(b, e+rd+6*k))
			}
			if pk > 0 {
				t.Pos = posKeys(b, e+pd, pf, pk)
			}
			if rk > 0 {
				t.RT = times(b, e+rt, rf, rk)
				if len(t.RT) != rk {
					t.RT = seq(rk)
				}
			}
			if pk > 0 {
				t.PT = times(b, e+pt, pf, pk)
				if len(t.PT) != pk {
					t.PT = seq(pk)
				}
			}
			bones[h] = t
		}
		nm := "anim" + strconv.Itoa(i)
		if i < len(names) {
			nm = names[i]
		}
		out[nm] = bones
	}
	return out, nil
}

func seq(n int) []float64 {
	out := make([]float64, n)
	for i := range out {
		out[i] = float64(i)
	}
	return out
}

// Pick finds clip (a .caf file name, with or without the extension) among a database's animations.
func Pick(A map[string]map[uint32]*Track, clip string) map[uint32]*Track {
	c := strings.ToLower(clip)
	if !strings.HasSuffix(c, ".caf") {
		c += ".caf"
	}
	for k, v := range A {
		if strings.ToLower(path.Base(strings.ReplaceAll(k, "\\", "/"))) == c {
			return v
		}
	}
	for k, v := range A {
		if strings.HasSuffix(strings.ToLower(k), "__"+c) || len(A) == 1 {
			return v
		}
	}
	return nil
}

// End: the last keyed frame of a set of tracks (at least 1).
func End(tr map[int]*Track) float64 {
	e := 1.0
	for _, t := range tr {
		for _, x := range t.RT {
			e = math.Max(e, x)
		}
		for _, x := range t.PT {
			e = math.Max(e, x)
		}
	}
	return e
}

/* ---------------- 4x4 matrices, row-major ---------------- */

type M4 = [16]float64

func Ident() M4 { return M4{1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1} }

func Mul(a, b M4) M4 {
	var o M4
	for r := 0; r < 4; r++ {
		for c := 0; c < 4; c++ {
			s := 0.0
			for k := 0; k < 4; k++ {
				s += a[r*4+k] * b[k*4+c]
			}
			o[r*4+c] = s
		}
	}
	return o
}

// Inv: general 4x4 inverse
func Inv(m M4) M4 {
	var inv M4
	inv[0] = m[5]*m[10]*m[15] - m[5]*m[11]*m[14] - m[9]*m[6]*m[15] + m[9]*m[7]*m[14] + m[13]*m[6]*m[11] - m[13]*m[7]*m[10]
	inv[4] = -m[4]*m[10]*m[15] + m[4]*m[11]*m[14] + m[8]*m[6]*m[15] - m[8]*m[7]*m[14] - m[12]*m[6]*m[11] + m[12]*m[7]*m[10]
	inv[8] = m[4]*m[9]*m[15] - m[4]*m[11]*m[13] - m[8]*m[5]*m[15] + m[8]*m[7]*m[13] + m[12]*m[5]*m[11] - m[12]*m[7]*m[9]
	inv[12] = -m[4]*m[9]*m[14] + m[4]*m[10]*m[13] + m[8]*m[5]*m[14] - m[8]*m[6]*m[13] - m[12]*m[5]*m[10] + m[12]*m[6]*m[9]
	inv[1] = -m[1]*m[10]*m[15] + m[1]*m[11]*m[14] + m[9]*m[2]*m[15] - m[9]*m[3]*m[14] - m[13]*m[2]*m[11] + m[13]*m[3]*m[10]
	inv[5] = m[0]*m[10]*m[15] - m[0]*m[11]*m[14] - m[8]*m[2]*m[15] + m[8]*m[3]*m[14] + m[12]*m[2]*m[11] - m[12]*m[3]*m[10]
	inv[9] = -m[0]*m[9]*m[15] + m[0]*m[11]*m[13] + m[8]*m[1]*m[15] - m[8]*m[3]*m[13] - m[12]*m[1]*m[11] + m[12]*m[3]*m[9]
	inv[13] = m[0]*m[9]*m[14] - m[0]*m[10]*m[13] - m[8]*m[1]*m[14] + m[8]*m[2]*m[13] + m[12]*m[1]*m[10] - m[12]*m[2]*m[9]
	inv[2] = m[1]*m[6]*m[15] - m[1]*m[7]*m[14] - m[5]*m[2]*m[15] + m[5]*m[3]*m[14] + m[13]*m[2]*m[7] - m[13]*m[3]*m[6]
	inv[6] = -m[0]*m[6]*m[15] + m[0]*m[7]*m[14] + m[4]*m[2]*m[15] - m[4]*m[3]*m[14] - m[12]*m[2]*m[7] + m[12]*m[3]*m[6]
	inv[10] = m[0]*m[5]*m[15] - m[0]*m[7]*m[13] - m[4]*m[1]*m[15] + m[4]*m[3]*m[13] + m[12]*m[1]*m[7] - m[12]*m[3]*m[5]
	inv[14] = -m[0]*m[5]*m[14] + m[0]*m[6]*m[13] + m[4]*m[1]*m[14] - m[4]*m[2]*m[13] - m[12]*m[1]*m[6] + m[12]*m[2]*m[5]
	inv[3] = -m[1]*m[6]*m[11] + m[1]*m[7]*m[10] + m[5]*m[2]*m[11] - m[5]*m[3]*m[10] - m[9]*m[2]*m[7] + m[9]*m[3]*m[6]
	inv[7] = m[0]*m[6]*m[11] - m[0]*m[7]*m[10] - m[4]*m[2]*m[11] + m[4]*m[3]*m[10] + m[8]*m[2]*m[7] - m[8]*m[3]*m[6]
	inv[11] = -m[0]*m[5]*m[11] + m[0]*m[7]*m[9] + m[4]*m[1]*m[11] - m[4]*m[3]*m[9] - m[8]*m[1]*m[7] + m[8]*m[3]*m[5]
	inv[15] = m[0]*m[5]*m[10] - m[0]*m[6]*m[9] - m[4]*m[1]*m[10] + m[4]*m[2]*m[9] + m[8]*m[1]*m[6] - m[8]*m[2]*m[5]
	det := m[0]*inv[0] + m[1]*inv[4] + m[2]*inv[8] + m[3]*inv[12]
	if det == 0 {
		return Ident()
	}
	for i := range inv {
		inv[i] /= det
	}
	return inv
}

// QMat: rotation (x,y,z,w) + translation
func QMat(q [4]float64, t [3]float64) M4 {
	x, y, z, w := q[0], q[1], q[2], q[3]
	return M4{
		1 - 2*(y*y+z*z), 2 * (x*y - z*w), 2 * (x*z + y*w), t[0],
		2 * (x*y + z*w), 1 - 2*(x*x+z*z), 2 * (y*z - x*w), t[1],
		2 * (x*z - y*w), 2 * (y*z + x*w), 1 - 2*(x*x+y*y), t[2],
		0, 0, 0, 1,
	}
}

func slerp(a, b [4]float64, u float64) [4]float64 {
	d := a[0]*b[0] + a[1]*b[1] + a[2]*b[2] + a[3]*b[3]
	if d < 0 {
		for i := range b {
			b[i] = -b[i]
		}
		d = -d
	}
	var q [4]float64
	if d > 0.9995 {
		n := 0.0
		for i := range q {
			q[i] = a[i] + (b[i]-a[i])*u
			n += q[i] * q[i]
		}
		n = math.Sqrt(n)
		for i := range q {
			q[i] /= n
		}
		return q
	}
	th := math.Acos(math.Min(1, d))
	sa, sb, s := math.Sin((1-u)*th), math.Sin(u*th), math.Sin(th)
	for i := range q {
		q[i] = (sa*a[i] + sb*b[i]) / s
	}
	return q
}

func seg(tms []float64, f float64) (int, float64, bool) {
	if f <= tms[0] {
		return 0, 0, false
	}
	if f >= tms[len(tms)-1] {
		return len(tms) - 1, 0, false
	}
	for j := 1; j < len(tms); j++ {
		if tms[j] >= f {
			a, b := tms[j-1], tms[j]
			return j, (f - a) / math.Max(1e-9, b-a), true
		}
	}
	return len(tms) - 1, 0, false
}

// RotAt / PosAt: the key at frame f (slerp / lerp between keys; held before the first and after the last).
func RotAt(t *Track, f float64) [4]float64 {
	j, u, mid := seg(t.RT, f)
	if !mid {
		return t.Rot[j]
	}
	return slerp(t.Rot[j-1], t.Rot[j], u)
}

func PosAt(t *Track, f float64) [3]float64 {
	j, u, mid := seg(t.PT, f)
	if !mid {
		return t.Pos[j]
	}
	a, b := t.Pos[j-1], t.Pos[j]
	return [3]float64{a[0] + (b[0]-a[0])*u, a[1] + (b[1]-a[1])*u, a[2] + (b[2]-a[2])*u}
}

// Apply sets a local matrix's rotation and/or translation from a track at frame f.
func Apply(L M4, t *Track, f float64) M4 {
	if len(t.Rot) > 0 {
		R := QMat(RotAt(t, f), [3]float64{})
		for r := 0; r < 3; r++ {
			for c := 0; c < 3; c++ {
				L[r*4+c] = R[r*4+c]
			}
		}
	}
	if len(t.Pos) > 0 {
		p := PosAt(t, f)
		L[3], L[7], L[11] = p[0], p[1], p[2]
	}
	return L
}

/* ---------------- skeletons and weights ---------------- */

type Bone struct {
	Parent int
	QW     [4]float64
	TW     [3]float64
	Name   string
}

// Bones: the IVO skeleton chunk (0xC2011111) of a .skin / .chr: world bind pose per bone, names after the table.
func Bones(skin []byte) (out []Bone, err error) {
	defer func() {
		if r := recover(); r != nil {
			out, err = nil, errors.New("anim: damaged skeleton")
		}
	}()
	if len(skin) < 16 || string(skin[:4]) != "#ivo" {
		return nil, errors.New("anim: not an IVO file")
	}
	n, off := int(u32(skin, 8)), int(u32(skin, 12))
	o := -1
	for i := 0; i < n; i++ {
		if u32(skin, off+i*16) == 0xC2011111 {
			o = int(u32(skin, off+i*16+8))
		}
	}
	if o < 0 {
		return nil, errors.New("anim: no skeleton")
	}
	nb := int(u32(skin, o))
	p := o + 4
	for i := 0; i < nb; i++ {
		b := Bone{Parent: int(int32(u32(skin, p+8)))}
		for k := 0; k < 4; k++ {
			b.QW[k] = f32(skin, p+40+4*k)
		}
		for k := 0; k < 3; k++ {
			b.TW[k] = f32(skin, p+56+4*k)
		}
		out = append(out, b)
		p += 68
	}
	names := bytes.Split(skin[p:min(p+8192, len(skin))], []byte{0})
	for i := range out {
		if i < len(names) {
			out[i].Name = string(names[i])
		}
	}
	return out, nil
}

// Weights: per vertex up to 8 bone indices and weights (0x677C7B23: 4 x u16 + 4 x u8; 0x6ECA3708: 8 x u16 + 8 x u8).
func Weights(skinm []byte, nv int) (idx [][8]int, w [][8]float64) {
	put := func(p, stride, k int) {
		idx, w = make([][8]int, nv), make([][8]float64, nv)
		for v := 0; v < nv; v++ {
			r := p + 8 + v*stride
			for j := 0; j < k; j++ {
				idx[v][j] = u16(skinm, r+2*j)
				w[v][j] = float64(skinm[r+2*k+j]) / 255
			}
		}
	}
	if nv < 0 {
		return nil, nil
	}
	tag := func(t uint32) []byte { b := make([]byte, 4); binary.LittleEndian.PutUint32(b, t); return b }
	if p := bytes.Index(skinm, tag(0x677C7B23)); p >= 0 && p+8 <= len(skinm) && u32(skinm, p+4) == 12 && p+8+nv*12 <= len(skinm) {
		put(p, 12, 4)
		return
	}
	for p := 0; ; p += 4 {
		q := bytes.Index(skinm[p:], tag(0x6ECA3708))
		if q < 0 {
			return nil, nil
		}
		p += q
		if p+8 <= len(skinm) && u32(skinm, p+4) == 24 && p+8+nv*24 <= len(skinm) {
			put(p, 24, 8)
			return
		}
	}
}

// Rig: a skeleton posed by tracks (skinpose.py's Rig).
type Rig struct {
	B   []Bone
	Wb  []M4 // world bind
	Lb  []M4 // local bind
	byh map[uint32]int
}

func NewRig(skin []byte) (*Rig, error) {
	B, err := Bones(skin)
	if err != nil {
		return nil, err
	}
	r := &Rig{B: B, byh: map[uint32]int{}}
	for _, b := range B {
		r.Wb = append(r.Wb, QMat(b.QW, b.TW))
	}
	for i, b := range B {
		if b.Parent >= 0 && b.Parent < i { // as World: a parent listed after its child counts as none
			r.Lb = append(r.Lb, Mul(Inv(r.Wb[b.Parent]), r.Wb[i]))
		} else {
			r.Lb = append(r.Lb, r.Wb[i])
		}
	}
	for i, b := range B {
		for _, h := range []uint32{crc(strings.ToLower(b.Name)), crc(b.Name)} {
			if _, ok := r.byh[h]; !ok {
				r.byh[h] = i
			}
		}
	}
	return r, nil
}

// Tracks keyed by bone index
func (r *Rig) Tracks(clip map[uint32]*Track) map[int]*Track {
	out := map[int]*Track{}
	for h, t := range clip {
		if i, ok := r.byh[h]; ok {
			out[i] = t
		}
	}
	return out
}

func (r *Rig) World(tr map[int]*Track, f float64) []M4 {
	W := make([]M4, len(r.B))
	for i, b := range r.B {
		L := r.Lb[i]
		if t := tr[i]; t != nil {
			L = Apply(L, t, f)
		}
		if b.Parent >= 0 && b.Parent < i {
			W[i] = Mul(W[b.Parent], L)
		} else {
			W[i] = L
		}
	}
	return W
}

// SkinMats: per bone S = W_posed · W_bind⁻¹
func (r *Rig) SkinMats(tr map[int]*Track, f float64) []M4 {
	W := r.World(tr, f)
	out := make([]M4, len(W))
	for i := range W {
		out[i] = Mul(W[i], Inv(r.Wb[i]))
	}
	return out
}

// Skin: linear-blend skinning of positions
func Skin(S []M4, pos [][3]float32, idx [][8]int, w [][8]float64) [][3]float64 {
	out := make([][3]float64, len(pos))
	for v, p := range pos {
		var o [3]float64
		for k := 0; k < 8; k++ {
			if w[v][k] == 0 {
				continue
			}
			b := idx[v][k]
			if b >= len(S) {
				b = len(S) - 1
			}
			if b < 0 {
				continue // no skin matrices at all
			}
			M := S[b]
			for r := 0; r < 3; r++ {
				o[r] += w[v][k] * (M[r*4]*float64(p[0]) + M[r*4+1]*float64(p[1]) + M[r*4+2]*float64(p[2]) + M[r*4+3])
			}
		}
		out[v] = o
	}
	return out
}

func crc(s string) uint32 { return crc32.ChecksumIEEE([]byte(s)) }

// CRC: the bone-name hash the databases key tracks by.
func CRC(s string) uint32 { return crc(s) }

// Reverse: the track played backwards over [0, end] (a clip the Mannequin runs at speed -1). Keys hold before the first
// and after the last, as forwards.
func Reverse(t *Track, end float64) *Track {
	r := &Track{}
	for i := len(t.RT) - 1; i >= 0; i-- {
		r.RT = append(r.RT, end-t.RT[i])
		r.Rot = append(r.Rot, t.Rot[i])
	}
	for i := len(t.PT) - 1; i >= 0; i-- {
		r.PT = append(r.PT, end-t.PT[i])
		r.Pos = append(r.Pos, t.Pos[i])
	}
	return r
}

// WorldAdd: the rig posed by a base clip at frame fb with an additive clip at frame fa on top (the game's "_add"
// clips: draw / holster, which store each bone's turn relative to the stance). Rotations only, like the poses.
// addFirst: the additive turn is applied before the base's (parent side) rather than after.
func (r *Rig) WorldAdd(base, add map[int]*Track, fb, fa float64, addFirst bool) []M4 {
	W := make([]M4, len(r.B))
	for i, b := range r.B {
		L := r.Lb[i]
		if t := base[i]; t != nil && len(t.Rot) > 0 {
			L = Apply(L, &Track{Rot: t.Rot, RT: t.RT}, fb)
		}
		if t := add[i]; t != nil && len(t.Rot) > 0 {
			A := QMat(RotAt(t, fa), [3]float64{})
			var R M4
			if addFirst {
				R = Mul(A, rot3(L))
			} else {
				R = Mul(rot3(L), A)
			}
			for rr := 0; rr < 3; rr++ {
				for c := 0; c < 3; c++ {
					L[rr*4+c] = R[rr*4+c]
				}
			}
		}
		if b.Parent >= 0 && b.Parent < i {
			W[i] = Mul(W[b.Parent], L)
		} else {
			W[i] = L
		}
	}
	return W
}

func rot3(L M4) M4 {
	R := Ident()
	for r := 0; r < 3; r++ {
		for c := 0; c < 3; c++ {
			R[r*4+c] = L[r*4+c]
		}
	}
	return R
}
