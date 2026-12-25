package main

import (
	"slices"
	"testing"
)

// (12-24) a party made by an invite (KinaImma's Game.log 12-25 02:29): the notice has no names and spans two lines;
// the members' player ids follow in party markers. And my own player id from the login lines.
func TestPartyFormedParse(t *testing.T) {
	var s glState
	for _, l := range []string{
		`<2026-12-25T02:26:50.766Z> [Notice] <AccountLoginCharacterStatus_Character> Character: createdAt 1797618475071 - updatedAt 1797618475687 - geid 204698785790 - accountId 5455334 - name kinaimma - state STATE_CURRENT [Team_GameServices][Login]`,
		`<2026-12-25T02:29:22.684Z> [Notice] <SHUDEvent_OnNotification> Added notification "You have created`,
		`<2026-12-25T02:29:22.684Z> party: " [1] to queue. New queue size: 1, MissionId: [00000000-0000-0000-0000-000000000000], ObjectiveId: [] [Team_CoreGameplayFeatures][Missions][Comms]`,
		`<2026-12-25T02:29:22.684Z>    "You have created`,
		`<2026-12-25T02:29:22.684Z> party: " [1]`,
		`<2026-12-25T02:29:22.689Z> [Notice] <UpdateNotificationItem> Notification "You have created`,
		`<2026-12-25T02:29:22.689Z> party: " [1], Action: Next [Team_CoreGameplayFeatures][Missions][Comms]`,
		`<2026-12-25T02:29:22.923Z> [Notice] <CPartyMarkerComponent RWES> Streamed in party marker id 990912468526. TrackedEntityId: 204772005754 [Team_GameServices][EntitySubscription]`,
		`<2026-12-25T02:29:22.923Z> [Notice] <CPartyMarkerComponent RWES> Streamed in party marker id 989619223954. TrackedEntityId: 204698785790 [Team_GameServices][EntitySubscription]`,
		`<2026-12-25T02:29:32.694Z> [Notice] <UpdateNotificationItem> Notification "You have created`,
		`<2026-12-25T02:29:32.694Z> party: " [1], Action: StartFade [Team_CoreGameplayFeatures][Missions][Comms]`,
		// the other side, in case it's one line
		`<2026-12-25T02:40:00.000Z> [Notice] <SHUDEvent_OnNotification> Added notification "You have joined party: " [2] to queue. New queue size: 1, MissionId: [00000000-0000-0000-0000-000000000000], ObjectiveId: [] [Team_CoreGameplayFeatures][Missions][Comms]`,
		`<2026-12-25T02:40:00.300Z> [Notice] <CPartyMarkerComponent RWES> Streamed in party marker id 1. TrackedEntityId: 111 [Team_GameServices][EntitySubscription]`,
		// a marker long after doesn't count
		`<2026-12-25T02:45:00.000Z> [Notice] <CPartyMarkerComponent RWES> Streamed in party marker id 2. TrackedEntityId: 222 [Team_GameServices][EntitySubscription]`,
		`<2026-12-25T02:46:00.000Z> [Notice] <SHUDEvent_OnNotification> Added notification "`,
		`<2026-12-25T02:46:00.000Z> Ladle_Ram has joined the party.: " [3] to queue. New queue size: 1, MissionId: [0] [Team_CoreGameplayFeatures][Missions][Comms]`,
	} {
		s.apply(l)
	}
	if s.Geid != "204698785790" {
		t.Fatalf("my player id: %q", s.Geid)
	}
	if len(s.PartyJoins) != 3 {
		t.Fatalf("party events: %+v", s.PartyJoins)
	}
	c, j, n := s.PartyJoins[0], s.PartyJoins[1], s.PartyJoins[2]
	if c.Kind != "created" || !slices.Equal(c.Geids, []string{"204772005754", "204698785790"}) {
		t.Fatalf("created: %+v", c)
	}
	if j.Kind != "joined" || !slices.Equal(j.Geids, []string{"111"}) {
		t.Fatalf("joined: %+v", j)
	}
	if n.Kind != "" || n.Handle != "Ladle_Ram" {
		t.Fatalf("named join: %+v", n)
	}
}
