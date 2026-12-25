package main

import "testing"

// Ship-destroyed lines from a real 5.0 Game.log (KinaImma's crash in his hangar, 2026-12-19, and older kills).
func TestGameLogWreckAndKills(t *testing.T) {
	var s glState
	for _, l := range []string{
		`<2026-12-19T16:04:01.642Z> [Notice] <CLoginSession> [CompleteAuthentication] {success} Fully authenticated : handle[kinaimma] hub[1] in 8.5s [Team_GameServices][Login]`,
		`<2026-12-19T17:10:00.000Z> [Notice] <Vehicle Destroyed> Vehicle 'ANVL_Hornet_F7C_PU_AI_CRIM_966162394903' [966162394903] class 'ANVL_Hornet_F7C_PU_AI_CRIM' (owner player [0], driver [0]) destroyed: reason [Combat] level [0] -> [1] flags [4066] killer 'kinaimma' [204698785790] authority [0] [Team_CGP4][Vehicle]`,
		`<2026-12-19T17:10:02.000Z> [Notice] <Vehicle Destroyed> Vehicle 'ANVL_Hornet_F7C_PU_AI_CRIM_966162394903' [966162394903] class 'ANVL_Hornet_F7C_PU_AI_CRIM' (owner player [0], driver [0]) destroyed: reason [Combat] level [1] -> [2] flags [4066] killer 'kinaimma' [204698785790] authority [0] [Team_CGP4][Vehicle]`,
		`<2026-12-19T17:11:00.000Z> [Notice] <Vehicle Destroyed> Vehicle 'AEGS_Gladius_PU_AI_CRIM_IK_966162410143' [966162410143] class 'AEGS_Gladius_PU_AI_CRIM_IK' (owner player [0], driver [0]) destroyed: reason [Collision] level [0] -> [2] flags [4066] killer 'none' [0] authority [0] [Team_CGP4][Vehicle]`,
		`<2026-12-19T18:00:38.020Z> [Notice] <FatalCollision> Fatal Collision occured for vehicle RSI_Aurora_GS_SE_1004192648433 [Part: Nose, Pos: x: -4.884605, y: 176.388302, z: -14.604261, Zone: StreamingSOC_hangar_xltop_002_rest_rund, PlayerPilot: 1] after hitting entity: HangarDoor_XLTop_Rund [Zone: StreamingSOC_hangar_xltop_002_rest_rund - Class(Hangar_XLTop_RestStop_Pyro) State: {Door: Closed, Unlocked} ].`,
		`<2026-12-19T18:00:38.087Z> [Notice] <Vehicle Control Flow> CVehicleMovementBase::ClearDriver: Local client node [204698785790] releasing control token for 'RSI_Aurora_GS_SE_1004192648433' [1004192648433] [Team_CGP4][Vehicle]`,
		`<2026-12-19T18:00:38.088Z> [Notice] <Vehicle Destroyed> Vehicle 'RSI_Aurora_GS_SE_1004192648433' [1004192648433] class 'RSI_Aurora_GS_SE' (owner player [204698785790], driver [0]) destroyed: reason [Collision] level [0] -> [2] flags [4066] killer 'HangarDoor_XLTop_Rund' [990913817929] authority [0] [Team_CGP4][Vehicle]`,
	} {
		s.apply(l)
	}
	if len(s.Kills) != 1 || s.Kills[0].Level != 2 || !s.Kills[0].NPC || s.Kills[0].Class != "ANVL_Hornet_F7C_PU_AI_CRIM" {
		t.Fatalf("kills: %+v", s.Kills)
	}
	w := s.Wreck
	if w == nil || w.Class != "RSI_Aurora_GS_SE" || w.Part != "Nose" || w.Reason != "Collision" || !w.Self || w.Killer != "" || w.Hit != "HangarDoor_XLTop_Rund" || w.Level != 2 {
		t.Fatalf("wreck: %+v", w)
	}
	// shot down by another player
	s.apply(`<2026-12-19T18:20:00.000Z> [Notice] <Vehicle Destroyed> Vehicle 'AEGS_Gladius_1004192648999' [1004192648999] class 'AEGS_Gladius' (owner player [204698785790], driver [204698785790]) destroyed: reason [Combat] level [0] -> [2] flags [4066] killer 'ReikoHeika' [738722981529] authority [0] [Team_CGP4][Vehicle]`)
	if w := s.Wreck; w.Killer != "ReikoHeika" || w.Self || w.Part != "" || w.Reason != "Combat" {
		t.Fatalf("shot down: %+v", w)
	}
	if len(s.Kills) != 1 {
		t.Fatalf("your own ship counted as a kill: %+v", s.Kills)
	}
}
