package fnav

// event drill (regression check 12-20; tools/stress/README.md): 40 players of one org behind one address link one after
// another, then all reconnect at the same moment (a server deploy); everyone must end up signed in.
import (
	"fmt"
	"os"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestEventDrill(t *testing.T) {
	if os.Getenv("FN_TEST_URL") == "" || os.Getenv("FN_DRILL") == "" {
		t.Skip("set FN_TEST_URL, FN_TEST_PUB and FN_DRILL=1 (40 players, about a minute)")
	}
	ad := &tAdmin{t: t, base: os.Getenv("FN_TEST_URL")}
	ad.call("hello", nil)
	b, _ := os.ReadFile(os.TempDir() + "/fn_test_totp")
	ad.secret = strings.TrimSpace(string(b))
	ok := false
	for i := 0; i < 3 && !ok; i++ {
		ok = ad.call("login", map[string]any{"code": ad.code()})["ok"] == true
	}
	if !ok {
		t.Fatal("admin login")
	}
	tag := fmt.Sprint(time.Now().UnixNano() % 100000)
	gk := ad.call("createKey", map[string]any{"kind": "group", "name": "EVT" + tag, "admins": []any{map[string]any{"email": "e" + tag + "@test.local", "handle": "Eve" + tag}}})["key"].(string)
	n := 40
	var cs []*Client
	fails := 0
	for i := 0; i < n; i++ {
		c, _ := newTC(t, fmt.Sprintf("Org%s_%d", tag, i), nil)
		if err := c.Link(gk, ""); err != nil {
			fails++
			t.Logf("player %d: %v", i, err)
		}
		cs = append(cs, c)
	}
	t.Logf("linking one after another: %d of %d failed", fails, n)
	count := func() (l int, st map[string]int) {
		st = map[string]int{}
		for _, c := range cs {
			st[c.Status()+" "+fmt.Sprint(c.State()["err"])]++
			if c.Status() == "linked" {
				l++
			}
		}
		return
	}
	// everyone reconnects at once
	var wg sync.WaitGroup
	for _, c := range cs {
		wg.Add(1)
		go func(c *Client) { defer wg.Done(); c.Stop(); c.Start() }(c)
	}
	wg.Wait()
	t0 := time.Now()
	for time.Since(t0) < 150*time.Second {
		if l, _ := count(); l == n {
			break
		}
		time.Sleep(time.Second)
	}
	l, st := count()
	t.Logf("all reconnecting at once: %d of %d signed in after %v: %v", l, n, time.Since(t0).Round(time.Second), st)
	if fails > 0 || l != n {
		t.Fail()
	}
}
