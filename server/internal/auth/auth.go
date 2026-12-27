// Package auth decides who may hold the remote: one password, the setup code
// that lets somebody choose it, and the phones that are signed in.
package auth

import (
	"cmp"
	"crypto/pbkdf2"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"math/big"
	"net/netip"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"time"
)

const (
	PasswordMin = 8 // for a new one; PASSWORD_MIN in src/link/protocol.ts
	SessionLife = 180 * 24 * time.Hour

	saltLen = 16
	hashLen = 32
	// The count is measured on the machine itself when a password is chosen.
	// minIter keeps a slow or busy television honest, maxIter a fast PC sane.
	minIter  = 30_000
	maxIter  = 600_000
	hashTime = 250 * time.Millisecond

	maxSessions = 32
	maxHashing  = 8 // sign-ins waiting for their turn to hash
	saveSeen    = time.Hour

	codeShown = 10 * time.Minute
	// A code that aged out while somebody was typing a password still counts
	// for a moment. One replaced after wrong guesses does not.
	codeGrace  = 2 * time.Minute
	codeMisses = 5
)

var (
	ErrWrong    = errors.New("wrong code or password")
	ErrSetUp    = errors.New("a password is already set")
	ErrNotSetUp = errors.New("no password is set")
	ErrWeak     = errors.New("password too short or too common")
)

// Locked means: not now, try again later.
type Locked struct{ Retry time.Duration }

func (Locked) Error() string { return "too many attempts" }

type Options struct {
	Dir      string
	Now      func() time.Time     // nil: time.Now
	Up       func() time.Duration // nil: time since boot
	HashTime time.Duration        // 0: 250 ms
	Log      *log.Logger
}

type code struct {
	value string
	made  time.Time
}

type Auth struct {
	o       Options
	hashing chan struct{}
	saving  sync.Mutex                       // taken before mu, never after
	write   func(dir string, b []byte) error // replaced in tests

	mu        sync.Mutex
	st        state
	epoch     int // changes on reset, so work begun before it is thrown away
	code      code
	old       code
	misses    int
	waiting   int
	limit     limiter
	unsaved   bool // only "last seen" times, which can wait
	pending   bool // a change that failed to reach the disk
	unsavable bool // saving fails, and that has been said
	lastSave  time.Time
	wall      int64 // both clocks at the last look, to tell when one was set
	up        time.Duration
}

type Phone struct {
	ID   string
	Name string
	Seen int64
}

func Open(o Options) *Auth {
	if o.Now == nil {
		o.Now = time.Now
	}
	if o.HashTime == 0 {
		o.HashTime = hashTime
	}
	if o.Up == nil {
		o.Up = sinceBoot
	}
	a := &Auth{o: o, hashing: make(chan struct{}, 1), write: write, wall: o.Now().Unix(), up: o.Up()}
	a.lastSave = a.steady()

	// Nothing about the folder stops the program: that would leave a television
	// without a home screen. Going on without a password is safe, since choosing
	// one needs the code on the TV.
	os.MkdirAll(o.Dir, 0o700)
	if err := tighten(o.Dir); err != nil {
		o.Log.Printf("other users of this machine can look into the data folder: %v", err)
	}
	st, err := load(o.Dir)
	if errors.Is(err, errDamaged) {
		file := filepath.Join(o.Dir, stateFile)
		o.Log.Printf("%v; starting without a password", err)
		os.Rename(file, file+".damaged")
	} else if err != nil {
		o.Log.Printf("could not read the password: %v; starting without one", err)
	}
	a.saved(probe(o.Dir))
	a.st = st
	for _, s := range st.Sessions {
		s.filed = s.Seen
	}
	if st.Password == nil {
		a.st.Sessions = nil
		a.newCode()
	}
	return a
}

func (a *Auth) NeedsSetup() bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.st.Password == nil
}

// Code is the setup code to show on the TV; false once a password exists.
func (a *Auth) Code() (string, bool) {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.code.value, a.st.Password == nil
}

func (a *Auth) newCode() {
	n, err := rand.Int(rand.Reader, big.NewInt(1_000_000))
	if err != nil {
		panic(err) // crypto/rand does not fail on Linux
	}
	a.code = code{fmt.Sprintf("%06d", n), a.steady()}
	a.old = code{}
	a.misses = 0
}

func (a *Auth) codeOK(s string) bool {
	now := a.steady()
	ok := 0
	for _, c := range []code{a.code, a.old} {
		if c.value != "" && now.Sub(c.made) < codeShown+codeGrace {
			ok |= subtle.ConstantTimeCompare([]byte(s), []byte(c.value))
		}
	}
	return ok == 1
}

