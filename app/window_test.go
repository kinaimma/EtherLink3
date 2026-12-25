package main

import (
	"testing"
	"time"
)

func TestAllWindowsClosed(t *testing.T) {
	now := time.Now()
	ago := func(s int) time.Time { return now.Add(-time.Duration(s) * time.Second) }
	cases := []struct {
		name string
		ws   map[string]*appWindow
		busy bool
		want bool
	}{
		{"none seen yet", map[string]*appWindow{}, false, false},
		{"main open", map[string]*appWindow{"m": {last: ago(10)}}, false, false},
		{"pop-out closed, main open", map[string]*appWindow{"m": {last: ago(15)}, "p": {last: ago(30), bye: ago(10)}}, false, false},
		{"main closed, pop-out open", map[string]*appWindow{"m": {last: ago(30), bye: ago(20)}, "p": {last: ago(5)}}, false, false},
		{"all closed", map[string]*appWindow{"m": {last: ago(30), bye: ago(20)}, "p": {last: ago(40), bye: ago(9)}}, false, true},
		{"just closed (could be a reload)", map[string]*appWindow{"m": {last: ago(30), bye: ago(3)}}, false, false},
		{"reloaded", map[string]*appWindow{"m": {last: ago(1), bye: ago(3)}}, false, false},
		{"silent 5 min", map[string]*appWindow{"m": {last: ago(300)}}, false, true},
		{"silent 5 min but anti-AFK running", map[string]*appWindow{"m": {last: ago(300)}}, true, false},
	}
	for _, c := range cases {
		if got := allWindowsClosed(c.ws, now, c.busy); got != c.want {
			t.Errorf("%s: got %v, want %v", c.name, got, c.want)
		}
	}
}
