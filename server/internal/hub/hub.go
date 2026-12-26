// Package hub passes messages between the TV's page, the phones and the
// driver for the television itself.
package hub

import (
	"bytes"
	"context"
	"encoding/json"
	"log"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"

	"vela/internal/auth"
	"vela/internal/tv"
)

const (
	tickEvery  = 5 * time.Second
	perSession = 3 // tabs of one phone, counting ones that have not noticed they are dead
)

type Options struct {
	Name   string
	Auth   *auth.Auth
	Driver tv.Driver
	URL    func() string // what a phone should open right now, "" when offline
	Log    *log.Logger
}

type Hub struct {
	name string
	auth *auth.Auth
	drv  tv.Driver
	find func() string
	log  *log.Logger

	jobs        chan job
	capsChanged chan struct{}

	// Held only for bookkeeping. Nothing under it waits for a network, a disk or
	// the driver. auth's own lock may be taken inside it, never the reverse.
	mu      sync.Mutex
	closed  bool
	caps    tv.Caps
	url     string
	tv      *peer
	phones  map[*peer]struct{}
	state   []byte // the TV's last state message
	playing bool   // from that state: a source or app has the screen
	paired  []byte // the last pair sent, without the times
	peers   sync.WaitGroup
}

func New(o Options) *Hub {
	h := &Hub{
		name: o.Name, auth: o.Auth, drv: o.Driver, find: o.URL, log: o.Log,
		jobs:        make(chan job, maxJobs),
		capsChanged: make(chan struct{}, 1),
		phones:      map[*peer]struct{}{},
		url:         o.URL(),
	}
	// Only a nudge: the driver may be holding its own lock when it calls this.
	o.Driver.OnCaps(func() {
		select {
		case h.capsChanged <- struct{}{}:
		default:
		}
	})
	h.caps = o.Driver.Caps()
	return h
}

// Run does the background work until ctx ends.
func (h *Hub) Run(ctx context.Context) {
	go h.work(ctx)
	go h.watchCaps(ctx)
	t := time.NewTicker(tickEvery)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			h.Tick()
		}
	}
}

// Tick notices what nobody reports: a new address, a code or session running out.
func (h *Hub) Tick() {
	url := h.find()
	h.auth.Tick()
	h.mu.Lock()
	defer h.mu.Unlock()
	if url != h.url {
		h.url = url
		if url != "" {
			h.log.Printf("open %s on a phone", url)
		}
	}
	h.refresh()
}

// Refresh is for after anything in auth changed.
func (h *Hub) Refresh() {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.refresh()
}

// refresh closes phones that are no longer signed in and tells the TV whatever
// is new. h.mu is held.
func (h *Hub) refresh() {
	online := map[string]bool{}
	for p := range h.phones {
		if h.auth.Use(p.session) {
			online[p.session] = true
			continue
		}
		delete(h.phones, p)
		p.end(encode(byeMsg{"bye", "signed-out"}), statusNoMore, "signed out")
	}
	if h.tv == nil {
		return
	}
	m := pairMsg{T: "pair", URL: h.url, Phones: []phoneInfo{}, Caps: h.caps}
	if c, ok := h.auth.Code(); ok {
		m.Code = &c
	}
	for _, x := range h.auth.Phones() {
		m.Phones = append(m.Phones, phoneInfo{ID: x.ID, Name: x.Name, Online: online[x.ID]})
	}
	// "Last seen" moves with every press and is not news by itself.
	bare := encode(m)
	if bytes.Equal(bare, h.paired) {
		return
	}
	h.paired = bare
	for i, x := range h.auth.Phones() {
		if i < len(m.Phones) && m.Phones[i].ID == x.ID {
			m.Phones[i].Seen = x.Seen
		}
	}
	h.tv.sendLatest(encode(m))
}

func (h *Hub) tellPhones() {
	b := encode(tvMsg{"tv", h.tv != nil, h.caps})
	for p := range h.phones {
		p.send(b)
	}
}

func (h *Hub) toTV(v any) {
	if h.tv != nil {
		h.tv.offer(encode(v))
	}
}

