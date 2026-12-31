package main

import (
	"bufio"
	"bytes"
	"context"
	_ "embed"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net"
	"net/http"
	"net/netip"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Star Citizen's local telemetry API: gRPC over plaintext HTTP/2 on
// 127.0.0.1:2942 (sc.game.telemetry.v1.GameTelemetryService). This is a small
// standard-library gRPC client plus a schema-driven protobuf decoder, so no
// generated code or third-party packages are needed. The schema comes from
// CIG's official api.proto + types.proto in tools/proto (tools/proto2json.py).

//go:embed telemetry_schema.json
var telemetrySchemaJSON []byte

type pbField struct {
	Name     string `json:"name"`
	Kind     string `json:"kind"` // scalar | enum | message
	Ref      string `json:"ref"`
	Repeated bool   `json:"repeated"`
}
type pbMessage struct {
	Fields map[string]pbField `json:"fields"`
}
type pbSchema struct {
	Messages map[string]pbMessage         `json:"messages"`
	Enums    map[string]map[string]string `json:"enums"`
}

var schema pbSchema

func init() {
	if err := json.Unmarshal(telemetrySchemaJSON, &schema); err != nil {
		panic(err)
	}
}

const teleService = "/sc.game.telemetry.v1.GameTelemetryService/"

type teleEvent struct {
	Type string `json:"type"`
	At   int64  `json:"at"`
}

type telemetry struct {
	mu        sync.Mutex
	enabled   bool
	addr      string
	status    string // off | connecting | waiting | live | error
	errMsg    string
	frames    int64
	lastFrame time.Time
	connected time.Time
	frame     map[string]any
	events    []teleEvent
	bytes     int64
	rate      float64 // frames per second over the last few seconds
	rateAt    time.Time
	rateN     int64
	cancel    context.CancelFunc
	gen       uint64 // bumped by setEnabled: a stream goroutine from before writes nothing more (stress test 12-20)
	client    *http.Client

	// the passphrase (5.0+, telepass.go): typed in Interlink › Settings, else found in the game's files
	manualPass string
	passFor    func() []passCandidate // the current install's candidates; set in main
	pass       string                 // the one in use; never logged, never in the state
	passSrc    string                 // manual | usercfg | profile | ""
	passTry    int                    // which candidate; moves on after UNAUTHENTICATED
	errCode    string                 // auth | locked | nopass | refused | "" (plain-language hints in the page)

	// ActorContract.details comes once per revision; later frames only carry the revision. Keep the last details and
	// put them back into each frame, so every reader (Interlink, fleet, phone) sees the tracked contract all along.
	contractRev     uint64
	contractDetails any

	// the game's triggerable actions (5.0+), asked once per telemetry connection (telemetry_actions.go)
	qt *qtLog // quantum jumps, for the Star Map's travel times (qtlog.go); set once at start

	acts     []gameAction
	actsConn time.Time // t.connected when acts was read
	actsErr  string
	actsAt   time.Time
}

func newTelemetry() *telemetry {
	p := new(http.Protocols)
	p.SetUnencryptedHTTP2(true)
	tr := &http.Transport{Protocols: p, DialContext: (&net.Dialer{Timeout: 5 * time.Second, KeepAlive: 30 * time.Second}).DialContext, IdleConnTimeout: 30 * time.Second}
	return &telemetry{status: "off", addr: "127.0.0.1:2942", client: &http.Client{Transport: tr}}
}

func (t *telemetry) isEnabled() bool {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.enabled
}

func (t *telemetry) setEnabled(on bool, addr string) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if addr != "" {
		t.addr = addr
	}
	if t.cancel != nil {
		t.cancel()
		t.cancel = nil
	}
	t.gen++
	t.enabled = on
	if !on {
		t.status, t.errMsg = "off", ""
		t.frame, t.rate, t.rateAt = nil, 0, time.Time{}
		return
	}
	ctx, cancel := context.WithCancel(context.Background())
	t.cancel = cancel
	t.status, t.errMsg = "connecting", ""
	go t.run(ctx, t.addr, t.gen)
}

