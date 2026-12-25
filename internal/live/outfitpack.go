package live

// The armour pack (Interlink Portable without the game, KinaImma 12-24: "1:1 as much as possible"). Interlink's On foot
// figure asks for armour pieces in the game's poses (<id>@aim, @draw-aim.3, @shoulder~<gun> …), and Ether Link builds
// each one from the game files. A Portable user who only has a cache file has no game files, and every pose baked
// would be about 25 copies of 260 MB. So the pack keeps each piece once, at rest, with what bends it (its bones and
// skin weights), and a small table of the poses (each bone's world matrix in every pose, male and female). Portable
// poses the piece with the same code Ether Link uses (outfitPosed / outfitStandPose / the attach helpers).

import (
	"bytes"
	"compress/gzip"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"sort"
	"strings"

	"sccompanion/internal/anim"
	"sccompanion/internal/ivo"
)

// OutfitRest: one armour model at rest (the skin's bind pose; a backpack already placed on the back)
type OutfitRest struct {
	Pos    [][3]float32
	UV     [][2]float32 // Ether Link only (textures); the pack leaves them out
	Col    [][4]uint8
	Idx    []uint32
	Groups [][3]int    // first, count, material
	Bones  []anim.Bone // nil: a rigid model (it stays as it is in every pose)
	K      int         // influences per vertex kept in the pack (4 or 8)
	BI     [][8]int
	BW     [][8]uint8 // the file's own 8-bit weights (anim.Weights gives them /255)
}

func (r *OutfitRest) weights() [][8]float64 {
	if r.BW == nil {
		return nil
	}
	w := make([][8]float64, len(r.BW))
	for v, x := range r.BW {
		for k := 0; k < 8; k++ {
			w[v][k] = float64(x[k]) / 255
		}
	}
	return w
}

type restInfo struct {
	file         string
	female, pack bool
}

// outfitRest reads a model at rest. R, t: where a backpack goes (packed true).
func (s *Source) outfitRest(file string, female, pack bool) (r *OutfitRest, R m3, t [3]float64, packed bool) {
	b, bm := s.read(file), s.read(file+"m")
	if b == nil || bm == nil {
		return nil, R, t, false
	}
	ms, err := ivo.ReadMesh(bm)
	if err != nil {
		return nil, R, t, false
	}
	idx := append([]uint32(nil), ms.Idx...)
	for _, sb := range ms.Subs { // sub-mesh indices local to the sub-mesh's first vertex
		if sb.Count == 0 || sb.First+sb.Count > len(idx) {
			continue
		}
		ii := idx[sb.First : sb.First+sb.Count]
		lo, hi := ii[0], ii[0]
		for _, v := range ii {
			lo, hi = min(lo, v), max(hi, v)
		}
		if int(hi) < sb.FirstVertex || int(lo) < sb.FirstVertex {
			d := uint32(sb.FirstVertex) - lo
			for i := range ii {
				ii[i] += d
			}
		}
	}
	pos := ms.Pos
	if pack {
		if R, t, packed = s.outfitPackPlace(female); packed {
			pos = make([][3]float32, len(ms.Pos))
			for i, p := range ms.Pos {
				v := m3v(R, [3]float64{float64(p[0]), float64(p[1]), float64(p[2])})
				pos[i] = [3]float32{float32(v[0] + t[0]), float32(v[1] + t[1]), float32(v[2] + t[2])}
			}
		}
	}
	r = &OutfitRest{Pos: pos, UV: ms.UV, Col: ms.Col, Idx: idx}
	for _, sb := range ms.Subs {
		r.Groups = append(r.Groups, [3]int{sb.First, sb.Count, sb.Mat})
	}
	if strings.HasSuffix(strings.ToLower(file), ".skin") {
		if B, err := anim.Bones(b); err == nil && len(B) > 0 {
			if bi, bw := anim.Weights(bm, ms.NV); bi != nil {
				r.Bones, r.BI, r.K = B, bi, 4
				r.BW = make([][8]uint8, len(bw))
				for v, x := range bw {
					for k := 0; k < 8; k++ {
						r.BW[v][k] = uint8(math.Round(x[k] * 255))
						if k >= 4 && x[k] != 0 {
							r.K = 8
						}
					}
				}
			}
		}
	}
	return r, R, t, packed
}

// attachOf: a piece's attach helpers (its skeleton's *_attach* bones) where they are in a pose: world = S · bind
func attachOf(B []anim.Bone, S []anim.M4) map[string]any {
	at := map[string]any{}
	for j, b := range B {
		n := strings.ToLower(b.Name)
		if j >= len(S) || !strings.Contains(n, "attach") || strings.Contains(n, "finger") {
			continue
		}
		w := anim.Mul(S[j], anim.QMat(b.QW, b.TW))
		r := make([]float64, 16)
		for i, v := range w {
			r[i] = math.Round(v*1e5) / 1e5
		}
		at[b.Name] = r
	}
	return at
}

