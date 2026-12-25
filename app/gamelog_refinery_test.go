package main

import "testing"

// Refinery work orders (12-25): lines as the game writes them (Ladle's and KinaImma's logs, 11-21 to 12-24).
func TestGameLogRefinery(t *testing.T) {
	var s glState
	s.Body, s.BodyType = "Levski", "city"
	for _, l := range []string{
		`<2026-11-21T23:44:10.000Z> [Notice] <CEntityComponentMiningShopUIProvider::OnRefineryRequest> Sending SShopRefineryRequest - playerId[200146296557] shopId[1234] shopName[SCShop_RefineryAdmin_ORE] kioskId[5678] request[] currencyType[UEC] [Team_CoreGameplayFeatures][Shops]`,
		`<2026-12-24T02:20:30.902Z> [Notice] <SHUDEvent_OnNotification> Added notification "A Refinery Work Order has been Completed at Levski: " [204] to queue. New queue size: 1, MissionId: [00000000-0000-0000-0000-000000000000], ObjectiveId: [] [Team_CoreGameplayFeatures][Missions][Comms]`,
		`<2026-12-24T02:20:30.902Z>    "A Refinery Work Order has been Completed at Levski: " [204]`,
		`<2026-12-24T02:20:30.906Z> [Notice] <UpdateNotificationItem> Notification "A Refinery Work Order has been Completed at Levski: " [204], Action: Next [Team_CoreGameplayFeatures][Missions][Comms]`,
		`<2026-11-30T03:40:38.000Z> [Notice] <SHUDEvent_OnNotification> Added notification "2 Refinery Work Orders have been Completed at Nyx Gateway: " [2] to queue. New queue size: 2`,
		`<2026-11-30T03:40:38.000Z> [Notice] <SHUDEvent_OnNotification> Added notification "A Refinery Work Order has been Completed at CRU-L1 Ambitious Dream Station: " [1] to queue.`,
	} {
		s.apply(l)
	}
	want := []glRefinery{
		{Kind: "submit", Place: "Levski"},
		{Kind: "done", Place: "Levski", Count: 1},
		{Kind: "done", Place: "Nyx Gateway", Count: 2},
		{Kind: "done", Place: "CRU-L1 Ambitious Dream Station", Count: 1},
	}
	if len(s.Refinery) != len(want) {
		t.Fatalf("got %d lines: %+v", len(s.Refinery), s.Refinery)
	}
	for i, w := range want {
		g := s.Refinery[i]
		if g.Kind != w.Kind || g.Place != w.Place || g.Count != w.Count || g.At == 0 {
			t.Errorf("%d: got %+v, want %+v", i, g, w)
		}
	}
	// a submit out in space has no station
	var s2 glState
	s2.Body, s2.BodyType = "", "space"
	s2.apply(`<2026-11-21T23:44:10.000Z> [Notice] <CEntityComponentMiningShopUIProvider::OnRefineryRequest> Sending SShopRefineryRequest - request[]`)
	if len(s2.Refinery) != 1 || s2.Refinery[0].Place != "" {
		t.Errorf("space submit: %+v", s2.Refinery)
	}
}
