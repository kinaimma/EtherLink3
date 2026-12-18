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

	"sccompanion/internal/fakesc"
)

func main() {
	addr := flag.String("addr", "127.0.0.1:2942", "address to listen on")
	onFoot := flag.Bool("onfoot", false, "out of the seat: actions answer MAP_INACTIVE")
	old := flag.Bool("4x", false, "act like a 4.x game: no actions")
	ship := flag.String("ship", "", "the ship's class name (Ether Link's ship id), e.g. DRAK_Corsair")
	name := flag.String("name", "", "the ship's name, e.g. Corsair")
	flag.Parse()
	g := fakesc.New()
	if *ship != "" {
		g.ShipID, g.ShipName = *ship, *name
		if g.ShipName == "" {
			g.ShipName = *ship
		}
	}
	g.Seated, g.NoActions = !*onFoot, *old
	ln, err := net.Listen("tcp", *addr)
	if err != nil {
		log.Fatal(err)
	}
	log.Printf("fake Star Citizen telemetry on %s (%d actions)", ln.Addr(), len(fakesc.Actions))
	log.Fatal(g.Serve(ln))
}
