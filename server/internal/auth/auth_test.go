package auth

import (
	"encoding/binary"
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
	if _, err := a.Setup(home, a.code.value, "secret one", "iPhone"); err != nil {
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
	if _, err := b.Login(home, "secret one", ""); err != nil {
		t.Fatal(err)
	}
	if _, err := b.Login(home, "secret two", ""); err != ErrWrong {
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
	tok, _ := a.Setup(home, a.code.value, "secret one", "")
	full(a)
	if err := a.Reset(); err != nil {
		t.Fatal(err)
	}
	b := open(t, dir, nil)
	if _, ok := b.Session(home, tok); ok || !b.NeedsSetup() {
		t.Fatal("the old password came back")
	}
}

func TestForgetOnFullDisk(t *testing.T) {
	dir := t.TempDir()
	a := open(t, dir, nil)
	tok, _ := a.Setup(home, a.code.value, "secret one", "")
	keep, _ := a.Login(home, "secret one", "")
	id, _ := a.Session(home, tok)
	free := full(a)
	a.Forget(id)
	a.Tick()
	free()
	a.Tick()
	b := open(t, dir, nil)
	if _, ok := b.Session(home, tok); ok {
		t.Fatal("the removed phone came back")
	}
	if _, ok := b.Session(home, keep); !ok {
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
	tok, err := a.Setup(home, a.code.value, "secret one", "")
	if err != nil {
		t.Fatal(err)
	}
	for range 3 {
		a.Tick()
	}
	if _, ok := a.Session(home, tok); !ok {
		t.Fatal("does not work without saving")
	}
	if n := strings.Count(said.String(), "\n"); n != 1 {
		t.Fatalf("said it %d times: %s", n, said.String())
	}
}

func TestResetWhileSigningIn(t *testing.T) {
	a := open(t, t.TempDir(), nil)
	a.Setup(home, a.code.value, "secret one", "")
	a.hashing <- struct{}{} // hold the login just before it hashes
	got := make(chan error)
	go func() { _, err := a.Login(home, "secret one", ""); got <- err }()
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
	tok, _ := a.Setup(home, a.code.value, "secret one", "")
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
	tok, _ = a.Setup(home, a.code.value, "secret one", "")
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
	tok, _ = a.Setup(home, a.code.value, "secret one", "")
	*c = *at(2027) // wrong from the start: nothing to compare with yet
	b = open(t, dir, c)
	b.Tick()
	c.set(-year)
	if _, ok := b.Session(home, tok); !ok {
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
	tok, _ := a.Setup(home, a.code.value, "secret one", "")
	c.set(2 * year)
	b := open(t, dir, c)
	if _, ok := b.Session(home, tok); !ok {
		t.Fatal("signed out")
	}
}

func TestSessionsAreBounded(t *testing.T) {
	c := at(2026)
	a := open(t, t.TempDir(), c)
	first, _ := a.Setup(home, a.code.value, "secret one", "")
	for range maxSessions {
		c.pass(time.Minute)
		a.mu.Lock()
		a.signIn("x")
		a.mu.Unlock()
	}
	if _, ok := a.Session(home, first); ok || len(a.Phones()) != maxSessions {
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
	one, two := netip.MustParseAddr("fd00::1"), netip.MustParseAddr("fd00::2")
	if l.source(one) != l.source(two) {
		t.Fatal("one IPv6 network counts as many")
	}
	l.meet(one, now)
	if l.source(one) == l.source(two) {
		t.Fatal("a stranger next door counts as a phone we know")
	}
	for range maxKnown + 5 {
		a = a.Next()
		l.meet(a, now.Add(time.Second))
	}
	if len(l.known) != maxKnown || l.knows(one) {
		t.Fatal(len(l.known))
	}
}

// crowd hands out a new address every time, as an attacker can: each from an
// IPv6 network of its own.
func crowd() func() netip.Addr {
	b := netip.MustParseAddr("fd00::1").As16()
	n := uint32(0)
	return func() netip.Addr {
		n++
		binary.BigEndian.PutUint32(b[4:], n)
		return netip.AddrFrom16(b)
	}
}

// A guess every ten seconds from ever new addresses.
func guesses(c *clocks, d time.Duration, guess func() error) (heard int) {
	for end := c.up + d; c.up < end; c.pass(10 * time.Second) {
		if errors.Is(guess(), ErrWrong) {
			heard++
		}
	}
	return heard
}

func TestManyAddressesShareTheirGuesses(t *testing.T) {
	c := at(2026)
	dir := t.TempDir()
	a := open(t, dir, c)
	next := crowd()
	const day = 24 * time.Hour
	if n := guesses(c, day, func() error { _, err := a.Setup(next(), "nope", "secret one", ""); return err }); n < 700 || n > 740 {
		t.Fatalf("%d setup codes tried in a day", n)
	}
	c.pass(sharedRefill)
	a.Tick()
	phone, err := a.Setup(home, a.code.value, "secret one", "")
	if err != nil {
		t.Fatal(err)
	}
	c.pass(day)

	login := func(from netip.Addr, pass string) error { _, err := a.Login(from, pass, ""); return err }
	attack := func() error { return login(next(), "wrong one") }
	if n := guesses(c, 4*time.Hour, attack); n < 130 || n > 140 {
		t.Fatalf("%d passwords tried in four hours", n)
	}
	attack() // takes what the last wait gave back
	var locked Locked
	if err := login(next(), "secret one"); !errors.As(err, &locked) || locked.Retry > sharedRefill {
		t.Fatal(err)
	}
	// The owner is not kept out, and a mistake of theirs costs nobody anything.
	if err := login(home, "a mistake"); err != ErrWrong {
		t.Fatal(err)
	}
	if err := login(home, "secret one"); err != nil {
		t.Fatal(err)
	}

	// After a restart a phone is known as soon as it calls, signed out or not since.
	a.Close()
	a = open(t, dir, c)
	id, ok := a.Session(home, phone)
	if !ok {
		t.Fatal("signed out by a restart")
	}
	a.Forget(id)
	guesses(c, time.Hour, attack)
	if err := login(home, "secret one"); err != nil {
		t.Fatal(err)
	}
	// Known is not unlimited: whoever takes over that address waits like anyone.
	n := guesses(c, day, func() error { return login(home, "wrong one") })
	if n < 90 || n > 110 {
		t.Fatalf("%d passwords tried in a day from a known address", n)
	}
}

// Slowed down by its own waits, one address leaves room for a new phone.
func TestOneGuessingAddressBothersNobody(t *testing.T) {
	c := at(2026)
	a := open(t, t.TempDir(), c)
	guest, owner := home.Next(), home
	for range 24 * 60 {
		if _, err := a.Setup(guest, "nope", "secret one", ""); err == nil {
			t.Fatal("let in")
		}
		if d := a.limit.wait(owner, a.steady()); d != 0 {
			t.Fatal("the owner waits", d)
		}
		c.pass(time.Minute)
		a.Tick()
	}
	if _, err := a.Setup(owner, a.code.value, "secret one", ""); err != nil {
		t.Fatal(err)
	}
}

func TestWeakPasswords(t *testing.T) {
	for _, p := range []string{
		"", "short 1", "caffè è", "password", "PassWord123", " password ", "Vidaa1234", "aaaaaaaa", "ÈÈÈÈÈÈÈÈ", "        ",
		"12345678", "87654321", "1234567890", "0987654321", "abcdefgh", "ZYXWVUTS", "qwertyuiop", "lkjhgfdsa", "1qaz2wsx",
	} {
		if !weak(p) {
			t.Errorf("%q was accepted", p)
		}
	}
	for _, p := range []string{"quiet harbour", "secret one", "12345679", "caffè è!", "sette mari", "password of the sea", "水水水水水水水火"} {
		if weak(p) {
			t.Errorf("%q was refused", p)
		}
	}
	a := open(t, t.TempDir(), nil)
	if _, err := a.Setup(home, a.code.value, "Password1", ""); err != ErrWeak || !a.NeedsSetup() {
		t.Fatal(err)
	}
	if _, err := a.Setup(home, a.code.value, "secret one", ""); err != nil {
		t.Fatal("the code was used up by a refused password:", err)
	}
}

func TestOldShortPasswordStillWorks(t *testing.T) {
	dir := t.TempDir()
	a := open(t, dir, nil)
	a.st.Password = a.hash("123456")
	a.save()
	b := open(t, dir, nil)
	if _, err := b.Login(home, "123456", ""); err != nil {
		t.Fatal(err)
	}
}

func TestFolderIsTightened(t *testing.T) {
	mode := func(dir string, want os.FileMode) {
		t.Helper()
		if i, err := os.Stat(dir); err != nil || i.Mode().Perm() != want {
			t.Fatal(i.Mode(), err)
		}
	}
	dir := t.TempDir()
	os.Mkdir(filepath.Join(dir, "tv"), 0o700)
	os.WriteFile(filepath.Join(dir, "supervisor.log"), nil, 0o644)
	os.Chmod(dir, 0o755)
	open(t, dir, nil)
	mode(dir, 0o700)

	shared := t.TempDir()
	os.Mkdir(filepath.Join(shared, "photos"), 0o755)
	os.Chmod(shared, 0o755)
	open(t, shared, nil)
	mode(shared, 0o755)
}

func TestNoSecretsInFile(t *testing.T) {
	dir := t.TempDir()
	a := open(t, dir, nil)
	tok, _ := a.Setup(home, a.code.value, "secret one", "")
	b, _ := os.ReadFile(filepath.Join(dir, stateFile))
	if s := string(b); strings.Contains(s, "secret one") || strings.Contains(s, tok) {
		t.Fatal(s)
	}
}

func BenchmarkHash(b *testing.B) {
	p := &password{Salt: make([]byte, saltLen), Iter: minIter}
	for range b.N {
		p.derive("secret one")
	}
}
