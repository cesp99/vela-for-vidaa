package web

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/netip"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"

	"vela/internal/auth"
	"vela/internal/tv"
)

func TestSetup(t *testing.T) {
	r := start(t, tv.Caps{})
	p := r.from(phoneA, iphone)
	good := r.code()
	bad := fmt.Sprintf("%06d", (atoi(good)+1)%1_000_000)
	p.setup(403, bad, password)
	p.setup(422, good, "1234567")
	p.setup(422, good, "Password123")
	p.login(409, password)
	if p.signedIn() {
		t.Fatal("signed in without a password")
	}
	p.setup(204, good, password)
	if !p.signedIn() {
		t.Fatal("not signed in after setup")
	}
	p.setup(409, good, password)
	if _, ok := r.auth.Code(); ok {
		t.Fatal("the code outlived the setup")
	}
	raw, _ := os.ReadFile(filepath.Join(r.dir, "state.json"))
	if strings.Contains(string(raw)+r.log.String(), password) || strings.Contains(string(raw), cookieOf(p)) {
		t.Fatal("a secret was written down")
	}
}

func TestSetupCodeExpires(t *testing.T) {
	r := start(t, tv.Caps{})
	p := r.from(phoneA, iphone)
	old := r.code()
	r.clock.add(11 * time.Minute)
	r.hub.Tick()
	if r.code() == old {
		t.Fatal("code not replaced")
	}
	p.setup(422, old, "short") // still right for a moment, for somebody typing
	r.clock.add(2 * time.Minute)
	p.setup(403, old, password)
	p.setup(204, r.code(), password)
}

func TestSetupMissesReplaceCode(t *testing.T) {
	r := start(t, tv.Caps{})
	onTV := r.from("127.0.0.1", "TV").open("/ws/tv")
	old := r.code()
	if got := onTV.hear("pair"); got["code"] != old || got["url"] != "http://192.168.1.2:8352" || len(got["phones"].([]any)) != 0 {
		t.Fatal(got)
	}
	p := r.from(phoneA, iphone)
	for range 5 {
		p.setup(403, "nope", password)
	}
	now := r.code()
	if now == old {
		t.Fatal("code not replaced")
	}
	if got := onTV.hear("pair"); got["code"] != now {
		t.Fatal("the TV was not told", got)
	}
	p.setup(429, now, password)
	r.from(phoneB, iphone).setup(403, old, password)
	r.from(phoneB, iphone).setup(204, now, password)
	if got := onTV.hear("pair"); got["code"] != nil || len(got["phones"].([]any)) != 1 {
		t.Fatal(got)
	}
}

func TestLoginLockout(t *testing.T) {
	r, phone, onTV := ready(t, tv.Caps{})
	ws := phone.open("/ws/phone")
	x := r.from(phoneB, android)
	fail := func(want int) {
		t.Helper()
		x.login(403, "wrong one")
		s, h, b := x.do("POST", "/api/login", `{"password":"`+password+`"}`)
		if s != 429 || strings.TrimSpace(b) != fmt.Sprintf(`{"retry":%d}`, want) || h.Get("Retry-After") != fmt.Sprint(want) {
			t.Fatal(s, b)
		}
		r.clock.add(time.Duration(want)*time.Second - time.Millisecond)
		x.login(429, password)
		r.clock.add(time.Millisecond)
	}
	for range 4 {
		x.login(403, "wrong one")
	}
	for _, want := range []int{30, 60, 120, 240, 480, 900, 900} {
		fail(want)
	}

	x.login(403, "wrong one")
	if !phone.signedIn() {
		t.Fatal("somebody else's lockout signed a phone out")
	}
	ws.say(`{"t":"key","k":"up"}`)
	if onTV.hear("key")["k"] != "up" {
		t.Fatal("key lost")
	}
	r.from(phoneA, iphone).login(204, password) // another address is not locked

	r.clock.add(15 * time.Minute)
	x.login(204, password)
	for range 4 {
		x.login(403, "wrong one") // a success starts the count again
	}
	x.login(204, password)
}

