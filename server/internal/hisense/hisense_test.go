package hisense

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"vela/internal/tv"
)

var bg = context.Background()

func start(t *testing.T, cfg Config, opt options) *Driver {
	t.Helper()
	d, err := open(cfg, opt)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { d.Close() })
	return d
}

var full = tv.Caps{Volume: true, Power: true, Source: true, App: true, Keys: true}

// paired gives a television, a finished pairing and a driver with everything on.
func paired(t *testing.T) (*fakeTV, Config, options, *Driver) {
	t.Helper()
	f, cfg, opt := newFakeTV(t)
	if err := f.pair(cfg, opt, "0427"); err != nil {
		t.Fatal(err)
	}
	d := start(t, cfg, opt)
	eventually(t, "all caps", func() bool { return d.Caps() == full })
	return f, cfg, opt, d
}

// The numbers come from a log of Hisense's own app, published by the pyvidaa project.
func TestLoginMatchesTheOfficialApp(t *testing.T) {
	if got := clientID("88:b8:0a:41:bb:48"); got != "88:b8:0a:41:bb:48$his$C23ED5_vidaacommon_001" {
		t.Errorf("client id %s", got)
	}
	user, pass := firstLogin(true, 1785895169)
	if user != "his$6239759786153422953" || pass != "7D5A1D30D1EC5944FE46851B2C3C3AB0" {
		t.Errorf("login %s %s", user, pass)
	}
	id, err := newIdentity()
	if hw, perr := net.ParseMAC(id); err != nil || perr != nil || hw[0]&3 != 2 {
		t.Errorf("identity %q is not a locally administered address", id)
	}
}

func TestVolumeWithoutPairing(t *testing.T) {
	f, cfg, opt := newFakeTV(t)
	cfg.Cert, cfg.Key = "", ""
	d := start(t, cfg, opt)
	eventually(t, "volume", func() bool { return d.Caps() == tv.Caps{Volume: true} })

	d.Key(bg, "volup")
	eventually(t, "louder", func() bool { v := 0; f.with(func() { v = f.volume }); return v == 21 })
	d.Key(bg, "mute")
	eventually(t, "muted", func() bool { m := false; f.with(func() { m = f.muted }); return m })
	d.Key(bg, "mute")
	eventually(t, "unmuted", func() bool { m := true; f.with(func() { m = f.muted }); return !m })

	for name, err := range map[string]error{
		"up": d.Key(bg, "up"), "power": d.Key(bg, "power"), "source": d.Source(bg, "hdmi1"), "app": d.App(bg, "youtube"),
	} {
		if !errors.Is(err, tv.ErrUnsupported) {
			t.Errorf("%s: %v", name, err)
		}
	}
	if f.logins != 0 {
		t.Error("tried to sign in without a certificate")
	}
}

func (f *fakeTV) level() (v int) { f.with(func() { v = f.volume }); return }

// A press the set swallows is sent again, for volume and for mute.
func TestSwallowedPressIsNotFelt(t *testing.T) {
	f, cfg, opt := newFakeTV(t)
	d := start(t, cfg, opt)
	eventually(t, "volume", func() bool { return d.Caps().Volume })
	d.Key(bg, "volup")
	eventually(t, "louder", func() bool { return f.level() == 21 })
	f.with(func() { f.swallow = 1 })
	d.Key(bg, "mute")
	eventually(t, "muted", func() bool { m := false; f.with(func() { m = f.muted }); return m })
	time.Sleep(100 * time.Millisecond)
	f.with(func() {
		if !f.muted || f.volume != 21 || f.sets != 2 {
			t.Errorf("mute %v, volume %d after %d requests", f.muted, f.volume, f.sets)
		}
	})
}

// Someone uses the real remote while we wait to ask again: theirs stands.
func TestRealRemoteWins(t *testing.T) {
	f, cfg, opt := newFakeTV(t)
	f.onSwallow = func() { f.volume = 14 }
	d := start(t, cfg, opt)
	eventually(t, "volume", func() bool { return d.Caps().Volume })
	d.Key(bg, "volup")
	eventually(t, "the request", func() bool { return f.level() == 14 })
	time.Sleep(100 * time.Millisecond)
	if v := f.level(); v != 14 {
		t.Errorf("fought the real remote: %d", v)
	}
	// And the next press starts from where they left it.
	d.Key(bg, "volup")
	eventually(t, "one more", func() bool { return f.level() == 15 })
}

