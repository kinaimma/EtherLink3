package main

import (
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

// Is the game set up to serve telemetry? (Interlink's "TELEMETRY SETUP IS NOT COMPLETED" notice, 12-18.)
// Read-only check (Star Citizen 5.0, CIG SDK docs/telemetry-service.md): Game Telemetry = Yes in the game's options,
// which saves a passphrase in the player profile the first time, or `server.game.telemetry.enabled = 1` in USER.cfg.
// Done = either one. Game actions (Phone link) also need Game Telemetry Actions = Yes /
// `server.game.telemetry.trigger.actions.enabled = 1`; only the USER.cfg line can be checked from outside.
// (The 4.x environment-variable step was removed 12-19, after 5.0 went LIVE.)
// Nothing is written: Settings › Telemetry setup shows the steps.

type teleSetupChannel struct {
	Channel string `json:"channel"`
	Version string `json:"version"`
	Need    string `json:"need"` // usercfg
	Done    bool   `json:"done"`
	Path    string `json:"path,omitempty"` // USER.cfg, for usercfg
	Via     string `json:"via,omitempty"`  // option (a passphrase in the profile) | usercfg
	HasPass bool   `json:"hasPass"`        // a passphrase was found (profile or USER.cfg)
	Actions bool   `json:"actions"`        // trigger actions on in USER.cfg (the in-game option can't be read)
}

var reUserCfgTele = regexp.MustCompile(`(?i)^\s*server\.game\.telemetry\.enabled\s*=?\s*(\S+)`)
var reUserCfgActions = regexp.MustCompile(`(?i)^\s*server\.game\.telemetry\.trigger\.actions\.enabled\s*=?\s*(\S+)`)

// userCfgTelemetry reports whether a USER.cfg turns telemetry on. Comment lines (";", "--", "//", "#") don't count.
func userCfgTelemetry(path string) bool { return userCfgFlag(path, reUserCfgTele) }

// userCfgFlag: the last uncommented line matching re sets it to 1/true or not.
func userCfgFlag(path string, re *regexp.Regexp) bool {
	b, err := os.ReadFile(path)
	if err != nil {
		return false
	}
	on := false
	for _, ln := range strings.Split(string(b), "\n") {
		t := strings.TrimSpace(ln)
		if t == "" || strings.HasPrefix(t, ";") || strings.HasPrefix(t, "--") || strings.HasPrefix(t, "//") || strings.HasPrefix(t, "#") {
			continue
		}
		if m := re.FindStringSubmatch(t); m != nil {
			v := strings.Trim(strings.TrimSuffix(m[1], ";"), `"'`)
			on = v == "1" || strings.EqualFold(v, "true") // the last line wins, as in the game
		}
	}
	return on
}

func teleSetupFor(g *gameInstall) teleSetupChannel {
	c := teleSetupChannel{Channel: g.Channel, Version: g.Version, Need: "usercfg", Path: filepath.Join(g.Root, "USER.cfg")}
	cfgOn := userCfgTelemetry(c.Path)
	c.HasPass = len(passphrases(g.Root)) > 0
	c.Actions = userCfgFlag(c.Path, reUserCfgActions)
	switch {
	case cfgOn:
		c.Done, c.Via = true, "usercfg"
	case c.HasPass:
		c.Done, c.Via = true, "option"
	}
	return c
}

// GET /api/telemetry/setup → {found, current: {...}, channels: [...]}. current is the install Ether Link uses.
func (a *app) handleTeleSetup(w http.ResponseWriter, r *http.Request) {
	out := map[string]any{"found": false}
	if a.gloc != nil {
		if cur := a.gloc.install(false); cur != nil {
			out["found"] = true
			out["current"] = teleSetupFor(cur)
			a.gloc.mu.Lock()
			all := append([]*gameInstall(nil), a.gloc.all...)
			a.gloc.mu.Unlock()
			var chs []teleSetupChannel
			for _, g := range all {
				chs = append(chs, teleSetupFor(g))
			}
			out["channels"] = chs
		}
	}
	writeJSON(w, out)
}
