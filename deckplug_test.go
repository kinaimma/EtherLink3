package main

import (
	"archive/zip"
	"bytes"
	"os"
	"path/filepath"
	"testing"
)

func fakeDeckPkg(t *testing.T, code string) []byte {
	t.Helper()
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	add := func(name, body string) {
		w, err := zw.Create(deckPluginUUID + ".sdPlugin/" + name)
		if err != nil {
			t.Fatal(err)
		}
		w.Write([]byte(body))
	}
	add("manifest.json", `{"Version":"0.1.0.0","CodePath":"bin/plugin.js"}`)
	add("bin/plugin.js", code)
	zw.Close()
	return buf.Bytes()
}

// (12-24) the plugin built into the exe: read its package, and tell an installed copy that matches from an older one
func TestDeckPluginInstalled(t *testing.T) {
	pkg := fakeDeckPkg(t, "console.log('newer')")
	info := readDeckPkg(pkg)
	if !info.ok || info.version != "0.1.0.0" || info.code != "bin/plugin.js" {
		t.Fatalf("package not read: %+v", info)
	}
	if readDeckPkg([]byte("not a zip")).ok {
		t.Fatal("junk read as a package")
	}

	app := t.TempDir()
	t.Setenv("APPDATA", app)
	if inst, _ := deckInstalled(info); inst {
		t.Fatal("installed with nothing there")
	}
	root := filepath.Join(app, "Elgato", "StreamDeck", "Plugins", deckPluginUUID+".sdPlugin")
	os.MkdirAll(filepath.Join(root, "bin"), 0o755)
	os.WriteFile(filepath.Join(root, "manifest.json"), []byte(`{}`), 0o644)
	os.WriteFile(filepath.Join(root, "bin", "plugin.js"), []byte("console.log('old')"), 0o644)
	if inst, same := deckInstalled(info); !inst || same {
		t.Fatalf("older copy: installed %v same %v", inst, same)
	}
	os.WriteFile(filepath.Join(root, "bin", "plugin.js"), []byte("console.log('newer')"), 0o644)
	if inst, same := deckInstalled(info); !inst || !same {
		t.Fatalf("same copy: installed %v same %v", inst, same)
	}

	// no plugin in the exe (this test build) and none beside it: a plain message, not a crash
	if embeddedDeckPlugin() == nil {
		if msg := installDeckPlugin(t.TempDir(), t.TempDir()); msg == "" {
			t.Fatal("install with no plugin anywhere said ok")
		}
	}
}
