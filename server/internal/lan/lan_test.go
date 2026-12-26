package lan

import (
	"net/netip"
	"strings"
	"testing"
)

func at(name, addr string) iface {
	return iface{name: name, up: true, addrs: []netip.Prefix{netip.MustParsePrefix(addr)}}
}

func TestPick(t *testing.T) {
	down := at("eth0", "192.168.1.9/24")
	down.up = false
	bridge := at("lan-of-vms", "192.168.7.1/24")
	bridge.bridge = true
	for _, c := range []struct {
		name   string
		ifs    []iface
		routes map[string]int
		want   string
	}{
		{"nothing yet", nil, nil, "invalid IP"},
		{"virtual ones only", []iface{at("docker0", "172.17.0.1/16"), at("br-1a2b", "172.18.0.1/16"), at("wg0", "10.8.0.2/24"), bridge}, nil, "invalid IP"},
		{"down is skipped", []iface{down, at("wlan0", "192.168.1.20/24")}, nil, "192.168.1.20"},
		{"vpn owns the default route", []iface{at("tun0", "10.8.0.2/24"), at("wlan0", "192.168.1.20/24")}, map[string]int{"tun0": 0}, "192.168.1.20"},
		{"the router's network wins", []iface{at("ap0", "192.168.43.1/24"), at("wlan0", "192.168.1.20/24")}, map[string]int{"wlan0": 600}, "192.168.1.20"},
		{"lowest metric wins", []iface{at("wlan0", "192.168.1.20/24"), at("eth0", "192.168.1.18/24")}, map[string]int{"wlan0": 600, "eth0": 100}, "192.168.1.18"},
		{"public and IPv6 are not offered", []iface{at("eth0", "8.8.8.8/24"), at("eth1", "fd00::1/64")}, map[string]int{"eth0": 0}, "invalid IP"},
	} {
		if got := pick(c.ifs, c.routes).String(); got != c.want {
			t.Errorf("%s: got %s, want %s", c.name, got, c.want)
		}
	}
}

func TestDefaults(t *testing.T) {
	got := defaults(strings.NewReader(`Iface	Destination	Gateway 	Flags	RefCnt	Use	Metric	Mask		MTU	Window	IRTT
wlan0	00000000	0101A8C0	0003	0	0	600	00000000	0	0	0
wlan0	0001A8C0	00000000	0001	0	0	600	00FFFFFF	0	0	0
tun0	00000000	00000000	0001	0	0	50	00000080	0	0	0
`))
	if len(got) != 1 || got["wlan0"] != 600 {
		t.Fatal(got)
	}
}