func newPeer(ctx context.Context, conn *websocket.Conn, session string) (*peer, context.Context) {
	ctx, cancel := context.WithCancel(ctx)
	return &peer{conn: conn, session: session, joined: time.Now(), cancel: cancel, wake: make(chan struct{}, 1)}, ctx
}

// ServeTV runs the TV's connection until it closes. A newer one replaces an
// older one: after a crash the old one may look alive for a while.
func (h *Hub) ServeTV(ctx context.Context, conn *websocket.Conn) {
	conn.SetReadLimit(tvMax)
	p, ctx := newPeer(ctx, conn, "")
	defer p.cancel()

	h.mu.Lock()
	if h.closed {
		h.mu.Unlock()
		conn.CloseNow()
		return
	}
	h.peers.Add(1)
	defer h.peers.Done()
	was := h.tv
	h.tv = p
	h.paired = nil
	h.refresh()
	if was != nil {
		was.end(nil, statusTaken, "replaced")
	} else {
		h.tellPhones()
	}
	h.mu.Unlock()

	p.run(ctx, 60, 120, func(b []byte) bool { return h.fromTV(p, b) })

	h.mu.Lock()
	defer h.mu.Unlock()
	if h.tv == p {
		h.tv = nil
		h.tellPhones()
	}
}

// ServePhone runs one phone's connection until it closes.
func (h *Hub) ServePhone(ctx context.Context, conn *websocket.Conn, session string) {
	conn.SetReadLimit(phoneMax)
	p, ctx := newPeer(ctx, conn, session)
	defer p.cancel()

	h.mu.Lock()
	// Asked again under the lock, in case this phone was just signed out.
	if h.closed || !h.auth.Use(session) {
		h.mu.Unlock()
		conn.CloseNow()
		return
	}
	h.peers.Add(1)
	defer h.peers.Done()
	h.makeRoom(session)
	h.phones[p] = struct{}{}
	p.send(encode(helloMsg{"hello", h.name, h.caps, h.tv != nil}))
	if h.state != nil {
		p.sendLatest(h.state)
	}
	h.refresh()
	h.mu.Unlock()

	p.run(ctx, 40, 80, func(b []byte) bool { return h.fromPhone(p, b) })

	h.mu.Lock()
	defer h.mu.Unlock()
	if _, ok := h.phones[p]; ok {
		h.auth.Use(session) // "last seen" is now
		delete(h.phones, p)
		h.refresh()
	}
}

func (h *Hub) makeRoom(session string) {
	var oldest *peer
	n := 0
	for p := range h.phones {
		if p.session != session {
			continue
		}
		n++
		if oldest == nil || p.joined.Before(oldest.joined) {
			oldest = p
		}
	}
	if n >= perSession {
		delete(h.phones, oldest)
		oldest.end(nil, statusTaken, "replaced")
	}
}

