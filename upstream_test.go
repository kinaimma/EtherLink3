package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// 12-21 drill, "the infrastructure nightmare": a busy page and an outage mustn't pile up on the outside services.
func TestUpstreamGateShares(t *testing.T) {
	g := newUpstreamGate("Test", 50*time.Millisecond)
	var hits atomic.Int32
	fetch := func(ctx context.Context) ([]byte, int, error) {
		hits.Add(1)
		time.Sleep(150 * time.Millisecond)
		return []byte("ok"), 200, nil
	}
	var wg sync.WaitGroup
	for i := 0; i < 20; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if b, _, err := g.do(context.Background(), "same", fetch); err != nil || string(b) != "ok" {
				t.Errorf("got %q %v", b, err)
			}
		}()
	}
	wg.Wait()
	if hits.Load() != 1 {
		t.Fatalf("20 requests for the same thing made %d calls", hits.Load())
	}
}

func TestUpstreamGatePausesAfterFailure(t *testing.T) {
	var hits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { hits.Add(1); w.WriteHeader(503) }))
	defer srv.Close()
	p := newWikiProxy(t.TempDir())
	t.Setenv("SCC_WIKI_BASE", srv.URL)
	p.gate.space = 0
	get := func(path string) int {
		w := httptest.NewRecorder()
		p.handle(w, httptest.NewRequest("GET", "/api/wiki?p="+path, nil))
		return w.Code
	}
	start := time.Now()
	for i := 0; i < 30; i++ { // a user retrying, pages loading: one call, then answers straight from the pause
		if c := get("/api/vehicles/x" + string(rune('a'+i%5))); c != 502 {
			t.Fatalf("want 502 while down, got %d", c)
		}
	}
	if hits.Load() != 1 || time.Since(start) > 2*time.Second {
		t.Fatalf("30 requests during an outage made %d calls in %v", hits.Load(), time.Since(start))
	}
}

func TestUpstreamGateGivesUpForAGonePage(t *testing.T) {
	g := newUpstreamGate("Test", time.Second)
	g.next = time.Now().Add(5 * time.Second) // a long queue
	var hits atomic.Int32
	ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
	defer cancel()
	start := time.Now()
	_, _, err := g.do(ctx, "x", func(context.Context) ([]byte, int, error) { hits.Add(1); return nil, 200, nil })
	if err == nil || hits.Load() != 0 || time.Since(start) > time.Second {
		t.Fatalf("a request whose page left still waited or called: %v, %d calls, %v", err, hits.Load(), time.Since(start))
	}
}

func TestWikiRemembersNotFound(t *testing.T) {
	var hits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		w.WriteHeader(404)
		_, _ = w.Write([]byte(`{"message":"not found"}`))
	}))
	defer srv.Close()
	t.Setenv("SCC_WIKI_BASE", srv.URL)
	p := newWikiProxy(t.TempDir())
	p.gate.space = 0
	for i := 0; i < 5; i++ {
		w := httptest.NewRecorder()
		p.handle(w, httptest.NewRequest("GET", "/api/wiki?p=/api/locations/nowhere", nil))
		if w.Code != 404 || w.Body.String() != `{"message":"not found"}` {
			t.Fatalf("answer %d %q", w.Code, w.Body.String())
		}
	}
	if hits.Load() != 1 {
		t.Fatalf("a missing page was asked for %d times", hits.Load())
	}
	if p.clear() < 1 {
		t.Fatal("clearing the web cache left the remembered miss")
	}
}
