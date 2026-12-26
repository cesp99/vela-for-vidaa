package hub

import (
	"context"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/coder/websocket"
)

const (
	maxQueued    = 64
	writeWait    = 5 * time.Second
	endWait      = 2 * time.Second
	pingEvery    = 20 * time.Second
	pongWait     = 10 * time.Second
	statusTaken  = websocket.StatusCode(4001) // a newer connection took this one's place
	statusNoMore = websocket.StatusCode(4003) // signed out
)

// peer is one open WebSocket. Sending never waits: messages go into a short
// queue, and a peer that lets it fill up is dropped.
type peer struct {
	conn    *websocket.Conn
	session string // empty for the TV
	joined  time.Time
	cancel  context.CancelFunc

	mu     sync.Mutex
	queue  [][]byte
	latest []byte // only the newest matters, so it is replaced and not queued
	ending bool
	last   []byte
	code   websocket.StatusCode
	why    string
	wake   chan struct{}
}

func (p *peer) send(b []byte) {
	p.mu.Lock()
	full := len(p.queue) >= maxQueued
	if !full && !p.ending {
		p.queue = append(p.queue, b)
	}
	p.mu.Unlock()
	if full {
		p.end(nil, websocket.StatusPolicyViolation, "not reading")
		return
	}
	p.nudge()
}

// offer is send for messages that came from somebody else: when the queue is
// full the message is lost, not this peer, who may only be a moment behind.
func (p *peer) offer(b []byte) {
	p.mu.Lock()
	if len(p.queue) < maxQueued && !p.ending {
		p.queue = append(p.queue, b)
	}
	p.mu.Unlock()
	p.nudge()
}

// sendLatest is for what is sent whole: the TV's state to a phone, pair to the TV.
func (p *peer) sendLatest(b []byte) {
	p.mu.Lock()
	p.latest = b
	p.mu.Unlock()
	p.nudge()
}

// end closes the connection after one last message, whatever was still queued.
func (p *peer) end(last []byte, code websocket.StatusCode, why string) {
	p.mu.Lock()
	first := !p.ending
	if first {
		p.ending, p.last, p.code, p.why = true, last, code, why
	}
	p.mu.Unlock()
	if first {
		time.AfterFunc(endWait, p.cancel) // cuts off a write that is stuck
		p.nudge()
	}
}

func (p *peer) nudge() {
	select {
	case p.wake <- struct{}{}:
	default:
	}
}

func (p *peer) next() (msg []byte, ending bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	switch {
	case p.ending:
		return p.last, true
	case len(p.queue) > 0:
		msg = p.queue[0]
		p.queue = p.queue[1:]
	default:
		msg, p.latest = p.latest, nil
	}
	return msg, false
}

func (p *peer) write(ctx context.Context) {
	defer p.cancel()
	for {
		msg, ending := p.next()
		if msg != nil {
			c, stop := context.WithTimeout(ctx, writeWait)
			err := p.conn.Write(c, websocket.MessageText, msg)
			stop()
			if err != nil {
				return
			}
		}
		if ending {
			p.conn.Close(p.code, p.why)
			return
		}
		if msg != nil {
			continue
		}
		select {
		case <-p.wake:
		case <-ctx.Done():
			return
		}
	}
}

// ping finds peers that vanished without saying so, like a phone out of range.
func (p *peer) ping(ctx context.Context) {
	t := time.NewTicker(pingEvery)
	defer t.Stop()
	for {
		select {
		case <-t.C:
			c, stop := context.WithTimeout(ctx, pongWait)
			err := p.conn.Ping(c)
			stop()
			if err != nil {
				p.cancel()
				return
			}
		case <-ctx.Done():
			return
		}
	}
}

// run serves the connection until it closes. on returns false for a malformed message.
func (p *peer) run(ctx context.Context, rate, burst float64, on func([]byte) bool) {
	written := make(chan struct{})
	go func() { p.write(ctx); close(written) }()
	go p.ping(ctx)

	tokens, at := burst, time.Now()
	for {
		kind, b, err := p.conn.Read(ctx)
		if err != nil {
			break
		}
		// Messages above the rate are skipped. Somebody who just keeps sending is
		// cut off without a word, since a polite close would go on reading.
		now := time.Now()
		tokens = min(burst, tokens+now.Sub(at).Seconds()*rate) - 1
		at = now
		if tokens < -5*burst {
			break
		}
		if tokens < 0 {
			continue
		}
		if kind != websocket.MessageText || !utf8.Valid(b) || !on(b) {
			p.end(nil, websocket.StatusInvalidFramePayloadData, "malformed message")
			break
		}
	}
	p.mu.Lock()
	ending := p.ending
	p.mu.Unlock()
	if !ending {
		p.cancel()
	}
	<-written
	p.conn.CloseNow()
}
