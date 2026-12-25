//go:build windows

package main

import (
	"errors"
	"net"
	"syscall"
	"unsafe"
)

var procGetBestRoute = syscall.NewLazyDLL("iphlpapi.dll").NewProc("GetBestRoute")

// defaultGateway: the next hop Windows would use to reach the internet (1.1.1.1).
func defaultGateway() (net.IP, error) {
	var row [14]uint32 // MIB_IPFORWARDROW
	r, _, _ := procGetBestRoute.Call(uintptr(0x01010101), 0, uintptr(unsafe.Pointer(&row[0])))
	if r != 0 {
		return nil, errors.New("no route")
	}
	b := (*[4]byte)(unsafe.Pointer(&row[3])) // dwForwardNextHop, network byte order
	ip := net.IPv4(b[0], b[1], b[2], b[3])
	if ip.IsUnspecified() {
		return nil, errors.New("no gateway")
	}
	return ip, nil
}