// turn admits one hash at a time: more would only make a small processor late
// for everything else, and it lets the attempt before this one be counted first.
func (a *Auth) turn() (done func(), err error) {
	a.mu.Lock()
	if a.waiting >= maxHashing {
		a.mu.Unlock()
		return nil, Locked{time.Second}
	}
	a.waiting++
	a.mu.Unlock()
	a.hashing <- struct{}{}
	return func() {
		<-a.hashing
		a.mu.Lock()
		a.waiting--
		a.mu.Unlock()
	}, nil
}

// Setup chooses the password and signs this phone in. The string is its cookie.
func (a *Auth) Setup(from netip.Addr, code, pass, name string) (string, error) {
	if err := a.checkSetup(from, code, pass); err != nil {
		return "", err
	}
	done, err := a.turn()
	if err != nil {
		return "", err
	}
	defer done()

	a.mu.Lock()
	epoch := a.epoch
	a.mu.Unlock()
	p := a.hash(pass)

	a.mu.Lock()
	if a.st.Password != nil {
		a.mu.Unlock()
		return "", ErrSetUp
	}
	if a.epoch != epoch || !a.codeOK(code) { // replaced while hashing
		a.mu.Unlock()
		return "", ErrWrong
	}
	a.st.Password = p
	a.code, a.old = codeNone, codeNone
	a.limit.hit(from, a.steady())
	token := a.signIn(name)
	a.mu.Unlock()

	a.save() // if that fails it still works until the next start, which shows a code again
	return token, nil
}

var codeNone code

func (a *Auth) checkSetup(from netip.Addr, code, pass string) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.st.Password != nil {
		return ErrSetUp
	}
	now := a.steady()
	if d := a.limit.wait(from, now); d > 0 {
		return Locked{d}
	}
	if !a.codeOK(code) {
		a.limit.miss(from, now)
		if a.misses++; a.misses >= codeMisses {
			a.newCode()
		}
		return ErrWrong
	}
	if weak(pass) {
		return ErrWeak
	}
	return nil
}

// Login signs a phone in. The string is its cookie.
func (a *Auth) Login(from netip.Addr, pass, name string) (string, error) {
	// Asked before queueing, so a locked-out address costs nothing, and again
	// after, so that attempts sent at the same moment are still counted in turn.
	if _, err := a.checkLogin(from); err != nil {
		return "", err
	}
	done, err := a.turn()
	if err != nil {
		return "", err
	}
	defer done()
	p, err := a.checkLogin(from)
	if err != nil {
		return "", err
	}
	ok := p.matches(pass)

	a.mu.Lock()
	if a.st.Password != p { // reset while hashing
		a.mu.Unlock()
		return "", ErrNotSetUp
	}
	if !ok {
		a.limit.miss(from, a.steady())
		a.mu.Unlock()
		return "", ErrWrong
	}
	a.limit.hit(from, a.steady())
	token := a.signIn(name)
	a.mu.Unlock()
	a.save()
	return token, nil
}

func (a *Auth) checkLogin(from netip.Addr) (*password, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.st.Password == nil {
		return nil, ErrNotSetUp
	}
	if d := a.limit.wait(from, a.steady()); d > 0 {
		return nil, Locked{d}
	}
	return a.st.Password, nil
}

func (a *Auth) hash(pass string) *password {
	p := &password{Salt: make([]byte, saltLen), Iter: calibrate(a.o.HashTime)}
	rand.Read(p.Salt)
	p.Hash = p.derive(pass)
	return p
}

func (p *password) derive(pass string) []byte {
	b, err := pbkdf2.Key(sha256.New, pass, p.Salt, p.Iter, hashLen)
	if err != nil {
		panic(err) // only for impossible lengths
	}
	return b
}

func (p *password) matches(pass string) bool {
	return subtle.ConstantTimeCompare(p.derive(pass), p.Hash) == 1
}

// calibrate finds how many rounds fit in d here. The best of three, because a
// television is busy and only the fastest run says what the processor can do.
func calibrate(d time.Duration) int {
	probe := &password{Salt: make([]byte, saltLen), Iter: 2000}
	best := time.Hour
	for range 3 {
		t := time.Now()
		probe.derive("calibration")
		best = min(best, max(time.Since(t), time.Microsecond))
	}
	return min(max(int(int64(d)*int64(probe.Iter)/int64(best)), minIter), maxIter)
}

func (a *Auth) signIn(name string) string {
	a.checkClock()
	raw := make([]byte, 32)
	rand.Read(raw)
	id := make([]byte, 8)
	rand.Read(id)
	token := base64.RawURLEncoding.EncodeToString(raw)
	if len(a.st.Sessions) >= maxSessions {
		oldest := slices.MinFunc(a.st.Sessions, func(x, y *session) int { return cmp.Compare(a.age(y), a.age(x)) })
		a.drop(oldest.ID)
	}
	sum := sha256.Sum256([]byte(token))
	now := a.o.Now().Unix()
	a.st.Sessions = append(a.st.Sessions, &session{ID: hex.EncodeToString(id), Hash: sum[:], Name: name, Made: now, Seen: now, timed: true, used: a.o.Up()})
	return token
}

