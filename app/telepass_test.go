package main

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestCleanPassphrase(t *testing.T) {
	if p, ok := cleanPassphrase("  pilot-vanguard-missile\n"); !ok || p != "pilot-vanguard-missile" {
		t.Fatalf("trim: %q %v", p, ok)
	}
	if p, ok := cleanPassphrase(" \t "); !ok || p != "" {
		t.Fatalf("blank: %q %v", p, ok)
	}
	if _, ok := cleanPassphrase("pilot-vänguard"); ok {
		t.Fatal("non-ASCII accepted")
	}
	if _, ok := cleanPassphrase(strings.Repeat("a", 128)); !ok {
		t.Fatal("128 refused")
	}
	if _, ok := cleanPassphrase(strings.Repeat("a", 129)); ok {
		t.Fatal("129 accepted")
	}
}

func TestAttributesPassphrase(t *testing.T) {
	x := `<Attributes Version="1"><Attr name="FOV" value="90"/><Attr name="GameTelemetryPassphrase" value=" secret words "/></Attributes>`
	if p := attributesPassphrase([]byte(x)); p != "secret words" {
		t.Fatalf("got %q", p)
	}
	if p := attributesPassphrase([]byte(`<Attributes><Attr name="GameTelemetryPassphrase" value="  "/></Attributes>`)); p != "" {
		t.Fatalf("blank: %q", p)
	}
	if p := attributesPassphrase([]byte(`<Attributes><Attr name="Game`)); p != "" {
		t.Fatalf("broken xml: %q", p)
	}
}

func TestUserCfgPassphrase(t *testing.T) {
	dir := t.TempDir()
	f := filepath.Join(dir, "USER.cfg")
	os.WriteFile(f, []byte("; server.game.telemetry.passphrase = old\nserver.game.telemetry.enabled = 1\nserver.game.telemetry.passphrase = MySecret123\r\n"), 0o644)
	if p := userCfgPassphrase(f); p != "MySecret123" {
		t.Fatalf("got %q", p)
	}
}

func TestPassphrasesOrderAndSetup(t *testing.T) {
	root := filepath.Join(t.TempDir(), "LIVE")
	mk := func(client, pass string, age time.Duration) {
		d := filepath.Join(root, "user", "client", client, "Profiles", "default")
		os.MkdirAll(d, 0o755)
		f := filepath.Join(d, "attributes.xml")
		os.WriteFile(f, []byte(`<Attributes><Attr name="GameTelemetryPassphrase" value="`+pass+`"/></Attributes>`), 0o644)
		at := time.Now().Add(-age)
		os.Chtimes(f, at, at)
	}
	mk("0", "older", time.Hour)
	mk("1", "newer", time.Minute)
	c := passphrases(root)
	if len(c) != 2 || c[0].pass != "newer" || c[0].src != "profile" || c[1].pass != "older" {
		t.Fatalf("profiles: %+v", c)
	}
	os.WriteFile(filepath.Join(root, "USER.cfg"), []byte("server.game.telemetry.passphrase = fromcfg\n"), 0o644)
	if c := passphrases(root); len(c) != 3 || c[0].src != "usercfg" || c[0].pass != "fromcfg" {
		t.Fatalf("usercfg first: %+v", c)
	}
	// 5.0: the in-game option counts as done once the game has saved a passphrase
	g := &gameInstall{Root: root, Channel: "LIVE", Version: "5.0.0.1"}
	if s := teleSetupFor(g); !s.Done || s.Via != "option" || !s.HasPass || s.Actions {
		t.Fatalf("setup: %+v", s)
	}
	os.WriteFile(filepath.Join(root, "USER.cfg"), []byte("server.game.telemetry.enabled = 1\nserver.game.telemetry.trigger.actions.enabled = 1\n"), 0o644)
	if s := teleSetupFor(g); !s.Done || s.Via != "usercfg" || !s.Actions {
		t.Fatalf("setup usercfg: %+v", s)
	}
}

func TestBearerHeaderAndErrors(t *testing.T) {
	tl := newTelemetry()
	tl.passFor = func() []passCandidate { return []passCandidate{{"one", "profile"}, {"two", "profile"}} }
	tl.pickPass()
	if h := tl.newRequest(context.Background(), "127.0.0.1:2942", "TelemetryStream", nil).Header.Get("Authorization"); h != "Bearer one" {
		t.Fatalf("header %q", h)
	}
	tl.passTry = 1
	tl.pickPass()
	if tl.pass != "two" {
		t.Fatalf("next candidate: %q", tl.pass)
	}
	tl.manualPass = "typed"
	tl.pickPass()
	if tl.pass != "typed" || tl.passSrc != "manual" {
		t.Fatalf("manual: %q %q", tl.pass, tl.passSrc)
	}
	tl2 := newTelemetry()
	tl2.pickPass()
	if h := tl2.newRequest(context.Background(), "127.0.0.1:2942", "TelemetryStream", nil).Header.Get("Authorization"); h != "" {
		t.Fatalf("no passphrase should send no header, got %q", h)
	}
	for code, want := range map[int]string{16: "auth", 8: "locked", 14: "nopass"} {
		if _, c := teleErrInfo(&grpcStatusErr{code: code}); c != want {
			t.Fatalf("code %d → %q", code, c)
		}
	}
}

func TestTrackedContractKept(t *testing.T) {
	tl := newTelemetry()
	fr := func(rev uint32, det map[string]any) map[string]any {
		tc := map[string]any{"revision": rev}
		if det != nil {
			tc["details"] = det
		}
		return map[string]any{"actor": map[string]any{"state": map[string]any{"tracked_contract": tc}}}
	}
	det := func(f map[string]any) any {
		return f["actor"].(map[string]any)["state"].(map[string]any)["tracked_contract"].(map[string]any)["details"]
	}
	f1 := fr(3, map[string]any{"title": "Deliver"})
	tl.fillContract(f1)
	f2 := fr(3, nil)
	tl.fillContract(f2)
	if d, _ := det(f2).(map[string]any); d == nil || d["title"] != "Deliver" {
		t.Fatalf("details not kept: %v", det(f2))
	}
	f3 := fr(4, nil) // new revision whose details haven't arrived yet: don't show stale ones
	tl.fillContract(f3)
	if det(f3) != nil {
		t.Fatal("stale details on a new revision")
	}
	tl.fillContract(map[string]any{"actor": map[string]any{"state": map[string]any{}}})
	if tl.contractDetails != nil {
		t.Fatal("not cleared when no contract is tracked")
	}
}
