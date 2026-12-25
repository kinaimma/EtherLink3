package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"testing"

	"sccompanion/internal/fnav"
)

// (12-24) one FrontierNav account per PC: Portable uses Ether Link's account file when Ether Link has an account
func TestFnavFileShared(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("app data under LOCALAPPDATA")
	}
	root := t.TempDir()
	t.Setenv("XDG_CACHE_HOME", root)
	defer func() { edition, appDataName = "", "SCEtherLink" }()
	edition, appDataName = "interlink", portableDataName
	pd := appDataDir()
	if got := fnavFileFor(pd); got != filepath.Join(pd, "frontiernav.json") {
		t.Fatalf("no Ether Link account: Portable should keep its own, got %s", got)
	}
	full := filepath.Join(root, fullDataName)
	_ = os.MkdirAll(full, 0o755)
	b, _ := json.Marshal(fnavFile{ID: fnav.NewIdentity()})
	_ = os.WriteFile(filepath.Join(full, "frontiernav.json"), b, 0o600)
	if got := fnavFileFor(pd); got != filepath.Join(full, "frontiernav.json") {
		t.Fatalf("Ether Link has an account: Portable should use it, got %s", got)
	}
	edition, appDataName = "", fullDataName
	if got := fnavFileFor(full); got != filepath.Join(full, "frontiernav.json") {
		t.Fatalf("Ether Link keeps its own, got %s", got)
	}
}
