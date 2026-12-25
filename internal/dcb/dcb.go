// Package dcb reads Star Citizen's DataCore (Game2.dcb, v6/v8) into plain Go values (map[string]any), matching
// SCUnpacked/tools/dcb.py field for field. Read-only. Layout notes from StarBreaker (MIT) via our Python reader.
package dcb

import (
	"bytes"
	"encoding/binary"
	"fmt"
	"math"
	"sync"
)

const (
	tBool = iota + 1
	tI8
	tI16
	tI32
	tI64
	tU8
	tU16
	tU32
	tU64
	tStr
	tF32
	tF64
	tLoc
	tGUID
	tEnum
	tClass
	tStrong = 0x110
	tWeak   = 0x210
	tRef    = 0x310
)

var inline = map[int]int{tBool: 1, tI8: 1, tU8: 1, tI16: 2, tU16: 2, tI32: 4, tU32: 4, tEnum: 4, tI64: 8, tU64: 8, tF32: 4, tF64: 8, tStr: 4, tLoc: 4, tGUID: 16, tStrong: 8, tWeak: 8, tRef: 20}
var elemSize = map[int]int{tBool: 1, tI8: 1, tI16: 2, tI32: 4, tI64: 8, tU8: 1, tU16: 2, tU32: 4, tU64: 8, tF32: 4, tF64: 8}

type structDef struct {
	name, parent int32
	count, first uint16
	size         uint32
}
type propDef struct {
	name               int32
	si, dt, conv, _pad uint16
}
type Record struct {
	Name, File int32
	Struct     int
	GUID       string
	Inst       int
}

type DB struct {
	d                                              []byte
	Version                                        uint32
	structs                                        []structDef
	props                                          []propDef
	Records                                        []Record
	arrBase                                        map[int]int
	oSid, oLoc, oEnum, oGUID, oStrong, oWeak, oRef int
	t1, t2, inst                                   int
	ioff                                           []int
	SName                                          []string
	ByGUID                                         map[string]int
	ByName                                         map[string]int
	propCache                                      map[int][]flatProp
	cacheMu                                        sync.Mutex  // propCache: records are read from several goroutines
	pool                                           map[int]int // array element type -> how many elements its pool holds
	icount                                         []int       // struct -> how many instances it has
}

type flatProp struct {
	name     string
	dt, conv int
	si       int
}

func i32(d []byte, o int) int32  { return int32(binary.LittleEndian.Uint32(d[o:])) }
func u32(d []byte, o int) uint32 { return binary.LittleEndian.Uint32(d[o:]) }
func u16(d []byte, o int) uint16 { return binary.LittleEndian.Uint16(d[o:]) }

func GUIDString(x []byte) string {
	return fmt.Sprintf("%02x%02x%02x%02x-%02x%02x-%02x%02x-%02x%02x-%02x%02x%02x%02x%02x%02x", x[7], x[6], x[5], x[4], x[3], x[2], x[1], x[0], x[15], x[14], x[13], x[12], x[11], x[10], x[9], x[8])
}

