package main

import (
	"bytes"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

// Game settings and keybindings (Systems → Game settings / Keybindings).
//
// The game keeps the player's settings in its own folder:
//   <channel>\user\client\0\Profiles\default\attributes.xml  (graphics, audio, controls…)
//   <channel>\user\client\0\Profiles\default\actionmaps.xml  (custom keybindings)
//   <channel>\USER.cfg                                        (console variables)
// The app only reads them unless the player presses Save. A save:
//   - is refused while StarCitizen.exe is running (the game rewrites these on exit),
//   - is refused if the file changed since it was read,
//   - must be well-formed XML for the .xml files,
//   - copies the current file to the app's cache folder first (gamecfg-backups), never into the game folder,
//   - is written atomically (temp file + rename).

type gameCfg struct {
	glog  *gameLog
	loc   *gameLocator // Ether Link 3: the one game install everything reads
	cache string
}

var gameCfgFiles = map[string]string{
	"attributes": `user\client\0\Profiles\default\attributes.xml`,
	"actionmaps": `user\client\0\Profiles\default\actionmaps.xml`,
	"usercfg":    `USER.cfg`,
}

// channelDir is the game channel folder (…\StarCitizen\LIVE), found the same
// way as Game.log.
func (c *gameCfg) channelDir() string {
	if c.loc != nil {
		if g := c.loc.install(false); g != nil {
			return g.Root
		}
	}
	c.glog.mu.Lock()
	p := c.glog.locate()
	c.glog.mu.Unlock()
	if p == "" {
		return ""
	}
	return filepath.Dir(p)
}

func (c *gameCfg) path(kind string) (string, error) {
	rel, ok := gameCfgFiles[kind]
	if !ok {
		return "", errors.New("unknown file")
	}
	ch := c.channelDir()
	if ch == "" {
		return "", errors.New("couldn't find the game folder. Start Star Citizen once (or set the Game.log path in Telemetry), then try again")
	}
	return filepath.Join(ch, filepath.FromSlash(strings.ReplaceAll(rel, `\`, "/"))), nil
}

func (c *gameCfg) backupDir() string { return filepath.Join(c.cache, "gamecfg-backups") }

func (c *gameCfg) handle(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		c.get(w, r)
	case http.MethodPost:
		c.post(w, r)
	default:
		http.Error(w, "method not allowed", 405)
	}
}

func (c *gameCfg) get(w http.ResponseWriter, r *http.Request) {
	out := map[string]any{"channel": c.channelDir(), "running": gameRunning(), "backupDir": c.backupDir()}
	files := map[string]any{}
	for kind := range gameCfgFiles {
		p, err := c.path(kind)
		if err != nil {
			out["error"] = err.Error()
			break
		}
		f := map[string]any{"path": p}
		if st, err := os.Stat(p); err == nil {
			b, err := os.ReadFile(p)
			if err == nil && len(b) < 4<<20 {
				f["text"], f["mtime"], f["size"] = string(b), st.ModTime().UnixMilli(), st.Size()
			}
		} else {
			f["missing"] = true
		}
		files[kind] = f
	}
	out["files"] = files
	out["backups"] = c.listBackups()
	writeJSON(w, out)
}

type gameCfgSave struct {
	Kind    string `json:"kind"`
	Text    string `json:"text"`
	Mtime   int64  `json:"mtime"`   // the mtime the page read; 0 for a file that didn't exist
	Restore string `json:"restore"` // a backup file name to put back instead of Text
}

func (c *gameCfg) post(w http.ResponseWriter, r *http.Request) {
	var req gameCfgSave
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<20)).Decode(&req); err != nil {
		http.Error(w, "bad request", 400)
		return
	}
	p, err := c.path(req.Kind)
	if err != nil {
		http.Error(w, err.Error(), 400)
		return
	}
	if gameRunning() {
		http.Error(w, "Star Citizen is running. Close the game first: it writes these files when it exits and would undo the change", 409)
		return
	}
	if req.Restore != "" {
		name := filepath.Base(req.Restore)
		if !strings.HasPrefix(name, req.Kind+"-") {
			http.Error(w, "that backup is for another file", 400)
			return
		}
		b, err := os.ReadFile(filepath.Join(c.backupDir(), name))
		if err != nil {
			http.Error(w, "backup not found", 404)
			return
		}
		req.Text = string(b)
	} else if st, err := os.Stat(p); err == nil && req.Mtime != st.ModTime().UnixMilli() {
		http.Error(w, "the file changed since it was loaded (the game may have saved it). Reload and make the change again", 409)
		return
	}
	if strings.HasSuffix(p, ".xml") {
		if err := wellFormed(req.Text); err != nil {
			http.Error(w, "not saved, the XML isn't valid: "+err.Error(), 400)
			return
		}
	}
	if old, err := os.ReadFile(p); err == nil {
		if err := os.MkdirAll(c.backupDir(), 0o755); err != nil {
			http.Error(w, err.Error(), 500)
			return
		}
		bk := filepath.Join(c.backupDir(), fmt.Sprintf("%s-%s-%s%s", req.Kind, filepath.Base(c.channelDir()), time.Now().Format("20060102-150405"), filepath.Ext(p)))
		if err := os.WriteFile(bk, old, 0o644); err != nil {
			http.Error(w, "couldn't make a backup, nothing was changed: "+err.Error(), 500)
			return
		}
		c.pruneBackups(req.Kind, 30)
	}
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	if err := writeAtomic(p, []byte(req.Text)); err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	c.get(w, r)
}

func wellFormed(s string) error {
	d := xml.NewDecoder(bytes.NewReader([]byte(s)))
	for {
		_, err := d.Token()
		if err == io.EOF {
			return nil
		}
		if err != nil {
			return err
		}
	}
}

func (c *gameCfg) listBackups() []map[string]any {
	ents, _ := os.ReadDir(c.backupDir())
	var out []map[string]any
	for _, e := range ents {
		if info, err := e.Info(); err == nil && !e.IsDir() {
			out = append(out, map[string]any{"name": e.Name(), "at": info.ModTime().UnixMilli(), "size": info.Size()})
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i]["at"].(int64) > out[j]["at"].(int64) })
	return out
}

func (c *gameCfg) pruneBackups(kind string, keep int) {
	n := 0
	for _, b := range c.listBackups() {
		if name := b["name"].(string); strings.HasPrefix(name, kind+"-") {
			if n++; n > keep {
				_ = os.Remove(filepath.Join(c.backupDir(), name))
			}
		}
	}
}
