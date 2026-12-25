// Package zstd is a Zstandard decoder (RFC 8878), written for reading Star Citizen's Data.p4k with Go's standard library
// only. Decompression only, no dictionaries (the p4k uses none).
package zstd

import (
	"encoding/binary"
	"errors"
	"math/bits"
)

var (
	errCorrupt = errors.New("zstd: corrupt input")
	errDict    = errors.New("zstd: dictionaries are not supported")
)

// Decode decompresses every frame in src and appends the result to dst, up to DefaultLimit bytes of output.
func Decode(dst, src []byte) ([]byte, error) { return DecodeLimit(dst, src, DefaultLimit) }

// DefaultLimit: the most output Decode makes (stress test 12-20: a few bytes of RLE blocks can claim gigabytes).
const DefaultLimit = 1 << 30

// ErrTooBig: the frames decode to more than the limit.
var ErrTooBig = errors.New("zstd: output larger than expected")

// blockMax: no block decodes to more than 128 KB (RFC 8878, Block_Maximum_Size).
const blockMax = 128 << 10

// DecodeLimit is Decode that appends at most limit bytes to dst (more is an error, ErrTooBig). Zero bytes after the
// last frame are ignored (encrypted p4k entries are padded with them).
func DecodeLimit(dst, src []byte, limit int) ([]byte, error) {
	if limit < 0 {
		limit = 0
	}
	end := len(dst) + limit
	frames := 0
	for len(src) > 0 {
		if frames > 0 && allZero(src) {
			break
		}
		if len(src) < 4 {
			return nil, errCorrupt
		}
		magic := binary.LittleEndian.Uint32(src)
		if magic&0xFFFFFFF0 == 0x184D2A50 { // skippable frame
			if len(src) < 8 {
				return nil, errCorrupt
			}
			n := int(binary.LittleEndian.Uint32(src[4:]))
			if 8+n > len(src) {
				return nil, errCorrupt
			}
			src = src[8+n:]
			continue
		}
		if magic != 0xFD2FB528 {
			return nil, errCorrupt
		}
		var err error
		var used int
		dst, used, err = decodeFrame(dst, src[4:], end)
		if err != nil {
			return nil, err
		}
		src = src[4+used:]
		frames++
	}
	return dst, nil
}

func allZero(b []byte) bool {
	for _, c := range b {
		if c != 0 {
			return false
		}
	}
	return true
}

type frameState struct {
	reps       [3]int
	huf        *hufTable
	ll, of, ml *fseTable
	start      int // where this frame's output starts in dst (matches may not reach before it)
	end        int // dst may not grow past this length
}

