package fnav

import (
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"sort"
	"strings"

	"sccompanion/internal/dlog"
)

// shown as they are in the debug log; every other field is listed by name only (with its size)
var plainFields = map[string]bool{"t": true, "ref": true, "code": true, "h": true, "to": true, "from": true, "s": true,
	"why": true, "ok": true, "auto": true, "fleet": true, "handle": true, "q": true, "min": true, "v": true, "app": true,
	"op": true, "kind": true, "seen": true, "on": true}

// summary: one message as a debug log line: plain fields, the rest by name (secrets never by value)
func summary(m map[string]any) string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	var b strings.Builder
	for _, k := range keys {
		v := m[k]
		if b.Len() > 0 {
			b.WriteByte(' ')
		}
		switch x := v.(type) {
		case []any:
			fmt.Fprintf(&b, "%s=[%d]", k, len(x))
			continue
		case map[string]any:
			fmt.Fprintf(&b, "%s={%d}", k, len(x))
			continue
		}
		switch v.(type) {
		case float64, bool, nil: // ids, counts, flags: never secrets here
			fmt.Fprintf(&b, "%s=%v", k, v)
			continue
		}
		if plainFields[k] {
			s := fmt.Sprint(v)
			if len(s) > 60 {
				s = s[:60] + "…"
			}
			fmt.Fprintf(&b, "%s=%s", k, s)
		} else if s, ok := v.(string); ok {
			fmt.Fprintf(&b, "%s=‹%d›", k, len(s))
		} else {
			fmt.Fprintf(&b, "%s=‹›", k)
		}
	}
	return b.String()
}

func newTrace() string {
	b := make([]byte, 4)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func dbg(format string, a ...any)  { dlog.Debugf("fnav", format, a...) }
func info(format string, a ...any) { dlog.Infof("fnav", format, a...) }
func warn(format string, a ...any) { dlog.Warnf("fnav", format, a...) }