// pickPass chooses the passphrase for the next attempt: the typed one, else the passTry-th found in the game files.
func (t *telemetry) pickPass() {
	t.mu.Lock()
	manual, try, fn := t.manualPass, t.passTry, t.passFor
	t.mu.Unlock()
	pass, src := "", ""
	if manual != "" {
		pass, src = manual, "manual"
	} else if fn != nil {
		if c := fn(); len(c) > 0 {
			k := try % len(c)
			pass, src = c[k].pass, c[k].src
		}
	}
	t.mu.Lock()
	t.pass, t.passSrc = pass, src
	t.mu.Unlock()
}

func (t *telemetry) run(ctx context.Context, addr string, gen uint64) {
	for ctx.Err() == nil {
		t.pickPass()
		err := t.stream(ctx, addr, gen)
		if ctx.Err() != nil {
			return
		}
		t.mu.Lock()
		if t.gen != gen { // turned off or restarted meanwhile: the new run owns the state
			t.mu.Unlock()
			return
		}
		t.status = "error"
		if err != nil {
			t.errMsg, t.errCode = teleErrInfo(err)
			if t.errCode == "auth" {
				t.passTry++ // regenerated in the game, or another profile's: try the next one found
			}
		}
		t.mu.Unlock()
		select {
		case <-ctx.Done():
			return
		case <-time.After(4 * time.Second):
		}
		t.mu.Lock()
		if t.gen == gen {
			t.status = "connecting"
		}
		t.mu.Unlock()
	}
}

func friendlyTeleErr(err error) string { m, _ := teleErrInfo(err); return m }

// grpcStatusErr is a gRPC status the game answered with (codes: 8 RESOURCE_EXHAUSTED, 14 UNAVAILABLE, 16 UNAUTHENTICATED).
type grpcStatusErr struct {
	code int
	msg  string
}

func (e *grpcStatusErr) Error() string { return fmt.Sprintf("gRPC status %d %s", e.code, e.msg) }

// teleErrInfo: a plain message and a short code for the page (CIG docs/telemetry-service.md › Passphrase).
func teleErrInfo(err error) (string, string) {
	var ge *grpcStatusErr
	if errors.As(err, &ge) {
		switch ge.code {
		case 16:
			return "Wrong or missing telemetry passphrase. Ether Link reads it from your game profile; if it doesn't match, copy it from Options › Comms, FOIP, VR & Head Tracking › Game Telemetry Passphrase and paste it in Interlink › Settings.", "auth"
		case 8:
			return "Too many wrong passphrases. Trying again in a moment.", "locked"
		case 14:
			return "The game has no telemetry passphrase yet. Turn on Game Telemetry in Options › Comms, FOIP, VR & Head Tracking.", "nopass"
		}
	}
	s := err.Error()
	if strings.Contains(s, "refused") || strings.Contains(s, "connectex") {
		return "Nothing is listening on the telemetry port. Is the game running with telemetry enabled?", "refused"
	}
	return s, ""
}

func grpcFrame(msg []byte) []byte {
	b := make([]byte, 5+len(msg))
	binary.BigEndian.PutUint32(b[1:5], uint32(len(msg)))
	copy(b[5:], msg)
	return b
}

func (t *telemetry) newRequest(ctx context.Context, addr, method string, msg []byte) *http.Request {
	req, _ := http.NewRequestWithContext(ctx, "POST", "http://"+addr+teleService+method, bytes.NewReader(grpcFrame(msg)))
	req.Header.Set("Content-Type", "application/grpc")
	req.Header.Set("TE", "trailers")
	req.Header.Set("User-Agent", "sc-ether-link/"+appVersion)
	t.mu.Lock()
	pass := t.pass
	t.mu.Unlock()
	if pass != "" {
		req.Header.Set("Authorization", "Bearer "+pass) // gRPC metadata `authorization: Bearer <passphrase>` (5.0+)
	}
	return req
}

func grpcError(resp *http.Response) error {
	st := resp.Trailer.Get("Grpc-Status")
	if st == "" {
		st = resp.Header.Get("Grpc-Status")
	}
	if st != "" && st != "0" {
		msg := resp.Trailer.Get("Grpc-Message")
		if msg == "" {
			msg = resp.Header.Get("Grpc-Message")
		}
		code, _ := strconv.Atoi(st)
		return &grpcStatusErr{code: code, msg: msg}
	}
	return nil
}

