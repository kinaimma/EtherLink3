package fnav

// outage drill (stress test 12-20; tools/stress/README.md): link, then the server freezes (a network
// black hole or a PC waking from sleep), comes back, then dies and restarts. The client must recover by itself.
import (
	"os"
	"os/exec"
	"strings"
	"testing"
	"time"
)

func waitStatus(t *testing.T, c *Client, want string, d time.Duration) time.Duration {
	t0 := time.Now()
	for time.Since(t0) < d {
		if c.Status() == want {
			return time.Since(t0)
		}
		time.Sleep(250 * time.Millisecond)
	}
	t.Fatalf("status %q after %v, wanted %q", c.Status(), d, want)
	return 0
}

func sh(t *testing.T, cmd string) {
	if out, err := exec.Command("bash", "-c", cmd).CombinedOutput(); err != nil {
		t.Logf("%s: %v %s", cmd, err, out)
	}
}

func TestOutageDrill(t *testing.T) {
	if os.Getenv("FN_TEST_URL") == "" || os.Getenv("OUTAGE_PIDS") == "" {
		t.Skip("set FN_TEST_URL, FN_TEST_PUB, OUTAGE_PIDS, OUTAGE_RESTART")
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
	k := ad.call("createKey", map[string]any{"kind": "user", "label": "outage"})["key"].(string)
	A, st := newTC(t, "Outage"+time.Now().Format("150405"), nil)
	if err := A.Link(k, ""); err != nil {
		t.Fatal(err)
	}
	waitStatus(t, A, "linked", 10*time.Second)
	t.Logf("linked")
	// 1: black hole for 100 s (server frozen: no RST, no close)
	sh(t, "kill -STOP "+os.Getenv("OUTAGE_PIDS"))
	t0 := time.Now()
	for time.Since(t0) < 100*time.Second && A.Status() == "linked" {
		time.Sleep(time.Second)
	}
	t.Logf("frozen: status %q after %v (%s)", A.Status(), time.Since(t0).Round(time.Second), A.State()["err"])
	for time.Since(t0) < 100*time.Second {
		time.Sleep(time.Second)
	}
	sh(t, "kill -CONT "+os.Getenv("OUTAGE_PIDS"))
	d := waitStatus(t, A, "linked", 150*time.Second)
	t.Logf("thawed: linked again %v after the server came back", d.Round(time.Second))
	// 2: the server dies (connection refused) for 60 s, then restarts with its data
	sh(t, os.Getenv("OUTAGE_KILL"))
	t1 := time.Now()
	time.Sleep(5 * time.Second)
	t.Logf("server killed: status %q (%s)", A.Status(), A.State()["err"])
	time.Sleep(55 * time.Second)
	sh(t, os.Getenv("OUTAGE_RESTART"))
	d = waitStatus(t, A, "linked", 240*time.Second)
	t.Logf("restarted: linked again %v after restart (%v total)", d.Round(time.Second), time.Since(t1).Round(time.Second))
	if st.load() == nil || !st.load().Linked {
		t.Fatal("identity lost")
	}
}