func TestLockoutAcrossAddresses(t *testing.T) {
	r, _, _ := ready(t, tv.Caps{})
	for i := range 20 {
		from := netip.AddrFrom4([4]byte{10, 0, 0, byte(i)})
		if _, err := r.auth.Login(from, "wrong one", ""); err != auth.ErrWrong {
			t.Fatal(i, err)
		}
	}
	// With the shared allowance gone a new address waits, a known one does not.
	x := r.from(phoneB, android)
	if b := x.login(429, password); strings.TrimSpace(b) != `{"retry":120}` {
		t.Fatal(b)
	}
	r.from(phoneA, iphone).login(204, password)
	r.clock.add(2 * time.Minute)
	x.login(204, password)
}

func TestManyAddressesCannotKeepTheOwnerOut(t *testing.T) {
	r, phone, onTV := ready(t, tv.Caps{})
	guest := netip.MustParseAddr("10.0.0.1")
	attack := func() {
		for range 100 {
			guest = guest.Next()
			r.auth.Login(guest, "wrong one", "")
		}
	}
	attack()
	phone.open("/ws/phone").say(`{"t":"key","k":"up"}`)
	onTV.hear("key")
	// A new address becomes known when a signed-in phone calls from it.
	moved := r.from(phoneB, iphone)
	moved.login(429, password)
	moved.cookie = "vela=" + cookieOf(phone)
	if !moved.signedIn() {
		t.Fatal("signed out by a new address")
	}
	moved.want(204, "POST", "/api/logout", "")
	moved.cookie = ""
	attack()
	moved.login(204, password)
}

func TestParallelGuessesAreCounted(t *testing.T) {
	r, _, _ := ready(t, tv.Caps{})
	got := make(chan int, 30)
	for range 30 {
		go func() {
			s, _, _, _ := r.from(phoneB, android).try("POST", "/api/login", `{"password":"wrong one"}`)
			got <- s
		}()
	}
	wrong := 0
	for range 30 {
		switch s := <-got; s {
		case 403:
			wrong++
		case 429:
		default:
			t.Fatal(s)
		}
	}
	if wrong > 5 {
		t.Fatalf("%d guesses got through", wrong)
	}
}

func TestSessionLife(t *testing.T) {
	r, phone, _ := ready(t, tv.Caps{})
	const day = 24 * time.Hour
	r.clock.add(179 * day)
	s, h, _ := phone.do("GET", "/api/session", "")
	c := h.Get("Set-Cookie")
	if s != 200 || !strings.Contains(c, "Max-Age=15552000") || !strings.Contains(c, "HttpOnly") || !strings.Contains(c, "SameSite=Strict") || !strings.Contains(c, "Path=/") {
		t.Fatal(s, c)
	}
	r.clock.add(179 * day)
	if !phone.signedIn() {
		t.Fatal("use did not renew it")
	}
	// A restart remembers it.
	r.auth.Close()
	again := auth.Open(auth.Options{Dir: r.dir, Now: r.clock.now, Up: r.clock.since})
	if _, ok := again.Session(netip.MustParseAddr(phoneA), cookieOf(phone)); !ok {
		t.Fatal("forgotten after a restart")
	}
	r.clock.add(181 * day)
	if phone.signedIn() {
		t.Fatal("never expires")
	}
	if ws, code := phone.dial("/ws/phone"); ws != nil || code != 401 {
		t.Fatal(code)
	}
}

func TestForgetClosesOnlyThatPhone(t *testing.T) {
	r, a, onTV := ready(t, tv.Caps{})
	b := r.from(phoneB, android)
	b.login(204, password)
	wa, wb := a.open("/ws/phone"), b.open("/ws/phone")
	wa.hear("hello")
	wb.hear("hello")
	var phones []any
	for online := 0; online < 2; {
		phones = onTV.hear("pair")["phones"].([]any)
		online = 0
		for _, p := range phones {
			if p.(map[string]any)["online"] == true {
				online++
			}
		}
	}
	first, second := phones[0].(map[string]any), phones[1].(map[string]any)
	if first["name"] != "iPhone" || second["name"] != "Android phone" || first["seen"].(float64) == 0 {
		t.Fatal(phones)
	}
	onTV.say(`{"t":"forget","id":"` + second["id"].(string) + `"}`)
	if wb.hear("bye")["why"] != "signed-out" || wb.closes() != 4003 {
		t.Fatal("wrong goodbye")
	}
	if b.signedIn() || !a.signedIn() {
		t.Fatal("wrong phone")
	}
	wa.say(`{"t":"key","k":"left"}`)
	onTV.hear("key")
}

