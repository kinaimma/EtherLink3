package main

// Ether Link 3: the game install the app reads its game data from (Data.p4k), found the same way for
// Game.log, game settings and game data so they can never point at different installs.
//
// Order (first valid hit wins; a folder is valid when it holds Data.p4k and build_manifest.id):
//  1. the folder set in Systems → Game folder (settings "game".path),
//  2. the channel set there ("game".channel) among every install found below,
//  3. the running game (the foreground StarCitizen.exe), then the install whose Game.log was written last,
//  4. the RSI Launcher's own log (%APPDATA%\rsilauncher\logs\log.log: "Launching Star Citizen LIVE from (…)",
//     "Installing Star Citizen PTU … at <library>"),
//  5. known folders on every drive A–Z.
// Read-only: nothing in the game folder is ever written.

import (
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

var gameChannels = []string{"LIVE", "PTU", "EPTU", "TECH-PREVIEW", "HOTFIX"}

var gameBases = []string{
	`Program Files\Roberts Space Industries\StarCitizen`,
	`Roberts Space Industries\StarCitizen`,
	`Games\Roberts Space Industries\StarCitizen`,
	`Games\StarCitizen`,
	`StarCitizen`,
}

// gameInstall is one channel folder (…\StarCitizen\LIVE) and the build in it.
type gameInstall struct {
	Root    string `json:"root"`
	Channel string `json:"channel"`
	Version string `json:"version"` // build_manifest Data.Version, e.g. 4.10.201.48085
	Build   string `json:"build"`   // Data.BuildId
	Branch  string `json:"branch"`
	Change  string `json:"change"`
	Date    string `json:"date"`
	Key     string `json:"key"` // cache folder name: <version>-<first 8 of BuildId>
	P4kSize int64  `json:"p4kSize"`
	P4kMod  int64  `json:"p4kMod"`
	Source  string `json:"source"` // manual, running, gamelog, launcher, scan
}

func (g *gameInstall) p4k() string { return filepath.Join(g.Root, "Data.p4k") }

// readInstall checks one channel folder; nil when it isn't a game install.
func readInstall(root, source string) *gameInstall {
	if root == "" {
		return nil
	}
	st, err := os.Stat(filepath.Join(root, "Data.p4k"))
	if err != nil || st.IsDir() {
		return nil
	}
	b, err := os.ReadFile(filepath.Join(root, "build_manifest.id"))
	if err != nil {
		return nil
	}
	var m struct {
		Data map[string]string `json:"Data"`
	}
	if json.Unmarshal(b, &m) != nil || m.Data == nil || m.Data["Version"] == "" {
		return nil
	}
	bid := strings.ReplaceAll(m.Data["BuildId"], "-", "")
	if len(bid) > 8 {
		bid = bid[:8]
	}
	if bid == "" {
		bid = m.Data["RequestedP4ChangeNum"]
	}
	return &gameInstall{Root: filepath.Clean(root), Channel: strings.ToUpper(filepath.Base(filepath.Clean(root))),
		Version: m.Data["Version"], Build: m.Data["BuildId"], Branch: m.Data["Branch"], Change: m.Data["RequestedP4ChangeNum"],
		Date: m.Data["BuildDateStamp"], Key: safeKey(m.Data["Version"] + "-" + bid), P4kSize: st.Size(), P4kMod: st.ModTime().UnixMilli(), Source: source}
}

var reUnsafeKey = regexp.MustCompile(`[^A-Za-z0-9._-]+`)

// safeKey: a channel or build key as a folder name. Never "", "." or ".." (stress test 12-20: an imported cache zip
// naming its channel and key ".." made the import's destination %LOCALAPPDATA% itself, which was then discarded)
func safeKey(s string) string {
	k := reUnsafeKey.ReplaceAllString(s, "_")
	if strings.Trim(k, ".") == "" {
		return "_" + strings.ReplaceAll(k, ".", "_")
	}
	return k
}

// within: p is inside root (not root itself), after cleaning
func within(root, p string) bool {
	rel, err := filepath.Rel(filepath.Clean(root), filepath.Clean(p))
	return err == nil && rel != "." && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)) && !filepath.IsAbs(rel)
}

