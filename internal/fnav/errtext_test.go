package fnav

import (
	"context"
	"testing"
	"time"
)

func TestErrTextPlain(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_, err := dialWS(ctx, "wss://no-such-host.invalid/v1/ws", nil)
	if got := errText(err); got != "NO_DNS" {
		t.Fatalf("dns: %q (%v)", got, err)
	}
	_, err = dialWS(ctx, "ws://127.0.0.1:1/v1/ws", nil)
	if got := errText(err); got != "NO_NET" {
		t.Fatalf("refused: %q (%v)", got, err)
	}
	if got := errText(&HTTPError{Status: 403}); got != "BLOCKED" {
		t.Fatalf("403: %q", got)
	}
}
