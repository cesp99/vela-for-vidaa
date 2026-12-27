package web

import (
	"net"
	"net/http"
	"net/netip"
	"slices"
	"sync"
)

const (
	maxConns     = 128
	maxConnsFrom = 32
	sendBuffer   = 128 << 10 // what the kernel may hold for somebody who is not reading
)

// guarded turns away anybody outside the home network before a byte of theirs
// is read, and keeps connections from piling up. When there are too many the
// oldest makes room, so hoarding them keeps nobody else out. Open WebSockets
// stay: they belong to the TV or a signed-in phone, and the hub counts them.
type guarded struct {
	net.Listener
	mu   sync.Mutex
	open []*conn // oldest first
}

type conn struct {
	net.Conn
	g    *guarded
	from netip.Prefix
	live bool // a WebSocket now; under g.mu
}

func guard(l net.Listener) net.Listener { return &guarded{Listener: l} }

func (g *guarded) Accept() (net.Conn, error) {
	for {
		c, err := g.Listener.Accept()
		if err != nil {
			return nil, err
		}
		a := addrOf(c.RemoteAddr().String())
		if !nearby(a) {
			c.Close()
			continue
		}
		if t, ok := c.(interface{ SetWriteBuffer(int) error }); ok {
			t.SetWriteBuffer(sendBuffer)
		}
		if a.IsLoopback() {
			return c, nil // the TV's own page is neither counted nor closed
		}
		mine := &conn{Conn: c, g: g, from: source(a)}
		if !g.enter(mine) {
			c.Close()
			continue
		}
		return mine, nil
	}
}

func (g *guarded) enter(c *conn) bool {
	g.mu.Lock()
	var out []*conn
	from, all := 0, len(g.open)
	for _, o := range g.open {
		if o.from == c.from {
			from++
		}
	}
	for _, o := range g.open {
		if !o.live && from >= maxConnsFrom && o.from == c.from {
			out = append(out, o)
			from--
			all--
		}
	}
	for _, o := range g.open {
		if !o.live && all >= maxConns && !slices.Contains(out, o) {
			out = append(out, o)
			all--
		}
	}
	ok := from < maxConnsFrom && all < maxConns
	if ok {
		g.open = append(g.open, c)
	}
	g.mu.Unlock()
	for _, o := range out {
		o.Close()
	}
	return ok
}

func (c *conn) Close() error {
	c.g.mu.Lock()
	c.g.open = slices.DeleteFunc(c.g.open, func(o *conn) bool { return o == c })
	c.g.mu.Unlock()
	return c.Conn.Close()
}

// upgraded is told by the HTTP server when a connection became a WebSocket.
func upgraded(c net.Conn, s http.ConnState) {
	if c, ok := c.(*conn); ok && s == http.StateHijacked {
		c.g.mu.Lock()
		c.live = true
		c.g.mu.Unlock()
	}
}

// source is what one machine has to itself: in IPv6 that is a whole /64.
func source(a netip.Addr) netip.Prefix {
	bits := 32
	if a.Is6() {
		bits = 64
	}
	p, _ := a.WithZone("").Prefix(bits)
	return p
}

// nearby: private, link-local or loopback. It goes by the range alone and not by
// the networks this machine is on: a phone may be on another network of the same
// home, and a stranger the router lets in under its own address would pass both.
func nearby(a netip.Addr) bool {
	return a.IsPrivate() || a.IsLinkLocalUnicast() || a.IsLoopback()
}

// addrOf reads "ip:port" and gives an invalid address for anything else.
func addrOf(s string) netip.Addr {
	p, err := netip.ParseAddrPort(s)
	if err != nil {
		return netip.Addr{}
	}
	return p.Addr().Unmap()
}