func decodeFrame(dst, src []byte, end int) ([]byte, int, error) {
	if len(src) < 1 {
		return nil, 0, errCorrupt
	}
	fhd := src[0]
	p := 1
	single := fhd&0x20 != 0
	checksum := fhd&0x04 != 0
	dictFlag := fhd & 3
	fcsFlag := fhd >> 6
	if !single {
		p++ // window descriptor
	}
	dictLen := [4]int{0, 1, 2, 4}[dictFlag]
	if dictLen > 0 {
		var id uint32
		for i := 0; i < dictLen; i++ {
			if p+i >= len(src) {
				return nil, 0, errCorrupt
			}
			id |= uint32(src[p+i]) << (8 * i)
		}
		if id != 0 {
			return nil, 0, errDict
		}
		p += dictLen
	}
	fcsLen := [4]int{0, 2, 4, 8}[fcsFlag]
	if fcsFlag == 0 && single {
		fcsLen = 1
	}
	var fcs uint64
	for i := 0; i < fcsLen; i++ {
		if p+i >= len(src) {
			return nil, 0, errCorrupt
		}
		fcs |= uint64(src[p+i]) << (8 * i)
	}
	if fcsLen == 2 {
		fcs += 256
	}
	p += fcsLen
	if fcsLen > 0 && fcs > uint64(end-len(dst)) {
		return nil, 0, ErrTooBig
	}
	// room for the declared size, up to 256 MB (a few bytes can declare a gigabyte; past this, append grows dst as the
	// output really arrives). Not tied to the input size: flat textures really do compress over 1000:1.
	if want := min(int(fcs), 256<<20); fcsLen > 0 && cap(dst)-len(dst) < want {
		nd := make([]byte, len(dst), len(dst)+want)
		copy(nd, dst)
		dst = nd
	}
	st := &frameState{reps: [3]int{1, 4, 8}, start: len(dst), end: end}
	for {
		if p+3 > len(src) {
			return nil, 0, errCorrupt
		}
		h := int(src[p]) | int(src[p+1])<<8 | int(src[p+2])<<16
		p += 3
		last := h&1 != 0
		btype := (h >> 1) & 3
		size := h >> 3
		if size > blockMax {
			return nil, 0, errCorrupt
		}
		if btype < 2 && len(dst)+size > end {
			return nil, 0, ErrTooBig
		}
		switch btype {
		case 0: // raw
			if p+size > len(src) {
				return nil, 0, errCorrupt
			}
			dst = append(dst, src[p:p+size]...)
			p += size
		case 1: // RLE
			if p >= len(src) {
				return nil, 0, errCorrupt
			}
			b := src[p]
			for i := 0; i < size; i++ {
				dst = append(dst, b)
			}
			p++
		case 2:
			if p+size > len(src) {
				return nil, 0, errCorrupt
			}
			var err error
			dst, err = st.block(dst, src[p:p+size])
			if err != nil {
				return nil, 0, err
			}
			p += size
		default:
			return nil, 0, errCorrupt
		}
		if last {
			break
		}
	}
	if checksum {
		p += 4
	}
	if p > len(src) || fcsLen > 0 && uint64(len(dst)-st.start) != fcs {
		return nil, 0, errCorrupt
	}
	return dst, p, nil
}

/* ---------------- bit readers ---------------- */

// forward little-endian bit reader (FSE table headers)
type fwdBits struct {
	b   []byte
	pos int // in bits
}

func (r *fwdBits) peek32() uint32 {
	var v uint64
	byteAt := r.pos >> 3
	for i := 0; i < 5; i++ {
		if byteAt+i < len(r.b) {
			v |= uint64(r.b[byteAt+i]) << (8 * i)
		}
	}
	return uint32(v >> (r.pos & 7))
}

// backward bit reader: zstd's bitstreams are read from the end, the highest set bit of the last byte marks the start.
type revBits struct {
	b   []byte
	pos int // number of unread bits; bit i is (b[i>>3] >> (i&7)) & 1
}

func newRev(b []byte) (*revBits, error) {
	if len(b) == 0 || b[len(b)-1] == 0 {
		return nil, errCorrupt
	}
	hb := bits.Len8(b[len(b)-1]) - 1
	return &revBits{b: b, pos: (len(b)-1)*8 + hb}, nil
}

// get reads n bits (n <= 32); bits before the start of the stream read as zeros.
func (r *revBits) get(n int) uint32 {
	if n == 0 {
		return 0
	}
	v := r.peek(n)
	r.pos -= n
	return v
}

func (r *revBits) peek(n int) uint32 {
	lo := r.pos - n
	var v uint64
	if lo >= 0 {
		// read up to 5 bytes covering [lo, pos)
		byteAt := lo >> 3
		var w uint64
		for i := 0; i < 5 && byteAt+i < len(r.b); i++ {
			w |= uint64(r.b[byteAt+i]) << (8 * i)
		}
		v = (w >> (lo & 7)) & (1<<n - 1)
		return uint32(v)
	}
	// partly before the start: available bits [0, pos) become the high bits
	if r.pos <= 0 {
		return 0
	}
	var w uint64
	for i := 0; i < 5 && i < len(r.b); i++ {
		w |= uint64(r.b[i]) << (8 * i)
	}
	avail := w & (1<<r.pos - 1)
	return uint32(avail << (n - r.pos))
}

/* ---------------- FSE ---------------- */

