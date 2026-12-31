package main

import "strings"

// Debug tools (KinaImma 12-27): things only for tuning and testing during the release candidates. Every one is listed
// in debugToolList and checks debugToolsOn(), on the server and (through /api/info "debug") on the page, so they can
// all be switched off together, or found and pulled out, once the RCs are done.
//
// On by default for test builds: an RC version ("3.1.0-RC3") or a build-3.ps1 build (version left at the source's
// "3.0.0"). Off for a final release version (tools/release/build.sh -X main.appVersion=3.1.0). -X main.debugTools=on
// or =off forces it either way.
var debugTools = ""

var debugToolList = []string{
	"sigcap: Regolith › Signature scanner › \"Save what it sees\" (button, Captures folder, HUD hotkey; /api/sigscan/capture)",
	"telerec: Interlink › Raw data › Telemetry recording (POST /api/telemetry/record)",
}

func debugToolsOn() bool {
	switch debugTools {
	case "on":
		return true
	case "off":
		return false
	}
	v := strings.ToLower(appVersion)
	return strings.Contains(v, "rc") || strings.Contains(v, "dev") || appVersion == "3.0.0"
}
