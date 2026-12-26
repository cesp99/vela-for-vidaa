package auth

import (
	"encoding/json"
	"errors"
	"log"
	"net/netip"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

var (
	home  = netip.MustParseAddr("192.168.1.50")
	quiet = log.New(discard{}, "", 0)
)

type discard struct{}

func (discard) Write(b []byte) (int, error) { return len(b), nil }

func open(t *testing.T, dir string, c *clocks) *Auth {
	t.Helper()
	o := Options{Dir: dir, HashTime: time.Millisecond, Log: quiet}
	if c != nil {
		o.Now, o.Up = func() time.Time { return c.wall }, func() time.Duration { return c.up }
	}
	return Open(o)
}

type clocks struct {
	wall time.Time
	up   time.Duration
}

func at(y int) *clocks { return &clocks{wall: time.Date(y, 12, 1, 0, 0, 0, 0, time.UTC)} }

func (c *clocks) pass(d time.Duration) { c.wall, c.up = c.wall.Add(d), c.up+d }
func (c *clocks) set(d time.Duration)  { c.wall = c.wall.Add(d) }

const year = 365 * 24 * time.Hour

func TestStateFile(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "vela")
	a := open(t, dir, nil)
	if _, err := a.Setup(home, a.code.value, "secret1", "iPhone"); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(dir, stateFile)
	mode := func(p string, want os.FileMode) {
		t.Helper()
		if i, err := os.Stat(p); err != nil || i.Mode().Perm() != want {
			t.Fatal(i.Mode(), err)
		}
	}
	mode(dir, 0o700)
	mode(file, 0o600)

	// Whoever reads while others write must always see one whole file.
	stop := make(chan struct{})
	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		for {
			select {
			case <-stop:
				return
			default:
			}
			b, err := os.ReadFile(file)
			if err != nil || !json.Valid(b) {
				t.Errorf("half a file: %v %q", err, b)
				return
			}
		}
	}()
	for range 3 {
		var w sync.WaitGroup
		for range 5 {
			w.Add(1)
			go func() { defer w.Done(); a.save() }()
		}
		w.Wait()
	}
	close(stop)
	wg.Wait()
	mode(file, 0o600)
	if left, _ := filepath.Glob(file + ".*"); len(left) != 0 {
		t.Fatal("left behind:", left)
	}

	b := open(t, dir, nil)
	if _, err := b.Login(home, "secret1", ""); err != nil {
		t.Fatal(err)
	}
	if _, err := b.Login(home, "secret2", ""); err != ErrWrong {
		t.Fatal(err)
	}
}

func TestDamagedFile(t *testing.T) {
	for _, s := range []string{"{", `{"password":{"salt":"","iter":1,"hash":""}}`, `{"sessions":[null]}`} {
		dir := t.TempDir()
		file := filepath.Join(dir, stateFile)
		os.WriteFile(file, []byte(s), 0o600)
		a := open(t, dir, nil)
		if !a.NeedsSetup() || len(a.Phones()) != 0 {
			t.Error(s)
		}
		if _, err := os.Stat(file + ".damaged"); err != nil {
			t.Error(err)
		}
	}
}

var errFull = errors.New("no space left")

// full makes writing fail until the returned function is called.
func full(a *Auth) (free func()) {
	a.write = func(string, []byte) error { return errFull }
	return func() { a.write = write }
}

func TestResetOnFullDisk(t *testing.T) {
	dir := t.TempDir()
	a := open(t, dir, nil)
	tok, _ := a.Setup(home, a.code.value, "secret1", "")
	full(a)
	if err := a.Reset(); err != nil {
		t.Fatal(err)
	}
	b := open(t, dir, nil)
	if _, ok := b.Session(tok); ok || !b.NeedsSetup() {
		t.Fatal("the old password came back")
	}
}

func TestForgetOnFullDisk(t *testing.T) {
	dir := t.TempDir()
	a := open(t, dir, nil)
	tok, _ := a.Setup(home, a.code.value, "secret1", "")
	keep, _ := a.Login(home, "secret1", "")
	id, _ := a.Session(tok)
	free := full(a)
	a.Forget(id)
	a.Tick()
	free()
	a.Tick()
	b := open(t, dir, nil)
	if _, ok := b.Session(tok); ok {
		t.Fatal("the removed phone came back")
	}
	if _, ok := b.Session(keep); !ok {
		t.Fatal("the other one is gone")
	}
}

func TestReadOnlyFolder(t *testing.T) {
	if os.Getuid() == 0 {
		t.Skip("root may write anywhere")
	}
	dir := t.TempDir()
	os.Chmod(dir, 0o500)
	defer os.Chmod(dir, 0o700)
	var said strings.Builder
	a := Open(Options{Dir: filepath.Join(dir, "vela"), HashTime: time.Millisecond, Log: log.New(&said, "", 0)})
	tok, err := a.Setup(home, a.code.value, "secret1", "")
	if err != nil {
		t.Fatal(err)
	}
	for range 3 {
		a.Tick()
	}
	if _, ok := a.Session(tok); !ok {
		t.Fatal("does not work without saving")
	}
	if n := strings.Count(said.String(), "\n"); n != 1 {
		t.Fatalf("said it %d times: %s", n, said.String())
	}
}

