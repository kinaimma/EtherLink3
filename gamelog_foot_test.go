package main

import "testing"

// On foot: gear from AttachmentReceived (your handle only), injuries from the HUD notice, med bed heals (real 5.0 lines).
func TestGameLogOnFoot(t *testing.T) {
	var s glState
	for _, l := range []string{
		`<2026-12-19T18:51:20.000Z> [Notice] <CDisciplineServiceExternal::OnLoginStatusChanged> Fully authenticated : handle[Kina] [Team_GameServices]`,
		`<2026-12-19T18:51:27.149Z> [Notice] <AttachmentReceived> Player[Kina] Attachment[cds_armor_heavy_core_01_iae2022_01_200000000221, cds_armor_heavy_core_01_iae2022_01, 200000000221] Status[persistent] Port[Armor_Torso] Elapsed[24.27] [Team_CoreGameplayFeatures][Inventory]`,
		`<2026-12-19T18:51:27.150Z> [Notice] <AttachmentReceived> Player[Kina] Attachment[qrt_mantis_undersuit_helmet_02_02_01_200000000222, qrt_mantis_undersuit_helmet_02_02_01, 200000000222] Status[persistent] Port[Armor_Helmet] Elapsed[24.27] [Team_CoreGameplayFeatures][Inventory]`,
		`<2026-12-19T18:51:27.151Z> [Notice] <AttachmentReceived> Player[Kina] Attachment[behr_rifle_ballistic_01_200000000230, behr_rifle_ballistic_01, 200000000230] Status[persistent] Port[wep_stocked_2] Elapsed[24.27] [Team_CoreGameplayFeatures][Inventory]`,
		`<2026-12-19T18:51:27.152Z> [Notice] <AttachmentReceived> Player[Kina] Attachment[behr_rifle_ballistic_01_mag_200000000231, behr_rifle_ballistic_01_mag, 200000000231] Status[persistent] Port[magazine_attach] Elapsed[24.27] [Team_CoreGameplayFeatures][Inventory]`,
		`<2026-12-19T18:51:27.153Z> [Notice] <AttachmentReceived> Player[Somebody] Attachment[x_200000000999, x_rifle, 200000000999] Status[persistent] Port[wep_stocked_3] Elapsed[24.27] [Team_CoreGameplayFeatures][Inventory]`,
		// draw the rifle, take the helmet off (hand, then the hook)
		`<2026-12-19T18:55:00.000Z> [Notice] <AttachmentReceived> Player[Kina] Attachment[behr_rifle_ballistic_01_200000000230, behr_rifle_ballistic_01, 200000000230] Status[local] Port[weapon_attach_hand_right] Elapsed[30.0] [Team_CoreGameplayFeatures][Inventory]`,
		`<2026-12-19T18:55:01.000Z> [Notice] <AttachmentReceived> Player[Kina] Attachment[qrt_mantis_undersuit_helmet_02_02_01_200000000222, qrt_mantis_undersuit_helmet_02_02_01, 200000000222] Status[local] Port[weapon_attach_hand_left] Elapsed[31.0] [Team_CoreGameplayFeatures][Inventory]`,
		`<2026-12-19T18:55:03.000Z> [Notice] <AttachmentReceived> Player[Kina] Attachment[qrt_mantis_undersuit_helmet_02_02_01_200000000222, qrt_mantis_undersuit_helmet_02_02_01, 200000000222] Status[local] Port[helmethook_attach] Elapsed[33.0] [Team_CoreGameplayFeatures][Inventory]`,
		`<2026-12-19T18:56:00.000Z> [Notice] <SHUDEvent_OnNotification> Added notification "Minor Injury Detected - Right leg - Tier 3 Treatment Required : " [52] to queue. New queue size: 1, MissionId: [00000000-0000-0000-0000-000000000000], ObjectiveId: [] [Team_CoreGameplayFeatures][Missions][Comms]`,
		`<2026-12-19T18:56:40.000Z> [Notice] <SHUDEvent_OnNotification> Added notification "Severe Injury Detected - Right leg - Tier 1 Treatment Required : " [53] to queue. New queue size: 1, MissionId: [00000000-0000-0000-0000-000000000000], ObjectiveId: [] [Team_CoreGameplayFeatures][Missions][Comms]`,
		`<2026-12-19T18:57:00.000Z> [Notice] <SHUDEvent_OnNotification> Added notification "Minor Injury Detected - Torso - Tier 3 Treatment Required : " [54] to queue. New queue size: 1, MissionId: [00000000-0000-0000-0000-000000000000], ObjectiveId: [] [Team_CoreGameplayFeatures][Missions][Comms]`,
		`<2026-12-19T19:00:00.000Z> [Notice] <MED BED HEAL> Actor: Kina (Non-Authoritative CLIENT: Kina) | [CEntityComponentMedBed::HandleComponentEvent:861] | -> Perform surgery event Success, med bed name: bed_hospital_2_a-005, vehicle name: none, head: false torso: false leftArm: false rightArm: false leftLeg: false rightLeg: true [Team_ActorFeatures][Actor]`,
	} {
		s.apply(l)
	}
	if g := s.Gear["Armor_Torso"]; g.Class != "cds_armor_heavy_core_01_iae2022_01" {
		t.Fatalf("torso: %+v", s.Gear)
	}
	if _, ok := s.Gear["wep_stocked_2"]; ok {
		t.Errorf("the drawn rifle is still on its holster: %+v", s.Gear)
	}
	if s.Gear["weapon_attach_hand_right"].Class != "behr_rifle_ballistic_01" {
		t.Errorf("rifle not in hand: %+v", s.Gear)
	}
	if _, ok := s.Gear["Armor_Helmet"]; ok || s.Gear["helmethook_attach"].ID != "200000000222" {
		t.Errorf("helmet should be on the hook: %+v", s.Gear)
	}
	if _, ok := s.Gear["wep_stocked_3"]; ok {
		t.Errorf("another player's item was taken: %+v", s.Gear)
	}
	if len(s.Gear) != 3 {
		t.Errorf("gear: %+v", s.Gear)
	}
	if s.Inj[5].Sev != 0 || s.Inj[1].Sev != 1 || s.Inj[1].Tier != 3 {
		t.Errorf("injuries after the med bed: %+v", s.Inj)
	}
	ev := ""
	for _, e := range s.Events {
		ev += e.Text + "|"
	}
	if ev != "Minor injury · right leg|Severe injury · right leg|Minor injury · torso|Healed: right leg|" {
		t.Errorf("events: %s", ev)
	}
}