// A thumb on the button for three seconds, at the pace of the phone and with the
// answer times of the real set: every press counts, evenly, and it stops at once.
func TestHoldingFeelsEven(t *testing.T) {
	f, cfg, opt := newFakeTV(t)
	real := defaults()
	opt.look, opt.again = real.look, real.again
	f.lag = 20 * time.Millisecond
	d := start(t, cfg, opt)
	eventually(t, "volume", func() bool { return d.Caps().Volume })
	const presses = 23
	tick := time.NewTicker(130 * time.Millisecond)
	defer tick.Stop()
	var last time.Time
	for range presses {
		<-tick.C
		last = time.Now()
		d.Key(bg, "volup")
	}
	eventually(t, "all of them", func() bool { return f.level() == 20+presses })
	time.Sleep(200 * time.Millisecond)
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.volume != 20+presses {
		t.Errorf("went on to %d", f.volume)
	}
	// The first one was swallowed, so a few may arrive together. Then one by one.
	if n := len(f.moves); n < presses-4 {
		t.Errorf("%d presses became only %d movements", presses, n)
	}
	if late := f.moves[len(f.moves)-1].at.Sub(last); late > 150*time.Millisecond {
		t.Errorf("still moving %v after the finger lifted", late)
	}
}

// Behind a request that hangs, old presses must not burst out later.
func TestStalePressesAreForgotten(t *testing.T) {
	f, cfg, opt := newFakeTV(t)
	opt.stale = 50 * time.Millisecond
	f.swallow = 0
	d := start(t, cfg, opt)
	eventually(t, "volume", func() bool { return d.Caps().Volume })
	f.with(func() { f.lag = 200 * time.Millisecond })
	d.Key(bg, "volup")
	time.Sleep(20 * time.Millisecond)
	for range 4 {
		d.Key(bg, "volup")
	}
	eventually(t, "the first", func() bool { return f.level() == 21 })
	f.with(func() { f.lag = 0 })
	time.Sleep(300 * time.Millisecond)
	if v := f.level(); v != 21 {
		t.Errorf("volume %d", v)
	}
}

// A set that takes a while to wake keeps its buttons; one that stays deaf loses
// them, but gets another chance by itself.
func TestDeafSetGetsAnotherChance(t *testing.T) {
	f, cfg, opt := newFakeTV(t)
	d := start(t, cfg, opt)
	var gone atomic.Bool
	eventually(t, "volume", func() bool { return d.Caps().Volume })
	d.OnCaps(func() { gone.Store(gone.Load() || !d.Caps().Volume) })

	f.with(func() { f.swallow = 4 }) // two presses, each asked for twice
	d.mu.Lock()
	d.opt.patience = 5 * time.Second
	d.mu.Unlock()
	for range 2 {
		before := 0
		f.with(func() { before = f.sets })
		d.Key(bg, "volup")
		eventually(t, "two tries", func() bool { n := 0; f.with(func() { n = f.sets }); return n == before+2 })
		time.Sleep(60 * time.Millisecond)
	}
	d.Key(bg, "volup")
	eventually(t, "awake now", func() bool { return f.level() == 21 })
	if gone.Load() {
		t.Error("two swallowed presses took the buttons away")
	}

	f.with(func() { f.deaf = true })
	d.mu.Lock()
	d.opt.patience = 50 * time.Millisecond
	d.misses, d.missedAt, d.lastMiss = 1, time.Now().Add(-time.Hour), time.Now().Add(-time.Hour)
	d.ignored() // one now and one an hour ago are not a pattern
	if d.deaf {
		t.Error("an old miss counted")
	}
	d.mu.Unlock()
	eventually(t, "withdrawn", func() bool { d.Key(bg, "volup"); return !d.Caps().Volume })
	if err := d.Key(bg, "volup"); !errors.Is(err, tv.ErrUnsupported) {
		t.Errorf("got %v", err)
	}
	f.with(func() { f.deaf = false })
	eventually(t, "offered again", func() bool { return d.Caps().Volume })
	before := f.level()
	d.Key(bg, "volup")
	eventually(t, "and it works", func() bool { return f.level() == before+1 })
}