func (t *telemetry) stream(ctx context.Context, addr string, gen uint64) error {
	resp, err := t.client.Do(t.newRequest(ctx, addr, "TelemetryStream", nil))
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return fmt.Errorf("telemetry server answered HTTP %d", resp.StatusCode)
	}
	if err := grpcError(resp); err != nil {
		return err
	}
	t.mu.Lock()
	if t.gen != gen {
		t.mu.Unlock()
		return errors.New("telemetry was restarted")
	}
	t.status = "waiting"
	t.connected = time.Now()
	t.errMsg, t.errCode = "", ""
	t.mu.Unlock()

	br := bufio.NewReaderSize(resp.Body, 64<<10)
	hdr := make([]byte, 5)
	for {
		if _, err := io.ReadFull(br, hdr); err != nil {
			if errors.Is(err, io.EOF) {
				if e := grpcError(resp); e != nil {
					return e
				}
				return errors.New("the game ended the telemetry stream")
			}
			return err
		}
		n := binary.BigEndian.Uint32(hdr[1:5])
		if hdr[0] != 0 {
			return errors.New("compressed gRPC messages are not supported")
		}
		if n > 16<<20 {
			return errors.New("telemetry frame too large")
		}
		buf := make([]byte, n)
		if _, err := io.ReadFull(br, buf); err != nil {
			return err
		}
		frame, err := decodeMessage("TelemetryStreamResponse", buf)
		if err != nil {
			continue
		}
		// Pull the events out before taking the lock, so the reader holds it
		// only for a few assignments and never stalls the game's sender.
		var evs []teleEvent
		if ev, ok := frame["events"].(map[string]any); ok {
			if list, ok := ev["events"].([]any); ok {
				now := time.Now().UnixMilli()
				for _, e := range list {
					if em, ok := e.(map[string]any); ok {
						typ, _ := em["type"].(string)
						evs = append(evs, teleEvent{Type: typ, At: now})
					}
				}
			}
		}
		fillPlaceNames(frame) // not published yet: no lock needed (it may read the places set from the cache)
		t.qt.frame(frame, time.Now())
		now := time.Now()
		t.mu.Lock()
		if t.gen != gen { // turned off (or restarted) while this frame was read: it must not reappear
			t.mu.Unlock()
			return errors.New("telemetry was restarted")
		}
		t.fillContract(frame) // under the lock: a stream from before a restart may still be finishing
		t.frame = frame
		t.frames++
		t.bytes += int64(n) + 5
		t.lastFrame = now
		t.status = "live"
		if t.rateAt.IsZero() {
			t.rateAt, t.rateN = now, t.frames
		} else if d := now.Sub(t.rateAt); d >= 3*time.Second {
			t.rate = float64(t.frames-t.rateN) / d.Seconds()
			t.rateAt, t.rateN = now, t.frames
		}
		if len(evs) > 0 {
			t.events = append(t.events, evs...)
			if len(t.events) > 40 {
				// copy into a fresh slice so the backing array doesn't keep growing
				t.events = append([]teleEvent(nil), t.events[len(t.events)-40:]...)
			}
		}
		t.mu.Unlock()
	}
}

// fillContract keeps actor.state.tracked_contract.details across frames of the same revision (CIG docs: "Sent once per
// revision … Otherwise unset: keep the last details received"). The current stream goroutine calls it, with t.mu held.
func (t *telemetry) fillContract(frame map[string]any) {
	actor, _ := frame["actor"].(map[string]any)
	st, _ := actor["state"].(map[string]any)
	tc, _ := st["tracked_contract"].(map[string]any)
	if tc == nil {
		if st != nil { // no tracked contract any more
			t.contractRev, t.contractDetails = 0, nil
		}
		return
	}
	rev := uintOf(tc["revision"]) // absent = 0 (proto3 default)
	if d, ok := tc["details"]; ok && d != nil {
		t.contractRev, t.contractDetails = rev, d
		return
	}
	if t.contractDetails != nil && rev == t.contractRev {
		tc["details"] = t.contractDetails
	}
}

func uintOf(v any) uint64 {
	switch x := v.(type) {
	case uint32:
		return uint64(x)
	case uint64:
		return x
	case int32:
		return uint64(x)
	case int64:
		return uint64(x)
	case float64:
		return uint64(x)
	}
	return 0
}

