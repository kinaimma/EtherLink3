package main

import (
	"context"
	"crypto/sha1"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// ---------------------------------------------------------------- UEX (uexcorp.space) API proxy
//
// Read-only GET requests to the UEX 2.0 API with a disk cache per endpoint,
// stale copies when UEX can't be reached, and a gentle rate limit (UEX allows
// 120 requests a minute). An optional personal API token is only needed for a
// few endpoints and is never written to the cache.

type uexProxy struct {
	dir   string
	pathR *regexp.Regexp
	gate  *upstreamGate // spacing, one call per address, a pause after failures (upstream.go)

	hmu  sync.Mutex
	hist *uexHistory
}

var uexTTL = map[string]time.Duration{
	"commodities":            6 * time.Hour,
	"commodities_prices_all": 5 * time.Minute,
	"commodities_prices":     5 * time.Minute,
	"commodities_ranking":    3 * time.Hour,
	"commodities_status":     24 * time.Hour,
	"terminals":              12 * time.Hour,
	"star_systems":           24 * time.Hour,
	"categories":             24 * time.Hour,
	"marketplace_listings":   3 * time.Minute,
	// ships and vehicles (Item Finder: where to buy or rent a ship)
	"vehicles":                      24 * time.Hour,
	"vehicles_purchases_prices_all": 2 * time.Hour,
	"vehicles_rentals_prices_all":   2 * time.Hour,
	// every item at every terminal (Item Finder: what's sold at a place)
	"items_prices_all": 6 * time.Hour,
}

func newUEXProxy(dir string) *uexProxy {
	_ = os.MkdirAll(dir, 0o755)
	p := &uexProxy{dir: dir, pathR: regexp.MustCompile(`^/[a-z_]+/?$`), gate: newUpstreamGate("UEX", 600*time.Millisecond)}
	p.hist = loadUEXHistory(filepath.Join(dir, "uex-history.json"))
	return p
}

func uexBase() string {
	if v := os.Getenv("SCC_UEX_BASE"); v != "" {
		return strings.TrimRight(v, "/")
	}
	return "https://api.uexcorp.uk/2.0"
}

func (p *uexProxy) handle(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	path := q.Get("p")
	if !p.pathR.MatchString(path) {
		http.Error(w, "bad path", 400)
		return
	}
	resource := strings.Trim(path, "/")
	ttl, ok := uexTTL[resource]
	if !ok {
		http.Error(w, "endpoint not enabled", 400)
		return
	}
	fresh := q.Get("fresh") == "1"
	token := strings.TrimSpace(q.Get("tok"))
	for _, k := range []string{"p", "t", "fresh", "tok"} {
		q.Del(k)
	}
	upstream := uexBase() + "/" + resource + "/"
	if enc := q.Encode(); enc != "" {
		upstream += "?" + enc
	}
	sum := sha1.Sum([]byte(upstream))
	file := filepath.Join(p.dir, "uex-"+hex.EncodeToString(sum[:])+".json")

	serve := func(b []byte, how string, age time.Duration) {
		w.Header().Set("X-Cache", how)
		w.Header().Set("X-Cache-Age", strconv.Itoa(int(age.Seconds())))
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write(b)
	}
	if st, err := os.Stat(file); err == nil && !fresh && time.Since(st.ModTime()) < ttl {
		if b, err := os.ReadFile(file); err == nil {
			serve(b, "hit", time.Since(st.ModTime()))
			return
		}
	}
	body, err := p.fetch(r, upstream, token)
	if err != nil {
		if st, e1 := os.Stat(file); e1 == nil {
			if b, e2 := os.ReadFile(file); e2 == nil {
				w.Header().Set("X-Error", err.Error())
				serve(b, "stale", time.Since(st.ModTime()))
				return
			}
		}
		http.Error(w, err.Error(), 502)
		return
	}
	_ = writeFileAtomic(file, body, false) // a cache: no need to wait for the disk
	if resource == "commodities_prices_all" {
		p.record(body)
	}
	serve(body, "miss", 0)
}

func (p *uexProxy) fetch(r *http.Request, upstream, token string) ([]byte, error) {
	body, _, err := p.gate.do(r.Context(), upstream+"\x00"+token, func(ctx context.Context) ([]byte, int, error) { return p.call(ctx, upstream, token) })
	return body, err
}

func (p *uexProxy) call(ctx context.Context, upstream, token string) ([]byte, int, error) {
	req, _ := http.NewRequestWithContext(ctx, "GET", upstream, nil)
	req.Header.Set("User-Agent", userAgent)
	req.Header.Set("Accept", "application/json")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	resp, err := httpClient.Do(req)
	if err != nil {
		return nil, 0, fmt.Errorf("couldn't reach UEX: %v", err)
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 48<<20))
	if err != nil {
		return nil, 0, fmt.Errorf("UEX connection dropped: %v", err)
	}
	var env struct {
		Status  string `json:"status"`
		Message string `json:"message"`
	}
	_ = json.Unmarshal(body, &env)
	if resp.StatusCode != 200 || (env.Status != "" && env.Status != "ok") {
		msg := env.Status
		if env.Message != "" {
			msg += ": " + env.Message
		}
		if msg == "" {
			msg = resp.Status
		}
		code := resp.StatusCode
		if env.Status == "requests_limit_reached" {
			msg = "UEX request limit reached for now; try again in a minute"
			code = 429
		}
		return nil, code, fmt.Errorf("UEX answered %d (%s)", resp.StatusCode, msg)
	}
	return body, 200, nil
}