type fseEntry struct {
	sym     uint8
	nbBits  uint8
	newBase uint16
}

type fseTable struct {
	log int
	t   []fseEntry
}

// readNCount reads an FSE normalized distribution; returns counts and bytes used.
func readNCount(b []byte, maxLog, maxSym int) ([]int16, int, int, error) {
	r := &fwdBits{b: b}
	v := r.peek32()
	acc := int(v&0xF) + 5
	if acc > maxLog {
		return nil, 0, 0, errCorrupt
	}
	r.pos += 4
	remaining := (1 << acc) + 1
	threshold := 1 << acc
	nb := acc + 1
	counts := make([]int16, 0, maxSym+1)
	prev0 := false
	for remaining > 1 && len(counts) <= maxSym {
		if prev0 {
			n0 := len(counts)
			for {
				v = r.peek32()
				if v&3 != 3 {
					break
				}
				n0 += 3
				r.pos += 2
			}
			n0 += int(v & 3)
			r.pos += 2
			for len(counts) < n0 {
				counts = append(counts, 0)
			}
			if len(counts) > maxSym+1 {
				return nil, 0, 0, errCorrupt
			}
			if len(counts) > maxSym {
				break
			}
		}
		v = r.peek32()
		max := (2*threshold - 1) - remaining
		var c int
		if int(v)&(threshold-1) < max {
			c = int(v) & (threshold - 1)
			r.pos += nb - 1
		} else {
			c = int(v) & (2*threshold - 1)
			if c >= threshold {
				c -= max
			}
			r.pos += nb
		}
		c--
		if c < 0 {
			remaining += c
		} else {
			remaining -= c
		}
		counts = append(counts, int16(c))
		prev0 = c == 0
		for remaining < threshold {
			nb--
			threshold >>= 1
		}
		if (r.pos+7)>>3 > len(b)+4 {
			return nil, 0, 0, errCorrupt
		}
	}
	if remaining != 1 {
		return nil, 0, 0, errCorrupt
	}
	used := (r.pos + 7) >> 3
	if used > len(b) {
		return nil, 0, 0, errCorrupt
	}
	return counts, acc, used, nil
}

func buildFSE(counts []int16, acc int) (*fseTable, error) {
	size := 1 << acc
	t := make([]fseEntry, size)
	next := make([]int, len(counts))
	high := size - 1
	for s, c := range counts {
		if c == -1 {
			t[high].sym = uint8(s)
			high--
			next[s] = 1
		} else {
			next[s] = int(c)
		}
	}
	step := (size >> 1) + (size >> 3) + 3
	mask := size - 1
	pos := 0
	for s, c := range counts {
		for i := 0; i < int(c); i++ {
			t[pos].sym = uint8(s)
			pos = (pos + step) & mask
			for pos > high {
				pos = (pos + step) & mask
			}
		}
	}
	if pos != 0 {
		return nil, errCorrupt
	}
	for i := range t {
		s := t[i].sym
		ns := next[s]
		next[s]++
		nb := acc - (bits.Len(uint(ns)) - 1)
		t[i].nbBits = uint8(nb)
		t[i].newBase = uint16((ns << nb) - size)
	}
	return &fseTable{log: acc, t: t}, nil
}

func rleFSE(sym uint8) *fseTable {
	return &fseTable{log: 0, t: []fseEntry{{sym: sym}}}
}

/* ---------------- Huffman ---------------- */

type hufEntry struct {
	sym    uint8
	nbBits uint8
}

type hufTable struct {
	log int
	t   []hufEntry
}

