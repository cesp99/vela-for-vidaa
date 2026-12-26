package auth

import (
	"net/netip"
	"time"
)

const (
	freeMisses  = 5
	firstWait   = 30 * time.Second
	longestWait = 15 * time.Minute
	forgetAfter = 24 * time.Hour
	maxTracked  = 1024

	// Across all addresses: one machine can take many addresses on a home
	// network, so misses also draw from a shared allowance that refills slowly.
	sharedMisses = 20
	sharedRefill = 30 * time.Second
	// The exception: an address without a miss in this long always gets a try, or
	// one guest with many addresses could keep the owner out by guessing.
	recently = 15 * time.Minute
)

type tries struct {
	misses int
	last   time.Time
	until  time.Time
}

// limiter counts wrong guesses. It lives in memory only. Callers hold Auth.mu.
type limiter struct {
	from   map[netip.Prefix]*tries
	shared float64 // misses already drawn from the shared allowance
	at     time.Time
}

// source groups what one machine can hop between: IPv6 hands out a whole /64.
func source(a netip.Addr) netip.Prefix {
	a = a.Unmap().WithZone("")
	bits := a.BitLen()
	if a.Is6() {
		bits = 64
	}
	p, _ := a.Prefix(bits)
	return p
}

// wait says how long this address must hold off; zero means go ahead.
func (l *limiter) wait(a netip.Addr, now time.Time) time.Duration {
	l.refill(now)
	t := l.from[source(a)]
	if t == nil {
		return 0 // see the exception above
	}
	d := t.until.Sub(now)
	if over := l.shared - (sharedMisses - 1); over > 0 {
		shared := time.Duration(over * float64(sharedRefill))
		d = max(d, min(shared, t.last.Add(recently).Sub(now)))
	}
	return max(d, 0)
}

func (l *limiter) refill(now time.Time) {
	if !l.at.IsZero() {
		l.shared = max(0, l.shared-float64(now.Sub(l.at))/float64(sharedRefill))
	}
	l.at = now
}

func (l *limiter) miss(a netip.Addr, now time.Time) {
	l.refill(now)
	l.shared = min(l.shared+1, sharedMisses)
	k := source(a)
	t := l.from[k]
	if t == nil || now.Sub(t.last) > forgetAfter {
		if l.from == nil {
			l.from = map[netip.Prefix]*tries{}
		}
		if t == nil && len(l.from) >= maxTracked {
			l.dropOldest()
		}
		t = &tries{}
		l.from[k] = t
	}
	t.misses++
	t.last = now
	if n := t.misses - freeMisses; n >= 0 {
		w := longestWait
		if n < 5 { // 30 s doubled five times is already past the longest wait
			w = min(firstWait<<n, longestWait)
		}
		t.until = now.Add(w)
	}
}

func (l *limiter) hit(a netip.Addr) { delete(l.from, source(a)) }

func (l *limiter) dropOldest() {
	var oldest netip.Prefix
	var at time.Time
	for k, t := range l.from {
		if at.IsZero() || t.last.Before(at) {
			oldest, at = k, t.last
		}
	}
	delete(l.from, oldest)
}