func (t *telemetry) handleState(w http.ResponseWriter, r *http.Request) {
	// Snapshot under the lock, encode outside it: the stream goroutine replaces
	// t.frame wholesale and never mutates a published frame, so it is safe to
	// marshal after unlocking, and a slow client can't hold up the reader.
	t.mu.Lock()
	st := map[string]any{
		"enabled": t.enabled, "status": t.status, "error": t.errMsg, "errorCode": t.errCode, "addr": t.addr,
		"passSource": t.passSrc, "manualPass": t.manualPass != "",
		"frames": t.frames, "frame": t.frame, "events": append([]teleEvent(nil), t.events...),
		"bytes": t.bytes, "rate": math.Round(t.rate*10) / 10,
	}
	if !t.lastFrame.IsZero() {
		st["lastFrameAgoMs"] = time.Since(t.lastFrame).Milliseconds()
		if t.status == "live" && time.Since(t.lastFrame) > 3*time.Second {
			st["status"] = "stale"
			st["rate"] = 0
		}
	}
	t.mu.Unlock()
	writeJSON(w, st)
}

func (t *telemetry) handleConfig(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodPost {
		var req struct {
			Enabled    bool    `json:"enabled"`
			Addr       string  `json:"addr"`
			Passphrase *string `json:"passphrase"` // typed in Interlink › Settings; "" clears it (then the game's files are used)
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<14)).Decode(&req); err != nil {
			http.Error(w, "bad request", 400)
			return
		}
		addr := strings.TrimSpace(req.Addr)
		if addr != "" && !validAddr(addr) {
			http.Error(w, "address must be on this PC, like 127.0.0.1:2942", 400)
			return
		}
		if req.Passphrase != nil {
			p, ok := cleanPassphrase(*req.Passphrase)
			if !ok {
				http.Error(w, "the passphrase must be up to 128 printable characters", 400)
				return
			}
			t.mu.Lock()
			t.manualPass, t.passTry = p, 0
			t.mu.Unlock()
		}
		t.setEnabled(req.Enabled, addr)
	}
	t.handleState(w, r)
}

