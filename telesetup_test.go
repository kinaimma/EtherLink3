package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestUserCfgTelemetry(t *testing.T) {
	d := t.TempDir()
	p := filepath.Join(d, "USER.cfg")
	for _, c := range []struct {
		body string
		want bool
	}{
		{"", false},
		{"r_DisplayInfo = 2\nserver.game.telemetry.enabled = 1\n", true},
		{"Server.Game.Telemetry.Enabled=1", true},
		{"server.game.telemetry.enabled 1\r\n", true},
		{"; server.game.telemetry.enabled = 1", false},
		{"-- server.game.telemetry.enabled = 1", false},
		{"server.game.telemetry.enabled = 0", false},
		{"server.game.telemetry.enabled = 1\nserver.game.telemetry.enabled = 0", false},
		{"server.game.telemetry.trigger.actions.enabled = 1", false},
	} {
		if err := os.WriteFile(p, []byte(c.body), 0o644); err != nil {
			t.Fatal(err)
		}
		if got := userCfgTelemetry(p); got != c.want {
			t.Errorf("%q: got %v, want %v", c.body, got, c.want)
		}
	}
	if userCfgTelemetry(filepath.Join(d, "missing.cfg")) {
		t.Error("missing file counted as on")
	}
}

func TestTeleSetupFor(t *testing.T) {
	d := t.TempDir()
	os.WriteFile(filepath.Join(d, "USER.cfg"), []byte("server.game.telemetry.enabled = 1"), 0o644)
	if c := teleSetupFor(&gameInstall{Root: d, Channel: "PTU", Version: "5.0.203.1"}); c.Need != "usercfg" || !c.Done {
		t.Errorf("5.0: %+v", c)
	}
	if c := teleSetupFor(&gameInstall{Root: t.TempDir(), Channel: "LIVE", Version: "5.0.205.33738"}); c.Done {
		t.Errorf("nothing set up, counted as done: %+v", c)
	}
}