func TestResetClosesEverybody(t *testing.T) {
	r, a, onTV := ready(t, tv.Caps{})
	wa := a.open("/ws/phone")
	wa.hear("hello")
	onTV.say(`{"t":"reset"}`)
	wa.hear("bye")
	wa.closes()
	if a.signedIn() {
		t.Fatal("still signed in")
	}
	a.login(409, password)
	for onTV.hear("pair")["code"] == nil {
	}
	a.setup(204, r.code(), "another one")
}

func TestLogout(t *testing.T) {
	_, a, _ := ready(t, tv.Caps{})
	wa := a.open("/ws/phone")
	a.want(204, "POST", "/api/logout", "")
	wa.hear("bye")
	wa.closes()
	if a.signedIn() {
		t.Fatal("still signed in")
	}
}

func TestHostOriginAndPeer(t *testing.T) {
	r, phone, _ := ready(t, tv.Caps{})
	for host, want := range map[string]int{
		"evil.example": 403, "evil.example:8352": 403, "local": 403, "tv.local.evil.example": 403, "a;b.local": 403, "1.2.3.4:x": 403,
		"tv.local": 200, "TV.local:8352": 200, "localhost:8352": 200, "192.168.1.2": 200, "[fe80::1]:8352": 200, "[fe80::1]": 200,
	} {
		c := r.from(phoneA, iphone)
		c.host = host
		if s, _, _, err := c.try("GET", "/remote", ""); err != nil || s != want {
			t.Errorf("Host %s: %d %v, want %d", host, s, err, want)
		}
	}
	for _, origin := range []string{"-", "null", "http://evil.example", "http://" + r.addr + "0", "file://", "chrome-extension://" + r.addr} {
		phone.orig = origin
		if s, _, _ := phone.do("POST", "/api/logout", ""); s != 403 {
			t.Errorf("POST from %s: %d", origin, s)
		}
		if ws, code := phone.dial("/ws/phone"); ws != nil || code != 403 {
			t.Errorf("WebSocket from %s: %d", origin, code)
		}
		onTV := r.from("127.0.0.1", "TV")
		onTV.orig = origin
		if ws, code := onTV.dial("/ws/tv"); ws != nil || code != 403 {
			t.Errorf("TV WebSocket from %s: %d", origin, code)
		}
	}
	phone.orig = ""
	if !phone.signedIn() {
		t.Error("a foreign page signed the phone out")
	}
	if s, _, _, err := r.from(public, iphone).try("GET", "/remote", ""); err == nil {
		t.Errorf("a public address got %d", s)
	}
}

func TestTVSocketNeedsAnAddress(t *testing.T) {
	r := start(t, tv.Caps{})
	for host, want := range map[string]int{"evil.local": 403, "tv.local:8352": 403, "localhost": 101, "127.0.0.1:8352": 101, "[::1]:8352": 101} {
		c := r.from("127.0.0.1", "TV")
		c.host = host
		if _, code := c.dial("/ws/tv"); code != want {
			t.Errorf("%s: %d, want %d", host, code, want)
		}
	}
}

func TestJunkCookieDoesNotHideOurs(t *testing.T) {
	_, phone, _ := ready(t, tv.Caps{})
	mine := cookieOf(phone)
	phone.http.Jar = nil
	phone.cookie = "vela=junk; vela=" + mine + "; vela=more"
	if !phone.signedIn() {
		t.Error("hidden")
	}
	phone.open("/ws/phone").hear("hello")
	phone.want(204, "POST", "/api/logout", "")
	if phone.signedIn() {
		t.Error("not signed out")
	}
}

func TestBurstFromPhoneDoesNotDropTV(t *testing.T) {
	r := start(t, tv.Caps{})
	phone := r.from(phoneA, iphone)
	phone.setup(204, r.code(), password)
	// A TV that is slow for a moment: nothing is read during the burst, and the
	// texts are too much for the buffers in between.
	d := net.Dialer{}
	raw, err := d.Dial("tcp", r.addr)
	if err != nil {
		t.Fatal(err)
	}
	raw.(*net.TCPConn).SetReadBuffer(64 << 10)
	c := r.from("127.0.0.1", "TV")
	c.http.Transport = &http.Transport{DialContext: func(context.Context, string, string) (net.Conn, error) { return raw, nil }}
	onTV := c.open("/ws/tv")
	onTV.hear("pair")
	for range 4 {
		ws := phone.open("/ws/phone")
		ws.hear("hello")
		for range 80 {
			ws.say(`{"t":"text","v":"` + strings.Repeat("x", 8000) + `"}`)
		}
	}
	time.Sleep(200 * time.Millisecond)
	ws := phone.open("/ws/phone")
	stop := make(chan struct{})
	defer close(stop)
	go func() { // the first ones may be lost while the TV catches up
		for {
			select {
			case <-stop:
				return
			case <-time.After(50 * time.Millisecond):
				ws.Write(context.Background(), websocket.MessageText, []byte(`{"t":"key","k":"up"}`))
			}
		}
	}()
	onTV.hear("key")
}