// manualRoots turns what a player may paste (the library folder, the channel folder, Bin64, Data.p4k or
// StarCitizen.exe) into channel folders to try.
func manualRoots(p, channel string) []string {
	p = strings.Trim(strings.TrimSpace(p), `"`)
	if p == "" {
		return nil
	}
	p = filepath.Clean(p)
	if st, err := os.Stat(p); err == nil && !st.IsDir() {
		p = filepath.Dir(p)
	}
	if strings.EqualFold(filepath.Base(p), "Bin64") {
		p = filepath.Dir(p)
	}
	out := []string{p}
	chs := gameChannels
	if channel != "" {
		chs = append([]string{channel}, gameChannels...)
	}
	for _, ch := range chs {
		out = append(out, filepath.Join(p, ch), filepath.Join(p, "StarCitizen", ch))
	}
	return out
}

var (
	reLauncherRun     = regexp.MustCompile(`Launching Star Citizen ([A-Z-]+) from \((.+?)\)`)
	reLauncherInstall = regexp.MustCompile(`(?:Installing|Verifying) Star Citizen ([A-Z-]+) \S+ at (.+?) \(`)
)

// launcherRoots reads the RSI Launcher's log for the folders it launched or installed the game in, newest
// first. Only its plain log: the launcher's settings store is encrypted and is left alone.
func launcherRoots() []string {
	ad := os.Getenv("APPDATA")
	if ad == "" {
		return nil
	}
	b, err := os.ReadFile(filepath.Join(ad, "rsilauncher", "logs", "log.log"))
	if err != nil {
		return nil
	}
	return parseLauncherLog(string(b))
}