// poseRest bends a piece at rest into a pose (PW nil: the standing pose from ref). Rigid pieces stay.
func poseRest(r *OutfitRest, PW map[string]anim.M4, ref map[string][3]float64) ([][3]float32, map[string]any) {
	if r.Bones == nil {
		return r.Pos, nil
	}
	var pos [][3]float32
	var S []anim.M4
	if PW != nil {
		pos, S = outfitPosed(r.Bones, PW, r.Pos, r.BI, r.weights())
	} else {
		pos, S = outfitStandPose(r.Bones, ref, r.Pos, r.BI, r.weights())
	}
	return pos, attachOf(r.Bones, S)
}

// OutfitRestOf: piece id's document (as Ether Link builds it, unposed) and its model at rest, for the pack
func (s *Source) OutfitRestOf(id string) (doc []byte, mesh string, r *OutfitRest, err error) {
	if strings.Contains(id, "@") {
		return nil, "", nil, errors.New("the pack keeps pieces unposed")
	}
	f, err := s.Outfit(id)
	if err != nil {
		return nil, "", nil, err
	}
	if len(f.Meshes) != 1 {
		return nil, "", nil, fmt.Errorf("%s: %d meshes", id, len(f.Meshes))
	}
	mesh = f.Meshes[0]
	s.mu.Lock()
	ri, ok := s.orest[mesh]
	s.mu.Unlock()
	if !ok {
		return nil, "", nil, fmt.Errorf("%s: no model", id)
	}
	s.mu.Lock()
	r, _, _, _ = s.outfitRest(ri.file, ri.female, ri.pack)
	s.mu.Unlock()
	if r == nil {
		return nil, "", nil, fmt.Errorf("%s: no model", id)
	}
	return f.Doc, mesh, r, nil
}

// PoseTable: each bone's world matrix in each pose ("<pose>/m", "<pose>/f"), and the bind joints the standing pose
// aims from ("m", "f")
type PoseTable struct {
	W map[string]map[string]anim.M4    `json:"w"`
	R map[string]map[string][3]float64 `json:"r"`
}

func (pt *PoseTable) world(female bool, pose string) map[string]anim.M4 {
	if pt == nil || pose == "" {
		return nil
	}
	k := pose + "/m"
	if female {
		k = pose + "/f"
	}
	return pt.W[k]
}

func (pt *PoseTable) ref(female bool) map[string][3]float64 {
	if pt == nil {
		return nil
	}
	if female {
		return pt.R["f"]
	}
	return pt.R["m"]
}

// OutfitPoseNames: every pose a piece can be asked for: the stances, their draw frames, and for the stances that grip
// a gun (shoulder, hmg) each of the given gun classes
func OutfitPoseNames(gripGuns []string) []string {
	var out []string
	for p := range outfitPoses {
		out = append(out, p)
	}
	for st := range drawClips {
		for k := 0; k < DrawFrames; k++ {
			out = append(out, fmt.Sprintf("draw-%s.%d", st, k))
		}
	}
	for st := range gripStances {
		for _, cls := range gripGuns {
			cls = strings.ToLower(cls)
			if !gripClassRe.MatchString(cls) {
				continue
			}
			out = append(out, st+"~"+cls)
			if _, ok := drawClips[st]; ok {
				for k := 0; k < DrawFrames; k++ {
					out = append(out, fmt.Sprintf("draw-%s~%s.%d", st, cls, k))
				}
			}
		}
	}
	sort.Strings(out)
	return out
}

// OutfitPoseTable builds the table for the given poses (OutfitPoseNames)
func (s *Source) OutfitPoseTable(poses []string) *PoseTable {
	s.mu.Lock()
	defer s.mu.Unlock()
	pt := &PoseTable{W: map[string]map[string]anim.M4{}, R: map[string]map[string][3]float64{}}
	for _, f := range []bool{false, true} {
		sx := "m"
		if f {
			sx = "f"
		}
		if ref := s.outfitRef(f); len(ref) > 0 {
			pt.R[sx] = ref
		}
		for _, p := range poses {
			if PW := s.outfitPoseWorld(f, p); len(PW) > 0 {
				pt.W[p+"/"+sx] = PW
			}
		}
	}
	return pt
}