func TestPairing(t *testing.T) {
	f, cfg, opt := newFakeTV(t)
	f.skew = -3 * time.Hour // the set's clock is what counts
	cfg.Log = log.New(testLog{t}, "", 0)
	d := start(t, cfg, opt) // already running when the pairing happens elsewhere
	eventually(t, "volume only", func() bool { return d.Caps() == tv.Caps{Volume: true} })

	if err := f.pair(cfg, opt, "1111"); !errors.Is(err, errWrongPIN) {
		t.Fatalf("wrong digits: %v", err)
	}
	if _, err := os.Stat(filepath.Join(cfg.Dir, pairingFile)); !errors.Is(err, fs.ErrNotExist) {
		t.Fatal("a failed pairing left a file")
	}
	if err := f.pair(cfg, opt, "42"); err == nil {
		t.Fatal("accepted two digits")
	}
	if err := f.pair(cfg, opt, "0427"); err != nil {
		t.Fatal(err)
	}
	fi, err := os.Stat(filepath.Join(cfg.Dir, pairingFile))
	if err != nil || fi.Mode().Perm() != 0o600 {
		t.Fatalf("pairing file: %v %v", fi, err)
	}
	eventually(t, "the running driver noticed", func() bool { return d.Caps() == full })
	if n := len(f.commands("vidaa_app_connect")); n != 3 {
		t.Errorf("asked for a code %d times in 3 pairings; asking twice changes the code", n)
	}
}

func TestPairingFailuresAreExplained(t *testing.T) {
	f, cfg, opt := newFakeTV(t)
	opt.replyWait = 150 * time.Millisecond

	f.with(func() { f.noPIN = true })
	if err := f.pair(cfg, opt, "0427"); err == nil || !strings.Contains(err.Error(), "showed no code") {
		t.Errorf("no code: %v", err)
	}
	f.with(func() { f.noPIN = false })

	// The set gives up while the person is still looking for their glasses.
	ctx, cancel := context.WithTimeout(bg, 3*time.Second)
	defer cancel()
	hold := make(chan struct{})
	defer close(hold)
	err := pair(ctx, cfg, opt, func() (string, error) {
		f.mu.Lock()
		var id string
		for c := range f.conns {
			id = c.id
		}
		f.mu.Unlock()
		f.send("/remoteapp/mobile/"+id+"/ui_service/data/authenticationcodeclose", "")
		<-hold
		return "", nil
	})
	if !errors.Is(err, errPINClosed) {
		t.Errorf("closed: %v", err)
	}

	// A certificate from somewhere else.
	c, k := makeCert(t, "stranger", nil, nil)
	bad := cfg
	bad.Cert = writeCert(t, t.TempDir(), "x", c, k)
	bad.Key = strings.TrimSuffix(bad.Cert, ".pem") + ".key"
	if err := f.pair(bad, opt, "0427"); !errors.Is(err, errCertRefused) {
		t.Errorf("foreign certificate: %v", err)
	}

	// A set with another idea of the login.
	f.with(func() { f.transport = 2900 })
	var no refusedError
	if err := f.pair(cfg, opt, "0427"); !errors.As(err, &no) || no.code != 5 {
		t.Errorf("older login: %v", err)
	}
	if err := f.pair(Config{Host: cfg.Host, Dir: cfg.Dir}, opt, ""); err == nil || !strings.Contains(err.Error(), "--tv-cert") {
		t.Errorf("no certificate: %v", err)
	}
	f.off()
	if err := f.pair(cfg, opt, "0427"); !errors.Is(err, tv.ErrAway) {
		t.Errorf("set is off: %v", err)
	}
}

func TestKeysSourcesApps(t *testing.T) {
	f, _, _, d := paired(t)
	want := map[string]string{
		"up": "KEY_UP", "down": "KEY_DOWN", "left": "KEY_LEFT", "right": "KEY_RIGHT", "select": "KEY_OK",
		"back": "KEY_RETURNS", "home": "KEY_HOME", "menu": "KEY_MENU", "power": "KEY_POWER",
		"volup": "KEY_VOLUMEUP", "voldown": "KEY_VOLUMEDOWN", "mute": "KEY_MUTE",
	}
	for key, name := range want {
		before := len(f.commands("sendkey"))
		if err := d.Key(bg, key); err != nil {
			t.Fatalf("%s: %v", key, err)
		}
		eventually(t, key, func() bool { return len(f.commands("sendkey")) == before+1 })
		if got := f.commands("sendkey")[before]; got != name {
			t.Errorf("%s sent %s", key, got)
		}
	}
	if err := d.Key(bg, "explode"); !errors.Is(err, tv.ErrUnsupported) {
		t.Errorf("unknown key: %v", err)
	}

	for id, name := range map[string]string{
		"tv": `{"sourceid":"0","sourcename":"TV"}`, "av": `{"sourceid":"1","sourcename":"AV"}`,
		"hdmi1": `{"sourceid":"4","sourcename":"HDMI1"}`, "hdmi3": `{"sourceid":"6","sourcename":"HDMI3"}`,
	} {
		before := len(f.commands("changesource"))
		if err := d.Source(bg, id); err != nil {
			t.Fatalf("%s: %v", id, err)
		}
		eventually(t, id, func() bool { return len(f.commands("changesource")) == before+1 })
		if got := f.commands("changesource")[before]; got != name {
			t.Errorf("%s sent %s", id, got)
		}
	}
	// A set with fewer sockets says so, and the driver listens.
	f.with(func() { f.sources = `[{"sourceid":3,"sourcename":"HDMI1"}]` })
	f.send("/remoteapp/mobile/broadcast/platform_service/actions/sourceinsert", "[]")
	eventually(t, "shorter list", func() bool { return errors.Is(d.Source(bg, "hdmi3"), tv.ErrUnsupported) })

	if err := d.App(bg, "youtube"); err != nil {
		t.Fatal(err)
	}
	eventually(t, "YouTube", func() bool { return len(f.commands("launchapp")) == 1 })
	if got := f.commands("launchapp")[0]; got != `{"appId":"3","name":"YouTube","storeType":0,"url":"youtube","urlType":37}` {
		t.Errorf("launched %s", got)
	}
	for _, id := range []string{"airplay", "music", "nope"} {
		if err := d.App(bg, id); !errors.Is(err, tv.ErrUnsupported) {
			t.Errorf("%s: %v", id, err)
		}
	}
	if f.volume != 20 || f.sets != 0 {
		t.Error("used UPnP for volume although paired")
	}
}

