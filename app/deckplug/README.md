build-3.ps1 copies dist/xyz.kinaimma.etherlink.streamDeckPlugin here before it compiles, so the exe carries the Stream Deck
plugin (deckplug.go). The plugin file itself isn't kept in git; this note keeps the folder (and go:embed) working without it.