func Open(d []byte) (*DB, error) {
	if len(d) < 120 {
		return nil, fmt.Errorf("dcb: too short")
	}
	db := &DB{d: d, Version: u32(d, 4)}
	// the layouts known here: another version may move the counts below, so it is not read at all (stress test 12-20)
	if db.Version != 6 && db.Version != 8 {
		return nil, fmt.Errorf("dcb: version %d not supported", db.Version)
	}
	h := make([]int, 26)
	for i := range h {
		h[i] = int(i32(d, 16+4*i))
	}
	ns, npr, ne, ndm, nr, nb, ni8, ni16, ni32, ni64, nu8, nu16, nu32, nu64, nf32, nf64, ng, nsid, nloc, nenum, nstrong, nweak, nref, neo := h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], h[8], h[9], h[10], h[11], h[12], h[13], h[14], h[15], h[16], h[17], h[18], h[19], h[20], h[21], h[22], h[23]
	tl1, tl2 := int(u32(d, 112)), int(u32(d, 116))
	rs := 32
	if db.Version >= 8 {
		rs = 36
	}
	// every table must fit in the file before anything is sized from its count
	for _, c := range append(h[:24:24], tl1, tl2) {
		if c < 0 || c > len(d) {
			return nil, fmt.Errorf("dcb: bad table count %d", c)
		}
	}
	need := 120 + ns*16 + npr*12 + ne*8 + ndm*8 + nr*rs + ni8 + ni16*2 + ni32*4 + ni64*8 + nu8 + nu16*2 + nu32*4 + nu64*8 +
		nb + nf32*4 + nf64*8 + ng*16 + nsid*4 + nloc*4 + nenum*4 + nstrong*8 + nweak*8 + nref*20 + neo*4 + tl1 + tl2
	if need > len(d) {
		return nil, fmt.Errorf("dcb: tables need %d bytes, the file has %d", need, len(d))
	}
	o := 120
	db.structs = make([]structDef, ns)
	for i := range db.structs {
		p := o + i*16
		db.structs[i] = structDef{i32(d, p), i32(d, p+4), u16(d, p+8), u16(d, p+10), u32(d, p+12)}
	}
	o += ns * 16
	db.props = make([]propDef, npr)
	for i := range db.props {
		p := o + i*12
		db.props[i] = propDef{i32(d, p), u16(d, p+4), u16(d, p+6), u16(d, p+8), u16(d, p+10)}
	}
	o += npr * 12
	o += ne * 8
	maps := make([][2]int, ndm)
	for i := range maps {
		maps[i] = [2]int{int(u32(d, o+i*8)), int(i32(d, o+i*8+4))}
	}
	o += ndm * 8
	db.Records = make([]Record, nr)
	for i := range db.Records {
		p := o + i*rs
		var r Record
		var g int
		if rs == 36 {
			r.Name, r.File, r.Struct, g = i32(d, p), i32(d, p+4), int(i32(d, p+12)), p+16
		} else {
			r.Name, r.File, r.Struct, g = i32(d, p), i32(d, p+4), int(i32(d, p+8)), p+12
		}
		r.GUID = GUIDString(d[g : g+16])
		r.Inst = int(u16(d, g+16))
		db.Records[i] = r
	}
	o += nr * rs
	arr := func(count, size int) int { s := o; o += count * size; return s }
	oi8, oi16, oi32, oi64 := arr(ni8, 1), arr(ni16, 2), arr(ni32, 4), arr(ni64, 8)
	ou8, ou16, ou32, ou64 := arr(nu8, 1), arr(nu16, 2), arr(nu32, 4), arr(nu64, 8)
	obool, of32, of64 := arr(nb, 1), arr(nf32, 4), arr(nf64, 8)
	db.oGUID, db.oSid, db.oLoc, db.oEnum = arr(ng, 16), arr(nsid, 4), arr(nloc, 4), arr(nenum, 4)
	db.oStrong, db.oWeak, db.oRef = arr(nstrong, 8), arr(nweak, 8), arr(nref, 20)
	arr(neo, 4)
	db.t1, db.t2, db.inst = o, o+tl1, o+tl1+tl2
	db.arrBase = map[int]int{tBool: obool, tI8: oi8, tI16: oi16, tI32: oi32, tI64: oi64, tU8: ou8, tU16: ou16, tU32: ou32, tU64: ou64, tF32: of32, tF64: of64}
	db.pool = map[int]int{tBool: nb, tI8: ni8, tI16: ni16, tI32: ni32, tI64: ni64, tU8: nu8, tU16: nu16, tU32: nu32, tU64: nu64, tF32: nf32, tF64: nf64,
		tStr: nsid, tLoc: nloc, tEnum: nenum, tGUID: ng, tStrong: nstrong, tWeak: nweak, tRef: nref}
	db.ioff = make([]int, ns)
	db.icount = make([]int, ns)
	run := 0
	for _, m := range maps {
		if m[1] < 0 || m[1] >= ns {
			return nil, fmt.Errorf("dcb: data map for struct %d of %d", m[1], ns)
		}
		db.ioff[m[1]] = run
		db.icount[m[1]] = m[0]
		run += m[0] * int(db.structs[m[1]].size)
		if run > len(d)-db.inst {
			return nil, fmt.Errorf("dcb: instances run past the end of the file")
		}
	}
	db.SName = make([]string, ns)
	for i, s := range db.structs {
		db.SName[i] = db.s2(int(s.name))
	}
	db.ByGUID = make(map[string]int, nr)
	db.ByName = make(map[string]int, nr)
	for i, r := range db.Records {
		db.ByGUID[r.GUID] = i
		if _, ok := db.ByName[db.s2(int(r.Name))]; !ok {
			db.ByName[db.s2(int(r.Name))] = i
		}
	}
	db.propCache = map[int][]flatProp{}
	return db, nil
}

