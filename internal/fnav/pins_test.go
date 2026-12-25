package fnav

import "testing"

func TestKeyChangedAndTrust(t *testing.T) {
	id := NewIdentity()
	saved := 0
	c := New(Options{Load: func() *Identity { cp := *id; return &cp }, Save: func(n *Identity) error { *id = *n; saved++; return nil }})
	if err := c.checkPin("Reiko", "K1"); err != nil {
		t.Fatal(err)
	}
	friends := []any{map[string]any{"h": "reiko", "pub": "K2"}, map[string]any{"h": "Ladle", "pub": "L1"}}
	if got := c.KeyChanged(friends); len(got) != 1 || got[0] != "reiko" {
		t.Fatalf("KeyChanged = %v", got)
	}
	if err := c.checkPin("REIKO", "K2"); err == nil || err.Error() != "KEY_CHANGED" {
		t.Fatalf("checkPin after change: %v", err)
	}
	c.Trust("Reiko", "K2")
	if got := c.KeyChanged(friends); len(got) != 0 {
		t.Fatalf("still changed after Trust: %v", got)
	}
	if err := c.checkPin("reiko", "K2"); err != nil {
		t.Fatal(err)
	}
}
