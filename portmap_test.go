package main

import (
	"encoding/binary"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

// a fake router on 127.0.0.1:5351 answering one protocol (pcp: version 2, else NAT-PMP)
func fakePMP(t *testing.T, pcp bool) (*sync.Map, func()) {
	t.Helper()
	c, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1), Port: 5351})
	if err != nil {
		t.Skip("port 5351 busy:", err)
	}
	maps := &sync.Map{}
	go func() {
		buf := make([]byte, 1100)
		for {
			n, from, err := c.ReadFromUDP(buf)
			if err != nil {
				return
			}
			b := buf[:n]
			switch {
			case pcp && b[0] == 2 && b[1] == 1:
				r := make([]byte, 60)
				copy(r, b)
				r[1], r[3] = 0x81, 0
				copy(r[8:24], make([]byte, 16)) // epoch etc.
				life := binary.BigEndian.Uint32(b[4:])
				binary.BigEndian.PutUint32(r[4:], life)
				copy(r[24:36], b[24:36])
				r[36] = b[36]
				port := binary.BigEndian.Uint16(b[40:])
				binary.BigEndian.PutUint16(r[42:], port+1)
				copy(r[44:60], net.IPv4(203, 0, 113, 9).To16())
				maps.Store(port, life)
				c.WriteToUDP(r, from)
			case pcp && b[0] == 0:
				c.WriteToUDP([]byte{2, 0x80 | b[1], 0, 1}, from) // PCP-only: unsupported version
			case !pcp && b[0] == 2:
				c.WriteToUDP([]byte{0, 0x80 | b[1], 0, 1, 0, 0, 0, 0}, from) // NAT-PMP only
			case !pcp && b[0] == 0 && b[1] == 0:
				c.WriteToUDP([]byte{0, 128, 0, 0, 0, 0, 0, 1, 203, 0, 113, 7}, from)
			case !pcp && b[0] == 0 && b[1] == 2:
				r := make([]byte, 16)
				r[1] = 130
				copy(r[8:10], b[4:6])
				p := binary.BigEndian.Uint16(b[6:])
				binary.BigEndian.PutUint16(r[10:], p)
				copy(r[12:16], b[8:12])
				maps.Store(binary.BigEndian.Uint16(b[4:]), binary.BigEndian.Uint32(b[8:]))
				c.WriteToUDP(r, from)
			}
		}
	}()
	return maps, func() { c.Close() }
}

func TestNATPMP(t *testing.T) {
	maps, done := fakePMP(t, false)
	defer done()
	m, err := natpmpMapOn(net.IPv4(127, 0, 0, 1), 47650)
	if err != nil {
		t.Fatal(err)
	}
	if m.extPort != 47650 || m.extIP != "203.0.113.7" || m.lease != time.Hour {
		t.Fatalf("%+v", m)
	}
	if _, err := pcpMapOn(net.IPv4(127, 0, 0, 1), 47650); err == nil || !strings.Contains(err.Error(), "NAT-PMP") {
		t.Fatalf("PCP on a NAT-PMP router: %v", err)
	}
	m.undo()
	if v, _ := maps.Load(uint16(47650)); v.(uint32) != 0 {
		t.Fatal("not removed")
	}
}

func TestPCP(t *testing.T) {
	maps, done := fakePMP(t, true)
	defer done()
	m, err := pcpMapOn(net.IPv4(127, 0, 0, 1), 47650)
	if err != nil {
		t.Fatal(err)
	}
	if m.extPort != 47651 || m.extIP != "203.0.113.9" || m.lease != time.Hour {
		t.Fatalf("%+v", m)
	}
	m.undo()
	if v, _ := maps.Load(uint16(47650)); v.(uint32) != 0 {
		t.Fatal("not removed")
	}
}