func TestClockSetForwardKeepsPhones(t *testing.T) {
	r := start(t, tv.Caps{})
	r.clock.set(-2 * 365 * 24 * time.Hour) // the firmware's date
	p := r.from(phoneA, iphone)
	p.setup(204, r.code(), password)
	ws := p.open("/ws/phone")
	ws.hear("hello")
	for _, d := range []time.Duration{2, 1, -1} {
		r.clock.set(d * 365 * 24 * time.Hour)
		r.hub.Tick()
		if !p.signedIn() {
			t.Fatal("signed out by the clock, step", d)
		}
	}
}

func TestNearby(t *testing.T) {
	for a, want := range map[string]bool{
		"192.168.1.1": true, "10.1.1.1": true, "172.16.0.1": true, "169.254.1.1": true, "127.0.0.1": true, "::1": true,
		"fe80::1%eth0": true, "fd00::1": true, "::ffff:192.168.1.1": true,
		"8.8.8.8": false, "172.32.0.1": false, "100.64.0.1": false, "2001:db8::1": false, "::ffff:8.8.8.8": false, "0.0.0.0": false,
	} {
		if got := nearby(addrOf(netip.AddrPortFrom(netip.MustParseAddr(a), 1).String())); got != want {
			t.Errorf("%s: %v", a, got)
		}
	}
}

func TestScreens(t *testing.T) {
	r := start(t, tv.Caps{})
	for _, ip := range []string{"127.0.0.1", server, screen} {
		c := r.from(ip, "TV")
		if !strings.HasPrefix(c.want(200, "GET", "/", ""), "launcher") {
			t.Error(ip, "did not get the launcher")
		}
		c.open("/ws/tv").hear("pair")
	}
	p := r.from(phoneA, iphone)
	if s, h, _ := p.do("GET", "/", ""); s != 302 || h.Get("Location") != "/remote" {
		t.Error(s, h)
	}
	if ws, code := p.dial("/ws/tv"); ws != nil || code != 403 {
		t.Error("a phone got the TV's socket", code)
	}
	p.setup(204, r.code(), password)
	if ws, code := p.dial("/ws/tv"); ws != nil || code != 403 {
		t.Error("a signed-in phone got the TV's socket", code)
	}
}

func TestPages(t *testing.T) {
	r := start(t, tv.Caps{})
	p := r.from(phoneA, iphone)
	s, h, b := p.do("GET", "/remote", "")
	csp := h.Get("Content-Security-Policy")
	if s != 200 || !strings.HasPrefix(b, "remote") || h.Get("Cache-Control") != "no-store" {
		t.Fatal(s, h)
	}
	for _, want := range []string{"default-src 'none'", "script-src 'self';", "'sha256-" /* the block */, "ws://" + r.addr, "frame-ancestors 'none'"} {
		if !strings.Contains(csp, want) {
			t.Errorf("no %s in %s", want, csp)
		}
	}
	s, h, _ = p.do("GET", "/assets/s-1.webp", "")
	if s != 200 || !strings.Contains(h.Get("Cache-Control"), "immutable") || h.Get("Content-Type") != "image/webp" {
		t.Fatal(s, h)
	}
	if s, h, _ := p.do("GET", "/remote/m.webmanifest", ""); s != 200 || strings.Contains(h.Get("Cache-Control"), "immutable") {
		t.Fatal(s, h)
	}
	for _, path := range []string{"/remote/", "/assets/", "/assets", "/assets/..%2fsecret.txt", "/secret.txt", "/index.html", "/assets/none.js"} {
		if s, _, b := p.do("GET", path, ""); s != 404 {
			t.Errorf("%s: %d %q", path, s, b)
		}
	}
	p.want(405, "POST", "/remote", "")
}