func (db *DB) str(base, off int) string {
	if off < 0 || base+off >= len(db.d) {
		return ""
	}
	e := bytes.IndexByte(db.d[base+off:], 0)
	if e < 0 {
		e = len(db.d) - base - off
	}
	return string(db.d[base+off : base+off+e])
}
func (db *DB) s1(off int) string { return db.str(db.t1, off) }
func (db *DB) s2(off int) string { return db.str(db.t2, off) }

// RecordName is the record's full name (e.g. "EntityClassDefinition.AEGS_Gladius").
func (db *DB) RecordName(i int) string { return db.s2(int(db.Records[i].Name)) }

// RecordFile: the record's source file inside the game (libs/foundry/records/…).
func (db *DB) RecordFile(i int) string { return db.s1(int(db.Records[i].File)) }

func (db *DB) propsOf(si int) []flatProp {
	db.cacheMu.Lock()
	defer db.cacheMu.Unlock()
	if p, ok := db.propCache[si]; ok {
		return p
	}
	// parents come from the file: a chain longer than the struct table is a cycle (stress test 12-20)
	var chain []int
	for s := si; s >= 0 && s < len(db.structs) && len(chain) < len(db.structs); s = int(db.structs[s].parent) {
		chain = append(chain, s)
	}
	var out []flatProp
	for i := len(chain) - 1; i >= 0; i-- {
		s := db.structs[chain[i]]
		for p := int(s.first); p < int(s.first)+int(s.count) && p < len(db.props); p++ {
			pd := db.props[p]
			out = append(out, flatProp{db.s2(int(pd.name)), int(pd.dt), int(pd.conv), int(pd.si)})
		}
	}
	db.propCache[si] = out
	return out
}

func (db *DB) num(dt, p int) any {
	d := db.d
	switch dt {
	case tBool:
		return d[p] != 0
	case tI8:
		return int64(int8(d[p]))
	case tU8:
		return int64(d[p])
	case tI16:
		return int64(int16(u16(d, p)))
	case tU16:
		return int64(u16(d, p))
	case tI32:
		return int64(i32(d, p))
	case tU32:
		return int64(u32(d, p))
	case tI64:
		return int64(binary.LittleEndian.Uint64(d[p:]))
	case tU64:
		return binary.LittleEndian.Uint64(d[p:])
	case tF32:
		return float64(math.Float32frombits(u32(d, p)))
	case tF64:
		return math.Float64frombits(binary.LittleEndian.Uint64(d[p:]))
	}
	return nil
}

func (db *DB) ref(p int) any {
	g := GUIDString(db.d[p : p+16])
	if g == "00000000-0000-0000-0000-000000000000" {
		return nil
	}
	name := ""
	if r, ok := db.ByGUID[g]; ok {
		name = db.RecordName(r)
	}
	return map[string]any{"_ref": g, "_name": name}
}

// walk is one Record/Instance read. Struct and pointer indices come from the file, so a damaged one can point back
// into an instance being read or fan out without end (stress test 12-20): an instance already open on the way down at
// the same depth is cut (only inline classes and class arrays lead there, and they don't lower depth: a loop of them
// never ends; a loop through a strong pointer still ends at depth 0, as before), nesting stops at maxNest, and one
// read makes at most maxValues instances and array elements.
type walk struct {
	db   *DB
	left int
	nest int
	open map[[3]int]bool // {struct, offset, depth} of the instances being read
}

const (
	maxNest   = 256
	maxValues = 1 << 20
)

func (db *DB) newWalk() *walk { return &walk{db: db, left: maxValues, open: map[[3]int]bool{}} }

func (db *DB) validStruct(si int) bool { return si >= 0 && si < len(db.structs) }

// validInst: instance ii of struct si exists.
func (db *DB) validInst(si, ii int) bool { return db.validStruct(si) && ii >= 0 && ii < db.icount[si] }

func (w *walk) scalar(dt, p, psi, depth int) any {
	db := w.db
	switch dt {
	case tStr, tLoc, tEnum:
		return db.s1(int(i32(db.d, p)))
	case tGUID:
		return GUIDString(db.d[p : p+16])
	case tClass:
		if !db.validStruct(psi) {
			return nil
		}
		return w.instanceAt(psi, p, depth)
	case tStrong:
		s, i := int(i32(db.d, p)), int(i32(db.d, p+4))
		if s == -1 || !db.validInst(s, i) {
			return nil
		}
		return w.instance(s, i, depth-1)
	case tWeak:
		s, i := int(i32(db.d, p)), int(i32(db.d, p+4))
		if s == -1 || !db.validStruct(s) {
			return nil
		}
		return map[string]any{"_weak": fmt.Sprintf("%s#%d", db.SName[s], i)}
	case tRef:
		return db.ref(p + 4)
	}
	if _, ok := elemSize[dt]; ok {
		return db.num(dt, p)
	}
	return nil
}