func TestParseLaunch(t *testing.T) {
	// Id wins over AppName, both case-insensitively; a bare-number appId still matches.
	list := []byte(`[{"appId":3,"name":"YouTube","url":"youtube","urlType":37,"storeType":0},
		{"appId":"vela","name":"Vela","url":"http://127.0.0.1:8352/","urlType":4,"storeType":1}]`)
	if got, ok := parseLaunch(list, "vela"); !ok || got != `{"appId":"vela","name":"Vela","storeType":1,"url":"http://127.0.0.1:8352/","urlType":4}` {
		t.Errorf("by id: %q ok=%v", got, ok)
	}
	if got, ok := parseLaunch(list, "youtube"); !ok || got != `{"appId":3,"name":"YouTube","storeType":0,"url":"youtube","urlType":37}` {
		t.Errorf("by name: %q ok=%v", got, ok)
	}
	if got, ok := parseLaunch(list, "nope"); !ok || got != "" {
		t.Errorf("missing: %q ok=%v", got, ok)
	}
	if _, ok := parseLaunch([]byte(`not a list`), "vela"); ok {
		t.Error("accepted a non-list payload")
	}
}

// With -launcher-app set, the driver opens our own app as soon as the set lists
// it, and opens it again whenever the stock VIDAA home comes to the foreground.
func TestLauncherKeepsOurAppForeground(t *testing.T) {
	f, cfg, opt := newFakeTV(t)
	cfg.LauncherApp = "YouTube" // matched by name in the fake app list
	if err := f.pair(cfg, opt, "0427"); err != nil {
		t.Fatal(err)
	}
	d := start(t, cfg, opt)
	eventually(t, "all caps", func() bool { return d.Caps() == full })

	// The initial launch arrives once the set answers applist.
	eventually(t, "initial launch", func() bool { return len(f.commands("launchapp")) >= 1 })
	want := `{"appId":"3","name":"YouTube","storeType":0,"url":"youtube","urlType":37}`
	if got := f.commands("launchapp")[0]; got != want {
		t.Errorf("launched %s, want %s", got, want)
	}

	// Falling back to the stock home opens it again.
	before := len(f.commands("launchapp"))
	f.send("/remoteapp/mobile/broadcast/ui_service/state", `{"statetype":"remote_launcher"}`)
	eventually(t, "relaunch on home", func() bool { return len(f.commands("launchapp")) > before })
}

// Without -launcher-app the driver never opens an app on its own.
func TestLauncherOffLeavesHomeAlone(t *testing.T) {
	f, _, _, d := paired(t)
	f.send("/remoteapp/mobile/broadcast/ui_service/state", `{"statetype":"remote_launcher"}`)
	eventually(t, "awake", func() bool { return d.Caps() == full })
	time.Sleep(100 * time.Millisecond)
	if n := len(f.commands("launchapp")); n != 0 {
		t.Errorf("opened an app %d times with the feature off", n)
	}
}

func TestSourceNames(t *testing.T) {
	list := parseSources([]byte(`[{"sourceid":"9","sourcename":"HDMI10"},{"sourceid":"3","sourcename":"HDMI 1 (ARC)"},{"sourceid":"HDMI2","sourcename":"","displayname":"Xbox"}]`))
	if s := findSource(list, "hdmi1"); s == nil || s.ID != "3" {
		t.Errorf("hdmi1: %v", s)
	}
	if s := findSource(list, "hdmi2"); s == nil || s.ID != "HDMI2" {
		t.Errorf("hdmi2: %v", s)
	}
	if s := findSource(list, "tv"); s != nil {
		t.Errorf("tv: %v", s)
	}
}