func TestLimits(t *testing.T) {
	r, phone, onTV := ready(t, tv.Caps{})
	phone.want(413, "POST", "/api/login", `{"password":"`+strings.Repeat("x", 5000)+`"}`)
	phone.want(400, "POST", "/api/login", `[`)

	other := r.from(phoneA, iphone)
	other.login(204, password)
	safe := other.open("/ws/phone")
	safe.hear("hello")
	big := phone.open("/ws/phone")
	big.say(`{"t":"text","v":"` + strings.Repeat("x", 9000) + `"}`)
	if c := big.closes(); c != websocket.StatusMessageTooBig {
		t.Error("oversized frame:", c)
	}
	for _, m := range []string{"", "nonsense", "[]", "null", `{"t":5}`, `{"t":"key","k":7}`, `{"t":"order","ids":"tv"}`, "{\"t\":\"text\",\"v\":\"\xff\"}"} {
		bad := phone.open("/ws/phone")
		bad.say(m)
		if c := bad.closes(); c != websocket.StatusInvalidFramePayloadData {
			t.Errorf("%q: %v", m, c)
		}
	}
	// Not malformed, only unknown.
	for _, m := range []string{`{}`, `{"t":"dance","k":7}`, `{"t":"key","k":"fly"}`, `{"t":"open"}`, `{"t":"order","ids":[""]}`} {
		safe.say(m)
	}
	safe.say(`{"t":"open","id":"hdmi1","later":[1]}`)
	for {
		if m := onTV.hear("open"); m["id"] == "hdmi1" {
			break
		}
	}

	flood := phone.open("/ws/phone")
	ctx, stop := context.WithTimeout(context.Background(), 5*time.Second)
	defer stop()
	for flood.Write(ctx, websocket.MessageText, []byte(`{"t":"key","k":"fly"}`)) == nil {
	}
	if ctx.Err() != nil {
		t.Error("a flood was never cut off")
	}

	onTV.say(`{"t":"state","s":[]}`)
	if c := onTV.closes(); c != websocket.StatusInvalidFramePayloadData {
		t.Error("malformed state:", c)
	}
	if m := safe.hear("tv"); m["on"] != false {
		t.Error(m)
	}
}

// hoard opens idle connections from one address.
func hoard(t *testing.T, r *rig, local string, n int) (out []net.Conn) {
	t.Helper()
	d := net.Dialer{LocalAddr: &net.TCPAddr{IP: net.ParseIP(local)}}
	for range n {
		c, err := d.Dial("tcp", r.addr)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { c.Close() })
		out = append(out, c)
	}
	return out
}

func TestHoardedConnectionsMakeRoom(t *testing.T) {
	r, phone, onTV := ready(t, tv.Caps{})
	ws := phone.open("/ws/phone")
	ws.hear("hello")
	first := hoard(t, r, "127.2.0.1", maxConnsFrom)[0]
	for _, ip := range []string{"127.2.0.2", "127.2.0.3", "127.2.0.4"} {
		hoard(t, r, ip, maxConnsFrom)
	}
	r.from(phoneB, android).login(204, password)
	first.SetReadDeadline(time.Now().Add(2 * time.Second))
	if _, err := first.Read(make([]byte, 1)); err == nil || errors.Is(err, os.ErrDeadlineExceeded) {
		t.Error("the oldest was not closed:", err)
	}
	// The oldest connection of all is the phone's, and it is in use.
	ws.say(`{"t":"key","k":"up"}`)
	onTV.hear("key")
}

type stubConn struct {
	net.Conn
	closed bool
}

func (c *stubConn) Close() error { c.closed = true; return nil }

func TestConnectionsPerSource(t *testing.T) {
	g := &guarded{}
	add := func(ip string) (*conn, *stubConn, bool) {
		s := &stubConn{}
		c := &conn{Conn: s, g: g, from: source(netip.MustParseAddr(ip))}
		return c, s, g.enter(c)
	}
	_, oldest, _ := add("fd00::1")
	for i := range maxConnsFrom - 1 {
		c, _, ok := add(fmt.Sprintf("fd00::%x", i+2))
		if !ok {
			t.Fatal(i)
		}
		upgraded(c, http.StateHijacked)
	}
	if _, _, ok := add("fd00::ffff"); !ok || !oldest.closed || len(g.open) != maxConnsFrom {
		t.Fatal("a /64 is not counted as one", ok, oldest.closed, len(g.open))
	}
	if _, other, ok := add("fd00:0:0:1::1"); !ok || other.closed {
		t.Fatal("another network was turned away")
	}
}

