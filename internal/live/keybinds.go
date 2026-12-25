package live

// Keybindings (Ether Link 3), a Go port of SCUnpacked/tools/keybinds_build.py: every action in the game's default profile
// (Libs/Config/defaultProfile.xml) with its English label and default keyboard/mouse, gamepad and joystick inputs.
// {"build", "maps": [{n, l, c, a: [{n, l, d, kb, gp, js, m}]}]}

import (
	"encoding/json"
	"strings"

	"sccompanion/internal/mtl"
)

func (s *Source) text(v string) string {
	v = strings.TrimSpace(v)
	if strings.HasPrefix(v, "@") {
		return s.Loc(v)
	}
	return v
}

// Keybinds returns the data set, gzipped (build: the game build it came from).
func (s *Source) Keybinds(build string) ([]byte, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	b := s.read("Libs/Config/defaultProfile.xml")
	if b == nil {
		return nil, errNoFile
	}
	root, err := mtl.Parse(b)
	if err != nil {
		return nil, err
	}
	maps := []any{}
	for _, am := range root.Kids {
		if am.Tag != "actionmap" {
			continue
		}
		acts := []any{}
		for _, a := range am.Kids {
			if a.Tag != "action" || a.S("name") == "" {
				continue
			}
			e := map[string]any{"n": a.S("name")}
			if l := s.text(a.S("UILabel")); l != "" {
				e["l"] = l
			}
			if d := s.text(a.S("UIDescription")); d != "" {
				e["d"] = d
			}
			kb, mouse := strings.TrimSpace(a.S("keyboard")), strings.TrimSpace(a.S("mouse"))
			if kb != "" {
				e["kb"] = kb
			} else if mouse != "" {
				e["kb"] = mouse
			}
			if gp := strings.TrimSpace(a.S("gamepad")); gp != "" {
				e["gp"] = gp
			}
			if js := strings.TrimSpace(a.S("joystick")); js != "" {
				e["js"] = js
			}
			if m := a.S("activationMode"); m != "" {
				e["m"] = m
			}
			acts = append(acts, e)
		}
		if len(acts) > 0 {
			l := s.text(am.S("UILabel"))
			if l == "" {
				l = am.S("name")
			}
			mp := map[string]any{"n": am.S("name"), "l": l, "a": acts}
			mp["c"] = s.text(am.S("UICategory"))
			maps = append(maps, mp)
		}
	}
	j, _ := json.Marshal(map[string]any{"build": build, "maps": maps})
	return gz(j), nil
}