// PosedFromPack: what Ether Link's Outfit(whole) gives (its document and its one mesh), from the pack: the piece's
// unposed document, its model at rest and the pose table
func PosedFromPack(whole string, tplGz []byte, r *OutfitRest, pt *PoseTable) (docGz []byte, mesh string, meshGz []byte, err error) {
	id, pose, _ := strings.Cut(whole, "@")
	if pose != "" && !IsPose(pose) {
		return nil, "", nil, fmt.Errorf("no pose %s", pose)
	}
	female := strings.HasSuffix(id, "__f")
	var doc map[string]any
	if err := json.Unmarshal(gunzipB(tplGz), &doc); err != nil {
		return nil, "", nil, err
	}
	key, _ := doc["mesh"].(string)
	if key == "" || strings.Contains(key, "@") {
		return nil, "", nil, errors.New("not an unposed piece")
	}
	mesh = key
	if pose != "" {
		mesh += "@" + pose
	}
	// a pose the game has no clip for (the female pistol draw, for one) is the standing pose, as Ether Link builds it
	PW := pt.world(female, pose)
	pos, at := poseRest(r, PW, pt.ref(female))
	st := &ivo.Static{Pos: pos, Col: make([][4]uint8, len(pos)), Idx: r.Idx}
	doc["id"], doc["mesh"] = whole, mesh
	if r.Bones != nil {
		if len(at) > 0 {
			doc["attach"] = at
		} else {
			delete(doc, "attach")
		}
	}
	if PW != nil && (id == "m_body" || id == "f_body__f") { // where the hands' weapon bones are in the pose
		bones := map[string]any{}
		for n, w := range PW {
			ln := strings.ToLower(n)
			if strings.Contains(ln, "weapon") || strings.Contains(ln, "hand") && !strings.Contains(ln, "finger") {
				bones[n] = w[:]
			}
		}
		doc["bones"] = bones
	}
	j, _ := json.Marshal(doc)
	return gz(j), mesh, em3c(st, nil), nil
}

func gunzipB(b []byte) []byte {
	if len(b) < 2 || b[0] != 0x1f || b[1] != 0x8b {
		return b
	}
	zr, err := gzip.NewReader(bytes.NewReader(b))
	if err != nil {
		return nil
	}
	o, _ := io.ReadAll(zr)
	return o
}

// RestEM3C: the model at rest as an EM3C mesh (gzipped), for clustering it like Portable's ships
func RestEM3C(r *OutfitRest) []byte {
	return em3c(&ivo.Static{Pos: r.Pos, Col: make([][4]uint8, len(r.Pos)), Idx: r.Idx}, nil)
}

/* ---------------- the pack's file format ---------------- */

// EncodeRest: "EOR3", counts, groups, indices (16 or 32 bit), positions (16-bit across the model's box), then the bones
// and the weights column by column, bone indices 8-bit when they fit. The UVs and vertex colours stay out (holograms
// draw without them).
func EncodeRest(r *OutfitRest) []byte {
	var buf bytes.Buffer
	le := binary.LittleEndian
	w := func(v any) { _ = binary.Write(&buf, le, v) }
	nv, ni := len(r.Pos), len(r.Idx)
	buf.WriteString("EOR3")
	k := r.K
	if r.Bones == nil {
		k = 0
	}
	wide := false // bone indices over 255
	for v := 0; v < nv && k > 0; v++ {
		for j := 0; j < k; j++ {
			wide = wide || r.BI[v][j] > 255
		}
	}
	flags := uint8(k)
	if wide {
		flags |= 0x80
	}
	w(uint32(nv))
	w(uint32(ni))
	w(uint32(len(r.Groups)))
	w(uint32(len(r.Bones)))
	w(flags)
	for _, g := range r.Groups {
		w([3]int32{int32(g[0]), int32(g[1]), int32(g[2])})
	}
	if nv < 65536 {
		ix := make([]uint16, ni)
		for i, v := range r.Idx {
			ix[i] = uint16(v)
		}
		w(ix)
	} else {
		w(r.Idx)
	}
	// positions as Ether Link's meshes keep them: 16 bits per axis across the model's box (within 0.05 mm on armour)
	var lo, hi [3]float32
	for a := 0; a < 3; a++ {
		lo[a], hi[a] = float32(math.Inf(1)), float32(math.Inf(-1))
	}
	for _, p := range r.Pos {
		for a := 0; a < 3; a++ {
			lo[a], hi[a] = min(lo[a], p[a]), max(hi[a], p[a])
		}
	}
	if nv == 0 {
		lo, hi = [3]float32{}, [3]float32{}
	}
	w(lo)
	w(hi)
	q := make([]int16, nv*3)
	for i, p := range r.Pos {
		for a := 0; a < 3; a++ {
			span := max(hi[a]-lo[a], 1e-6)
			q[i*3+a] = int16(math.RoundToEven(float64((p[a]-lo[a])/span*65535 - 32768)))
		}
	}
	w(q)
	for _, b := range r.Bones {
		w(int32(b.Parent))
		w(b.QW)
		w(b.TW)
		w(uint16(len(b.Name)))
		buf.WriteString(b.Name)
	}
	if k > 0 { // column by column: every vertex's first influence, then every second …
		for j := 0; j < k; j++ {
			for v := 0; v < nv; v++ {
				if wide {
					w(uint16(r.BI[v][j]))
				} else {
					buf.WriteByte(byte(r.BI[v][j]))
				}
			}
		}
		for j := 0; j < k; j++ {
			for v := 0; v < nv; v++ {
				buf.WriteByte(r.BW[v][j])
			}
		}
	}
	var o bytes.Buffer
	zw, _ := gzip.NewWriterLevel(&o, gzip.DefaultCompression)
	_, _ = zw.Write(buf.Bytes())
	_ = zw.Close()
	return o.Bytes()
}