func TestStateReachesPhones(t *testing.T) {
	r, phone, onTV := ready(t, tv.Caps{Volume: true})
	early := phone.open("/ws/phone")
	if m := early.hear("hello"); m["tv"] != true || m["name"] != "Test TV" || m["caps"].(map[string]any)["volume"] != true {
		t.Fatal(m)
	}
	onTV.say(stateMsg("hdmi1"))
	want := `"newer":"<field>"`
	_, b, _ := early.Read(context.Background())
	if string(b) != stateMsg("hdmi1") || !strings.Contains(string(b), want) {
		t.Fatalf("%s", b)
	}
	late := phone.open("/ws/phone")
	late.hear("hello")
	if late.hear("state")["s"].(map[string]any)["playing"] != "hdmi1" {
		t.Fatal("the last state was not repeated")
	}

	// A newer TV page takes over without phones noticing.
	next := r.from("127.0.0.1", "TV").open("/ws/tv")
	if c := onTV.closes(); c != 4001 {
		t.Fatal(c)
	}
	next.say(stateMsg(""))
	if m := early.hear("state"); m["s"].(map[string]any)["playing"] != nil {
		t.Fatal(m)
	}
	r.drv.setCaps(tv.Caps{Volume: true, Power: true})
	if m := early.hear("tv"); m["on"] != true || m["caps"].(map[string]any)["power"] != true {
		t.Fatal(m)
	}
	for next.hear("pair")["caps"].(map[string]any)["power"] != true {
	}
	next.Close(websocket.StatusNormalClosure, "")
	if m := early.hear("tv"); m["on"] != false {
		t.Fatal(m)
	}
}

func TestStalledPhoneIsDropped(t *testing.T) {
	r, phone, onTV := ready(t, tv.Caps{})
	good := phone.open("/ws/phone")
	good.hear("hello")

	// A phone that signs in, joins and then never reads again.
	d := net.Dialer{LocalAddr: &net.TCPAddr{IP: net.ParseIP("127.0.1.3")}}
	raw, err := d.Dial("tcp", r.addr)
	if err != nil {
		t.Fatal(err)
	}
	defer raw.Close()
	raw.(*net.TCPConn).SetReadBuffer(4096)
	b := r.from(phoneB, android)
	b.login(204, password)
	fmt.Fprintf(raw, "GET /ws/phone HTTP/1.1\r\nHost: %s\r\nOrigin: http://%s\r\nCookie: vela=%s\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n", r.addr, r.addr, cookieOf(b))
	online := func(n int) {
		t.Helper()
		for {
			got := 0
			for _, p := range onTV.hear("pair")["phones"].([]any) {
				if p.(map[string]any)["online"] == true {
					got++
				}
			}
			if got == n {
				return
			}
		}
	}
	online(2)

	pad := strings.Repeat("x", 50_000)
	for i := range 60 {
		sent := time.Now()
		onTV.say(fmt.Sprintf(`{"t":"state","s":{"n":%d,"playing":null,"pad":"%s"}}`, i, pad))
		for good.hear("state")["s"].(map[string]any)["n"].(float64) != float64(i) {
		}
		if d := time.Since(sent); d > time.Second {
			t.Fatalf("state %d took %v", i, d)
		}
		time.Sleep(5 * time.Millisecond)
	}
	ctx, stop := context.WithTimeout(context.Background(), 9*time.Second)
	defer stop()
	for {
		_, m, err := onTV.Read(ctx)
		if err != nil {
			t.Fatal("the stalled phone was never dropped")
		}
		if strings.Count(string(m), `"online":true`) == 1 {
			return
		}
	}
}

