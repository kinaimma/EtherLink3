package main

// Fuzzers for what other people and the game hand Ether Link (12-21 drill): Game.log lines, a fleet member's name and
// shared status. Run: go test -run X -fuzz=FuzzGameLogLine -fuzztime=60s . (and the others). SCC_FUZZ_SEED=<file>
// adds that file's lines as seeds (a real Game.log; it isn't kept in the repo).

import (
	"bufio"
	"bytes"
	"encoding/json"
	"os"
	"strings"
	"testing"
	"unicode"
	"unicode/utf8"
)

func fuzzSeeds(f *testing.F, base []string) {
	for _, s := range base {
		f.Add(s)
	}
	if p := os.Getenv("SCC_FUZZ_SEED"); p != "" {
		if fh, err := os.Open(p); err == nil {
			sc := bufio.NewScanner(fh)
			sc.Buffer(make([]byte, 1<<20), 1<<20)
			for sc.Scan() {
				f.Add(sc.Text())
			}
			fh.Close()
		}
	}
}

// any line, any order: no panic, the state stays small and still encodes
func FuzzGameLogLine(f *testing.F) {
	fuzzSeeds(f, []string{
		"<2026-12-03T22:01:02.123Z> [Notice] <Join PU> address[1.2.3.4] port[64090] shard[pub_euw1b_x] locationId[-1] [Team_GameServices][Session]",
		"<2026-12-03T22:01:02.123Z> [Notice] <Quantum Drive Arrived - Arrived at Final Destination> [ItemNavigation]",
		"<2026-12-03T22:01:02.123Z> [Notice] <Vehicle Destruction> CVehicle::OnAdvanceDestroyLevel: Vehicle 'ANVL_Arrow_123' [123] in zone 'x' [pos x: 1, y: 2, z: 3 vel x: 0, y: 0, z: 0] driven by 'Someone' [42] advanced from destroy level 0 to 1 caused by 'Other' [7] with 'Combat'",
		"<2026-12-03T22:01:02.123Z> [Notice] <Actor Death> CActor::Kill: 'A' [1] in zone 'B' killed by 'C' [2] using 'D' [Class E] with damage type 'Bullet' from direction x: 0, y: 0, z: 0 [Team_ActorTech][Actor]",
		"<2026-12-03T22:01:02.123Z> [Notice] <SHUDEvent_OnNotification> Added notification \"Contract Accepted: Kill <script> \" [5] to queue.",
		"<x> <", "", "<2026-13-45T99:99:99Z>",
	})
	f.Fuzz(func(t *testing.T, line string) {
		var st glState
		for i := 0; i < 3; i++ { // the same line again: counters and lists must not grow without end
			st.apply(line)
			st.apply(strings.ToUpper(line))
		}
		b, err := json.Marshal(&st)
		if err != nil {
			t.Fatalf("state doesn't encode: %v", err)
		}
		if len(b) > 1<<20 {
			t.Fatalf("one line made a %d-byte state", len(b))
		}
		if len(st.Events) > 31 {
			t.Fatalf("%d events kept", len(st.Events))
		}
	})
}

func FuzzCleanName(f *testing.F) {
	fuzzSeeds(f, []string{"Kina", "\u202eanik", "\u200b", "a\u0301\u0301\u0301\u0301", "<b>x</b>", "  a   b  ", "\xff\xfe", "😀", ""})
	f.Fuzz(func(t *testing.T, s string) {
		n := cleanName(s)
		if n == "" || len(n) > 32 || !utf8.ValidString(n) {
			t.Fatalf("cleanName(%q) = %q", s, n)
		}
		if strings.ContainsAny(n, "<>") || strings.ContainsFunc(n, func(r rune) bool { return unicode.Is(unicode.Cf, r) || unicode.IsControl(r) }) {
			t.Fatalf("cleanName(%q) kept %q", s, n)
		}
		if n != cleanName(n) {
			t.Fatalf("not stable: %q -> %q -> %q", s, n, cleanName(n))
		}
	})
}

func FuzzSanitizeStatus(f *testing.F) {
	fuzzSeeds(f, []string{`{"v":1,"ship":{"name":"x"},"tele":{"actor":{"state":{"uec_balance":5}}}}`, `[]`, `null`, `"x"`, `{"a":{"b":{"c":{"uec_balance":1,"t":"\u202e"}}}}`, `{`, ``})
	f.Fuzz(func(t *testing.T, s string) {
		out := sanitizeStatus(json.RawMessage(s))
		if len(out) > fleetStatusMax+64 {
			t.Fatalf("%d bytes kept", len(out))
		}
		if len(out) > 0 && !json.Valid(out) {
			t.Fatalf("not JSON: %q", out)
		}
		if bytes.Contains(out, []byte("uec_balance")) {
			t.Fatalf("aUEC kept: %s", out)
		}
		if bytes.Contains(out, []byte("\u202e")) || bytes.Contains(out, []byte(`\u202e`)) {
			t.Fatalf("direction override kept: %s", out)
		}
	})
}