func readHuffman(b []byte) (*hufTable, int, error) {
	if len(b) < 1 {
		return nil, 0, errCorrupt
	}
	hb := int(b[0])
	var weights []uint8
	used := 0
	if hb >= 128 {
		n := hb - 127
		nbytes := (n + 1) / 2
		if 1+nbytes > len(b) {
			return nil, 0, errCorrupt
		}
		for i := 0; i < n; i++ {
			by := b[1+i/2]
			if i%2 == 0 {
				weights = append(weights, by>>4)
			} else {
				weights = append(weights, by&0xF)
			}
		}
		used = 1 + nbytes
	} else {
		if 1+hb > len(b) {
			return nil, 0, errCorrupt
		}
		in := b[1 : 1+hb]
		counts, acc, nc, err := readNCount(in, 6, 255)
		if err != nil {
			return nil, 0, err
		}
		ft, err := buildFSE(counts, acc)
		if err != nil {
			return nil, 0, err
		}
		r, err := newRev(in[nc:])
		if err != nil {
			return nil, 0, err
		}
		s1 := int(r.get(acc))
		s2 := int(r.get(acc))
		for len(weights) < 255 {
			e := ft.t[s1]
			weights = append(weights, e.sym)
			s1 = int(e.newBase) + int(r.get(int(e.nbBits)))
			if r.pos < 0 {
				weights = append(weights, ft.t[s2].sym)
				break
			}
			e = ft.t[s2]
			weights = append(weights, e.sym)
			s2 = int(e.newBase) + int(r.get(int(e.nbBits)))
			if r.pos < 0 {
				weights = append(weights, ft.t[s1].sym)
				break
			}
		}
		used = 1 + hb
	}
	total := 0
	for _, w := range weights {
		if w > 11 {
			return nil, 0, errCorrupt
		}
		if w > 0 {
			total += 1 << (w - 1)
		}
	}
	if total == 0 {
		return nil, 0, errCorrupt
	}
	log := bits.Len(uint(total))
	rest := (1 << log) - total
	if rest&(rest-1) != 0 || log > 11 {
		return nil, 0, errCorrupt
	}
	weights = append(weights, uint8(bits.Len(uint(rest))))
	var rankCount [13]int
	for _, w := range weights {
		rankCount[w]++
	}
	var rankStart [13]int
	next := 0
	for w := 1; w <= log; w++ {
		rankStart[w] = next
		next += rankCount[w] << (w - 1)
	}
	t := make([]hufEntry, 1<<log)
	for s, w := range weights {
		if w == 0 {
			continue
		}
		n := 1 << (w - 1)
		for i := rankStart[w]; i < rankStart[w]+n; i++ {
			t[i] = hufEntry{sym: uint8(s), nbBits: uint8(log + 1 - int(w))}
		}
		rankStart[w] += n
	}
	return &hufTable{log: log, t: t}, used, nil
}

func (h *hufTable) decodeStream(out []byte, in []byte) error {
	r, err := newRev(in)
	if err != nil {
		return err
	}
	for i := range out {
		e := h.t[r.peek(h.log)]
		out[i] = e.sym
		r.pos -= int(e.nbBits)
	}
	if r.pos != 0 {
		return errCorrupt
	}
	return nil
}

/* ---------------- blocks ---------------- */

var (
	llBase  = [36]int{0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 18, 20, 22, 24, 28, 32, 40, 48, 64, 128, 256, 512, 1024, 2048, 4096, 8192, 16384, 32768, 65536}
	llExtra = [36]int{0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 3, 3, 4, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16}
	mlBase  = [53]int{3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 37, 39, 41, 43, 47, 51, 59, 67, 83, 99, 131, 259, 515, 1027, 2051, 4099, 8195, 16387, 32771, 65539}
	mlExtra = [53]int{0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 3, 3, 4, 4, 5, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16}

	llDefault = []int16{4, 3, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 1, 1, 1, 2, 2, 2, 2, 2, 2, 2, 2, 2, 3, 2, 1, 1, 1, 1, 1, -1, -1, -1, -1}
	mlDefault = []int16{1, 4, 3, 2, 2, 2, 2, 2, 2, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, -1, -1, -1, -1, -1, -1, -1}
	ofDefault = []int16{1, 1, 1, 1, 1, 1, 2, 2, 2, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, -1, -1, -1, -1, -1}

	llPre, _ = buildFSE(llDefault, 6)
	mlPre, _ = buildFSE(mlDefault, 6)
	ofPre, _ = buildFSE(ofDefault, 5)
)