func TestVolumeIsCoalesced(t *testing.T) {
	f, cfg, opt := newFakeTV(t)
	hold := func(d *Driver) {
		for range 200 { // a held button, faster than any phone
			if err := d.Key(bg, "volup"); err != nil {
				t.Fatal(err)
			}
			time.Sleep(time.Millisecond)
		}
	}
	quiet := func(count func() int) int {
		last := -1
		eventually(t, "it stops", func() bool {
			n := count()
			time.Sleep(60 * time.Millisecond)
			same := n == last
			last = n
			return same
		})
		return last
	}

	// Over UPnP several steps become one request.
	d := start(t, cfg, opt)
	eventually(t, "volume", func() bool { return d.Caps().Volume })
	hold(d)
	sets := quiet(func() (n int) { f.with(func() { n = f.sets }); return })
	f.with(func() {
		if f.volume <= 20+sets || sets > 40 {
			t.Errorf("%d requests moved the volume from 20 to %d", sets, f.volume)
		}
	})

	// Over MQTT the keys are paced, and stop soon after the thumb lifts.
	if err := f.pair(cfg, opt, "0427"); err != nil {
		t.Fatal(err)
	}
	eventually(t, "all caps", func() bool { return d.Caps() == full })
	began := time.Now()
	hold(d)
	keys := quiet(func() int { return len(f.commands("sendkey")) })
	if most := int(time.Since(began)/opt.step) + 1; keys < 5 || keys > most {
		t.Errorf("200 presses became %d keys, at most %d fit", keys, most)
	}
}

func TestTokensAreRenewed(t *testing.T) {
	f, cfg, opt := newFakeTV(t)
	if err := f.pair(cfg, opt, "0427"); err != nil {
		t.Fatal(err)
	}
	// A day and a bit later the access token is past half its life.
	var ahead atomic.Int64
	opt.now = func() time.Time { return time.Now().Add(time.Duration(ahead.Load())) }
	d := start(t, cfg, opt)
	eventually(t, "all caps", func() bool { return d.Caps() == full })
	ahead.Store(int64(25 * time.Hour))
	eventually(t, "renewal while connected", func() bool {
		p, err := loadPairing(cfg.Dir)
		return err == nil && p.Access == "access-2" && p.Refresh == "refresh-2"
	})
	eventually(t, "caps again", func() bool { return d.Caps() == full })

	// The set forgets the access token early: the refresh token still opens the door.
	f.with(func() { f.access = "something else" })
	f.off()
	eventually(t, "away", func() bool { return d.Caps() == tv.Caps{} })
	f.on()
	eventually(t, "renewal after a refusal", func() bool { return d.Caps() == full })
	if p, _ := loadPairing(cfg.Dir); p.Access != "access-3" {
		t.Error("the new token was not stored")
	}
}

func TestForgottenPairingDoesNotNag(t *testing.T) {
	f, cfg, opt, d := paired(t)
	f.with(func() { f.allowed = map[string]string{} }) // factory reset
	f.off()
	eventually(t, "away", func() bool { return d.Caps() == tv.Caps{} })
	f.on()
	eventually(t, "volume is left", func() bool { return d.Caps() == tv.Caps{Volume: true} })
	time.Sleep(200 * time.Millisecond)
	var before, after int
	f.with(func() { before = f.refusals })
	time.Sleep(300 * time.Millisecond)
	f.with(func() { after = f.refusals })
	if before == 0 || before != after {
		t.Errorf("%d refusals, then %d: still knocking", before, after)
	}
	if err := f.pair(cfg, opt, "0427"); err != nil {
		t.Fatal(err)
	}
	eventually(t, "paired again", func() bool { return d.Caps() == full })
}

