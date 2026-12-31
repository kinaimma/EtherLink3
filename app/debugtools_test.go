package main

import "testing"

func TestDebugToolsOn(t *testing.T) {
	keepV, keepD := appVersion, debugTools
	defer func() { appVersion, debugTools = keepV, keepD }()
	for _, c := range []struct {
		v, d string
		on   bool
	}{{"3.0.0", "", true}, {"3.1.0-RC3", "", true}, {"3.1.0", "", false}, {"3.1.0", "on", true}, {"3.1.0-RC3", "off", false}} {
		appVersion, debugTools = c.v, c.d
		if debugToolsOn() != c.on {
			t.Errorf("%s %q: want %v", c.v, c.d, c.on)
		}
	}
}
