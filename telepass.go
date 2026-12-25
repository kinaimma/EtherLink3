package main

import (
	"encoding/xml"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"
)

// The telemetry passphrase (Star Citizen 5.0, CIG's SDK docs/telemetry-service.md): every call to the game's
// telemetry service carries `authorization: Bearer <passphrase>`. When the player turns Game Telemetry on in the
// game (Options › Comms, FOIP, VR & Head Tracking) and the passphrase is empty, the game makes one and saves it in
// the player profile: <channel>\USER\Client\<n>\Profiles\default\attributes.xml, <Attr name="GameTelemetryPassphrase"
// value="…"/>. It can also be set with `server.game.telemetry.passphrase` in USER.cfg. Ether Link reads both (read
// only), newest profile first, as CIG's StarDeck plugin does; a passphrase typed in Interlink › Settings wins.
// The passphrase is never logged and never leaves this PC (not in /api/telemetry/state, not to the fleet or phone).

const passphraseMax = 128

// cleanPassphrase trims it; "" when empty, ok=false when it isn't 1–128 printable ASCII characters.
func cleanPassphrase(s string) (string, bool) {
	s = strings.TrimSpace(s)
	if s == "" {
		return "", true
	}
	if len(s) > passphraseMax {
		return "", false
	}
	for i := 0; i < len(s); i++ {
		if s[i] < 0x20 || s[i] > 0x7e {
			return "", false
		}
	}
	return s, true
}

// childFold finds a child of dir by name, ignoring case (the game writes USER, user, Client, client…).
func childFold(dir, name string) string {
	es, err := os.ReadDir(dir)
	if err != nil {
		return ""
	}
	for _, e := range es {
		if strings.EqualFold(e.Name(), name) {
			return filepath.Join(dir, e.Name())
		}
	}
	return ""
}

// profileFiles: every client's default attributes.xml under a channel folder, newest first.
func profileFiles(root string) []string {
	user := childFold(root, "USER")
	if user == "" {
		return nil
	}
	clients := childFold(user, "Client")
	if clients == "" {
		return nil
	}
	es, err := os.ReadDir(clients)
	if err != nil {
		return nil
	}
	type pf struct {
		path string
		mod  time.Time
	}
	var out []pf
	for _, e := range es {
		if !e.IsDir() {
			continue
		}
		prof := childFold(filepath.Join(clients, e.Name()), "Profiles")
		if prof == "" {
			continue
		}
		def := childFold(prof, "default")
		if def == "" {
			continue
		}
		f := childFold(def, "attributes.xml")
		if f == "" {
			continue
		}
		if st, err := os.Stat(f); err == nil && !st.IsDir() {
			out = append(out, pf{f, st.ModTime()})
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if !out[i].mod.Equal(out[j].mod) {
			return out[i].mod.After(out[j].mod)
		}
		return out[i].path < out[j].path
	})
	paths := make([]string, len(out))
	for i, p := range out {
		paths[i] = p.path
	}
	return paths
}

// attributesPassphrase reads GameTelemetryPassphrase from one attributes.xml ("" when missing or not valid).
func attributesPassphrase(data []byte) string {
	var doc struct {
		Attrs []struct {
			Name  string `xml:"name,attr"`
			Value string `xml:"value,attr"`
		} `xml:"Attr"`
	}
	if xml.Unmarshal(data, &doc) != nil {
		return ""
	}
	for _, a := range doc.Attrs {
		if a.Name == "GameTelemetryPassphrase" {
			p, ok := cleanPassphrase(a.Value)
			if !ok {
				return ""
			}
			return p
		}
	}
	return ""
}

var reUserCfgPass = regexp.MustCompile(`(?i)^\s*server\.game\.telemetry\.passphrase\s*=?\s*(.*)$`)

// userCfgPassphrase: `server.game.telemetry.passphrase = …` in a USER.cfg; the last line wins, comments don't count.
func userCfgPassphrase(path string) string {
	b, err := os.ReadFile(path)
	if err != nil {
		return ""
	}
	pass := ""
	for _, ln := range strings.Split(string(b), "\n") {
		t := strings.TrimSpace(ln)
		if t == "" || strings.HasPrefix(t, ";") || strings.HasPrefix(t, "--") || strings.HasPrefix(t, "//") || strings.HasPrefix(t, "#") {
			continue
		}
		if m := reUserCfgPass.FindStringSubmatch(t); m != nil {
			v := strings.Trim(strings.TrimSpace(m[1]), `"'`)
			if p, ok := cleanPassphrase(v); ok {
				pass = p
			}
		}
	}
	return pass
}

type passCandidate struct {
	pass, src string // src: manual | usercfg | profile
}

// passphrases for one channel folder, in the order to try them: USER.cfg (it sets the console variable when the game
// starts) then each profile, newest first. Duplicates are dropped.
func passphrases(root string) []passCandidate {
	if root == "" {
		return nil
	}
	var out []passCandidate
	seen := map[string]bool{}
	add := func(p, src string) {
		if p != "" && !seen[p] {
			seen[p] = true
			out = append(out, passCandidate{p, src})
		}
	}
	add(userCfgPassphrase(filepath.Join(root, "USER.cfg")), "usercfg")
	for _, f := range profileFiles(root) {
		if b, err := os.ReadFile(f); err == nil {
			add(attributesPassphrase(b), "profile")
		}
	}
	return out
}
