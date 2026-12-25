package main

import (
	"os"

	"sccompanion/internal/dlog"
)

// SCC_TEST_DLOG=<folder>: write the FrontierNav debug log there while the tests run (to read it afterwards)
func init() {
	if d := os.Getenv("SCC_TEST_DLOG"); d != "" {
		dlog.Open(d)
	}
}
