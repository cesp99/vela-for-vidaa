package auth

import (
	"syscall"
	"time"
	"unsafe"
)

const (
	// A wall clock that moves this much more or less than real time was set,
	// not left running.
	corrected = 60 // seconds

	// No true clock can have written an earlier date: this program is younger.
	clockSet = 1796083200 // 2026-12-01
)

var started = time.Now()

// sinceBoot only ever counts forward, and unlike Go's own monotonic clock it
// also counts while a television sleeps, so sleeping is not taken for a jump.
func sinceBoot() time.Duration {
	const clockBoottime = 7
	var ts syscall.Timespec
	if _, _, e := syscall.Syscall(syscall.SYS_CLOCK_GETTIME, clockBoottime, uintptr(unsafe.Pointer(&ts)), 0); e != 0 {
		return time.Since(started)
	}
	return time.Duration(ts.Nano())
}

// steady is for measuring waits: a time that no clock setting can move.
func (a *Auth) steady() time.Time { return time.Unix(0, 0).Add(a.o.Up()) }

// age is how long ago a session was last used. Once used in this run its age is
// known exactly, whatever the wall clock does; until then there is only the
// date in the file. a.mu is held.
func (a *Auth) age(s *session) time.Duration {
	if s.timed {
		return a.o.Up() - s.used
	}
	return max(0, time.Duration(a.o.Now().Unix()-s.Seen)*time.Second)
}

// date writes the last use as a date again. Never an earlier one than the file
// had, which may come from a run whose clock was better than today's.
func (a *Auth) date(s *session) int64 {
	if !s.timed {
		return s.Seen
	}
	return max(s.filed, a.o.Now().Unix()-int64(a.age(s)/time.Second))
}

func (a *Auth) touch(s *session) {
	s.timed, s.used = true, a.o.Up()
	a.unsaved = true
}

// expired never deletes by itself: with a wrong date at boot, a session read
// from the file can look old until the clock is set.
func (a *Auth) expired(s *session) bool { return a.age(s) > SessionLife }

// checkClock comes before anything that looks at ages. When the clock was set
// forward, a session that was fine a moment ago stays exactly as old as it was.
// a.mu is held.
func (a *Auth) checkClock() {
	wall, up := a.o.Now().Unix(), a.o.Up()
	jump := wall - a.wall - int64((up-a.up)/time.Second)
	a.wall, a.up = wall, up
	for _, s := range a.st.Sessions {
		if s.timed {
			continue
		}
		if wall >= clockSet && s.Seen < clockSet {
			s.timed, s.used = true, up // written before the set knew the date
			continue
		}
		if jump <= corrected || !a.expired(s) {
			continue
		}
		// A stamp from the future means the old date was the wrong one and the
		// new one can be believed.
		if was := time.Duration(wall-jump-s.Seen) * time.Second; was >= 0 && was <= SessionLife {
			s.timed, s.used = true, up-was
		}
	}
}
