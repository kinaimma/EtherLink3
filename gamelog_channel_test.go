package main

import "testing"

// Ship channels from real Game.log lines (KinaImma's Golem → Liberator → Skylark, 2026-11-29). Only the "Added
// notification" line counts; the repeats ("Notification …", the indented copy) don't.
func TestGameLogShipChannels(t *testing.T) {
	var s glState
	for _, l := range []string{
		`<2026-11-29T05:11:46.878Z> [Notice] <SHUDEvent_OnNotification> Added notification "You have joined channel 'Drake Golem OX : kinaimma'. " [5] to queue. New queue size: 1, MissionId: [00000000-0000-0000-0000-000000000000], ObjectiveId: [] [Team_CoreGameplayFeatures][Missions][Comms]`,
		`<2026-11-29T05:11:46.880Z> [Notice] <SHUDEvent_OnNotification> Notification "You have joined channel 'Drake Golem OX : kinaimma'. " [5] removed from queue.`,
		`<2026-11-29T05:16:29.207Z> [Notice] <SHUDEvent_OnNotification> Added notification "You have joined channel 'Anvil Liberator : kinaimma'. " [6] to queue.`,
		`<2026-11-29T05:17:30.819Z> [Notice] <SHUDEvent_OnNotification> Added notification "You have left the channel 'Drake Golem OX : kinaimma'. " [7] to queue.`,
		`<2026-11-29T05:17:47.940Z> [Notice] <SHUDEvent_OnNotification> Added notification "You have joined channel 'RSI Skylark : kinaimma'. " [8] to queue.`,
		`<2026-11-29T05:18:00.000Z> [Notice] <SHUDEvent_OnNotification> Added notification "You have joined channel 'Grey's Shiv : Avtyn'. " [9] to queue.`,
	} {
		s.apply(l)
	}
	want := [][2]string{{"Anvil Liberator", "kinaimma"}, {"RSI Skylark", "kinaimma"}, {"Grey's Shiv", "Avtyn"}}
	if len(s.Channels) != len(want) {
		t.Fatalf("channels: %+v", s.Channels)
	}
	for i, w := range want {
		if s.Channels[i].Ship != w[0] || s.Channels[i].Owner != w[1] {
			t.Fatalf("channel %d: %+v, want %v", i, s.Channels[i], w)
		}
	}
	// joining the same channel again moves it to the end instead of adding a copy; leaving drops it
	s.apply(`<2026-11-29T05:20:15.111Z> [Notice] <SHUDEvent_OnNotification> Added notification "You have joined channel 'Anvil Liberator : kinaimma'. " [10] to queue.`)
	s.apply(`<2026-11-29T05:20:40.927Z> [Notice] <SHUDEvent_OnNotification> Added notification "You have left the channel 'RSI Skylark : kinaimma'. " [11] to queue.`)
	if len(s.Channels) != 2 || s.Channels[1].Ship != "Anvil Liberator" || s.Channels[0].Ship != "Grey's Shiv" {
		t.Fatalf("after rejoin and leave: %+v", s.Channels)
	}
	// never more than 8
	for i := 0; i < 20; i++ {
		s.channel(int64(i), "Ship "+string(rune('A'+i)), "x", true)
	}
	if len(s.Channels) != 8 {
		t.Fatalf("cap: %d", len(s.Channels))
	}
}
