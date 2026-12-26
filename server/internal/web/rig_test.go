package web

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/cookiejar"
	"net/netip"
	"strings"
	"sync"
	"testing"
	"testing/fstest"
	"time"

	"github.com/coder/websocket"

	"vela/internal/auth"
	"vela/internal/hub"
	"vela/internal/tv"
)

const (
	server  = "192.168.1.2"
	phoneA  = "192.168.1.50"
	phoneB  = "192.168.1.51"
	screen  = "192.168.1.60"
	public  = "8.8.8.8"
	iphone  = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1"
	android = "Mozilla/5.0 (Linux; Android 15; Pixel 9) Chrome/130 Mobile Safari/537.36"
)

// Clients really dial from 127.0.1.N; the listener reports the address each of
// those stands for, so the server sees a home network.
var stands = map[string]string{
	"127.0.1.1": server, "127.0.1.2": phoneA, "127.0.1.3": phoneB, "127.0.1.4": screen, "127.0.1.5": public,
}

type homeListener struct{ net.Listener }

func (l homeListener) Accept() (net.Conn, error) {
	c, err := l.Listener.Accept()
	if err != nil {
		return nil, err
	}
	from := c.RemoteAddr().(*net.TCPAddr)
	if ip4 := from.IP.To4(); ip4 != nil && ip4[1] == 2 { // 127.2.x.y is 10.0.x.y
		return homeConn{c.(*net.TCPConn), &net.TCPAddr{IP: net.IPv4(10, 0, ip4[2], ip4[3]), Port: from.Port}, c.LocalAddr()}, nil
	}
	h := homeConn{c.(*net.TCPConn), from, c.LocalAddr()}
	if as, ok := stands[from.IP.String()]; ok {
		h.remote = &net.TCPAddr{IP: net.ParseIP(as), Port: from.Port}
		h.local = &net.TCPAddr{IP: net.ParseIP(server), Port: 8352}
	}
	return h, nil
}

type homeConn struct {
	*net.TCPConn
	remote, local net.Addr
}

func (c homeConn) RemoteAddr() net.Addr { return c.remote }
func (c homeConn) LocalAddr() net.Addr  { return c.local }

type clock struct {
	mu sync.Mutex
	t  time.Time
	up time.Duration
}

func (c *clock) now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.t
}

func (c *clock) add(d time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.t = c.t.Add(d)
	c.up += d
}

// set moves only the wall clock, as learning the date does.
func (c *clock) set(d time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.t = c.t.Add(d)
}

func (c *clock) since() time.Duration {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.up
}

type fakeDriver struct {
	tv.None
	mu     sync.Mutex
	caps   tv.Caps
	onCaps func()
	calls  chan string
	hang   chan struct{} // when set, calls ignore even their timeout
}

func (d *fakeDriver) Caps() tv.Caps {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.caps
}

func (d *fakeDriver) OnCaps(f func()) { d.onCaps = f }

func (d *fakeDriver) setCaps(c tv.Caps) {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.caps = c
	d.onCaps() // with the lock held, as a careless driver might
}

func (d *fakeDriver) call(s string) error {
	d.calls <- s
	if d.hang != nil {
		<-d.hang
	}
	return nil
}

func (d *fakeDriver) Key(_ context.Context, k string) error     { return d.call("key " + k) }
func (d *fakeDriver) Source(_ context.Context, id string) error { return d.call("source " + id) }
func (d *fakeDriver) App(_ context.Context, id string) error    { return d.call("app " + id) }

type rig struct {
	t     *testing.T
	auth  *auth.Auth
	hub   *hub.Hub
	drv   *fakeDriver
	clock *clock
	addr  string
	dir   string
	log   *safeBuffer
}

type safeBuffer struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (s *safeBuffer) Write(p []byte) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.b.Write(p)
}

func (s *safeBuffer) String() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.b.String()
}

