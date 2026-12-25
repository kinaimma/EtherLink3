// getloader: fetches Microsoft's WebView2Loader.dll (x64) for the overlay test, so the DLL itself never goes in git.
// It downloads the Microsoft.Web.WebView2 package from nuget.org, checks the DLL's SHA-256 and writes it, with
// Microsoft's license, next to the overlay test's source.
//
//	go run ./cmd/overlaytest/getloader
package main

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
)

const (
	version = "1.0.4402.50"
	sum     = "aab9cedc175f7c4173a864e4d8b5708ccde7a2bd5fd07ea7365e85944e6aaff3" // build/native/x64/WebView2Loader.dll
)

func main() {
	url := fmt.Sprintf("https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/%s/microsoft.web.webview2.%s.nupkg", version, version)
	resp, err := http.Get(url)
	if err != nil {
		fail(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		fail(fmt.Errorf("%s: %s", url, resp.Status))
	}
	pkg, err := io.ReadAll(resp.Body)
	if err != nil {
		fail(err)
	}
	zr, err := zip.NewReader(bytes.NewReader(pkg), int64(len(pkg)))
	if err != nil {
		fail(err)
	}
	// beside the overlay test, and in app/webview2 for the HUD built into Ether Link (app/hud_windows.go)
	dirs := []string{filepath.Join("cmd", "overlaytest"), filepath.Join("app", "webview2")}
	for _, want := range []struct{ in, out string }{{"build/native/x64/WebView2Loader.dll", "WebView2Loader.dll"}, {"LICENSE.txt", "WebView2-LICENSE.txt"}} {
		var b []byte
		for _, f := range zr.File {
			if f.Name == want.in {
				r, err := f.Open()
				if err != nil {
					fail(err)
				}
				b, err = io.ReadAll(r)
				r.Close()
				if err != nil {
					fail(err)
				}
			}
		}
		if b == nil {
			fail(fmt.Errorf("%s isn't in the package", want.in))
		}
		if want.out == "WebView2Loader.dll" {
			h := sha256.Sum256(b)
			if hex.EncodeToString(h[:]) != sum {
				fail(fmt.Errorf("WebView2Loader.dll has an unexpected checksum %x", h))
			}
		}
		for _, dir := range dirs {
			if err := os.MkdirAll(dir, 0o755); err != nil {
				fail(err)
			}
			if err := os.WriteFile(filepath.Join(dir, want.out), b, 0o644); err != nil {
				fail(err)
			}
			fmt.Println("wrote", filepath.Join(dir, want.out))
		}
	}
}

func fail(err error) { fmt.Fprintln(os.Stderr, "getloader:", err); os.Exit(1) }
