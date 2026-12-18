package main

// Cache set versions (Ether Link 3). The game cache records the version each set was built with; on launch a set whose
// version differs from these is cleared and built again, along with the sets made from it (cacheSetNeeds). A new game
// patch still starts the whole cache over (a new build folder).
//
// Bump a set when its builder changes what it writes. build-3.ps1 shows these, says which sets' builder files changed
// since the last bump (cacheversions.lock), and asks; it rewrites the numbers below. Editing them by hand works too.
var cacheSetVersions = map[string]int{
	"ships":      10,
	"cargo":      5,
	"intel":      5,
	"weapons":    5,
	"fps":        5,
	"outfits":    5,
	"paints":     5,
	"pictures":   9,
	"itempics":   8,
	"outfitpics": 8,
	"gamedata":   4, // keybinds, Wikelo, Mining, Factions and the loot index (data/<name>.json.gz), faction art (data/ui/...)
}

// cacheSetNeeds: a set made from others is rebuilt when they are (the pictures are drawn from the models).
var cacheSetNeeds = map[string][]string{
	"pictures":   {"ships"},
	"itempics":   {"weapons", "fps"},
	"outfitpics": {"outfits"},
}