// validAddr: host:port on this PC only. The game's passphrase is sent to it (Bearer), so another host could collect it
// (stress test 12-20).
func validAddr(a string) bool {
	host, port, err := net.SplitHostPort(a)
	if err != nil || host == "" {
		return false
	}
	p, err := strconv.Atoi(port)
	if err != nil || p <= 0 || p >= 65536 {
		return false
	}
	if strings.EqualFold(host, "localhost") {
		return true
	}
	// this PC, or another PC at home or on the player's Tailscale (the game on a second machine), by address or by
	// name; never an internet address, since the game's passphrase is sent to it (stress test 12-20; names and
	// Tailscale: regression check 12-20)
	if ip, err := netip.ParseAddr(host); err == nil {
		return localAddr(ip)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	ips, err := net.DefaultResolver.LookupNetIP(ctx, "ip", host)
	if err != nil || len(ips) == 0 {
		return false
	}
	for _, ip := range ips {
		if !localAddr(ip) {
			return false
		}
	}
	return true
}

var tailnet = netip.MustParsePrefix("100.64.0.0/10")

func localAddr(ip netip.Addr) bool {
	ip = ip.Unmap()
	return ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() || tailnet.Contains(ip)
}

// handleActions calls ListTriggerableActions (5.0+): the raw list, for the
// telemetry page. Actions are only triggered for a paired phone the player has
// allowed to (telemetry_actions.go, companion.go).
func (t *telemetry) handleActions(w http.ResponseWriter, r *http.Request) {
	t.mu.Lock()
	addr := t.addr
	t.mu.Unlock()
	ctx, cancel := context.WithTimeout(r.Context(), 6*time.Second)
	defer cancel()
	resp, err := t.client.Do(t.newRequest(ctx, addr, "ListTriggerableActions", nil))
	if err != nil {
		http.Error(w, friendlyTeleErr(err), 502)
		return
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err := grpcError(resp); err != nil {
		http.Error(w, err.Error()+" (this call needs Star Citizen 5.0 or newer)", 502)
		return
	}
	if len(body) < 5 {
		http.Error(w, "empty response", 502)
		return
	}
	msg, err := decodeMessage("ListTriggerableActionsResponse", body[5:])
	if err != nil {
		http.Error(w, err.Error(), 502)
		return
	}
	writeJSON(w, msg)
}

// ---------------------------------------------------------------- protobuf decoding

func readVarint(b []byte) (uint64, int, error) {
	var v uint64
	for i := 0; i < len(b) && i < 10; i++ {
		v |= uint64(b[i]&0x7f) << (7 * uint(i))
		if b[i] < 0x80 {
			return v, i + 1, nil
		}
	}
	return 0, 0, errors.New("bad varint")
}

func decodeMessage(name string, b []byte) (map[string]any, error) {
	m, ok := schema.Messages[name]
	if !ok {
		return nil, fmt.Errorf("unknown message %s", name)
	}
	out := map[string]any{}
	for len(b) > 0 {
		key, n, err := readVarint(b)
		if err != nil {
			return out, err
		}
		b = b[n:]
		num, wt := key>>3, key&7
		f, known := m.Fields[strconv.FormatUint(num, 10)]
		var raw []byte
		var v uint64
		switch wt {
		case 0:
			v, n, err = readVarint(b)
			if err != nil {
				return out, err
			}
			b = b[n:]
		case 1:
			if len(b) < 8 {
				return out, io.ErrUnexpectedEOF
			}
			v = binary.LittleEndian.Uint64(b)
			b = b[8:]
		case 5:
			if len(b) < 4 {
				return out, io.ErrUnexpectedEOF
			}
			v = uint64(binary.LittleEndian.Uint32(b))
			b = b[4:]
		case 2:
			l, n, err := readVarint(b)
			if err != nil || uint64(len(b)-n) < l {
				return out, io.ErrUnexpectedEOF
			}
			raw = b[n : n+int(l)]
			b = b[n+int(l):]
		default:
			return out, fmt.Errorf("unsupported wire type %d", wt)
		}
		if !known {
			continue
		}
		var vals []any
		switch {
		case f.Kind == "message" && wt == 2:
			sub, err := decodeMessage(f.Ref, raw)
			if err != nil {
				return out, err
			}
			vals = []any{sub}
		case f.Kind == "scalar" && (f.Ref == "string" || f.Ref == "bytes") && wt == 2:
			vals = []any{string(raw)}
		case wt == 2: // packed repeated scalars / enums
			for len(raw) > 0 {
				switch f.Ref {
				case "float", "fixed32", "sfixed32":
					if len(raw) < 4 {
						raw = nil
						break
					}
					vals = append(vals, scalarValue(f, uint64(binary.LittleEndian.Uint32(raw))))
					raw = raw[4:]
				case "double", "fixed64", "sfixed64":
					if len(raw) < 8 {
						raw = nil
						break
					}
					vals = append(vals, scalarValue(f, binary.LittleEndian.Uint64(raw)))
					raw = raw[8:]
				default:
					pv, n, err := readVarint(raw)
					if err != nil {
						raw = nil
						break
					}
					vals = append(vals, scalarValue(f, pv))
					raw = raw[n:]
				}
			}
		default:
			vals = []any{scalarValue(f, v)}
		}
		if f.Repeated {
			cur, _ := out[f.Name].([]any)
			out[f.Name] = append(cur, vals...)
		} else if len(vals) > 0 {
			out[f.Name] = vals[len(vals)-1]
		}
	}
	return out, nil
}

func scalarValue(f pbField, v uint64) any {
	if f.Kind == "enum" {
		if name, ok := schema.Enums[f.Ref][strconv.FormatInt(int64(int32(v)), 10)]; ok {
			return name
		}
		return int32(v)
	}
	switch f.Ref {
	case "float":
		x := math.Float32frombits(uint32(v))
		if math.IsNaN(float64(x)) || math.IsInf(float64(x), 0) {
			return nil
		}
		return float64(x)
	case "double":
		x := math.Float64frombits(v)
		if math.IsNaN(x) || math.IsInf(x, 0) {
			return nil
		}
		return x
	case "bool":
		return v != 0
	case "int32", "sfixed32":
		return int32(v)
	case "int64", "sfixed64":
		return int64(v)
	case "uint32", "fixed32":
		return uint32(v)
	case "sint32":
		return int32(v>>1) ^ -int32(v&1)
	case "sint64":
		return int64(v>>1) ^ -int64(v&1)
	default:
		return v
	}
}
