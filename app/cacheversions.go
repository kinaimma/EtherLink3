package main

// Cache set versions (Ether Link 3). The game cache records the version each set was built with; on launch a set whose
// version differs from these is cleared and built again, along with the sets made from it (cacheSetNeeds). A new game
// patch still starts the whole cache over (a new build folder).
//
// Bump a set when its builder changes what it writes. build-3.ps1 shows these, says which sets' builder files changed
// since the last bump (cacheversions.lock), and asks; it rewrites the numbers below. Editing them by hand works too.
var cacheSetVersions = map[string]int{
	"ships":      15,
	"cargo":      12,
	"intel":      9,
	"weapons":    10,
	"fps":        10,
	"outfits":    11,
	"paints":     11,
	"pictures":   16,
	"itempics":   15,
	"outfitpics": 16,
	"gamedata":   16, // keybinds, Wikelo, Mining, Factions, the loot index and the item database (data/<name>.json.gz), faction art (data/ui/...), the Star Map and its station models (14: their maps of hangars, shops… and the light holograms; 15: lighter station models, the holograms built here; 16: services from the game's map, rooms placed where they are, no interiors read)
}

// cacheSetNeeds: a set made from others is rebuilt when they are (the pictures are drawn from the models).
var cacheSetNeeds = map[string][]string{
	"pictures":   {"ships"},
	"itempics":   {"weapons", "fps"},
	"outfitpics": {"outfits"},
}
