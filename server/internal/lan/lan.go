// Package lan finds the address a phone on the same network can open.
package lan

import (
	"bufio"
	"io"
	"net"
	"net/netip"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

type iface struct {
	name   string
	up     bool
	bridge bool
	addrs  []netip.Prefix
}

// Virtual networks no phone is on. Point-to-point links, which most VPNs are,
// are already skipped by their flag; some use tap devices or hide it.
var virtual = []string{
	"docker", "br-", "bridge", "virbr", "veth", "vmnet", "vboxnet", "vnet", "lxc", "lxd", "cni", "flannel", "cali", "podman",
	"tun", "tap", "wg", "tailscale", "zt", "ppp", "ipsec", "utun", "nordlynx", "proton", "mullvad", "dummy", "ifb",
}

// Address is this machine's address on the home network, or an invalid one
// while there is none, as on a TV that has just started.
func Address() netip.Addr {
	list, err := net.Interfaces()
	if err != nil {
		return netip.Addr{}
	}
	var ifs []iface
	for _, n := range list {
		const need = net.FlagUp | net.FlagRunning
		i := iface{name: n.Name, up: n.Flags&need == need && n.Flags&(net.FlagLoopback|net.FlagPointToPoint) == 0}
		if _, err := os.Stat(filepath.Join("/sys/class/net", n.Name, "bridge")); err == nil {
			i.bridge = true
		}
		addrs, _ := n.Addrs()
		for _, a := range addrs {
			if p, err := netip.ParsePrefix(a.String()); err == nil {
				i.addrs = append(i.addrs, p)
			}
		}
		ifs = append(ifs, i)
	}
	routes := map[string]int{}
	if f, err := os.Open("/proc/net/route"); err == nil {
		routes = defaults(f)
		f.Close()
	}
	return pick(ifs, routes)
}

// pick prefers the interface that leads to the internet, since that is the one
// on the router's network; without any, the first in the system's order.
func pick(ifs []iface, routes map[string]int) netip.Addr {
	var best netip.Addr
	bestMetric := 0
	for _, i := range ifs {
		if !i.up || i.bridge || isVirtual(i.name) {
			continue
		}
		metric, ok := routes[i.name]
		if !ok {
			metric = 1 << 30
		}
		for _, p := range i.addrs {
			a := p.Addr().Unmap()
			if a.Is4() && a.IsPrivate() && (!best.IsValid() || metric < bestMetric) {
				best, bestMetric = a, metric
			}
		}
	}
	return best
}

func isVirtual(name string) bool {
	for _, v := range virtual {
		if strings.HasPrefix(name, v) {
			return true
		}
	}
	return false
}

// defaults reads the metric of each default route from /proc/net/route.
func defaults(r io.Reader) map[string]int {
	out := map[string]int{}
	for s := bufio.NewScanner(r); s.Scan(); {
		f := strings.Fields(s.Text())
		if len(f) < 8 || f[1] != "00000000" || f[7] != "00000000" {
			continue
		}
		m, err := strconv.Atoi(f[6])
		if err != nil {
			continue
		}
		if old, ok := out[f[0]]; !ok || m < old {
			out[f[0]] = m
		}
	}
	return out
}
