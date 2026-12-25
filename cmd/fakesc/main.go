// fakesc: a stand-in for Star Citizen 5.0's local telemetry API, for trying Ether Link's telemetry and the phone's
// controls without the game. It streams one ship (a Cutlass Black) and runs the sample actions (internal/fakesc).
//
//	go run ./cmd/fakesc [-addr 127.0.0.1:2942] [-onfoot] [-4x] [-ship DRAK_Corsair -name Corsair]
//
// Then turn telemetry on in Ether Link (it connects to 127.0.0.1:2942). Don't run it while the game is running.
package main

import (
	"flag"
	"log"
	"net"
	"os"
	"time"

	"sccompanion/internal/fakesc"
)

func main() {
	addr := flag.String("addr", "127.0.0.1:2942", "address to listen on")
	onFoot := flag.Bool("onfoot", false, "out of the seat: actions answer MAP_INACTIVE")
	old := flag.Bool("4x", false, "act like a 4.x game: no actions")
	ship := flag.String("ship", "", "the ship's class name (Ether Link's ship id), e.g. DRAK_Corsair")
	name := flag.String("name", "", "the ship's name, e.g. Corsair")
	die := flag.Duration("die", 0, "die in the seat this long after starting (Interlink's death card), e.g. 25s")
	respawn := flag.Duration("respawn", 15*time.Second, "back on foot this long after dying")
	gamelog := flag.String("gamelog", "", "a Game.log to write the login and ship-destroyed lines to (point Interlink's Game.log path at it)")
	part := flag.String("part", "Nose", "the damage part that takes the fatal hit")
	reason := flag.String("reason", "Collision", "Collision or Combat")
	flag.Parse()
	g := fakesc.New()
	if *ship != "" {
		g.ShipID, g.ShipName = *ship, *name
		if g.ShipName == "" {
			g.ShipName = *ship
		}
	}
	g.Seated, g.NoActions = !*onFoot, *old
	g.GameLog, g.Part, g.Reason = *gamelog, *part, *reason
	if *gamelog != "" {
		ts := time.Now().UTC().Format("2006-01-02T15:04:05.000Z")
		os.WriteFile(*gamelog, []byte("<"+ts+"> [Notice] <CLoginSession> [CompleteAuthentication] {success} Fully authenticated : handle[tester] hub[1] in 1s [Team_GameServices][Login]\n"), 0o644)
	}
	if *die > 0 {
		time.AfterFunc(*die, func() { g.Die(*respawn) })
	}
	ln, err := net.Listen("tcp", *addr)
	if err != nil {
		log.Fatal(err)
	}
	log.Printf("fake Star Citizen telemetry on %s (%d actions)", ln.Addr(), len(fakesc.Actions))
	log.Fatal(g.Serve(ln))
}
