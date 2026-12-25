// Package p4k reads Star Citizen's Data.p4k (ZIP64 with CIG's extra fields, Zstandard as method 100, some entries
// AES-128-CBC encrypted with CryEngine's public key). Read-only: the archive is only ever opened for reading.
// Format notes: our own SCUnpacked/tools/p4k.py (itself from StarBreaker's notes, MIT).
package p4k

import (
	"bytes"
	"compress/flate"
	"crypto/aes"
	"crypto/cipher"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"
	"sync"
	"time"
	"unsafe"

	"sccompanion/internal/zstd"
)

type Entry struct {
	Name         string
	Method       uint16
	CSize, USize int64
	Offset       int64
	Encrypted    bool
}

type Archive struct {
	f       *os.File
	Entries []Entry
	// lookup by name: a 64-bit hash of the lower-case, forward-slash name -> entry index (Ether Link 3.0.0: keyed by
	// a copy of every name it took ~250 MB of the ~380 MB the index used; the names themselves now share one buffer)
	byHash map[uint64]int32
	more   map[uint64][]int32 // the rare names whose hash another name already has
	names  []byte             // every entry's name, back to back (Entries[i].Name points into it)
	size   int64              // the archive's length: no entry reaches past it
}

// keyHash: FNV-1a of a name as Key would write it (lower case, forward slashes), without making that string.
func keyHash(name string) uint64 {
	h := uint64(14695981039346656037)
	for i := 0; i < len(name); i++ {
		c := name[i]
		if c == '\\' {
			c = '/'
		} else if 'A' <= c && c <= 'Z' {
			c += 'a' - 'A'
		}
		h ^= uint64(c)
		h *= 1099511628211
	}
	return h
}

// sameKey: two names are the same entry (Key(a) == Key(b)), compared in place.
func sameKey(a, b string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := 0; i < len(a); i++ {
		x, y := a[i], b[i]
		if x == '\\' {
			x = '/'
		} else if 'A' <= x && x <= 'Z' {
			x += 'a' - 'A'
		}
		if y == '\\' {
			y = '/'
		} else if 'A' <= y && y <= 'Z' {
			y += 'a' - 'A'
		}
		if x != y {
			return false
		}
	}
	return true
}

const (
	sigEOCD   = 0x06054B50
	sigEOCD64 = 0x06064B50
	sigLoc64  = 0x07064B50
	sigCDH    = 0x02014B50
)

func Key(name string) string { return strings.ToLower(strings.ReplaceAll(name, "\\", "/")) }

func Open(path string) (*Archive, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	a := &Archive{f: f}
	if err := a.readDirectory(); err != nil {
		f.Close()
		return nil, err
	}
	return a, nil
}

func (a *Archive) Close() error { return a.f.Close() }

