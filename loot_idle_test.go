package main

import (
	"testing"
	"time"
)

// the loot index is read on demand, let go when idle, and read again on the next request
func TestLootIdleRelease(t *testing.T) {
	l := &lootStore{dir: t.TempDir()}
	d, _, _, err := l.current()
	if err != nil || d == nil {
		t.Fatalf("first read: %v", err)
	}
	l.mu.Lock()
	l.used = time.Now().Add(-lootIdle - time.Minute)
	l.data = nil // what the janitor does once idle
	l.mu.Unlock()
	d2, _, _, err := l.current()
	if err != nil || d2 == nil || len(d2.Items) == 0 {
		t.Fatalf("read again: %v", err)
	}
}
