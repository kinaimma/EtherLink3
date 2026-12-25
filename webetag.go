package main

import (
	"crypto/sha256"
	"encoding/hex"
	"io/fs"
	"os"
	"path"
	"strings"
	"sync"
)

// webETags: each page file's tag, made once from its content (the files built into the exe never change while it
// runs). Testing with SCC_WEBDIR (files on disk): no tag, so edits show at once.
var webETags sync.Map

func webETag(sub fs.FS, p string) string {
	if os.Getenv("SCC_WEBDIR") != "" {
		return ""
	}
	p = strings.TrimPrefix(path.Clean("/"+p), "/")
	if p == "" || p == "." {
		return ""
	}
	if t, ok := webETags.Load(p); ok {
		return t.(string)
	}
	b, err := fs.ReadFile(sub, p)
	if err != nil {
		return ""
	}
	h := sha256.Sum256(b)
	t := `"` + hex.EncodeToString(h[:12]) + `"`
	webETags.Store(p, t)
	return t
}
