package live

import "testing"

func TestWingFold(t *testing.T) {
	for _, c := range [][3]string{
		{"wings_retract", "1", "wings_retract"},
		{"Wings_Deploy", "-1", "~Wings_Deploy"},
		{"misc_reliant_wings_deploy", "1", "misc_reliant_wings_deploy"},
		{"", "1", ""},
	} {
		if got := wingFold(c[0], c[1]); got != c[2] {
			t.Errorf("wingFold(%q, %q) = %q, want %q", c[0], c[1], got, c[2])
		}
	}
	if got := forwardOnly([]string{"landing_gear_extend", "~Wings_Deploy", "VTOL_Deploy"}); len(got) != 2 || got[1] != "VTOL_Deploy" {
		t.Errorf("forwardOnly: %v", got)
	}
}