func TestUPnP(t *testing.T) {
	var mu sync.Mutex
	var calls []string
	taken := true
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/desc.xml" {
			fmt.Fprint(w, `<?xml version="1.0"?><root xmlns="urn:schemas-upnp-org:device-1-0"><device><deviceType>urn:schemas-upnp-org:device:InternetGatewayDevice:1</deviceType>
<deviceList><device><deviceType>urn:schemas-upnp-org:device:WANDevice:1</deviceType><deviceList><device><deviceType>urn:schemas-upnp-org:device:WANConnectionDevice:1</deviceType>
<serviceList><service><serviceType>urn:schemas-upnp-org:service:WANIPConnection:1</serviceType><controlURL>/ctl/IPConn</controlURL></service></serviceList></device></deviceList></device></deviceList></device></root>`)
			return
		}
		b, _ := io.ReadAll(r.Body)
		body := string(b)
		mu.Lock()
		calls = append(calls, r.Header.Get("SOAPAction")+" "+body)
		mu.Unlock()
		switch {
		case strings.Contains(body, "AddPortMapping") && strings.Contains(body, "<NewExternalPort>47650<") && taken:
			w.WriteHeader(500)
			fmt.Fprint(w, `<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><s:Fault><detail><UPnPError xmlns="urn:schemas-upnp-org:control-1-0"><errorCode>718</errorCode><errorDescription>ConflictInMappingEntry</errorDescription></UPnPError></detail></s:Fault></s:Body></s:Envelope>`)
		case strings.Contains(body, "<NewLeaseDuration>3600<"):
			w.WriteHeader(500)
			fmt.Fprint(w, `<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><s:Fault><detail><UPnPError><errorCode>725</errorCode><errorDescription>OnlyPermanentLeasesSupported</errorDescription></UPnPError></detail></s:Fault></s:Body></s:Envelope>`)
		case strings.Contains(body, "GetExternalIPAddress"):
			fmt.Fprint(w, `<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><u:GetExternalIPAddressResponse xmlns:u="urn:schemas-upnp-org:service:WANIPConnection:1"><NewExternalIPAddress>198.51.100.4</NewExternalIPAddress></u:GetExternalIPAddressResponse></s:Body></s:Envelope>`)
		default:
			fmt.Fprint(w, `<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body/></s:Envelope>`)
		}
	}))
	defer srv.Close()
	svcs, err := upnpServices(srv.URL + "/desc.xml")
	if err != nil || len(svcs) != 1 || svcs[0].ctrl != srv.URL+"/ctl/IPConn" {
		t.Fatalf("%v %+v", err, svcs)
	}
	m, err := upnpMapOn(svcs[0], "192.168.1.20", 47650)
	if err != nil {
		t.Fatal(err)
	}
	// 47650 taken by another PC → 47651; hourly lease refused → permanent
	if m.extPort != 47651 || m.extIP != "198.51.100.4" || m.lease != 0 {
		t.Fatalf("%+v", m)
	}
	m.undo()
	last := calls[len(calls)-1]
	if !strings.Contains(last, "#DeletePortMapping") || !strings.Contains(last, "<NewExternalPort>47651<") {
		t.Fatal(last)
	}
	for _, c := range calls {
		if strings.Contains(c, "AddPortMapping") && !strings.Contains(c, "<NewInternalClient>192.168.1.20<") {
			t.Fatal("wrong internal client: " + c)
		}
	}
}

func TestCGNATAndReachSelf(t *testing.T) {
	if !isCGNAT(net.ParseIP("100.72.1.1")) || isCGNAT(net.ParseIP("100.128.0.1")) || isCGNAT(net.ParseIP("8.8.8.8")) {
		t.Fatal("isCGNAT")
	}
	h := newFleet()
	if err := h.host(0, "", "Host", false); err != nil {
		t.Fatal(err)
	}
	defer h.stop()
	s := h.snapshot()
	addr := fmt.Sprintf("127.0.0.1:%d", s["port"].(int))
	if !reachSelf(addr, s["fingerprint"].(string)) {
		t.Fatal("own fleet not recognised")
	}
	if reachSelf(addr, "0000000000000000") {
		t.Fatal("someone else's server taken for ours")
	}
}
