package main

import (
	"strings"
	"testing"
)

func TestLootPathBodyPlace(t *testing.T) {
	d := &lootData{Locations: []lootLocation{
		{Name: "Shubin Mining Facility SCD-1", Body: "Daymar", System: "Stanton"},
		{Name: "HDMS-Oparei", Body: "Hurston", System: "Stanton"},
		{Name: "Rat's Nest", Body: "Monox", System: "Pyro"},
		{Name: "unnamed", Body: "", System: "Stanton"},
	}}
	l := &lootStore{}
	for _, c := range []struct{ sys, path, body, place string }{
		{"Stanton", "Crusader|Daymar|Shubin Mining Facility SCD-1", "Daymar", "Shubin Mining Facility SCD-1"},
		{"Stanton", "Crusader|Daymar", "Daymar", ""},
		{"Stanton", "Hurston|Lorville|Teasa Spaceport", "Lorville", ""},
		{"Pyro", "Pyro II|Rat's Nest", "Pyro II", "Rat's Nest"},
		{"Stanton", "Port Olisar", "", "Port Olisar"},
	} {
		b, p := l.pathBodyPlace(d, c.sys, strings.Split(c.path, "|"), nil)
		if b != c.body || p != c.place {
			t.Errorf("%s: got %q / %q, want %q / %q", c.path, b, p, c.body, c.place)
		}
	}
	// a translated game: no display name matches, the record names do
	if b, _ := l.pathBodyPlace(d, "Stanton", []string{"克鲁塞德", "戴玛尔"}, []string{"Stanton2", "Stanton2b"}); b != "Daymar" {
		t.Errorf("ids fallback: got %q", b)
	}
}