const styled = `<html><style>body{margin:0}</style><script type="module" src="./assets/a-1.js"></script></html>`

func start(t *testing.T, caps tv.Caps) *rig {
	t.Helper()
	r := &rig{t: t, dir: t.TempDir(), log: &safeBuffer{},
		clock: &clock{t: time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)},
		drv:   &fakeDriver{caps: caps, calls: make(chan string, 100)}}
	l := log.New(r.log, "", 0)
	r.auth = auth.Open(auth.Options{Dir: r.dir, Now: r.clock.now, Up: r.clock.since, HashTime: time.Millisecond, Log: l})
	r.hub = hub.New(hub.Options{Name: "Test TV", Auth: r.auth, Driver: r.drv, URL: func() string { return "http://192.168.1.2:8352" }, Log: l})
	s := New(Options{Name: "Test TV", Screens: []netip.Addr{netip.MustParseAddr(screen)}, Auth: r.auth, Hub: r.hub, Log: l,
		Pages: fstest.MapFS{
			"index.html":           {Data: []byte("launcher " + styled)},
			"remote.html":          {Data: []byte("remote " + styled)},
			"assets/a-1.js":        {Data: []byte("1")},
			"assets/s-1.webp":      {Data: []byte("RIFF")},
			"remote/m.webmanifest": {Data: []byte("{}")},
			"secret.txt":           {Data: []byte("no")},
		}})
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	r.addr = ln.Addr().String()
	ctx, stop := context.WithCancel(context.Background())
	go r.hub.Run(ctx)
	go s.Serve(homeListener{ln})
	t.Cleanup(func() {
		if r.drv.hang != nil {
			close(r.drv.hang)
		}
		go r.hub.Close()
		c, cancel := context.WithTimeout(ctx, time.Second)
		defer cancel()
		s.Shutdown(c)
		stop()
	})
	return r
}

// client is one browser on one machine.
type client struct {
	r      *rig
	http   *http.Client
	agent  string
	host   string // Host header, when it lies
	cookie string // sent as is, besides the jar
	orig   string // Origin header, "" for the honest one, "-" for none
}

