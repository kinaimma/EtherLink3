// Package dlog: Ether Link's FrontierNav debug log (FrontierNav, the relay and the fleet link).
//
// One line per event: `2026-12-20T14:50:01.123Z DEBUG fnav.ws  connected ms=84 trace=3fa9c2d1`.
// It goes to %LOCALAPPDATA%\SCEtherLink\logs\frontiernav.log (2 MB, then .1 and .2 are kept) and to a ring of the
// last 3000 lines for the in-app viewer.
//
// Secrets never reach it: callers log message types, sizes and timings, not contents, and every line is also run
// through scrub, which masks access keys, backup codes, bearer tickets and long key-like strings.
package dlog

import (
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"
)

type Level int

const (
	Debug Level = iota
	Info
	Warn
	Error
	Off
)

var names = [...]string{"DEBUG", "INFO", "WARN", "ERROR", "OFF"}

func (l Level) String() string { return names[l] }

// ParseLevel: debug | info | warn | error | off (anything else: debug)
func ParseLevel(s string) Level {
	for i, n := range names {
		if strings.EqualFold(s, n) {
			return Level(i)
		}
	}
	return Debug
}

const (
	maxFile = 2 << 20
	keep    = 2
	ringN   = 3000
)

var (
	mu    sync.Mutex
	level = Debug
	dir   string
	f     *os.File
	size  int64
	ring  = make([]string, 0, ringN)
	seq   int64 // lines written so far (for the viewer: "since")
)

// Open starts writing to dir/frontiernav.log. Before Open, lines only go to the ring.
func Open(d string) {
	mu.Lock()
	defer mu.Unlock()
	if f != nil {
		return
	}
	if err := os.MkdirAll(d, 0o755); err != nil {
		return
	}
	dir = d
	openLocked()
}

func openLocked() {
	p := filepath.Join(dir, "frontiernav.log")
	var err error
	f, err = os.OpenFile(p, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		f = nil
		return
	}
	if st, err := f.Stat(); err == nil {
		size = st.Size()
	}
}

// Path of the log folder ("" before Open)
func Dir() string { mu.Lock(); defer mu.Unlock(); return dir }

func SetLevel(l Level) {
	mu.Lock()
	ch := level != l
	level = l
	mu.Unlock()
	if ch {
		write(Info, "log", fmt.Sprintf("level %s", l)) // always written, so the log shows when it changed
	}
}

func GetLevel() Level { mu.Lock(); defer mu.Unlock(); return level }

// Enabled: worth building the line (cheap check before formatting big things)
func Enabled(l Level) bool { mu.Lock(); defer mu.Unlock(); return l >= level && level != Off }

func Debugf(cat, format string, a ...any) { logf(Debug, cat, format, a...) }
func Infof(cat, format string, a ...any)  { logf(Info, cat, format, a...) }
func Warnf(cat, format string, a ...any)  { logf(Warn, cat, format, a...) }
func Errorf(cat, format string, a ...any) { logf(Error, cat, format, a...) }

func logf(l Level, cat, format string, a ...any) {
	if !Enabled(l) {
		return
	}
	write(l, cat, fmt.Sprintf(format, a...))
}

func write(l Level, cat, msg string) {
	msg = scrub(msg)
	line := fmt.Sprintf("%s %-5s %-12s %s", time.Now().UTC().Format("2006-01-02T15:04:05.000Z"), l, cat, strings.ReplaceAll(msg, "\n", " | "))
	mu.Lock()
	defer mu.Unlock()
	if len(ring) == ringN {
		copy(ring, ring[1:])
		ring = ring[:ringN-1]
	}
	ring = append(ring, line)
	seq++
	if f == nil {
		return
	}
	n, _ := f.WriteString(line + "\n")
	size += int64(n)
	if size > maxFile {
		rotateLocked()
	}
}

func rotateLocked() {
	_ = f.Close()
	base := filepath.Join(dir, "frontiernav.log")
	for i := keep; i >= 1; i-- {
		src := base
		if i > 1 {
			src = fmt.Sprintf("%s.%d", base, i-1)
		}
		_ = os.Rename(src, fmt.Sprintf("%s.%d", base, i)) // replaces the oldest
	}
	size = 0
	openLocked()
}

// Tail: lines written after `since` (a value Tail returned), at most n, and the new `since`
func Tail(since int64, n int) ([]string, int64) {
	mu.Lock()
	defer mu.Unlock()
	avail := seq - since
	// a `since` past the newest line is from an earlier run of the app (or made up): start again from the ring.
	// Unclamped, avail went negative and make() panicked (stress test 12-20)
	if since <= 0 || since > seq || avail > int64(len(ring)) {
		avail = int64(len(ring))
	}
	if avail > int64(n) {
		avail = int64(n)
	}
	if avail < 0 {
		avail = 0
	}
	out := make([]string, avail)
	copy(out, ring[len(ring)-int(avail):])
	return out, seq
}

var (
	reKey    = regexp.MustCompile(`\bFN[UG]-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}\b`)
	reCode   = regexp.MustCompile(`\b[A-Z2-9]{4}(-[A-Z2-9]{4}){4}\b`)
	reBearer = regexp.MustCompile(`(?i)\bbearer\s+\S+`)
	reLong   = regexp.MustCompile(`[A-Za-z0-9+/_=.-]{40,}`)
)

// scrub masks what must never be written down, whatever a caller passed by mistake
func scrub(s string) string {
	s = reKey.ReplaceAllStringFunc(s, func(k string) string { return k[:4] + "••••-••••-" + k[len(k)-4:] })
	s = reCode.ReplaceAllString(s, "••••-backup-code-••••")
	s = reBearer.ReplaceAllString(s, "Bearer ••••")
	s = reLong.ReplaceAllStringFunc(s, func(x string) string {
		// key-like: has a digit or + / (a long handle such as a 43-letter one is left alone), or longer than any handle
		if len(x) <= 60 && !strings.ContainsAny(x, "0123456789+/=.") {
			return x
		}
		return x[:6] + fmt.Sprintf("…(%d)", len(x))
	})
	return s
}

// Short: the first 8 characters of a public key or id, for lines that need to tell them apart
func Short(s string) string {
	if len(s) > 8 {
		return s[:8]
	}
	return s
}
