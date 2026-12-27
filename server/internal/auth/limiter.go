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

	// One machine can take as many addresses as it likes on a home network, so
	// all the addresses we do not know draw their misses from one allowance: 20
	// at once, then 720 a day. A single guessing address, slowed down by its own
	// waits, never uses it up.
	sharedMisses = 20
	sharedRefill = 2 * time.Minute

	maxKnown = maxSessions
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

	// Addresses a signed-in phone has used, and when it last did. They neither
	// draw from the shared allowance nor wait for it, or a guest who keeps it
	// empty would keep the owner out too. Their own misses still make them wait.
	known map[netip.Addr]time.Time
}

func plain(a netip.Addr) netip.Addr { return a.Unmap().WithZone("") }

// source is whose misses count together. IPv6 hands one machine a whole /64, but
// a known address counts alone, so its neighbours cannot lock it.
func (l *limiter) source(a netip.Addr) netip.Prefix {
	a = plain(a)
	bits := a.BitLen()
	if a.Is6() && !l.knows(a) {
		bits = 64
	}
	p, _ := a.Prefix(bits)
	return p
}

func (l *limiter) knows(a netip.Addr) bool {
	_, ok := l.known[plain(a)]
	return ok
}

// meet makes an address known. It does not forgive misses: somebody else may be
// guessing from behind the same address.
func (l *limiter) meet(a netip.Addr, now time.Time) {
	if l.known == nil {
		l.known = map[netip.Addr]time.Time{}
	}
	if !l.knows(a) && len(l.known) >= maxKnown {
		dropOldest(l.known, func(t time.Time) time.Time { return t })
	}
	l.known[plain(a)] = now
}

// wait says how long this address must hold off; zero means go ahead.
func (l *limiter) wait(a netip.Addr, now time.Time) time.Duration {
	l.refill(now)
	var d time.Duration
	if t := l.from[l.source(a)]; t != nil {
		d = t.until.Sub(now)
	}
	if over := l.shared - (sharedMisses - 1); over > 0 && !l.knows(a) {
		d = max(d, time.Duration(over*float64(sharedRefill)))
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
	if !l.knows(a) {
		l.shared = min(l.shared+1, sharedMisses)
	}
	k := l.source(a)
	t := l.from[k]
	if t == nil || now.Sub(t.last) > forgetAfter {
		if l.from == nil {
			l.from = map[netip.Prefix]*tries{}
		}
		if t == nil && len(l.from) >= maxTracked {
			dropOldest(l.from, func(t *tries) time.Time { return t.last })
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

// hit is a right guess: the misses are forgiven and the address is known.
func (l *limiter) hit(a netip.Addr, now time.Time) {
	delete(l.from, l.source(a))
	l.meet(a, now)
}

func dropOldest[K comparable, V any](m map[K]V, last func(V) time.Time) {
	var oldest K
	var at time.Time
	first := true
	for k, v := range m {
		if t := last(v); first || t.Before(at) {
			oldest, at, first = k, t, false
		}
	}
	delete(m, oldest)
}