func TestKeyRouting(t *testing.T) {
	arrows := []string{"up", "down", "left", "right", "select", "back"}
	for i := range 16 {
		playing := i&8 != 0
		caps := tv.Caps{Volume: i&1 != 0, Power: i&2 != 0, Keys: i&4 != 0}
		t.Run(fmt.Sprintf("playing=%v,volume=%v,power=%v,keys=%v", playing, caps.Volume, caps.Power, caps.Keys), func(t *testing.T) {
			t.Parallel()
			r, phone, onTV := ready(t, caps)
			ws := phone.open("/ws/phone")
			ws.hear("hello")
			if playing {
				onTV.say(stateMsg("youtube"))
			} else {
				onTV.say(stateMsg(""))
			}
			ws.hear("state")

			var vela, set []string // who should get what
			press := func(k string, toVela, toSet bool) {
				ws.say(`{"t":"key","k":"` + k + `"}`)
				if toVela {
					vela = append(vela, k)
				}
				if toSet {
					set = append(set, "key "+k)
				}
			}
			for _, k := range arrows {
				taken := playing && caps.Keys
				press(k, !taken, taken)
			}
			press("volup", false, caps.Volume)
			press("voldown", false, caps.Volume)
			press("mute", false, caps.Volume)
			press("power", false, caps.Power)
			press("home", true, playing && caps.Keys)
			press("menu", true, false)
			for _, k := range vela {
				if m := onTV.hear("key"); m["k"] != k {
					t.Fatalf("Vela got %v, want %s", m, k)
				}
			}
			for _, k := range set {
				select {
				case got := <-r.drv.calls:
					if got != k {
						t.Fatalf("the set got %s, want %s", got, k)
					}
				case <-time.After(3 * time.Second):
					t.Fatal("the set never got", k)
				}
			}
			select {
			case got := <-r.drv.calls:
				t.Fatal("the set also got", got)
			case <-time.After(30 * time.Millisecond):
			}
		})
	}
}

func TestDo(t *testing.T) {
	r, _, onTV := ready(t, tv.Caps{Source: true})
	onTV.say(`{"t":"do","what":"app","id":"youtube"}`)
	onTV.say(`{"t":"do","what":"source","id":"hdmi2"}`)
	if got := <-r.drv.calls; got != "source hdmi2" {
		t.Fatal(got)
	}
}

func TestReport(t *testing.T) {
	r, _, onTV := ready(t, tv.Caps{})
	// A control character in the engine string must not reach the log as-is.
	onTV.say(`{"t":"report","r":{"engine":"VIDAA\nChrome/87","w":1920,"h":1080,"dpr":1.5,"full":true,"frames":120,"late":3,"worst":48.2}}`)
	deadline := time.Now().Add(3 * time.Second)
	for {
		log := r.log.String()
		if strings.Contains(log, "the TV's browser") && strings.Contains(log, "smoothness") {
			if strings.Contains(log, "VIDAA\nChrome") {
				t.Fatal("the raw newline reached the log")
			}
			for _, want := range []string{"1920x1080", "1.5x", "full screen", "120 frames", "3 late", "48 ms"} {
				if !strings.Contains(log, want) {
					t.Fatalf("log missing %q in:\n%s", want, log)
				}
			}
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("the report was never logged:\n%s", log)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func TestHangingDriverHoldsNobodyUp(t *testing.T) {
	r, phone, onTV := ready(t, tv.Caps{Volume: true})
	r.drv.hang = make(chan struct{})
	ws := phone.open("/ws/phone")
	for range 40 {
		ws.say(`{"t":"key","k":"volup"}`)
	}
	ws.say(`{"t":"key","k":"up"}`)
	onTV.hear("key")
	if n := len(r.drv.calls); n > 1 {
		t.Fatal(n, "calls at once")
	}
}

func TestPhoneNames(t *testing.T) {
	for agent, want := range map[string]string{
		iphone: "iPhone", android: "Android phone", "": "Phone",
		"Mozilla/5.0 (iPad; CPU OS 12_0 like Mac OS X)":            "iPad",
		"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari":   "Mac",
		"Mozilla/5.0 (Linux; Android 14; SM-X710) Chrome/1 Safari": "Android tablet",
		"Mozilla/5.0 (X11; Linux x86_64)":                          "Linux PC",
		"<script>":                                                 "Phone",
	} {
		if got := phoneName(agent); got != want {
			t.Errorf("%s: %s", agent, got)
		}
	}
}

func cookieOf(c *client) string {
	req, _ := http.NewRequest("GET", "http://"+c.r.addr, nil)
	for _, k := range c.http.Jar.Cookies(req.URL) {
		return k.Value
	}
	c.r.t.Fatal("no cookie")
	return ""
}

func atoi(s string) (n int) { json.Unmarshal([]byte(strings.TrimLeft(s, "0")), &n); return n }
