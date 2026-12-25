package main

// Automatic signature scan (Regolith › Signature Scanner, "Auto"): while the Star Citizen window is in
// front, a few times a second, copy two small strips of the screen where the scan readout sits (the ship HUD
// just above the compass tape; the helmet HUD at the top edge) and read the number with sigread.go. Off
// until the user turns it on; does nothing while the game is not running or not in front.

import (
	"crypto/sha1"
	"encoding/json"
	"fmt"
	"image"
	"image/png"
	"net/http"
	"os"
	"path/filepath"
	"sync"
	"time"
)

type scrRect struct{ X, Y, W, H int }

// sigStrip: a strip relative to the game window's centre, in units of the window height (the HUD scales
// with the height, so this holds at 16:9, 21:9 and 32:9).
type sigStrip struct {
	Name           string
	DX, DY, Wd, Ht float64
}

var sigStrips = []sigStrip{
	{"ship", -0.30, -0.32, 0.60, 0.20}, // ship HUD: the pin readout above the compass, ~1/4 H above centre
	{"foot", -0.30, -0.50, 0.60, 0.12}, // helmet HUD: compass at the top edge
}

func (s sigStrip) rect(g scrRect) scrRect {
	H := float64(g.H)
	cx, cy := float64(g.X)+float64(g.W)/2, float64(g.Y)+H/2
	r := scrRect{int(cx + s.DX*H + 0.5), int(cy + s.DY*H + 0.5), int(s.Wd*H + 0.5), int(s.Ht*H + 0.5)}
	if r.Y < g.Y {
		r.H -= g.Y - r.Y
		r.Y = g.Y
	}
	return r
}

type sigScan struct {
	saveDir string

	mu       sync.Mutex
	on       bool
	stop     chan struct{}
	bases    []int
	maxN     int
	status   string
	area     string
	last     sigResult
	lastAt   time.Time
	value    int // last confirmed reading
	valueAt  time.Time
	seq      int // +1 for every newly confirmed reading
	pending  int // a reading seen once, waiting for a second look
	pendAt   time.Time
	looks    int
	lastHash [2][20]byte
	stripRes [2]sigResult
	frames   [2]*rgbImg
	game     scrRect
	capture  chan chan captureReply
}

type captureReply struct {
	dir string
	err error
}

func newSigScan(saveDir string) *sigScan {
	return &sigScan{saveDir: saveDir, status: "off", maxN: 15, capture: make(chan chan captureReply, 1)}
}

type sigScanState struct {
	On      bool   `json:"on"`
	Support bool   `json:"supported"`
	Status  string `json:"status"`
	Area    string `json:"area,omitempty"`
	Value   int    `json:"value,omitempty"`
	ValueAt int64  `json:"valueAt,omitempty"`
	Seq     int    `json:"seq"`
	How     string `json:"how,omitempty"`
	Unsure  []int  `json:"unsure,omitempty"`
	Looks   int    `json:"looks"`
}

func (s *sigScan) state() sigScanState {
	s.mu.Lock()
	defer s.mu.Unlock()
	st := sigScanState{On: s.on, Support: captureSupported(), Status: s.status, Area: s.area, Seq: s.seq, Looks: s.looks}
	if s.value > 0 {
		st.Value, st.ValueAt = s.value, s.valueAt.UnixMilli()
	}
	if time.Since(s.lastAt) < 3*time.Second {
		st.How, st.Unsure = s.last.How, s.last.Unsure
	}
	return st
}