func (a *Archive) readDirectory() error {
	st, err := a.f.Stat()
	if err != nil {
		return err
	}
	size := st.Size()
	a.size = size
	tl := int64(1 << 20)
	if tl > size {
		tl = size
	}
	tail := make([]byte, tl)
	if _, err := a.f.ReadAt(tail, size-tl); err != nil {
		return err
	}
	e := bytes.LastIndex(tail, le32(sigEOCD))
	if e < 0 || e+22 > len(tail) {
		return errors.New("p4k: end of central directory not found")
	}
	total := int64(binary.LittleEndian.Uint16(tail[e+10:]))
	cdSize := int64(binary.LittleEndian.Uint32(tail[e+12:]))
	cdOff := int64(binary.LittleEndian.Uint32(tail[e+16:]))
	if cdOff == 0xFFFFFFFF || total == 0xFFFF {
		l := bytes.LastIndex(tail[:e], le32(sigLoc64))
		if l < 0 || l+16 > len(tail) {
			return errors.New("p4k: zip64 locator not found")
		}
		abs := int64(binary.LittleEndian.Uint64(tail[l+8:]))
		rel := abs - (size - tl)
		if rel < 0 || rel+56 > int64(len(tail)) || binary.LittleEndian.Uint32(tail[rel:]) != sigEOCD64 {
			rel = int64(bytes.LastIndex(tail[:l], le32(sigEOCD64)))
		}
		if rel < 0 || rel+56 > int64(len(tail)) {
			return errors.New("p4k: zip64 end of central directory not found")
		}
		total = int64(binary.LittleEndian.Uint64(tail[rel+32:]))
		cdSize = int64(binary.LittleEndian.Uint64(tail[rel+40:]))
		cdOff = int64(binary.LittleEndian.Uint64(tail[rel+48:]))
	}
	// (stress test 12-20: sizes from a damaged tail must not ask for more than the file holds)
	if cdOff < 0 || cdSize < 0 || cdOff > size || cdSize > size-cdOff {
		return errors.New("p4k: central directory outside the file")
	}
	if total < 0 || total > cdSize/46 {
		total = cdSize / 46 // only a capacity hint: each entry takes at least 46 bytes
	}
	cd := make([]byte, cdSize)
	if _, err := a.f.ReadAt(cd, cdOff); err != nil && err != io.EOF {
		return err
	}
	a.Entries = make([]Entry, 0, total)
	a.byHash = make(map[uint64]int32, total)
	// the names, one buffer for all (a first pass sizes it)
	nameBytes := 0
	for p := 0; p+46 <= len(cd) && binary.LittleEndian.Uint32(cd[p:]) == sigCDH; {
		nlen := int(binary.LittleEndian.Uint16(cd[p+28:]))
		nameBytes += nlen
		p += 46 + nlen + int(binary.LittleEndian.Uint16(cd[p+30:])) + int(binary.LittleEndian.Uint16(cd[p+32:]))
	}
	a.names = make([]byte, 0, nameBytes)
	p := 0
	for p+46 <= len(cd) && binary.LittleEndian.Uint32(cd[p:]) == sigCDH {
		flags := binary.LittleEndian.Uint16(cd[p+8:])
		method := binary.LittleEndian.Uint16(cd[p+10:])
		csz := int64(binary.LittleEndian.Uint32(cd[p+20:]))
		usz := int64(binary.LittleEndian.Uint32(cd[p+24:]))
		nlen := int(binary.LittleEndian.Uint16(cd[p+28:]))
		xlen := int(binary.LittleEndian.Uint16(cd[p+30:]))
		clen := int(binary.LittleEndian.Uint16(cd[p+32:]))
		disk := binary.LittleEndian.Uint16(cd[p+34:])
		off := int64(binary.LittleEndian.Uint32(cd[p+42:]))
		if p+46+nlen+xlen+clen > len(cd) {
			return errors.New("p4k: central directory entry runs past its end")
		}
		at := len(a.names)
		a.names = append(a.names, cd[p+46:p+46+nlen]...)
		name := unsafe.String(unsafe.SliceData(a.names[at:]), nlen) // shares the buffer: never written again
		x := cd[p+46+nlen : p+46+nlen+xlen]
		enc := flags&1 != 0
		for q := 0; q+4 <= len(x); {
			tag := binary.LittleEndian.Uint16(x[q:])
			sz := int(binary.LittleEndian.Uint16(x[q+2:]))
			switch tag {
			case 0x0001:
				// q moves past the fields read, not by sz: that is what the real archive is proven with (CIG's
				// block lengths don't all count the same way, see 0x5000); it always moves forward
				r := q + 4
				u64 := func(v *int64) error {
					if r+8 > len(x) {
						return errors.New("p4k: zip64 extra field too short")
					}
					*v = int64(binary.LittleEndian.Uint64(x[r:]))
					r += 8
					return nil
				}
				if usz == 0xFFFFFFFF {
					if err := u64(&usz); err != nil {
						return err
					}
				}
				if csz == 0xFFFFFFFF {
					if err := u64(&csz); err != nil {
						return err
					}
				}
				if off == 0xFFFFFFFF {
					if err := u64(&off); err != nil {
						return err
					}
				}
				if disk == 0xFFFF {
					r += 4
				}
				q = r
			case 0x5000:
				q += 4 + max(0, sz-4)
			case 0x5002:
				if q+6 > len(x) {
					return errors.New("p4k: encryption extra field too short")
				}
				enc = binary.LittleEndian.Uint16(x[q+4:]) == 1
				q += 4 + sz
			default:
				q += 4 + sz
			}
		}
		h, idx := keyHash(name), int32(len(a.Entries))
		if j, ok := a.byHash[h]; !ok {
			a.byHash[h] = idx
		} else if !sameKey(a.Entries[j].Name, name) {
			if a.more == nil {
				a.more = map[uint64][]int32{}
			}
			a.more[h] = append(a.more[h], idx)
		} else {
			a.byHash[h] = idx // the same name twice: the later one wins, as before
		}
		a.Entries = append(a.Entries, Entry{Name: name, Method: method, CSize: csz, USize: usz, Offset: off, Encrypted: enc})
		p += 46 + nlen + xlen + clen
	}
	return nil
}

func le32(v uint32) []byte { b := make([]byte, 4); binary.LittleEndian.PutUint32(b, v); return b }

// Find returns the entry for a path (any case, either slash).
func (a *Archive) Find(name string) (*Entry, bool) {
	h := keyHash(name)
	if i, ok := a.byHash[h]; ok && sameKey(a.Entries[i].Name, name) {
		return &a.Entries[i], true
	}
	for _, i := range a.more[h] {
		if sameKey(a.Entries[i].Name, name) {
			return &a.Entries[i], true
		}
	}
	return nil, false
}

var key = []byte{0x5E, 0x7A, 0x20, 0x02, 0x30, 0x2E, 0xEB, 0x1A, 0x3B, 0xB6, 0x17, 0xC3, 0x0F, 0xDE, 0x1E, 0x47}

