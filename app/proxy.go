package main

import (
	"bufio"
	"context"
	"crypto/sha1"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

var userAgent = "SC-EtherLink/" + appVersion + " (personal desktop tool)"

var httpClient = &http.Client{Timeout: 25 * time.Second}

// ---------------------------------------------------------------- Star Citizen Wiki API proxy

// wikiProxy forwards read-only requests to api.star-citizen.wiki with a disk
// cache (so repeat searches are instant and the public API isn't hammered) and
// a small rate limit.
type wikiProxy struct {
	dir   string
	ttl   time.Duration
	pathR *regexp.Regexp
	gate  *upstreamGate // spacing, one call per address, a pause after failures (upstream.go)
}

func newWikiProxy(dir string) *wikiProxy {
	_ = os.MkdirAll(dir, 0o755)
	return &wikiProxy{dir: dir, ttl: 12 * time.Hour, pathR: regexp.MustCompile(`^/api/[A-Za-z0-9._~/-]+$`), gate: newUpstreamGate("The Star Citizen Wiki API", 350*time.Millisecond)}
}

// wikiMissTTL: how long a "not found" is remembered (12-21 drill: pages asked again for the same missing locations on
// every visit)
const wikiMissTTL = time.Hour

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

	miss := strings.TrimSuffix(file, ".json") + ".miss"
	if st, err := os.Stat(miss); err == nil && !fresh && time.Since(st.ModTime()) < wikiMissTTL {
		if b, err := os.ReadFile(miss); err == nil && len(b) > 3 {
			w.Header().Set("X-Cache", "hit")
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(int(b[0]-'0')*100 + int(b[1]-'0')*10 + int(b[2]-'0'))
			_, _ = w.Write(b[3:])
			return
		}
	}
	body, code, err := p.gate.do(r.Context(), upstream, func(ctx context.Context) ([]byte, int, error) {
		req, _ := http.NewRequestWithContext(ctx, "GET", upstream, nil)
		req.Header.Set("User-Agent", userAgent)
		req.Header.Set("Accept", "application/json")
		resp, err := httpClient.Do(req)
		if err != nil {
			return nil, 0, err
		}
		defer resp.Body.Close()
		b, err := io.ReadAll(io.LimitReader(resp.Body, 16<<20))
		if err != nil {
			return nil, 0, err
		}
		if resp.StatusCode != 200 {
			return b, resp.StatusCode, fmt.Errorf("Star Citizen Wiki API answered %d", resp.StatusCode)
		}
		return b, 200, nil
	})
	if code == 404 || code == 422 { // not found: pass it on, and remember it for a while
		_ = writeFileAtomic(miss, append([]byte(strconv.Itoa(code)), body...), false)
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(code)
		_, _ = w.Write(body)
		return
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
	_ = writeFileAtomic(file, body, false) // a cache: no need to wait for the disk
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

// The radio URL is typed or pasted by the player (or comes from a scan), so the app must not become a way for a page
// to reach this PC's or the LAN's own services (router pages, other local apps) (stress test 12-20). The address is
// checked after the name is resolved, at every connection (redirects too), so a name that points home is caught.
var radioDialer = &net.Dialer{Timeout: 15 * time.Second, KeepAlive: 30 * time.Second, Control: publicOnly}

var radioTransport = &http.Transport{
	Proxy: nil, // a local proxy would itself be refused by publicOnly
	DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
		return radioDialer.DialContext(ctx, network, addr)
	},
	TLSHandshakeTimeout: 15 * time.Second,
	MaxIdleConns:        8,
	IdleConnTimeout:     60 * time.Second,
	ForceAttemptHTTP2:   true, // as the default transport does (a custom DialContext turns it off otherwise)
}

var radioCGNAT = netip.MustParsePrefix("100.64.0.0/10")

func publicOnly(network, address string, _ syscall.RawConn) error {
	host, _, err := net.SplitHostPort(address)
	if err != nil {
		return err
	}
	ip, err := netip.ParseAddr(host)
	if err != nil {
		return err
	}
	ip = ip.Unmap()
	if !ip.IsGlobalUnicast() || ip.IsPrivate() || radioCGNAT.Contains(ip) {
		return fmt.Errorf("%s is a local or private address: radio streams must be on the internet", ip)
	}
	return nil
}

// radioType: the stream's Content-Type if it is a media type; anything else (an HTML page, a script) is served as
// audio, never as something the app window would run
func radioType(ct string) string {
	mt := strings.ToLower(strings.TrimSpace(strings.SplitN(ct, ";", 2)[0]))
	switch {
	case strings.HasPrefix(mt, "audio/"), mt == "application/ogg",
		mt == "application/vnd.apple.mpegurl", mt == "application/x-mpegurl":
		return ct
	}
	return "audio/mpeg"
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
	if len(icyStore) >= 64 { // (stress test 12-20) one entry per URL ever asked about: kept small
		var oldest string
		for k, c := range icyStore {
			if time.Since(c.at) > 20*time.Second {
				delete(icyStore, k)
			} else if oldest == "" || c.at.Before(icyStore[oldest].at) {
				oldest = k
			}
		}
		if len(icyStore) >= 64 {
			delete(icyStore, oldest)
		}
	}
	icyStore[u] = icyCache{time.Now(), res}
	icyMu.Unlock()
	writeJSON(w, res)
}

func readICY(u string) map[string]string {
	out := map[string]string{}
	c := &http.Client{Timeout: 8 * time.Second, Transport: radioTransport}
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
	resp, err := (&http.Client{Transport: radioTransport}).Do(req) // no timeout: live stream
	if err != nil {
		http.Error(w, err.Error(), 502)
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		http.Error(w, "stream answered "+resp.Status, 502)
		return
	}
	w.Header().Set("Content-Type", radioType(resp.Header.Get("Content-Type")))
	w.Header().Set("X-Content-Type-Options", "nosniff")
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
		_ = writeFileAtomic(file, b, false) // a cache: no need to wait for the disk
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