func (a *Auth) drop(id string) bool {
	n := len(a.st.Sessions)
	a.st.Sessions = slices.DeleteFunc(a.st.Sessions, func(s *session) bool { return s.ID == id })
	return len(a.st.Sessions) != n
}

// Session finds whose cookie this is and counts it as used. The limiter learns
// the address, which is how it knows the phones again after a restart.
func (a *Auth) Session(from netip.Addr, token string) (id string, ok bool) {
	if token == "" {
		return "", false
	}
	sum := sha256.Sum256([]byte(token))
	a.mu.Lock()
	defer a.mu.Unlock()
	a.checkClock()
	for _, s := range a.st.Sessions {
		if subtle.ConstantTimeCompare(sum[:], s.Hash) == 1 && !a.expired(s) {
			a.touch(s)
			a.limit.meet(from, a.steady())
			return s.ID, true
		}
	}
	return "", false
}

// Use counts an open connection as use; false when the session is gone.
func (a *Auth) Use(id string) bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.checkClock()
	for _, s := range a.st.Sessions {
		if s.ID == id && !a.expired(s) {
			a.touch(s)
			return true
		}
	}
	return false
}

func (a *Auth) Phones() []Phone {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.checkClock()
	out := make([]Phone, 0, len(a.st.Sessions))
	for _, s := range a.st.Sessions {
		if !a.expired(s) {
			out = append(out, Phone{s.ID, s.Name, a.date(s)})
		}
	}
	return out
}

// Forget signs one phone out.
func (a *Auth) Forget(id string) {
	a.mu.Lock()
	gone := a.drop(id)
	a.mu.Unlock()
	if gone {
		a.save()
	}
}

// Reset erases the password and every session and makes a new setup code. An
// error means the old password would work again after a restart; Tick keeps trying.
func (a *Auth) Reset() error {
	a.mu.Lock()
	a.clear()
	a.mu.Unlock()
	return a.save()
}

func (a *Auth) clear() {
	a.st = state{}
	a.epoch++
	a.limit = limiter{}
	a.newCode()
}

// Tick does what only time brings about: a fresh code, expiry, and writing down
// when phones were last seen (rarely, because a television's flash wears out).
func (a *Auth) Tick() {
	a.mu.Lock()
	a.checkClock()
	now := a.steady()
	if a.st.Password == nil && now.Sub(a.code.made) >= codeShown {
		old := a.code
		a.newCode()
		a.old = old
	}
	n := len(a.st.Sessions)
	a.st.Sessions = slices.DeleteFunc(a.st.Sessions, func(s *session) bool { return s.timed && a.expired(s) })
	due := a.pending || len(a.st.Sessions) != n || a.unsaved && now.Sub(a.lastSave) >= saveSeen
	a.mu.Unlock()
	if due {
		a.save()
	}
}

// Close writes down anything not saved yet.
func (a *Auth) Close() {
	a.mu.Lock()
	due := a.unsaved || a.pending
	a.mu.Unlock()
	if due {
		a.save()
	}
}

// save must be called without mu: flash can take its time and nobody else
// should wait for it. The state is read after getting the turn, so the last
// write is always the newest. What cannot be written is tried again every Tick.
func (a *Auth) save() error {
	a.saving.Lock()
	defer a.saving.Unlock()
	a.mu.Lock()
	for _, s := range a.st.Sessions {
		s.Seen = a.date(s)
	}
	b, err := json.Marshal(a.st)
	blank := a.st.Password == nil
	a.unsaved, a.pending = false, false
	a.lastSave = a.steady()
	a.mu.Unlock()
	if err == nil {
		err = a.write(a.o.Dir, b)
	}
	failed := err
	if err != nil && blank && erase(a.o.Dir) == nil {
		err = nil // no file means no password too, and a full disk allows that
	}
	a.mu.Lock()
	a.pending = a.pending || err != nil
	a.mu.Unlock()
	a.saved(failed)
	return err
}

// saved says that saving stopped or started working, once each time.
func (a *Auth) saved(err error) {
	a.mu.Lock()
	was := a.unsavable
	a.unsavable = err != nil
	a.mu.Unlock()
	if err != nil && !was {
		a.o.Log.Printf("going on without saving, a restart will forget changes: %v", err)
	} else if err == nil && was {
		a.o.Log.Print("saving works again")
	}
}