// DecodeRest reads EncodeRest's bytes (gzipped or not)
func DecodeRest(b []byte) (*OutfitRest, error) {
	b = gunzipB(b)
	bad := errors.New("not an armour rest model")
	if len(b) < 21 || string(b[:4]) != "EOR3" {
		return nil, bad
	}
	le := binary.LittleEndian
	nv, ni, ng, nb := int(le.Uint32(b[4:])), int(le.Uint32(b[8:])), int(le.Uint32(b[12:])), int(le.Uint32(b[16:]))
	k, wide := int(b[20]&0x7f), b[20]&0x80 != 0
	if nv < 0 || ni < 0 || ng < 0 || nb < 0 || nv > 1<<24 || ni > 1<<26 || ng > 1<<16 || nb > 1<<12 || (k != 0 && k != 4 && k != 8) {
		return nil, bad
	}
	p := 21
	need := func(n int) bool { return n >= 0 && p+n <= len(b) }
	r := &OutfitRest{K: k}
	if !need(ng * 12) {
		return nil, bad
	}
	for i := 0; i < ng; i++ {
		r.Groups = append(r.Groups, [3]int{int(int32(le.Uint32(b[p:]))), int(int32(le.Uint32(b[p+4:]))), int(int32(le.Uint32(b[p+8:])))})
		p += 12
	}
	r.Idx = make([]uint32, ni)
	if nv < 65536 {
		if !need(ni * 2) {
			return nil, bad
		}
		for i := range r.Idx {
			r.Idx[i] = uint32(le.Uint16(b[p+i*2:]))
		}
		p += ni * 2
	} else {
		if !need(ni * 4) {
			return nil, bad
		}
		for i := range r.Idx {
			r.Idx[i] = le.Uint32(b[p+i*4:])
		}
		p += ni * 4
	}
	for _, v := range r.Idx {
		if int(v) >= nv {
			return nil, bad
		}
	}
	if !need(24 + nv*6) {
		return nil, bad
	}
	var lo, hi [3]float32
	for a := 0; a < 3; a++ {
		lo[a] = math.Float32frombits(le.Uint32(b[p+a*4:]))
		hi[a] = math.Float32frombits(le.Uint32(b[p+12+a*4:]))
	}
	p += 24
	r.Pos = make([][3]float32, nv)
	for i := range r.Pos {
		for a := 0; a < 3; a++ {
			x := float32(int16(le.Uint16(b[p+(i*3+a)*2:])))
			r.Pos[i][a] = lo[a] + (x+32768)/65535*max(hi[a]-lo[a], 1e-6)
		}
	}
	p += nv * 6
	for i := 0; i < nb; i++ {
		if !need(4 + 56 + 2) {
			return nil, bad
		}
		var bo anim.Bone
		bo.Parent = int(int32(le.Uint32(b[p:])))
		p += 4
		for j := 0; j < 4; j++ {
			bo.QW[j] = math.Float64frombits(le.Uint64(b[p:]))
			p += 8
		}
		for j := 0; j < 3; j++ {
			bo.TW[j] = math.Float64frombits(le.Uint64(b[p:]))
			p += 8
		}
		n := int(le.Uint16(b[p:]))
		p += 2
		if !need(n) {
			return nil, bad
		}
		bo.Name = string(b[p : p+n])
		p += n
		r.Bones = append(r.Bones, bo)
	}
	if k > 0 {
		isz := 1
		if wide {
			isz = 2
		}
		if nb == 0 || !need(nv*k*(isz+1)) {
			return nil, bad
		}
		r.BI, r.BW = make([][8]int, nv), make([][8]uint8, nv)
		for j := 0; j < k; j++ {
			for v := 0; v < nv; v++ {
				if wide {
					r.BI[v][j] = int(le.Uint16(b[p+(j*nv+v)*2:]))
				} else {
					r.BI[v][j] = int(b[p+j*nv+v])
				}
				r.BW[v][j] = b[p+nv*k*isz+j*nv+v]
			}
		}
	} else {
		r.Bones = nil
	}
	return r, nil
}
