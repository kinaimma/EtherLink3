package main

import (
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// The Mining page and the HUD share the signature reader: each keeps it on, the tables join, and a HUD that stops
// asking is let go when its lease runs out.
func TestSigScanUsers(t *testing.T) {
	s := newSigScan(t.TempDir())
	post := func(body string) {
		w := httptest.NewRecorder()
		s.handle(w, httptest.NewRequest("POST", "/api/sigscan", strings.NewReader(body)))
		if w.Code != 200 {
			t.Fatalf("%s: %d", body, w.Code)
		}
	}
	post(`{"on":true,"bases":[3170,3185]}`)
	post(`{"on":true,"bases":[3185,4000],"who":"hud","lease":20}`)
	if fmt.Sprint(s.bases) != "[3170 3185 4000]" || len(s.users) != 2 {
		t.Fatalf("joined: %v %v", s.bases, s.users)
	}
	post(`{"on":false}`)
	if fmt.Sprint(s.bases) != "[3185 4000]" || len(s.users) != 1 {
		t.Fatalf("mining off: %v %v", s.bases, s.users)
	}
	s.users["hud"] = time.Now().Add(-time.Second)
	if n := s.letGo(); n != 0 || len(s.bases) != 0 {
		t.Fatalf("lease: %d %v", n, s.bases)
	}
}