func (h *Hub) fromPhone(p *peer, b []byte) bool {
	m, ok := decode[fromPhone](b, "key", "open", "text", "order")
	if !ok {
		return false
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	if _, ok := h.phones[p]; !ok || !h.auth.Use(p.session) {
		return true
	}
	switch m.T {
	case "key":
		h.key(m.K)
	case "open":
		if m.ID != "" && len(m.ID) <= maxID {
			h.toTV(openMsg{"open", m.ID})
		}
	case "text":
		h.toTV(textMsg{"text", m.V, m.Done})
	case "order":
		if len(m.IDs) == 0 || len(m.IDs) > maxIDs {
			return true
		}
		for _, id := range m.IDs {
			if id == "" || len(id) > maxID {
				return true
			}
		}
		h.toTV(orderMsg{"order", m.IDs})
	}
	return true
}

// key decides who gets a press: "Who gets a key press" in docs/REMOTE.md.
func (h *Hub) key(k string) {
	switch k {
	case "volup", "voldown", "mute":
		if h.caps.Volume {
			h.driveKey(k)
		}
	case "power":
		if h.caps.Power {
			h.driveKey(k)
		}
	case "up", "down", "left", "right", "select", "back":
		if h.playing && h.caps.Keys {
			h.driveKey(k)
		} else {
			h.toTV(keyMsg{"key", k})
		}
	case "home":
		h.toTV(keyMsg{"key", k})
		// The set's own Home leads to the maker's home screen, so it is pressed
		// only to get out of a source or an app, never while Vela is showing.
		if h.playing && h.caps.Keys {
			h.driveKey(k)
		}
	case "menu":
		h.toTV(keyMsg{"key", k})
	}
}

func (h *Hub) fromTV(p *peer, b []byte) bool {
	m, ok := decode[fromTV](b, "state", "do", "forget", "reset", "report")
	if !ok {
		return false
	}
	h.mu.Lock()
	current := h.tv == p
	caps := h.caps
	h.mu.Unlock()
	if !current {
		return true
	}
	switch m.T {
	case "state":
		return h.newState(p, b, m.S)
	case "do":
		if m.ID == "" || len(m.ID) > maxID {
			return true
		}
		id := m.ID
		switch {
		case m.What == "source" && caps.Source:
			h.drive(func(ctx context.Context, d tv.Driver) error { return d.Source(ctx, id) })
		case m.What == "app" && caps.App:
			h.drive(func(ctx context.Context, d tv.Driver) error { return d.App(ctx, id) })
		}
	case "forget":
		h.auth.Forget(m.ID)
		h.Refresh()
	case "reset":
		h.Reset()
	case "report":
		h.logReport(m.R)
	}
	return true
}

// logReport prints what the TV said about its browser, nowhere but this machine's
// log. The engine string is the TV's, not a person's, but it is trimmed and kept
// to one clean line so nothing it contains can disturb the log.
func (h *Hub) logReport(r *report) {
	if r == nil {
		return
	}
	engine := strings.Map(func(c rune) rune {
		if c < ' ' || c == 0x7f {
			return ' '
		}
		return c
	}, r.Engine)
	if len(engine) > 160 {
		engine = engine[:160]
	}
	full := "windowed"
	if r.Full {
		full = "full screen"
	}
	h.log.Printf("the TV's browser: %q, %dx%d at %gx, %s", engine, r.W, r.H, r.DPR, full)
	if r.Frames > 0 {
		h.log.Printf("smoothness: %d frames, %d late, worst gap %.0f ms", r.Frames, r.Late, r.Worst)
	}
}

// Reset erases the password, signs everybody out and shows a new code.
func (h *Hub) Reset() {
	if err := h.auth.Reset(); err != nil {
		h.log.Printf("reset, but could not save it: %v", err)
	}
	h.Refresh()
}

func (h *Hub) newState(p *peer, frame []byte, s json.RawMessage) bool {
	var v struct {
		Playing *string `json:"playing"`
	}
	if !isObject(s) || json.Unmarshal(s, &v) != nil {
		return false
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.tv != p {
		return true
	}
	h.playing = v.Playing != nil && *v.Playing != ""
	h.state = frame // as it came, so fields newer than this program get through
	for q := range h.phones {
		q.sendLatest(frame)
	}
	return true
}

// Close says goodbye to everybody and waits for them, but not for long.
func (h *Hub) Close() {
	h.mu.Lock()
	h.closed = true
	if h.tv != nil {
		h.tv.end(nil, websocket.StatusGoingAway, "stopping")
	}
	for p := range h.phones {
		p.end(nil, websocket.StatusGoingAway, "stopping")
	}
	h.mu.Unlock()
	h.peers.Wait()
}

func isObject(b []byte) bool {
	b = bytes.TrimLeft(b, " \t\r\n")
	return len(b) > 0 && b[0] == '{'
}

// decode reads one message. Kinds this program does not know are fine whatever
// is in them; false is for what no version of the protocol could have meant.
func decode[T any](b []byte, known ...string) (m T, ok bool) {
	var kind struct {
		T string `json:"t"`
	}
	if !isObject(b) || json.Unmarshal(b, &kind) != nil {
		return m, false
	}
	for _, k := range known {
		if k == kind.T {
			err := json.Unmarshal(b, &m)
			return m, err == nil
		}
	}
	return m, true
}