func (w *walk) elem(dt, idx, psi, depth int) any {
	db := w.db
	if base, ok := db.arrBase[dt]; ok {
		return db.num(dt, base+idx*elemSize[dt])
	}
	switch dt {
	case tStr:
		return db.s1(int(i32(db.d, db.oSid+idx*4)))
	case tLoc:
		return db.s1(int(i32(db.d, db.oLoc+idx*4)))
	case tEnum:
		return db.s1(int(i32(db.d, db.oEnum+idx*4)))
	case tGUID:
		return GUIDString(db.d[db.oGUID+idx*16:])
	case tClass:
		return w.instance(psi, idx, depth)
	case tStrong:
		s, i := int(i32(db.d, db.oStrong+idx*8)), int(i32(db.d, db.oStrong+idx*8+4))
		if s == -1 || !db.validInst(s, i) {
			return nil
		}
		return w.instance(s, i, depth-1)
	case tWeak:
		s, i := int(i32(db.d, db.oWeak+idx*8)), int(i32(db.d, db.oWeak+idx*8+4))
		if s == -1 || !db.validStruct(s) {
			return nil
		}
		return map[string]any{"_weak": fmt.Sprintf("%s#%d", db.SName[s], i)}
	case tRef:
		return db.ref(db.oRef + idx*20 + 4)
	}
	return nil
}

// arrayOK: elements first..first+cnt-1 of the array's pool exist.
func (w *walk) arrayOK(dt, psi, cnt, first int) bool {
	n, ok := w.db.pool[dt]
	if dt == tClass {
		if !w.db.validStruct(psi) {
			return false
		}
		n, ok = w.db.icount[psi], true
	}
	return ok && cnt >= 0 && first >= 0 && first <= n && cnt <= n-first
}

// Instance reads one struct instance; depth limits how far strong pointers are followed (as dcb.py).
func (db *DB) Instance(si, ii, depth int) map[string]any {
	return db.newWalk().instance(si, ii, depth)
}

func (w *walk) instance(si, ii, depth int) map[string]any {
	db := w.db
	if !db.validInst(si, ii) {
		return map[string]any{"_type": "", "_cut": true}
	}
	if depth < 0 {
		return map[string]any{"_type": db.SName[si], "_cut": true}
	}
	return w.instanceAt(si, db.inst+db.ioff[si]+ii*int(db.structs[si].size), depth)
}

func (w *walk) instanceAt(si, p, depth int) map[string]any {
	db := w.db
	k := [3]int{si, p, depth}
	if depth < 0 || w.open[k] || w.nest >= maxNest || w.left <= 0 {
		return map[string]any{"_type": db.SName[si], "_cut": true}
	}
	w.left--
	w.open[k] = true
	w.nest++
	defer func() { delete(w.open, k); w.nest-- }()
	out := map[string]any{"_type": db.SName[si]}
	for _, fp := range db.propsOf(si) {
		if fp.conv != 0 {
			cnt, first := int(i32(db.d, p)), int(i32(db.d, p+4))
			p += 8
			if !w.arrayOK(fp.dt, fp.si, cnt, first) || cnt > w.left {
				out[fp.name] = nil
				continue
			}
			w.left -= cnt
			a := make([]any, cnt)
			for k := range a {
				a[k] = w.elem(fp.dt, first+k, fp.si, depth)
			}
			out[fp.name] = a
		} else {
			out[fp.name] = w.scalar(fp.dt, p, fp.si, depth)
			if fp.dt == tClass {
				if !db.validStruct(fp.si) {
					break // the rest of the instance can't be placed
				}
				p += int(db.structs[fp.si].size)
			} else {
				p += inline[fp.dt]
			}
		}
	}
	return out
}

// Record reads a whole record (as dcb.py's record()).
func (db *DB) Record(r, depth int) map[string]any {
	rec := db.Records[r]
	v := db.newWalk().instance(rec.Struct, rec.Inst, depth)
	v["_record"] = db.RecordName(r)
	v["_file"] = db.s1(int(rec.File))
	v["_guid"] = rec.GUID
	return v
}
