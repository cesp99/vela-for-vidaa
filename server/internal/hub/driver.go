package hub

import (
	"context"
	"time"

	"vela/internal/tv"
)

const (
	maxJobs = 16
	jobWait = 2 * time.Second
	// A press that could not be delivered by now is dropped. Volume jumping up
	// by itself when the television comes back would be worse than a lost press.
	jobStale = 1500 * time.Millisecond
)

type job struct {
	at time.Time
	do func(context.Context, tv.Driver) error
}

func (h *Hub) drive(do func(context.Context, tv.Driver) error) {
	select {
	case h.jobs <- job{time.Now(), do}:
	default:
	}
}

func (h *Hub) driveKey(k string) {
	h.drive(func(ctx context.Context, d tv.Driver) error { return d.Key(ctx, k) })
}

// work is the only place that talks to the driver, one call at a time, so that
// presses arrive in order and a television that hangs holds up nobody else.
func (h *Hub) work(ctx context.Context) {
	said := ""
	for {
		select {
		case <-ctx.Done():
			return
		case j := <-h.jobs:
			if time.Since(j.at) > jobStale {
				continue
			}
			c, stop := context.WithTimeout(ctx, jobWait)
			err := j.do(c, h.drv)
			stop()
			now := ""
			if err != nil {
				now = err.Error()
			}
			if now != said && err != nil && ctx.Err() == nil {
				h.log.Printf("television: %.400v", err)
			}
			said = now
		}
	}
}

func (h *Hub) watchCaps(ctx context.Context) {
	for {
		select {
		case <-ctx.Done():
			return
		case <-h.capsChanged:
			c := h.drv.Caps()
			h.mu.Lock()
			if c != h.caps {
				h.caps = c
				h.tellPhones()
				h.refresh()
			}
			h.mu.Unlock()
		}
	}
}