func (p *uexProxy) clear() int {
	n := 0
	ents, _ := os.ReadDir(p.dir)
	for _, e := range ents {
		if strings.HasPrefix(e.Name(), "uex-") && e.Name() != "uex-history.json" && os.Remove(filepath.Join(p.dir, e.Name())) == nil {
			n++
		}
	}
	return n
}

// ---------------------------------------------------------------- local price history
//
// UEX doesn't publish a per-commodity change figure, so the app keeps its own
// hourly snapshot of each commodity's average sell and buy price (7 days) for
// sparklines and "24 h" changes.

type uexHistory struct {
	path   string
	Points map[string][][3]float64 `json:"points"` // code -> [unix minutes, avg sell, avg buy]
}

func loadUEXHistory(path string) *uexHistory {
	h := &uexHistory{path: path, Points: map[string][][3]float64{}}
	if b, err := os.ReadFile(path); err == nil {
		_ = json.Unmarshal(b, h)
		if h.Points == nil {
			h.Points = map[string][][3]float64{}
		}
	}
	return h
}

func (p *uexProxy) record(body []byte) {
	var env struct {
		Data []struct {
			Code      string  `json:"commodity_code"`
			PriceBuy  float64 `json:"price_buy"`
			PriceSell float64 `json:"price_sell"`
		} `json:"data"`
	}
	if json.Unmarshal(body, &env) != nil || len(env.Data) == 0 {
		return
	}
	type acc struct{ s, sn, b, bn float64 }
	agg := map[string]*acc{}
	for _, d := range env.Data {
		if d.Code == "" {
			continue
		}
		a := agg[d.Code]
		if a == nil {
			a = &acc{}
			agg[d.Code] = a
		}
		if d.PriceSell > 0 {
			a.s += d.PriceSell
			a.sn++
		}
		if d.PriceBuy > 0 {
			a.b += d.PriceBuy
			a.bn++
		}
	}
	now := float64(time.Now().Unix() / 60)
	cut := now - 7*24*60
	p.hmu.Lock()
	defer p.hmu.Unlock()
	for code, a := range agg {
		pt := [3]float64{now, 0, 0}
		if a.sn > 0 {
			pt[1] = math.Round(a.s/a.sn*100) / 100
		}
		if a.bn > 0 {
			pt[2] = math.Round(a.b/a.bn*100) / 100
		}
		s := p.hist.Points[code]
		if n := len(s); n > 0 && now-s[n-1][0] < 55 {
			s[n-1] = pt // keep one point per hour
		} else {
			s = append(s, pt)
		}
		i := sort.Search(len(s), func(i int) bool { return s[i][0] >= cut })
		p.hist.Points[code] = s[i:]
	}
	if b, err := json.Marshal(p.hist); err == nil {
		_ = writeFileAtomic(p.hist.path, b, false) // a cache: no need to wait for the disk
	}
}

func (p *uexProxy) handleHistory(w http.ResponseWriter, r *http.Request) {
	p.hmu.Lock()
	defer p.hmu.Unlock()
	writeJSON(w, p.hist)
}

// ---------------------------------------------------------------- credits art
//
// The credits picture is the user's own file, kept next to the exe as
// credits-art.<ext>. It is never bundled into the program.

// artLocked is set by custom builds (build-custom.ps1, -X main.artLocked=1)
// whose credits art is compiled in, so it can't be replaced from the app.
var artLocked = ""

var creditsExts = []string{".mp4", ".webm", ".gif", ".png", ".jpg", ".jpeg", ".webp"}

func (a *app) creditsArtPath() string {
	for _, e := range creditsExts {
		f := filepath.Join(a.dir, "credits-art"+e)
		if st, err := os.Stat(f); err == nil && !st.IsDir() {
			return f
		}
	}
	return ""
}

func (a *app) handleCreditsArt(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		f := a.creditsArtPath()
		if r.URL.Query().Get("info") == "1" {
			if f == "" {
				writeJSON(w, map[string]any{"present": false})
				return
			}
			st, _ := os.Stat(f)
			ext := strings.ToLower(filepath.Ext(f))
			writeJSON(w, map[string]any{"present": true, "file": filepath.Base(f), "video": ext == ".mp4" || ext == ".webm", "v": st.ModTime().Unix(), "size": st.Size()})
			return
		}
		if f == "" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		http.ServeFile(w, r, f)
	case http.MethodPost, http.MethodDelete:
		if artLocked != "" {
			http.Error(w, "This build has its credits art built in.", 403)
			return
		}
		if r.Method == http.MethodDelete {
			a.removeCreditsArt()
			writeJSON(w, map[string]bool{"ok": true})
			return
		}
		ext := strings.ToLower(filepath.Ext(r.URL.Query().Get("name")))
		okExt := false
		for _, e := range creditsExts {
			okExt = okExt || e == ext
		}
		if !okExt {
			http.Error(w, "Use an MP4, WebM, GIF, PNG, JPG or WebP file.", 400)
			return
		}
		body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 80<<20))
		if err != nil {
			http.Error(w, "That file is too big (80 MB max).", 400)
			return
		}
		a.removeCreditsArt()
		if err := writeAtomic(filepath.Join(a.dir, "credits-art"+ext), body); err != nil {
			http.Error(w, "Couldn't save the file: "+err.Error(), 500)
			return
		}
		writeJSON(w, map[string]bool{"ok": true})
	default:
		http.Error(w, "method not allowed", 405)
	}
}

func (a *app) removeCreditsArt() {
	for _, e := range creditsExts {
		_ = os.Remove(filepath.Join(a.dir, "credits-art"+e))
	}
}