func TestResetWhileSigningIn(t *testing.T) {
	a := open(t, t.TempDir(), nil)
	a.Setup(home, a.code.value, "secret1", "")
	a.hashing <- struct{}{} // hold the login just before it hashes
	got := make(chan error)
	go func() { _, err := a.Login(home, "secret1", ""); got <- err }()
	for {
		a.mu.Lock()
		w := a.waiting
		a.mu.Unlock()
		if w == 1 {
			break
		}
		time.Sleep(time.Millisecond)
	}
	a.Reset()
	<-a.hashing
	if err := <-got; !errors.Is(err, ErrNotSetUp) || len(a.Phones()) != 0 {
		t.Fatal(err)
	}
}

func TestClockCorrections(t *testing.T) {
	dir := t.TempDir()
	c := at(2024) // the firmware's date
	a := open(t, dir, c)
	tok, _ := a.Setup(home, a.code.value, "secret1", "")
	in := func(a *Auth, want bool, when string) {
		t.Helper()
		a.Tick()
		a.mu.Lock()
		n := 0
		for _, s := range a.st.Sessions {
			if !a.expired(s) {
				n++
			}
		}
		a.mu.Unlock()
		if (n == 1) != want {
			t.Fatal(when, n)
		}
	}
	c.pass(time.Hour)
	c.set(2 * year)
	in(a, true, "date learned")
	c.set(year)
	in(a, true, "a year ahead")
	c.set(-year)
	in(a, true, "and back")
	c.pass(SessionLife - 2*time.Hour)
	in(a, true, "nearly over")
	c.pass(3 * time.Hour)
	in(a, false, "over")
	if len(a.st.Sessions) != 0 {
		t.Fatal("kept for nothing")
	}

	// The same for sessions read from the file and not used since.
	c = at(2026)
	dir = t.TempDir()
	a = open(t, dir, c)
	tok, _ = a.Setup(home, a.code.value, "secret1", "")
	c.pass(100 * 24 * time.Hour)

	b := open(t, dir, c)
	c.set(year)
	in(b, true, "read, then a year ahead")
	c.set(-year)
	c.pass(79 * 24 * time.Hour)
	in(b, true, "still in its 180 days")
	c.pass(2 * 24 * time.Hour)
	in(b, false, "past them")

	c = at(2026)
	dir = t.TempDir()
	a = open(t, dir, c)
	tok, _ = a.Setup(home, a.code.value, "secret1", "")
	*c = *at(2027) // wrong from the start: nothing to compare with yet
	b = open(t, dir, c)
	b.Tick()
	c.set(-year)
	if _, ok := b.Session(tok); !ok {
		t.Fatal("deleted before the clock was set right")
	}

	*c = *at(2024) // no battery for the clock: behind until the network says
	b = open(t, dir, c)
	in(b, true, "behind")
	c.set(2*year + 200*24*time.Hour)
	in(b, false, "really 200 days old")
}

// A stamp from before the set knew the date must survive a restart that does.
func TestStampFromFirmwareDate(t *testing.T) {
	dir := t.TempDir()
	c := at(2024)
	a := open(t, dir, c)
	tok, _ := a.Setup(home, a.code.value, "secret1", "")
	c.set(2 * year)
	b := open(t, dir, c)
	if _, ok := b.Session(tok); !ok {
		t.Fatal("signed out")
	}
}

func TestSessionsAreBounded(t *testing.T) {
	c := at(2026)
	a := open(t, t.TempDir(), c)
	first, _ := a.Setup(home, a.code.value, "secret1", "")
	for range maxSessions {
		c.pass(time.Minute)
		a.mu.Lock()
		a.signIn("x")
		a.mu.Unlock()
	}
	if _, ok := a.Session(first); ok || len(a.Phones()) != maxSessions {
		t.Fatal(len(a.Phones()))
	}
}

func TestLimiterIsBounded(t *testing.T) {
	var l limiter
	now := time.Now()
	a := netip.MustParseAddr("10.0.0.0")
	for i := range maxTracked + 50 {
		a = a.Next()
		l.miss(a, now.Add(time.Duration(i)))
	}
	if len(l.from) != maxTracked {
		t.Fatal(len(l.from))
	}
	if source(netip.MustParseAddr("fd00::1")) != source(netip.MustParseAddr("fd00::2")) {
		t.Fatal("one IPv6 network counts as many")
	}
}

func TestNoSecretsInFile(t *testing.T) {
	dir := t.TempDir()
	a := open(t, dir, nil)
	tok, _ := a.Setup(home, a.code.value, "secret1", "")
	b, _ := os.ReadFile(filepath.Join(dir, stateFile))
	if s := string(b); strings.Contains(s, "secret1") || strings.Contains(s, tok) {
		t.Fatal(s)
	}
}

func BenchmarkHash(b *testing.B) {
	p := &password{Salt: make([]byte, saltLen), Iter: minIter}
	for range b.N {
		p.derive("secret1")
	}
}
