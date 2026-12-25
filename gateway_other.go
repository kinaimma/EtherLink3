//go:build !windows

package main

import (
	"bufio"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"net"
	"os"
	"strings"
)

// defaultGateway (Linux, for tests): the default route in /proc/net/route.
func defaultGateway() (net.IP, error) {
	fh, err := os.Open("/proc/net/route")
	if err != nil {
		return nil, err
	}
	defer fh.Close()
	sc := bufio.NewScanner(fh)
	for sc.Scan() {
		f := strings.Fields(sc.Text())
		if len(f) > 2 && f[1] == "00000000" {
			b, err := hex.DecodeString(f[2])
			if err != nil || len(b) != 4 {
				continue
			}
			ip := make(net.IP, 4)
			binary.LittleEndian.PutUint32(ip, binary.BigEndian.Uint32(b))
			return ip, nil
		}
	}
	return nil, errors.New("no default route")
}