func (r *rig) from(ip, agent string) *client {
	local := "127.0.0.1"
	for k, v := range stands {
		if v == ip {
			local = k
		}
	}
	jar, _ := cookiejar.New(nil)
	d := &net.Dialer{LocalAddr: &net.TCPAddr{IP: net.ParseIP(local)}, Timeout: 2 * time.Second}
	return &client{r: r, agent: agent, http: &http.Client{Jar: jar, Timeout: 10 * time.Second,
		Transport:     &http.Transport{DialContext: d.DialContext, DisableKeepAlives: true},
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}
}

func (c *client) header() http.Header {
	h := http.Header{"User-Agent": {c.agent}}
	host := c.host
	if host == "" {
		host = c.r.addr
	}
	if c.cookie != "" {
		h.Set("Cookie", c.cookie)
	}
	switch c.orig {
	case "-":
	case "":
		h.Set("Origin", "http://"+host)
	default:
		h.Set("Origin", c.orig)
	}
	return h
}

func (c *client) try(method, path, body string) (int, http.Header, string, error) {
	req, _ := http.NewRequest(method, "http://"+c.r.addr+path, strings.NewReader(body))
	req.Header = c.header()
	if c.host != "" {
		req.Host = c.host
	}
	res, err := c.http.Do(req)
	if err != nil {
		return 0, nil, "", err
	}
	defer res.Body.Close()
	b, _ := io.ReadAll(res.Body)
	return res.StatusCode, res.Header, string(b), nil
}

func (c *client) do(method, path, body string) (int, http.Header, string) {
	c.r.t.Helper()
	s, h, b, err := c.try(method, path, body)
	if err != nil {
		c.r.t.Fatal(err)
	}
	return s, h, b
}

func (c *client) want(status int, method, path, body string) string {
	c.r.t.Helper()
	s, _, b := c.do(method, path, body)
	if s != status {
		c.r.t.Fatalf("%s %s: got %d, want %d (%s)", method, path, s, status, b)
	}
	return b
}

func (c *client) setup(status int, code, pass string) string {
	c.r.t.Helper()
	b, _ := json.Marshal(map[string]string{"code": code, "password": pass})
	return c.want(status, "POST", "/api/setup", string(b))
}

func (c *client) login(status int, pass string) string {
	c.r.t.Helper()
	b, _ := json.Marshal(map[string]string{"password": pass})
	return c.want(status, "POST", "/api/login", string(b))
}

func (c *client) signedIn() bool {
	c.r.t.Helper()
	var s struct{ SignedIn bool }
	json.Unmarshal([]byte(c.want(200, "GET", "/api/session", "")), &s)
	return s.SignedIn
}

func (r *rig) code() string {
	r.t.Helper()
	c, ok := r.auth.Code()
	if !ok {
		r.t.Fatal("no code")
	}
	return c
}

type socket struct {
	t *testing.T
	*websocket.Conn
}

func (c *client) dial(path string) (*websocket.Conn, int) {
	ctx, stop := context.WithTimeout(context.Background(), 5*time.Second)
	defer stop()
	ws, res, err := websocket.Dial(ctx, "ws://"+c.r.addr+path, &websocket.DialOptions{HTTPClient: c.http, HTTPHeader: c.header(), Host: c.host})
	code := 0
	if res != nil {
		code = res.StatusCode
	}
	if err != nil {
		return nil, code
	}
	ws.SetReadLimit(1 << 20)
	c.r.t.Cleanup(func() { ws.CloseNow() })
	return ws, code
}

func (c *client) open(path string) socket {
	c.r.t.Helper()
	ws, code := c.dial(path)
	if ws == nil {
		c.r.t.Fatalf("%s refused: %d", path, code)
	}
	return socket{c.r.t, ws}
}

func (s socket) say(m string) {
	s.t.Helper()
	ctx, stop := context.WithTimeout(context.Background(), 5*time.Second)
	defer stop()
	if err := s.Write(ctx, websocket.MessageText, []byte(m)); err != nil {
		s.t.Fatal(err)
	}
}

type message map[string]any

func (m message) String() string { b, _ := json.Marshal(m); return string(b) }

// hear returns the next message of this kind, skipping others.
func (s socket) hear(kind string) message {
	s.t.Helper()
	ctx, stop := context.WithTimeout(context.Background(), 5*time.Second)
	defer stop()
	for {
		_, b, err := s.Read(ctx)
		if err != nil {
			s.t.Fatalf("waiting for %q: %v", kind, err)
		}
		var m message
		json.Unmarshal(b, &m)
		if m["t"] == kind {
			return m
		}
	}
}

// closes reads until the server hangs up and says with which code.
func (s socket) closes() websocket.StatusCode {
	s.t.Helper()
	ctx, stop := context.WithTimeout(context.Background(), 10*time.Second)
	defer stop()
	for {
		if _, _, err := s.Read(ctx); err != nil {
			if ctx.Err() != nil {
				s.t.Fatal("still open")
			}
			return websocket.CloseStatus(err)
		}
	}
}

const password = "correct horse"

// ready is a server with a password, one signed-in iPhone and the TV connected.
func ready(t *testing.T, caps tv.Caps) (r *rig, phone *client, onTV socket) {
	t.Helper()
	r = start(t, caps)
	phone = r.from(phoneA, iphone)
	phone.setup(204, r.code(), password)
	onTV = r.from("127.0.0.1", "TV").open("/ws/tv")
	return r, phone, onTV
}

func stateMsg(playing string) string {
	p := "null"
	if playing != "" {
		p = `"` + playing + `"`
	}
	return `{"t":"state","s":{"screen":"home","focus":"tv","playing":` + p + `,"field":null,"tiles":[],"light":"day","newer":"<field>"}}`
}