// Raw reads an entry's stored bytes (still compressed).
func (a *Archive) Raw(e *Entry) ([]byte, error) {
	var h [30]byte
	if _, err := a.f.ReadAt(h[:], e.Offset); err != nil {
		return nil, err
	}
	nlen := int64(binary.LittleEndian.Uint16(h[26:]))
	xlen := int64(binary.LittleEndian.Uint16(h[28:]))
	if err := a.inFile(e, e.Offset+30+nlen+xlen); err != nil {
		return nil, err
	}
	raw := make([]byte, e.CSize)
	if _, err := a.f.ReadAt(raw, e.Offset+30+nlen+xlen); err != nil && err != io.EOF {
		return nil, err
	}
	return raw, nil
}

// inFile: an entry's data starting at at lies inside the archive (stress test 12-20: a damaged directory entry must not
// ask for a negative or larger-than-the-file buffer).
func (a *Archive) inFile(e *Entry, at int64) error {
	if e.Offset < 0 || e.CSize < 0 || at > a.size || e.CSize > a.size-at {
		return fmt.Errorf("p4k: %s lies outside the archive", e.Name)
	}
	return nil
}

// MaxUSize: the largest decoded entry Decode makes (the game's biggest files are a few hundred MB).
const MaxUSize = 4 << 30

// Decode turns stored bytes into the file's contents.
func Decode(e *Entry, raw []byte) ([]byte, error) {
	if e.USize < 0 || e.USize > MaxUSize {
		return nil, fmt.Errorf("p4k: %s: implausible size %d", e.Name, e.USize)
	}
	if e.Encrypted {
		n := len(raw) - len(raw)%16
		blk, _ := aes.NewCipher(key)
		plain := make([]byte, n)
		cipher.NewCBCDecrypter(blk, make([]byte, 16)).CryptBlocks(plain, raw[:n])
		if e.Method == 0 {
			if int64(len(plain)) > e.USize {
				plain = plain[:e.USize]
			}
			return plain, nil
		}
		// the zstd decoder skips the zero padding after the last frame itself: trimming here would also cut a frame's
		// own trailing zero bytes (stress test 12-20)
		raw = plain
		if e.Method == 100 && !bytes.HasPrefix(raw, []byte{0x28, 0xB5, 0x2F, 0xFD}) {
			return bytes.TrimRight(raw, "\x00"), nil
		}
	}
	switch e.Method {
	case 0:
		return raw, nil
	case 100:
		// sized from the directory in one go (growing by doubling made flat textures ~2x slower and ~4x the memory:
		// regression check 12-20); past preallocMax it grows as the output really arrives, so a damaged size can't
		// claim gigabytes up front
		return zstd.DecodeLimit(make([]byte, 0, min(e.USize, preallocMax)), raw, int(e.USize))
	case 8:
		b, err := io.ReadAll(io.LimitReader(flate.NewReader(bytes.NewReader(raw)), e.USize+1))
		if err == nil && int64(len(b)) > e.USize {
			return nil, fmt.Errorf("p4k: %s decodes to more than its size", e.Name)
		}
		return b, err
	}
	return nil, fmt.Errorf("p4k: compression method %d", e.Method)
}

// Read reads and decodes an entry.
func (a *Archive) Read(e *Entry) ([]byte, error) {
	raw, err := a.Raw(e)
	if err != nil {
		return nil, err
	}
	b, err := Decode(e, raw)
	if err != nil {
		// read again, alone: a bad read under many parallel reads (seen on a network share) looks like corrupt
		// data, and the same entry read by itself is fine
		retryMu.Lock()
		defer retryMu.Unlock()
		for try := 0; try < 3; try++ {
			time.Sleep(time.Duration(30*(try+1)) * time.Millisecond)
			if raw, err2 := a.Raw(e); err2 == nil {
				if b2, err2 := Decode(e, raw); err2 == nil {
					return b2, nil
				}
			}
		}
		return nil, fmt.Errorf("%s: %w", e.Name, err)
	}
	return b, nil
}

var retryMu sync.Mutex

// preallocMax: the largest output buffer made up front from a size the file states (real entries are far smaller)
const preallocMax = 256 << 20

// Under lists the entries whose path starts with prefix (any case, either slash).
func (a *Archive) Under(prefix string) []*Entry {
	var out []*Entry
	for i := range a.Entries {
		if n := a.Entries[i].Name; len(n) >= len(prefix) && sameKey(n[:len(prefix)], prefix) { // no lower-case copy per entry
			out = append(out, &a.Entries[i])
		}
	}
	return out
}

// Section: a stored (uncompressed, unencrypted) entry read in place, without loading it (socpaks are zip archives
// stored as-is; some are large and only a few small files inside them are needed).
func (a *Archive) Section(e *Entry) (*io.SectionReader, error) {
	if e.Method != 0 || e.Encrypted {
		return nil, fmt.Errorf("p4k: %s is not stored as-is", e.Name)
	}
	var h [30]byte
	if _, err := a.f.ReadAt(h[:], e.Offset); err != nil {
		return nil, err
	}
	nlen := int64(binary.LittleEndian.Uint16(h[26:]))
	xlen := int64(binary.LittleEndian.Uint16(h[28:]))
	if err := a.inFile(e, e.Offset+30+nlen+xlen); err != nil {
		return nil, err
	}
	return io.NewSectionReader(a.f, e.Offset+30+nlen+xlen, e.CSize), nil
}