func (st *frameState) block(dst, b []byte) ([]byte, error) {
	lits, n, err := st.literals(b)
	if err != nil {
		return nil, err
	}
	// a block's output: at most blockMax, and never past the frame's end (stress test 12-20: sequences can repeat
	// long matches many times over)
	bend := min(len(dst)+blockMax, st.end)
	if len(lits) > bend-len(dst) {
		return nil, ErrTooBig
	}
	b = b[n:]
	if len(b) < 1 {
		return nil, errCorrupt
	}
	nseq := int(b[0])
	p := 1
	switch {
	case nseq == 0:
		return append(dst, lits...), nil
	case nseq < 128:
	case nseq < 255:
		if len(b) < 2 {
			return nil, errCorrupt
		}
		nseq = ((nseq - 128) << 8) + int(b[1])
		p = 2
	default:
		if len(b) < 3 {
			return nil, errCorrupt
		}
		nseq = int(b[1]) + int(b[2])<<8 + 0x7F00
		p = 3
	}
	if p >= len(b) {
		return nil, errCorrupt
	}
	modes := b[p]
	p++
	pick := func(mode byte, cur **fseTable, pre *fseTable, maxLog, maxSym int) error {
		switch mode {
		case 0:
			*cur = pre
		case 1:
			if p >= len(b) {
				return errCorrupt
			}
			*cur = rleFSE(b[p])
			p++
		case 2:
			counts, acc, used, err := readNCount(b[p:], maxLog, maxSym)
			if err != nil {
				return err
			}
			t, err := buildFSE(counts, acc)
			if err != nil {
				return err
			}
			*cur = t
			p += used
		case 3:
			if *cur == nil {
				return errCorrupt
			}
		}
		return nil
	}
	if err := pick(modes>>6, &st.ll, llPre, 9, 35); err != nil {
		return nil, err
	}
	if err := pick((modes>>4)&3, &st.of, ofPre, 8, 31); err != nil {
		return nil, err
	}
	if err := pick((modes>>2)&3, &st.ml, mlPre, 9, 52); err != nil {
		return nil, err
	}
	r, err := newRev(b[p:])
	if err != nil {
		return nil, err
	}
	ll, of, ml := st.ll, st.of, st.ml
	sLL := int(r.get(ll.log))
	sOF := int(r.get(of.log))
	sML := int(r.get(ml.log))
	lp := 0
	for i := 0; i < nseq; i++ {
		ofCode := int(of.t[sOF].sym)
		mlCode := int(ml.t[sML].sym)
		llCode := int(ll.t[sLL].sym)
		if ofCode > 31 || mlCode > 52 || llCode > 35 {
			return nil, errCorrupt
		}
		ofVal := (1 << ofCode) + int(r.get(ofCode))
		mlen := mlBase[mlCode] + int(r.get(mlExtra[mlCode]))
		llen := llBase[llCode] + int(r.get(llExtra[llCode]))
		var off int
		if ofVal > 3 {
			off = ofVal - 3
			st.reps[2], st.reps[1], st.reps[0] = st.reps[1], st.reps[0], off
		} else {
			rc := ofVal
			if llen == 0 {
				rc++
			}
			switch rc {
			case 1:
				off = st.reps[0]
			case 2:
				off = st.reps[1]
				st.reps[1], st.reps[0] = st.reps[0], off
			case 3:
				off = st.reps[2]
				st.reps[2], st.reps[1], st.reps[0] = st.reps[1], st.reps[0], off
			case 4:
				off = st.reps[0] - 1
				st.reps[2], st.reps[1], st.reps[0] = st.reps[1], st.reps[0], off
			}
		}
		if lp+llen > len(lits) {
			return nil, errCorrupt
		}
		if len(dst)+llen+mlen > bend {
			return nil, ErrTooBig
		}
		dst = append(dst, lits[lp:lp+llen]...)
		lp += llen
		from := len(dst) - off
		if off <= 0 || from < st.start {
			return nil, errCorrupt
		}
		if off >= mlen {
			dst = append(dst, dst[from:from+mlen]...)
		} else {
			for k := 0; k < mlen; k++ {
				dst = append(dst, dst[from+k])
			}
		}
		if i != nseq-1 {
			e := ll.t[sLL]
			sLL = int(e.newBase) + int(r.get(int(e.nbBits)))
			e = ml.t[sML]
			sML = int(e.newBase) + int(r.get(int(e.nbBits)))
			e = of.t[sOF]
			sOF = int(e.newBase) + int(r.get(int(e.nbBits)))
		}
	}
	if r.pos != 0 {
		return nil, errCorrupt
	}
	if len(dst)+len(lits)-lp > bend {
		return nil, ErrTooBig
	}
	return append(dst, lits[lp:]...), nil
}