func (s *sigScan) handle(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	if r.Method == http.MethodPost {
		var req struct {
			On    *bool `json:"on"`
			Bases []int `json:"bases"`
			MaxN  int   `json:"maxN"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<16)).Decode(&req); err != nil {
			http.Error(w, "bad request", 400)
			return
		}
		s.mu.Lock()
		if req.Bases != nil {
			s.bases = append([]int(nil), req.Bases...)
			s.lastHash = [2][20]byte{} // the table changed: read every strip again
		}
		if req.MaxN > 0 {
			s.maxN = req.MaxN
		}
		s.mu.Unlock()
		if req.On != nil {
			if *req.On {
				s.start()
			} else {
				s.halt()
			}
		}
	}
	_ = json.NewEncoder(w).Encode(s.state())
}

// handleCapture saves what the reader sees right now (the whole game window and both strips) as PNGs, so
// the reader can be tuned on real frames. Only on request.
func (s *sigScan) handleCapture(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	s.mu.Lock()
	on := s.on
	s.mu.Unlock()
	if !on {
		_ = json.NewEncoder(w).Encode(map[string]string{"error": "Turn Auto on first."})
		return
	}
	reply := make(chan captureReply, 1)
	select {
	case s.capture <- reply:
	default:
		_ = json.NewEncoder(w).Encode(map[string]string{"error": "A capture is already being saved."})
		return
	}
	select {
	case rep := <-reply:
		if rep.err != nil {
			_ = json.NewEncoder(w).Encode(map[string]string{"error": rep.err.Error()})
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]string{"dir": rep.dir})
	case <-time.After(10 * time.Second):
		// take the request back if the reader never picked it up: left in the 1-slot channel it made every later
		// capture answer "already being saved" (stress test 12-20)
		select {
		case got := <-s.capture:
			if got != reply {
				select {
				case s.capture <- got: // someone else's, picked up in between: put it back
				default:
				}
			}
		default:
		}
		_ = json.NewEncoder(w).Encode(map[string]string{"error": "The game window was not in front."})
	}
}

func (s *sigScan) start() {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.on || !captureSupported() {
		return
	}
	s.on, s.status = true, "starting"
	s.stop = make(chan struct{})
	go s.loop(s.stop)
}

func (s *sigScan) halt() {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.on {
		return
	}
	s.on, s.status = false, "off"
	close(s.stop)
}

func (s *sigScan) setStatus(st, area string) {
	s.mu.Lock()
	s.status, s.area = st, area
	s.mu.Unlock()
}

func (s *sigScan) loop(stop chan struct{}) {
	captureThreadInit()
	reader, err := getSigReader()
	if err != nil {
		s.setStatus("reader failed to load: "+err.Error(), "")
		return
	}
	tick := time.NewTicker(300 * time.Millisecond)
	defer tick.Stop()
	idle := 0
	for {
		select {
		case <-stop:
			return
		case rep := <-s.capture:
			rep <- s.saveCapture()
			continue
		case <-tick.C:
		}
		if idle > 0 { // game not running / not in front: look again about once a second
			idle--
			continue
		}
		g, front, running := gameWindow()
		switch {
		case !running:
			s.setStatus("waiting for the game", "")
			idle = 3
			continue
		case !front:
			s.setStatus("game not in front", "")
			idle = 2
			continue
		}
		area := fmt.Sprintf("%d×%d", g.W, g.H)
		s.mu.Lock()
		s.game = g
		plaus := tablePlausible(s.bases, s.maxN)
		s.mu.Unlock()
		res := sigResult{How: "none"}
		failed := false
		for i, st := range sigStrips {
			img, err := grabScreen(st.rect(g))
			if err != nil {
				s.setStatus("capture failed: "+err.Error(), area)
				idle, failed = 3, true
				break
			}
			h := sha1.Sum(img.Pix)
			s.mu.Lock()
			s.frames[i] = img
			same := h == s.lastHash[i]
			s.lastHash[i] = h
			r := s.stripRes[i]
			s.mu.Unlock()
			if !same {
				r = reader.read(img, plaus) // a strip that didn't change keeps its last answer
				s.mu.Lock()
				s.stripRes[i] = r
				s.mu.Unlock()
			}
			res = r
			if r.How != "none" && r.How != "no-scan-chip" {
				break // the ship strip had a pin: no need to look at the helmet strip
			}
		}
		if !failed {
			s.record(res, area)
		}
	}
}

// record: a reading counts once two looks in a row agree (a single misread frame is never shown).
func (s *sigScan) record(res sigResult, area string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.looks++
	s.last, s.lastAt = res, time.Now()
	s.status, s.area = "reading", area
	if res.Value <= 0 {
		return
	}
	if res.Value == s.pending && time.Since(s.pendAt) < 2*time.Second {
		if res.Value != s.value || time.Since(s.valueAt) > 20*time.Second {
			s.seq++
		}
		s.value, s.valueAt = res.Value, time.Now()
		return
	}
	s.pending, s.pendAt = res.Value, time.Now()
}

func (s *sigScan) saveCapture() captureReply {
	g, front, running := gameWindow()
	if !running {
		return captureReply{err: fmt.Errorf("Star Citizen isn't running.")}
	}
	if !front {
		return captureReply{err: fmt.Errorf("The game window was not in front.")}
	}
	full, err := grabScreen(g)
	if err != nil {
		return captureReply{err: err}
	}
	dir := filepath.Join(s.saveDir, "signature-captures")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return captureReply{err: err}
	}
	stamp := time.Now().Format("2006-01-02_15-04-05")
	if err := writePNG(filepath.Join(dir, stamp+"_window.png"), full); err != nil {
		return captureReply{err: err}
	}
	for _, st := range sigStrips {
		if img, err := grabScreen(st.rect(g)); err == nil {
			_ = writePNG(filepath.Join(dir, stamp+"_"+st.Name+".png"), img)
		}
	}
	return captureReply{dir: dir}
}

func writePNG(path string, a *rgbImg) error {
	im := image.NewNRGBA(image.Rect(0, 0, a.W, a.H))
	for i := 0; i < a.W*a.H; i++ {
		im.Pix[i*4], im.Pix[i*4+1], im.Pix[i*4+2], im.Pix[i*4+3] = a.Pix[i*3], a.Pix[i*3+1], a.Pix[i*3+2], 255
	}
	f, err := os.Create(path)
	if err != nil {
		return err
	}
	defer f.Close()
	return (&png.Encoder{CompressionLevel: png.BestSpeed}).Encode(f, im)
}
