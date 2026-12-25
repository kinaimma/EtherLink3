// packoverlay appends a folder to the end of an exe as a zip (stored, not compressed: the
// files are gzip/WebP already), with offsets counted from the start of the exe so the whole
// file opens as a zip. Used by build-custom.ps1 for Source/m3d-ships (see m3d.go).
//
//	go run ./tools/packoverlay -exe dist/SCEtherLink.exe -dir m3d-ships -prefix m3d/
package main

import (
	"archive/zip"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

func main() {
	exe := flag.String("exe", "", "exe to append to")
	dir := flag.String("dir", "", "folder to append")
	prefix := flag.String("prefix", "m3d/", "name prefix inside the zip")
	flag.Parse()
	if *exe == "" || *dir == "" {
		fmt.Fprintln(os.Stderr, "usage: packoverlay -exe <exe> -dir <folder> [-prefix m3d/]")
		os.Exit(2)
	}
	var names []string
	err := filepath.WalkDir(*dir, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if !d.IsDir() {
			names = append(names, p)
		}
		return nil
	})
	if err != nil {
		fail(err)
	}
	sort.Strings(names)
	f, err := os.OpenFile(*exe, os.O_RDWR, 0)
	if err != nil {
		fail(err)
	}
	end, err := f.Seek(0, io.SeekEnd)
	if err != nil {
		fail(err)
	}
	zw := zip.NewWriter(f)
	zw.SetOffset(end)
	var total int64
	for _, p := range names {
		rel, _ := filepath.Rel(*dir, p)
		h := &zip.FileHeader{Name: *prefix + strings.ReplaceAll(rel, `\`, "/"), Method: zip.Store}
		w, err := zw.CreateHeader(h)
		if err != nil {
			fail(err)
		}
		src, err := os.Open(p)
		if err != nil {
			fail(err)
		}
		n, err := io.Copy(w, src)
		src.Close()
		if err != nil {
			fail(err)
		}
		total += n
	}
	if err := zw.Close(); err != nil {
		fail(err)
	}
	st, _ := f.Stat()
	if err := f.Close(); err != nil {
		fail(err)
	}
	fmt.Printf("appended %d files (%.0f MB) -> %s is %.0f MB\n", len(names), float64(total)/1e6, *exe, float64(st.Size())/1e6)
	if st.Size() >= 4<<30 {
		fmt.Fprintln(os.Stderr, "warning: the exe is over 4 GB, which Windows can't run")
	}
}

func fail(err error) { fmt.Fprintln(os.Stderr, "packoverlay:", err); os.Exit(1) }
