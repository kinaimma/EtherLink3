package dlog

import (
	"strings"
	"testing"
)

func TestScrub(t *testing.T) {
	in := "key FNU-AB2C-DE3F-GH4J code QWER-TY23-UPAS-DFGH-JKL9 Authorization: Bearer eyJhbGciOi.abc pub q1w2e3r4t5y6u7i8o9p0a1s2d3f4g5h6j7k8l9z0x1c2v3= handle UppiesUppiesDownDownLeftRightLeftRightBKinA"
	out := scrub(in)
	for _, bad := range []string{"AB2C-DE3F", "QWER-TY23", "eyJhbGciOi", "q1w2e3r4t5y6u7i8o9p0"} {
		if strings.Contains(out, bad) {
			t.Fatalf("%q left in %q", bad, out)
		}
	}
	if !strings.Contains(out, "UppiesUppiesDownDownLeftRightLeftRightBKinA") || !strings.Contains(out, "FNU-") {
		t.Fatalf("too much masked: %q", out)
	}
}

func TestRingAndRotate(t *testing.T) {
	Open(t.TempDir())
	SetLevel(Debug)
	_, s0 := Tail(0, 1)
	Debugf("t", "one")
	Infof("t", "two")
	lines, s1 := Tail(s0, 10)
	if len(lines) != 2 || s1 != s0+2 || !strings.Contains(lines[1], "INFO") {
		t.Fatalf("tail %v %d %d", lines, s0, s1)
	}
	SetLevel(Warn)
	Infof("t", "hidden")
	if l, _ := Tail(s1, 10); len(l) != 1 { // just the level change line
		t.Fatalf("level not applied: %v", l)
	}
	SetLevel(Debug)
	big := strings.Repeat("x", 1000)
	for i := 0; i < 2500; i++ {
		Debugf("t", "%s", big)
	}
	if size > maxFile {
		t.Fatalf("not rotated: %d", size)
	}
}

// stress test 12-20: a `since` past the newest line (POST /api/fnav {"op":"logTail","after":99999999}) panicked
func TestTailSinceAhead(t *testing.T) {
	Open(t.TempDir())
	Infof("t", "one")
	_, s := Tail(0, 1)
	if l, s2 := Tail(s+99999999, 10); s2 != s || len(l) == 0 {
		t.Fatalf("since ahead: %v %d", l, s2)
	}
	if l, _ := Tail(s, -5); len(l) != 0 {
		t.Fatalf("negative n: %v", l)
	}
}