func TestSetVanishesAndReturns(t *testing.T) {
	f, _, _, d := paired(t)
	var calls atomic.Int32
	d.OnCaps(func() { calls.Add(1); d.Caps() })

	// Pulled plug: sockets stay open, nothing answers.
	f.with(func() { f.silent, f.noUPnP = true, true })
	if err := d.Key(bg, "up"); err != nil {
		t.Fatal(err) // cannot be known yet
	}
	eventually(t, "noticed", func() bool { return d.Caps() == tv.Caps{} })
	for _, do := range []func() error{
		func() error { return d.Key(bg, "up") }, func() error { return d.Key(bg, "volup") },
		func() error { return d.Source(bg, "hdmi1") }, func() error { return d.App(bg, "youtube") },
	} {
		began := time.Now()
		if err := do(); !errors.Is(err, tv.ErrAway) || time.Since(began) > 50*time.Millisecond {
			t.Errorf("got %v after %v", err, time.Since(began))
		}
	}
	if calls.Load() == 0 {
		t.Error("OnCaps was not called")
	}
	f.off()
	calls.Store(0)
	f.on()
	eventually(t, "back", func() bool { return d.Caps() == full })
	if calls.Load() == 0 {
		t.Error("OnCaps was not called on return")
	}
}

func TestStandby(t *testing.T) {
	f, _, _, d := paired(t)
	state := "/remoteapp/mobile/broadcast/ui_service/state"
	f.send(state, `{"statetype":"fake_sleep_0"}`)
	eventually(t, "only power is left", func() bool { return d.Caps() == tv.Caps{Power: true} })
	if err := d.Key(bg, "up"); !errors.Is(err, tv.ErrAway) {
		t.Errorf("up: %v", err)
	}
	if err := d.Key(bg, "power"); err != nil {
		t.Errorf("power: %v", err)
	}
	f.send(state, `{"statetype":"remote_launcher"}`)
	eventually(t, "awake", func() bool { return d.Caps() == full })
}

func TestChangedCertificateIsRefused(t *testing.T) {
	f, cfg, opt, d := paired(t)
	f.off()
	eventually(t, "away", func() bool { return d.Caps() == tv.Caps{} })
	caCert, caKey := makeCert(t, "RemoteCA", nil, nil)
	c, k := makeCert(t, "127.0.0.1", caCert, caKey)
	var logins int
	f.with(func() {
		f.cert.Certificate, f.cert.PrivateKey = [][]byte{c.Raw}, k
		logins = f.logins
	})
	f.on()
	time.Sleep(200 * time.Millisecond)
	if c := d.Caps(); c != (tv.Caps{}) {
		t.Errorf("offers %+v from a set that is not the paired one", c)
	}
	err := f.pair(cfg, opt, "0427")
	if !errors.Is(err, errCertChanged) || !strings.Contains(err.Error(), pairingFile) {
		t.Errorf("pairing: %v", err)
	}
	f.with(func() { logins = f.logins - logins })
	if logins != 0 {
		t.Error("sent a login to a set with the wrong certificate")
	}
	// The person deletes the file, as the message says.
	os.Remove(filepath.Join(cfg.Dir, pairingFile))
	if err := f.pair(cfg, opt, "0427"); err != nil {
		t.Fatal(err)
	}
	eventually(t, "trusted again", func() bool { return d.Caps() == full })
}

// The set gets a new address. It used to be 127.0.0.2, where nobody answers now;
// the search finds a stranger and our set.
func TestAddressChange(t *testing.T) {
	f, cfg, opt := newFakeTV(t)
	if err := f.pair(cfg, opt, "0427"); err != nil {
		t.Fatal(err)
	}
	stranger := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		io.WriteString(w, `<root><device><UDN>uuid:someone-else</UDN></device></root>`)
	}))
	defer stranger.Close()
	cfg.Host = "127.0.0.2"
	if err := saveJSON(cfg.Dir, seenFile, seen{cfg.Host, f.udn}); err != nil {
		t.Fatal(err)
	}
	opt.search = func(context.Context) []string {
		return []string{stranger.URL + "/x.xml", f.http.URL + descriptionPath}
	}
	d := start(t, cfg, opt)
	eventually(t, "found at the new address", func() bool { return d.Caps() == full })
}

