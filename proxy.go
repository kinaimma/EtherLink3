package main

import (
	"bufio"
	"crypto/sha1"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

const userAgent = "SC-EtherLink/" + appVersion + " (personal desktop tool)"

var httpClient = &http.Client{Timeout: 25 * time.Second}

// ---------------------------------------------------------------- Star Citizen Wiki API proxy

// wikiProxy forwards read-only requests to api.star-citizen.wiki with a disk
// cache (so repeat searches are instant and the public API isn't hammered) and
// a small rate limit.
type wikiProxy struct {
	dir   string
	mu    sync.Mutex
	last  time.Time
	ttl   time.Duration
	pathR *regexp.Regexp
}

func newWikiProxy(dir string) *wikiProxy {
	_ = os.MkdirAll(dir, 0o755)
	return &wikiProxy{dir: dir, ttl: 12 * time.Hour, pathR: regexp.MustCompile(`^/api/[A-Za-z0-9._~/-]+$`)}
}

func (p *wikiProxy) handle(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	path := q.Get("p")
	if !p.pathR.MatchString(path) || strings.Contains(path, "..") {
		http.Error(w, "bad path", 400)
		return
	}
	fresh := q.Get("fresh") == "1"
	q.Del("p")
	q.Del("t")
	q.Del("fresh")
	upstream := wikiBase() + path
	if enc := q.Encode(); enc != "" {
		upstream += "?" + enc
	}
	sum := sha1.Sum([]byte(upstream))
	file := filepath.Join(p.dir, "wiki-"+hex.EncodeToString(sum[:])+".json")

	if st, err := os.Stat(file); err == nil && !fresh && time.Since(st.ModTime()) < p.ttl {
		if b, err := os.ReadFile(file); err == nil {
			w.Header().Set("X-Cache", "hit")
			w.Header().Set("X-Cache-Age", strconv.Itoa(int(time.Since(st.ModTime()).Seconds())))
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write(b)
			return
		}
	}

	p.mu.Lock()
	if wait := 350*time.Millisecond - time.Since(p.last); wait > 0 {
		time.Sleep(wait)
	}
	p.last = time.Now()
	p.mu.Unlock()

	req, _ := http.NewRequestWithContext(r.Context(), "GET", upstream, nil)
	req.Header.Set("User-Agent", userAgent)
	req.Header.Set("Accept", "application/json")
	resp, err := httpClient.Do(req)
	var body []byte
	if err == nil {
		body, err = io.ReadAll(io.LimitReader(resp.Body, 16<<20))
		resp.Body.Close()
		if err == nil && resp.StatusCode != 200 {
			err = fmt.Errorf("Star Citizen Wiki API answered %d", resp.StatusCode)
			if resp.StatusCode == 404 || resp.StatusCode == 422 {
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(resp.StatusCode)
				_, _ = w.Write(body)
				return
			}
		}
	}
	if err != nil {
		// Serve a stale copy if we have one.
		if b, e2 := os.ReadFile(file); e2 == nil {
			w.Header().Set("X-Cache", "stale")
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write(b)
			return
		}
		http.Error(w, "Couldn't reach the Star Citizen Wiki API: "+err.Error(), 502)
		return
	}
	_ = writeAtomic(file, body)
	w.Header().Set("X-Cache", "miss")
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write(body)
}

// wikiBase allows pointing at a mock server during development.
func wikiBase() string {
	if v := os.Getenv("SCC_WIKI_BASE"); v != "" {
		return strings.TrimRight(v, "/")
	}
	return "https://api.star-citizen.wiki"
}

func (p *wikiProxy) clear() int {
	n := 0
	ents, _ := os.ReadDir(p.dir)
	for _, e := range ents {
		if strings.HasPrefix(e.Name(), "wiki-") && os.Remove(filepath.Join(p.dir, e.Name())) == nil {
			n++
		}
	}
	return n
}

// ---------------------------------------------------------------- HCN Radio

var (
	reScriptSrc = regexp.MustCompile(`["'(](/_next/static/[A-Za-z0-9_./%-]+\.js)`)
	reAnyURL    = regexp.MustCompile(`https?:(?:\\?/){2}[A-Za-z0-9.-]+(?::\d+)?(?:(?:\\?/)[^\s"'\x60<>\\)]*)?`)
	reAudioish  = regexp.MustCompile(`(?i)(\.(mp3|aac|aacp|ogg|opus|flac|m3u8?|pls)(\?|$))|/listen/|/stream|icecast|shoutcast|azuracast|:8000|:8443|/radio/\d|/hls/|zeno\.fm|radio\.co|streamtheworld|live365|radioking|/api/nowplaying|/api/station`)
)

// handleRadioDiscover scans hcnradio.com's public pages and scripts for audio
// stream or now-playing URLs. HCN doesn't publish direct links, so this is a
// best-effort search the user can override with a pasted URL.
func handleRadioDiscover(w http.ResponseWriter, r *http.Request) {
	base := "https://www.hcnradio.com"
	pages := []string{"/", "/player", "/about", "/stations/streamline"}
	seen := map[string]bool{}
	found := map[string]string{}
	var order []string
	scanned, bytesRead := 0, 0
	var errs []string

	fetch := func(u string) string {
		if seen[u] || scanned >= 70 || bytesRead > 24<<20 {
			return ""
		}
		seen[u] = true
		req, _ := http.NewRequestWithContext(r.Context(), "GET", u, nil)
		req.Header.Set("User-Agent", "Mozilla/5.0 "+userAgent)
		resp, err := httpClient.Do(req)
		if err != nil {
			errs = append(errs, err.Error())
			return ""
		}
		defer resp.Body.Close()
		b, _ := io.ReadAll(io.LimitReader(resp.Body, 6<<20))
		scanned++
		bytesRead += len(b)
		return string(b)
	}
	collect := func(text, from string) {
		for _, m := range reAnyURL.FindAllString(text, -1) {
			u := strings.ReplaceAll(m, `\/`, "/")
			u = strings.TrimRight(u, ".,;:")
			if !reAudioish.MatchString(u) {
				continue
			}
			if strings.Contains(u, "hcnradio.com/stations/") || strings.HasSuffix(u, ".js") {
				continue
			}
			if _, ok := found[u]; !ok {
				found[u] = from
				order = append(order, u)
			}
		}
	}
	var scripts []string
	for _, p := range pages {
		html := fetch(base + p)
		collect(html, p)
		for _, m := range reScriptSrc.FindAllStringSubmatch(html, -1) {
			scripts = append(scripts, base+m[1])
		}
	}
	for i := 0; i < len(scripts); i++ {
		js := fetch(scripts[i])
		collect(js, "script")
		for _, m := range reScriptSrc.FindAllStringSubmatch(js, -1) {
			scripts = append(scripts, base+m[1])
		}
	}
	type cand struct {
		URL  string `json:"url"`
		From string `json:"from"`
	}
	out := []cand{}
	for _, u := range order {
		out = append(out, cand{u, found[u]})
	}
	writeJSON(w, map[string]any{"candidates": out, "scanned": scanned, "errors": errs})
}

type icyCache struct {
	at    time.Time
	value map[string]string
}

var (
	icyMu    sync.Mutex
	icyStore = map[string]icyCache{}
	reTitle  = regexp.MustCompile(`StreamTitle='([^']*)'`)
)

// handleRadioMeta reads ICY metadata (Icecast/Shoutcast "now playing") from a
// stream URL.
func handleRadioMeta(w http.ResponseWriter, r *http.Request) {
	u := r.URL.Query().Get("url")
	pu, err := url.Parse(u)
	if err != nil || (pu.Scheme != "http" && pu.Scheme != "https") {
		http.Error(w, "bad url", 400)
		return
	}
	icyMu.Lock()
	if c, ok := icyStore[u]; ok && time.Since(c.at) < 20*time.Second {
		icyMu.Unlock()
		writeJSON(w, c.value)
		return
	}
	icyMu.Unlock()
	res := readICY(u)
	icyMu.Lock()
	icyStore[u] = icyCache{time.Now(), res}
	icyMu.Unlock()
	writeJSON(w, res)
}

func readICY(u string) map[string]string {
	out := map[string]string{}
	c := &http.Client{Timeout: 8 * time.Second}
	req, _ := http.NewRequest("GET", u, nil)
	req.Header.Set("Icy-MetaData", "1")
	req.Header.Set("User-Agent", userAgent)
	resp, err := c.Do(req)
	if err != nil {
		out["error"] = err.Error()
		return out
	}
	defer resp.Body.Close()
	for _, h := range []string{"icy-name", "icy-description", "icy-genre", "icy-br"} {
		if v := resp.Header.Get(h); v != "" {
			out[strings.TrimPrefix(h, "icy-")] = v
		}
	}
	mi, _ := strconv.Atoi(resp.Header.Get("icy-metaint"))
	if mi <= 0 || mi > 1<<20 {
		return out
	}
	br := bufio.NewReader(resp.Body)
	if _, err := io.CopyN(io.Discard, br, int64(mi)); err != nil {
		return out
	}
	lb, err := br.ReadByte()
	if err != nil || lb == 0 {
		return out
	}
	meta := make([]byte, int(lb)*16)
	if _, err := io.ReadFull(br, meta); err != nil {
		return out
	}
	if m := reTitle.FindSubmatch(meta); m != nil {
		out["title"] = strings.TrimSpace(string(m[1]))
	}
	return out
}

// handleRadioStream relays a radio stream through the app so the page can run
// it through Web Audio effects (browsers silence cross-site audio otherwise).
func handleRadioStream(w http.ResponseWriter, r *http.Request) {
	u := r.URL.Query().Get("url")
	pu, err := url.Parse(u)
	if err != nil || (pu.Scheme != "http" && pu.Scheme != "https") {
		http.Error(w, "bad url", 400)
		return
	}
	req, _ := http.NewRequestWithContext(r.Context(), "GET", u, nil)
	req.Header.Set("User-Agent", userAgent)
	resp, err := (&http.Client{}).Do(req) // no timeout: live stream
	if err != nil {
		http.Error(w, err.Error(), 502)
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		http.Error(w, "stream answered "+resp.Status, 502)
		return
	}
	ct := resp.Header.Get("Content-Type")
	if ct == "" || strings.Contains(ct, "text/html") {
		ct = "audio/mpeg"
	}
	w.Header().Set("Content-Type", ct)
	w.Header().Set("Cache-Control", "no-store")
	fl, _ := w.(http.Flusher)
	buf := make([]byte, 16<<10)
	for {
		n, err := resp.Body.Read(buf)
		if n > 0 {
			if _, werr := w.Write(buf[:n]); werr != nil {
				return
			}
			if fl != nil {
				fl.Flush()
			}
		}
		if err != nil {
			return
		}
	}
}

// ---------------------------------------------------------------- HCN news ticker
//
// HCN's site loads its news from /api/news (one JSON file per edition). The
// ticker only needs headlines, so this keeps the newest editions' titles,
// cached for 15 minutes (stale copy when offline). Clicking opens HCN's page.

type hcnStory struct {
	Title    string `json:"title"`
	Category string `json:"category"`
	Date     string `json:"date"`
}

var reEdition = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}\.json$`)

func handleHCNNews(cacheDir string) http.HandlerFunc {
	file := filepath.Join(cacheDir, "hcn-news.json")
	var mu sync.Mutex
	return func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		if st, err := os.Stat(file); err == nil && time.Since(st.ModTime()) < 15*time.Minute && r.URL.Query().Get("fresh") != "1" {
			if b, err := os.ReadFile(file); err == nil {
				w.Header().Set("Content-Type", "application/json")
				_, _ = w.Write(b)
				return
			}
		}
		out, err := fetchHCNNews(r)
		if err != nil {
			if b, e2 := os.ReadFile(file); e2 == nil {
				w.Header().Set("Content-Type", "application/json")
				_, _ = w.Write(b)
				return
			}
			http.Error(w, err.Error(), 502)
			return
		}
		b, _ := json.Marshal(out)
		_ = writeAtomic(file, b)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write(b)
	}
}

func fetchHCNNews(r *http.Request) (map[string]any, error) {
	src := "https://www.hcnradio.com/api/news"
	if v := os.Getenv("SCC_HCN_NEWS"); v != "" {
		src = v // test mock
	}
	req, _ := http.NewRequestWithContext(r.Context(), "GET", src, nil)
	req.Header.Set("User-Agent", userAgent)
	req.Header.Set("Accept", "application/json")
	resp, err := httpClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("couldn't reach HCN: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return nil, fmt.Errorf("HCN answered %d", resp.StatusCode)
	}
	var feed struct {
		LastUpdated string `json:"lastUpdated"`
		Files       []struct {
			Filename string `json:"filename"`
			Data     struct {
				Breaking struct {
					Active bool   `json:"active"`
					Text   string `json:"text"`
				} `json:"breaking"`
				MainStory        hcnStory   `json:"mainStory"`
				Editorial        hcnStory   `json:"editorial"`
				SecondaryStories []hcnStory `json:"secondaryStories"`
				QuickUpdates     []hcnStory `json:"quickUpdates"`
			} `json:"data"`
		} `json:"files"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 8<<20)).Decode(&feed); err != nil {
		return nil, fmt.Errorf("HCN news was unreadable: %v", err)
	}
	ed := feed.Files[:0:0]
	for _, f := range feed.Files {
		if reEdition.MatchString(f.Filename) {
			ed = append(ed, f)
		}
	}
	sort.Slice(ed, func(i, j int) bool { return ed[i].Filename > ed[j].Filename })
	items, seen, breaking := []hcnStory{}, map[string]bool{}, ""
	for i, f := range ed {
		if i >= 2 {
			break
		}
		if i == 0 && f.Data.Breaking.Active {
			breaking = strings.TrimSpace(f.Data.Breaking.Text)
		}
		all := append([]hcnStory{f.Data.MainStory}, f.Data.SecondaryStories...)
		all = append(all, f.Data.Editorial)
		all = append(all, f.Data.QuickUpdates...)
		for _, s := range all {
			t := strings.TrimSpace(s.Title)
			if t == "" || seen[t] {
				continue
			}
			seen[t] = true
			s.Title = t
			items = append(items, s)
		}
	}
	if len(items) > 24 {
		items = items[:24]
	}
	return map[string]any{"updated": feed.LastUpdated, "breaking": breaking, "items": items, "link": "https://www.hcnradio.com/news"}, nil
}