func (st *frameState) literals(b []byte) ([]byte, int, error) {
	if len(b) < 1 {
		return nil, 0, errCorrupt
	}
	typ := b[0] & 3
	sf := (b[0] >> 2) & 3
	if typ < 2 {
		var size, hl int
		switch sf {
		case 0, 2:
			size, hl = int(b[0]>>3), 1
		case 1:
			if len(b) < 2 {
				return nil, 0, errCorrupt
			}
			size, hl = int(b[0]>>4)+int(b[1])<<4, 2
		case 3:
			if len(b) < 3 {
				return nil, 0, errCorrupt
			}
			size, hl = int(b[0]>>4)+int(b[1])<<4+int(b[2])<<12, 3
		}
		if typ == 0 {
			if hl+size > len(b) {
				return nil, 0, errCorrupt
			}
			return b[hl : hl+size], hl + size, nil
		}
		if hl >= len(b) {
			return nil, 0, errCorrupt
		}
		out := make([]byte, size)
		for i := range out {
			out[i] = b[hl]
		}
		return out, hl + 1, nil
	}
	var hl, nbits int
	streams := 4
	switch sf {
	case 0:
		hl, nbits, streams = 3, 10, 1
	case 1:
		hl, nbits = 3, 10
	case 2:
		hl, nbits = 4, 14
	case 3:
		hl, nbits = 5, 18
	}
	if len(b) < hl {
		return nil, 0, errCorrupt
	}
	var v uint64
	for i := 0; i < hl; i++ {
		v |= uint64(b[i]) << (8 * i)
	}
	mask := uint64(1)<<nbits - 1
	regen := int((v >> 4) & mask)
	comp := int((v >> (4 + nbits)) & mask)
	if hl+comp > len(b) {
		return nil, 0, errCorrupt
	}
	in := b[hl : hl+comp]
	if typ == 2 {
		h, used, err := readHuffman(in)
		if err != nil {
			return nil, 0, err
		}
		st.huf = h
		in = in[used:]
	} else if st.huf == nil {
		return nil, 0, errCorrupt
	}
	out := make([]byte, regen)
	if streams == 1 {
		if err := st.huf.decodeStream(out, in); err != nil {
			return nil, 0, err
		}
	} else {
		if len(in) < 6 {
			return nil, 0, errCorrupt
		}
		s1 := int(binary.LittleEndian.Uint16(in))
		s2 := int(binary.LittleEndian.Uint16(in[2:]))
		s3 := int(binary.LittleEndian.Uint16(in[4:]))
		in = in[6:]
		if s1+s2+s3 > len(in) {
			return nil, 0, errCorrupt
		}
		seg := (regen + 3) / 4
		parts := [][]byte{in[:s1], in[s1 : s1+s2], in[s1+s2 : s1+s2+s3], in[s1+s2+s3:]}
		for k := 0; k < 4; k++ {
			a := k * seg
			e := a + seg
			if e > regen {
				e = regen
			}
			if a > regen {
				a = regen
			}
			if err := st.huf.decodeStream(out[a:e], parts[k]); err != nil {
				return nil, 0, err
			}
		}
	}
	return out, hl + comp, nil
}