// While the set is off, something else on the network repeats its public id.
func TestImpostor(t *testing.T) {
	volume := func(f *fakeTV) (v int) { f.with(func() { v = f.volume }); return }
	off := func(f *fakeTV, d *Driver) {
		f.off()
		eventually(t, "away", func() bool { return d.Caps() == tv.Caps{} })
	}
	setup := func(t *testing.T, udn func(*fakeTV) string) (*fakeTV, *fakeTV, Config, options) {
		f, cfg, opt := newFakeTV(t)
		im, loc := newImpostor(t, udn(f))
		opt.search = func(context.Context) []string { return []string{loc} }
		return f, im, cfg, opt
	}
	same := func(f *fakeTV) string { return f.udn }

	t.Run("the configured address wins when it returns", func(t *testing.T) {
		f, im, cfg, opt := setup(t, same)
		d := start(t, cfg, opt)
		eventually(t, "volume", func() bool { return d.Caps().Volume })
		f.off()
		moved := func() bool { d.mu.Lock(); defer d.mu.Unlock(); return d.rend != nil && !d.rend.home }
		eventually(t, "stand-in", moved)
		f.on()
		eventually(t, "home again", func() bool { return !moved() })
		before := volume(im)
		d.Key(bg, "volup")
		eventually(t, "the real set gets louder", func() bool { return volume(f) == 21 })
		if volume(im) != before {
			t.Error("the impostor was still being driven")
		}
	})

	t.Run("a stand-in without volume offers nothing", func(t *testing.T) {
		f, im, cfg, opt := setup(t, same)
		d := start(t, cfg, opt)
		eventually(t, "volume", func() bool { return d.Caps().Volume })
		im.with(func() { im.broken = true })
		off(f, d)
		time.Sleep(300 * time.Millisecond)
		if d.Caps().Volume {
			t.Error("volume offered though every call fails")
		}
		im.with(func() { im.broken = false })
		eventually(t, "stand-in", func() bool { return d.Caps().Volume })
		im.with(func() { im.broken = true })
		eventually(t, "withdrawn", func() bool { return !d.Caps().Volume })
		f.on()
		eventually(t, "home again", func() bool { return d.Caps().Volume })
	})

	t.Run("after pairing it needs the certificate", func(t *testing.T) {
		f, im, cfg, opt := setup(t, same)
		if err := f.pair(cfg, opt, "0427"); err != nil {
			t.Fatal(err)
		}
		d := start(t, cfg, opt)
		eventually(t, "all caps", func() bool { return d.Caps() == full })
		off(f, d)
		for end := time.Now().Add(400 * time.Millisecond); time.Now().Before(end); time.Sleep(time.Millisecond) {
			if c := d.Caps(); c != (tv.Caps{}) {
				t.Fatalf("offers %+v from an address without the certificate", c)
			}
		}
		if im.sets != 0 {
			t.Error("drove the impostor")
		}
		f.on()
		eventually(t, "back", func() bool { return d.Caps() == full })
	})

	t.Run("without the certificate it says what is missing", func(t *testing.T) {
		f, _, cfg, opt := setup(t, same)
		if err := f.pair(cfg, opt, "0427"); err != nil {
			t.Fatal(err)
		}
		var mu sync.Mutex
		var out bytes.Buffer
		cfg.Cert, cfg.Key, cfg.Log = "", "", log.New(lockedWriter{&mu, &out}, "", 0)
		d := start(t, cfg, opt)
		eventually(t, "an explanation", func() bool {
			mu.Lock()
			defer mu.Unlock()
			return strings.Contains(out.String(), "--tv-cert")
		})
		if d.Caps().Volume {
			t.Error("volume offered without proof")
		}
	})

	t.Run("pairing ends an earlier mistake", func(t *testing.T) {
		f, _, cfg, opt := setup(t, same)
		opt.recheck = time.Hour // so only the pairing can end it
		d := start(t, cfg, opt)
		eventually(t, "volume", func() bool { return d.Caps().Volume })
		f.off()
		eventually(t, "stand-in", func() bool { d.mu.Lock(); defer d.mu.Unlock(); return d.host == "127.0.0.3" })
		time.Sleep(100 * time.Millisecond) // the first look back home happens at once
		f.on()
		if err := f.pair(cfg, opt, "0427"); err != nil {
			t.Fatal(err)
		}
		eventually(t, "all caps", func() bool { return d.Caps() == full })
	})
}

// What the set says about addresses must never lead anywhere but to the set.
func TestAddressesFromTheSetStayOnTheSet(t *testing.T) {
	f, _, opt := newFakeTV(t)
	var hits atomic.Int32
	victim := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { hits.Add(1) }))
	defer victim.Close()
	v := strings.TrimPrefix(victim.URL, "http://")
	hc := newHTTP(time.Second)
	for control, want := range map[string]string{
		"x:@" + v + "/path":                              "",
		"x:" + v + "/path":                               "",
		"@" + v + "/path":                                "",
		"//" + v + "/a":                                  "/a",
		"http://u:p@" + v + "/a?b=@" + v + "#c":          "/a",
		"http:" + v + "/a":                               "",
		"http://" + v:                                    "",
		"?x=1":                                           descriptionPath,
		"/a%0d%0aHost:%20evil":                           "/a%0d%0aHost:%20evil",
		"///" + v + "/upnp/control/mingusrcr":            "///" + v + "/upnp/control/mingusrcr",
		"../../../upnp/control/mingusrcr?x=1#@" + v:      "/upnp/control/mingusrcr",
		"http://192.0.2.1/upnp/control/mingusrcr?x@" + v: "/upnp/control/mingusrcr",
	} {
		f.with(func() { f.control = control })
		r, err := findRenderer(bg, hc, "127.0.0.1", opt.upnpPorts)
		if err != nil {
			t.Fatal(err)
		}
		if r.control != want {
			t.Errorf("%q became %q, want %q", control, r.control, want)
		}
		_, err = r.volume(bg, hc)
		if ok := want == "/upnp/control/mingusrcr"; ok != (err == nil) {
			t.Errorf("%q: %v", control, err)
		}
	}
	if n := hits.Load(); n != 0 {
		t.Errorf("%d requests reached another service", n)
	}
}

