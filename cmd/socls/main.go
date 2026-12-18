// socls: a ship's object containers, the files in each .socpak and what they hold (testing tool, read-only).
package main

import (
	"archive/zip"
	"bytes"
	"fmt"
	"io"
	"os"
	"regexp"
	"strings"

	"sccompanion/internal/p4k"
)

func main() {
	a, err := p4k.Open(os.Args[1])
	if err != nil {
		panic(err)
	}
	re := regexp.MustCompile(`(?i)` + os.Args[2])
	for i := range a.Entries {
		e := &a.Entries[i]
		if !re.MatchString(e.Name) || !strings.HasSuffix(strings.ToLower(e.Name), ".socpak") {
			continue
		}
		raw, err := a.Read(e)
		if err != nil {
			continue
		}
		zr, err := zip.NewReader(bytes.NewReader(raw), int64(len(raw)))
		if err != nil {
			continue
		}
		fmt.Println("==", e.Name, len(raw))
		for _, f := range zr.File {
			fmt.Printf("   %-70s %8d\n", f.Name, f.UncompressedSize64)
			if len(os.Args) > 3 && strings.Contains(f.Name, os.Args[3]) {
				rc, _ := f.Open()
				b, _ := io.ReadAll(rc)
				rc.Close()
				os.WriteFile("/tmp/socx_"+strings.ReplaceAll(f.Name, "/", "_"), b, 0o644)
			}
		}
	}
}