func parseLauncherLog(s string) []string {
	unesc := func(p string) string { return strings.ReplaceAll(p, `\\`, `\`) }
	type hit struct {
		at   int
		root string
	}
	var hits []hit
	for _, m := range reLauncherRun.FindAllStringSubmatchIndex(s, -1) {
		hits = append(hits, hit{m[0], unesc(s[m[4]:m[5]])})
	}
	for _, m := range reLauncherInstall.FindAllStringSubmatchIndex(s, -1) {
		hits = append(hits, hit{m[0], filepath.Join(unesc(s[m[4]:m[5]]), s[m[2]:m[3]])})
	}
	sort.Slice(hits, func(i, j int) bool { return hits[i].at > hits[j].at })
	seen := map[string]bool{}
	var out []string
	for _, h := range hits {
		k := strings.ToLower(filepath.Clean(h.root))
		if !seen[k] {
			seen[k] = true
			out = append(out, h.root)
		}
	}
	return out
}

// scanRoots: the known install folders on every drive that exists.
func scanRoots() []string {
	var out []string
	for d := 'A'; d <= 'Z'; d++ {
		drive := string(d) + `:\`
		if _, err := os.Stat(drive); err != nil {
			continue
		}
		for _, base := range gameBases {
			if _, err := os.Stat(drive + base); err != nil {
				continue
			}
			for _, ch := range gameChannels {
				out = append(out, drive+base+`\`+ch)
			}
		}
	}
	return out
}

type gameSettings struct {
	Path    string `json:"path"`
	Channel string `json:"channel"`
	Data    string `json:"data"` // "" (game files) or "shipped": use the data built into the app (comparison)
}

// gameLocator finds the install and remembers the answer (a scan touches every drive, so it is cached
// until the settings change or Detect again is pressed).
type gameLocator struct {
	settingsPath string
	glog         *gameLog

	mu       sync.Mutex
	cur      *gameInstall
	all      []*gameInstall
	at       time.Time
	set      gameSettings
	lastNote string
	chosen   atomic.Value // string: the root when the player chose the folder or channel, else ""
}

// preferredRoot is read by Game.log without taking the locator's lock (the locator itself asks Game.log).
func (l *gameLocator) preferredRoot() string {
	s, _ := l.chosen.Load().(string)
	return s
}

func (l *gameLocator) settings() gameSettings {
	var s struct {
		Game gameSettings `json:"game"`
	}
	if b, err := os.ReadFile(l.settingsPath); err == nil {
		_ = json.Unmarshal(b, &s)
	}
	s.Game.Channel = strings.ToUpper(strings.TrimSpace(s.Game.Channel))
	return s.Game
}

// install returns the chosen install (nil when none is found). force re-scans.
func (l *gameLocator) install(force bool) *gameInstall {
	set := l.settings()
	l.mu.Lock()
	defer l.mu.Unlock()
	if !force && set == l.set && !l.at.IsZero() && time.Since(l.at) < 10*time.Minute {
		if l.cur == nil || l.cur.stillSame() {
			return l.cur
		}
	}
	l.set, l.at = set, time.Now()
	l.cur, l.all, l.lastNote = l.locate(set)
	root := ""
	if l.cur != nil && (set.Path != "" || set.Channel != "") {
		root = l.cur.Root
	}
	l.chosen.Store(root)
	return l.cur
}

func (g *gameInstall) stillSame() bool {
	st, err := os.Stat(g.p4k())
	return err == nil && st.Size() == g.P4kSize && st.ModTime().UnixMilli() == g.P4kMod
}

func (l *gameLocator) locate(set gameSettings) (*gameInstall, []*gameInstall, string) {
	if set.Path != "" {
		var found []*gameInstall
		seen := map[string]bool{}
		for _, r := range manualRoots(set.Path, set.Channel) {
			k := strings.ToLower(filepath.Clean(r))
			if seen[k] {
				continue
			}
			seen[k] = true
			if g := readInstall(r, "manual"); g != nil {
				found = append(found, g) // a library folder lists every channel in it; the first is the pick
			}
		}
		if len(found) > 0 {
			return found[0], found, ""
		}
	}
	note := ""
	if set.Path != "" {
		note = "No game install in the folder you set; found one automatically instead."
	}
	var all []*gameInstall
	seen := map[string]bool{}
	add := func(root, src string) *gameInstall {
		k := strings.ToLower(filepath.Clean(root))
		if root == "" || seen[k] {
			return nil
		}
		seen[k] = true
		if g := readInstall(root, src); g != nil {
			all = append(all, g)
			return g
		}
		return nil
	}
	var running, recent *gameInstall
	if exe := foregroundExePath(); exe != "" && strings.EqualFold(filepath.Base(exe), "StarCitizen.exe") {
		running = add(filepath.Dir(filepath.Dir(exe)), "running")
	}
	if l.glog != nil {
		l.glog.mu.Lock()
		p := l.glog.locate()
		l.glog.mu.Unlock()
		if p != "" {
			recent = add(filepath.Dir(p), "gamelog")
		}
	}
	for _, r := range launcherRoots() {
		add(r, "launcher")
	}
	for _, r := range scanRoots() {
		add(r, "scan")
	}
	if len(all) == 0 {
		return nil, nil, note
	}
	pick := func() *gameInstall {
		if set.Channel != "" {
			for _, g := range all {
				if g.Channel == set.Channel {
					return g
				}
			}
		}
		if running != nil {
			return running
		}
		if recent != nil {
			return recent
		}
		for _, g := range all {
			if g.Channel == "LIVE" {
				return g
			}
		}
		return all[0]
	}
	return pick(), all, note
}

// status for Systems → Game folder.
func (l *gameLocator) status() map[string]any {
	l.mu.Lock()
	defer l.mu.Unlock()
	return map[string]any{"install": l.cur, "installs": l.all, "settings": l.set, "note": l.lastNote, "checked": l.at.UnixMilli()}
}