// ssdpSearch against a responder on this machine only.
func TestSSDPAnswers(t *testing.T) {
	c, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	go func() {
		buf := make([]byte, 2048)
		for {
			n, from, err := c.ReadFromUDP(buf)
			if err != nil {
				return
			}
			if !bytes.HasPrefix(buf[:n], []byte("M-SEARCH * HTTP/1.1\r\n")) {
				continue
			}
			for _, loc := range []string{
				"http://u@127.0.0.1:38400/a.xml?x=@192.0.2.9#y", "http://127.0.0.1:38400/a.xml",
				"http://192.0.2.9/evil.xml", "http://127.0.0.1:80@192.0.2.9/evil.xml", "http:127.0.0.1/x", "x:@127.0.0.1/x",
			} {
				c.WriteToUDP([]byte("HTTP/1.1 200 OK\r\nLocation: "+loc+"\r\n\r\n"), from)
			}
		}
	}()
	got := ssdpSearch(bg, c.LocalAddr().String(), 150*time.Millisecond)
	if len(got) != 1 || got[0] != "http://127.0.0.1:38400/a.xml" {
		t.Errorf("got %v", got)
	}
}

func TestOnlyHomeAddressesAreTelevisions(t *testing.T) {
	for a, want := range map[string]bool{
		"192.168.1.9": true, "10.0.0.9": true, "169.254.3.4": true, "127.0.0.1": true, "8.8.8.8": false, "100.64.0.1": false,
	} {
		if atHome(netip.MustParseAddr(a)) != want {
			t.Error(a)
		}
	}
}

// Whatever a device sends, a line in the log stays a line.
func TestLongAnswersStayOutOfTheLog(t *testing.T) {
	long := strings.Repeat("9x", 20_000)
	answer := http.StatusInternalServerError
	set := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(answer)
		fmt.Fprintf(w, "<a><errorCode>%s</errorCode><CurrentVolume>%s</CurrentVolume></a>", long, long)
	}))
	defer set.Close()
	r := &renderer{addr: strings.TrimPrefix(set.URL, "http://"), control: "/c", service: renderingPrefix + "1"}
	for _, answer = range []int{http.StatusInternalServerError, http.StatusOK} {
		if _, err := r.volume(bg, newHTTP(time.Second)); err == nil || len(err.Error()) > 120 {
			t.Errorf("HTTP %d: %.200v", answer, err)
		}
	}
	var out bytes.Buffer
	d := &Driver{cfg: Config{Log: log.New(&out, "", 0)}}
	d.logf("UPnP: %v", errors.New(long))
	if out.Len() > 450 {
		t.Error(out.Len())
	}
}

func TestNothingSecretIsLogged(t *testing.T) {
	f, cfg, opt := newFakeTV(t)
	var mu sync.Mutex
	var out bytes.Buffer
	cfg.Log = log.New(lockedWriter{&mu, &out}, "", 0)
	f.pair(cfg, opt, "1111")
	if err := f.pair(cfg, opt, "0427"); err != nil {
		t.Fatal(err)
	}
	p, _ := loadPairing(cfg.Dir)
	d := start(t, cfg, opt)
	eventually(t, "all caps", func() bool { return d.Caps() == full })
	f.with(func() { f.access, f.refresh = "", "" })
	f.off()
	f.on()
	time.Sleep(300 * time.Millisecond)
	d.Close()
	mu.Lock()
	defer mu.Unlock()
	if out.Len() == 0 {
		t.Error("nothing logged at all")
	}
	for _, s := range []string{p.Access, p.Refresh, p.ClientID, p.User, "0427", "1111"} {
		if strings.Contains(out.String(), s) {
			t.Errorf("the log contains %q", s)
		}
	}
}

type lockedWriter struct {
	mu *sync.Mutex
	b  *bytes.Buffer
}

func (w lockedWriter) Write(p []byte) (int, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.b.Write(p)
}
