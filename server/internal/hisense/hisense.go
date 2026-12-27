// Package hisense drives a VIDAA television through the network services it
// already runs, the ones Hisense's own phone app uses. It works in layers:
//
//   - knowing only the address, volume and mute over UPnP;
//   - with a client certificate and a completed pairing, also keys, power,
//     sources and apps over MQTT.
//
// Everything it talks to, and how sure we are of each part, is in docs/HISENSE.md.
package hisense

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"vela/internal/tv"
)

// Config says which television and where the driver may keep its own files.
type Config struct {
	Host string      // address of the set; 127.0.0.1 when running on it
	Dir  string      // private folder for tokens, created 0700 by the server
	Cert string      // optional PEM client certificate for the set's remote service
	Key  string      // its private key
	Log  *log.Logger // never nil
	// LauncherApp, when set, is the VIDAA app Id or AppName of our own installed
	// web app. The driver opens it and keeps it foreground, acting as the TV's
	// launcher. Empty leaves the set's own home screen alone.
	LauncherApp string
}

// options are the things only tests change.
type options struct {
	mqttPort  int
	upnpPorts []int

	dialWait  time.Duration // to connect and sign in
	httpWait  time.Duration
	replyWait time.Duration // for an answer that should come at once
	ping      time.Duration
	pong      time.Duration // no answer to a ping for this long: the set is gone
	poll      time.Duration // how often UPnP is checked, and files are looked at
	retryMin  time.Duration
	retryMax  time.Duration
	refused   []time.Duration // waits after a refused login; then stop until something changes
	step      time.Duration   // between two volume changes
	look      time.Duration   // between looks whether a UPnP change took
	again     time.Duration   // a change that has done nothing for this long is sent again
	patience  time.Duration   // how long changes may do nothing before the buttons go
	rest      time.Duration   // how long they stay away, at first
	stale     time.Duration   // a press that waited longer than this is forgotten
	recheck   time.Duration   // how often to try the configured address while using another
	relaunch  time.Duration   // ignore repeated launcher nudges that fall within this
	search    func(context.Context) []string
	now       func() time.Time
}

func defaults() options {
	return options{
		mqttPort: 36669, upnpPorts: []int{38400, 18400},
		dialWait: 6 * time.Second, httpWait: 3 * time.Second, replyWait: 10 * time.Second,
		ping: 10 * time.Second, pong: 4 * time.Second, poll: 5 * time.Second,
		retryMin: time.Second, retryMax: 15 * time.Second,
		// Each refusal can put a notice on the television, so do not keep knocking.
		refused: []time.Duration{15 * time.Second, 30 * time.Second, 60 * time.Second},
		step:    90 * time.Millisecond, recheck: 30 * time.Second, relaunch: 3 * time.Second,
		// The real set shows a change within 50 ms, 180 ms at worst.
		look: 30 * time.Millisecond, again: 200 * time.Millisecond,
		patience: 4 * time.Second, rest: 15 * time.Second, stale: time.Second,
		search: func(ctx context.Context) []string { return ssdpSearch(ctx, ssdpGroup, 2*time.Second) },
		now:    time.Now,
	}
}

func (o options) dialSpec(host string, t *tls.Config, id, user, pass string) dialSpec {
	return dialSpec{addr: o.hostPort(host), tls: t, id: id, user: user, pass: pass, wait: o.dialWait, ping: o.ping, pong: o.pong}
}

// maxPending bounds how much volume can be owed, so it stops soon after the thumb.
const maxPending = 5

var keyNames = map[string]string{
	"up": "KEY_UP", "down": "KEY_DOWN", "left": "KEY_LEFT", "right": "KEY_RIGHT",
	"select": "KEY_OK", "back": "KEY_RETURNS", "home": "KEY_HOME", "menu": "KEY_MENU",
	"power": "KEY_POWER",
}

// Driver is a tv.Driver for one set.
type Driver struct {
	cfg    Config
	opt    options
	http   *http.Client
	ctx    context.Context
	cancel context.CancelFunc
	wg     sync.WaitGroup

	volKick  chan struct{} // there is volume work
	pollKick chan struct{} // look at UPnP now
	wake     chan struct{} // the set just came back: try MQTT now

	mu       sync.Mutex
	onCaps   func()
	last     tv.Caps
	host     string    // where to reach the set: cfg.Host unless it was found elsewhere
	rend     *renderer // nil while UPnP does not answer
	link     *link     // nil while MQTT is down
	id       string    // client id of the link
	paired   bool
	asleep   bool // the set says it is in standby
	sources  []source
	youtube  string    // launch message, empty if the set does not list it
	launch   string    // launch message for cfg.LauncherApp, empty until the set lists it
	relaunch time.Time // when our app was last opened, for debouncing the watcher
	pending  int       // volume steps owed
	mute     bool      // a mute press owed
	pressed  time.Time // the latest volume or mute press

	// UPnP changes that did nothing, see insist.
	misses    int
	missedAt  time.Time // the first of them
	lastMiss  time.Time
	deaf      bool // so many that volume is not offered for now
	deafFor   time.Duration
	deafUntil time.Time
}

var _ tv.Driver = (*Driver)(nil)

// Open returns at once and connects in the background; Caps grow as the set answers.
func Open(cfg Config) (*Driver, error) {
	opt := defaults()
	if ip := net.ParseIP(cfg.Host); cfg.Host == "localhost" || ip != nil && ip.IsLoopback() {
		opt.search = nil // we are the television: it cannot move away from us
	}
	return open(cfg, opt)
}

func open(cfg Config, opt options) (*Driver, error) {
	if cfg.Host == "" {
		return nil, errors.New("hisense: no television address given")
	}
	if cfg.Log == nil {
		cfg.Log = log.New(io.Discard, "", 0)
	}
	d := &Driver{
		cfg: cfg, opt: opt, http: newHTTP(opt.httpWait), host: cfg.Host,
		volKick: make(chan struct{}, 1), pollKick: make(chan struct{}, 1), wake: make(chan struct{}, 1),
	}
	d.ctx, d.cancel = context.WithCancel(context.Background())
	for _, run := range []func(){d.upnpLoop, d.mqttLoop, d.volumeLoop} {
		d.wg.Add(1)
		go func() {
			defer d.wg.Done()
			run()
		}()
	}
	return d, nil
}

func (d *Driver) Name() string { return "hisense" }

func (d *Driver) Caps() tv.Caps {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.last
}

// OnCaps: f runs on one of the driver's goroutines. It must not call Close.
func (d *Driver) OnCaps(f func()) {
	d.mu.Lock()
	d.onCaps = f
	d.mu.Unlock()
}

func (d *Driver) Close() error {
	d.cancel()
	d.wg.Wait()
	return nil
}

// change alters the state and reports new caps if that made a difference.
func (d *Driver) change(f func()) {
	d.mu.Lock()
	f()
	awake := d.link != nil && !d.asleep
	c := tv.Caps{
		// Without the link, UPnP is all there is. In standby neither is of use.
		Volume: awake || d.link == nil && d.rend != nil && !d.deaf,
		Power:  d.link != nil,
		Keys:   awake,
		App:    awake && d.youtube != "",
	}
	for _, id := range []string{"tv", "hdmi1", "hdmi2", "hdmi3", "av"} {
		c.Source = c.Source || awake && findSource(d.sources, id) != nil
	}
	changed, cb := c != d.last, d.onCaps
	d.last = c
	d.mu.Unlock()
	if changed && cb != nil && d.ctx.Err() == nil {
		cb()
	}
}

// Key sends one press. Volume presses are collected and sent at a pace the set can take.
func (d *Driver) Key(ctx context.Context, key string) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	switch key {
	case "volup", "voldown", "mute":
		if !d.last.Volume {
			if d.link == nil && d.rend != nil {
				return tv.ErrUnsupported // UPnP answers, but its volume moves nothing at the moment
			}
			return tv.ErrAway
		}
		d.pressed = time.Now()
		switch key {
		case "volup":
			d.pending = min(d.pending+1, maxPending)
		case "voldown":
			d.pending = max(d.pending-1, -maxPending)
		default:
			d.mute = !d.mute
		}
		poke(d.volKick)
		return nil
	}
	name, ok := keyNames[key]
	if !ok {
		return tv.ErrUnsupported
	}
	// Power is the one key a set in standby still listens to.
	if err := d.ready(key == "power"); err != nil {
		return err
	}
	return d.send("remote_service", "sendkey", name)
}

// Source switches to an input, using the set's own list of what it has.
func (d *Driver) Source(ctx context.Context, id string) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	if _, ok := sourceNames[id]; !ok {
		return tv.ErrUnsupported
	}
	if err := d.ready(false); err != nil {
		return err
	}
	if len(d.sources) == 0 {
		return tv.ErrAway // it has not told us yet
	}
	s := findSource(d.sources, id)
	if s == nil {
		return tv.ErrUnsupported
	}
	msg, _ := json.Marshal(map[string]string{"sourceid": string(s.ID), "sourcename": string(s.Name)})
	return d.send("ui_service", "changesource", string(msg))
}

// App opens an app. Only YouTube has an equivalent on the set: AirPlay starts from
// the other device, and there is no one app that is "Music".
func (d *Driver) App(ctx context.Context, id string) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if id != "youtube" {
		return tv.ErrUnsupported
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	if err := d.ready(false); err != nil {
		return err
	}
	if d.youtube == "" {
		return tv.ErrUnsupported
	}
	return d.send("ui_service", "launchapp", d.youtube)
}

// ready says whether the remote service can take a command. Called with mu held.
func (d *Driver) ready(evenAsleep bool) error {
	switch {
	case !d.paired:
		return tv.ErrUnsupported
	case d.link == nil, d.asleep && !evenAsleep:
		return tv.ErrAway
	}
	return nil
}

// send publishes one action. Called with mu held.
func (d *Driver) send(service, action, payload string) error {
	err := d.link.publish("/remoteapp/tv/"+service+"/"+d.id+"/actions/"+action, payload)
	d.link.check()
	return err
}

// volumeLoop pays off owed volume steps: over MQTT one key at a time, over UPnP
// all of them in one request.
func (d *Driver) volumeLoop() {
	for {
		select {
		case <-d.ctx.Done():
			return
		case <-d.volKick:
		}
		for d.ctx.Err() == nil {
			d.mu.Lock()
			steps, mute, rend := d.pending, d.mute, d.rend
			// Behind a request that hung, the finger is long gone.
			old := time.Since(d.pressed) > d.opt.stale
			if (steps == 0 && !mute) || !d.last.Volume || old {
				d.pending, d.mute = 0, false
				d.mu.Unlock()
				break
			}
			d.mute = false
			if d.link != nil {
				switch {
				case mute:
					d.send("remote_service", "sendkey", "KEY_MUTE")
				case steps > 0:
					d.pending--
					d.send("remote_service", "sendkey", "KEY_VOLUMEUP")
				default:
					d.pending++
					d.send("remote_service", "sendkey", "KEY_VOLUMEDOWN")
				}
				d.mu.Unlock()
				d.sleep(d.opt.step)
				continue
			}
			d.pending = 0
			d.mu.Unlock()
			began := time.Now()
			if err := d.changeUPnP(rend, steps, mute); err != nil {
				d.logf("volume: %v", err)
				poke(d.pollKick) // find out whether it is still there
			}
			d.sleep(d.opt.step - time.Since(began)) // at a pace, however fast the presses come
		}
	}
}

// changeUPnP steps the volume or flips the mute, always from what the set says at
// that moment, so that a change made with the real remote is kept.
func (d *Driver) changeUPnP(r *renderer, steps int, mute bool) error {
	if mute {
		from, err := r.muted(d.ctx, d.http)
		if err != nil {
			return err
		}
		if err := d.insist(from, 1-from, r.muted, r.setMute); err != nil {
			return err
		}
	}
	if steps == 0 {
		return nil
	}
	from, err := r.volume(d.ctx, d.http)
	if err != nil {
		return err
	}
	to := min(max(from+steps, 0), 100)
	if to == from {
		return nil
	}
	return d.insist(from, to, r.volume, r.setVolume)
}

// insist sets a value and looks whether it moved. A set that was left alone for
// long can accept the first request and do nothing, so an untouched value is sent
// once more. The value is absolute, so twice is the same as once; and if anything
// moved meanwhile, by us or by someone else, it is left alone.
func (d *Driver) insist(from, to int,
	get func(context.Context, *http.Client) (int, error),
	set func(context.Context, *http.Client, int) error) error {
	for range 2 {
		if err := set(d.ctx, d.http, to); err != nil {
			return err
		}
		for sent := time.Now(); ; d.sleep(d.opt.look) {
			now, err := get(d.ctx, d.http)
			if err != nil {
				return err
			}
			if now != from {
				d.change(d.heard)
				return nil
			}
			if time.Since(sent) >= d.opt.again {
				break
			}
		}
	}
	d.change(d.ignored)
	return nil
}

// heard notes that the set obeys. Called with mu held, like ignored and offer.
func (d *Driver) heard() { d.misses, d.deaf, d.deafFor = 0, false, 0 }

// ignored notes a change that did nothing although asked for twice. The buttons go
// only if that lasts, since a set may need a moment to wake up.
func (d *Driver) ignored() {
	now := time.Now()
	if now.Sub(d.lastMiss) > 4*d.opt.patience {
		d.misses = 0 // a miss from this morning says nothing about now
	}
	d.lastMiss = now
	if d.misses++; d.misses == 1 {
		d.missedAt = now
		d.logf("the television accepted a volume change and did nothing")
	}
	if d.misses < 2 || now.Sub(d.missedAt) < d.opt.patience {
		return
	}
	d.deaf = true
	d.deafFor = min(max(2*d.deafFor, d.opt.rest), 20*d.opt.rest)
	d.deafUntil = time.Now().Add(d.deafFor)
	d.logf("volume does nothing at the moment; offering it again in %v", d.deafFor)
}

// offer brings the buttons back after a rest. Only a press can tell whether it helped.
func (d *Driver) offer() {
	if d.deaf && time.Now().After(d.deafUntil) {
		d.deaf, d.misses = false, 0
	}
}

// upnpLoop watches the renderer: whether it answers, and where it went if not. The
// configured address always comes first. Another one is only a stand-in, because
// anything on the network can claim to be our set by repeating its device id.
func (d *Driver) upnpLoop() {
	var (
		known             seen
		misses            int
		searched, checked time.Time
		told              string
	)
	loadJSON(filepath.Join(d.cfg.Dir, seenFile), &known)
	if known.Host != d.cfg.Host {
		known = seen{} // told to use another television
	}
	for d.ctx.Err() == nil {
		d.mu.Lock()
		r, linked := d.rend, d.link != nil
		d.mu.Unlock()
		pin := pinnedCert(d.cfg.Dir)

		var err error
		switch {
		case r == nil:
			r, err = d.atHome(pin)
			if err != nil && misses >= 2 && known.UDN != "" && time.Since(searched) > 4*d.opt.retryMax {
				searched = time.Now()
				if moved := d.find(known.UDN, pin); moved != nil {
					r, err = moved, nil
				}
			}
		case r.proved != pin: // paired since: what we use must be what was paired
			if err = d.accept(r, pin); err != nil {
				misses = max(misses, 1)
			}
		default:
			_, err = r.volume(d.ctx, d.http)
			if !r.home && !linked && time.Since(checked) > d.opt.recheck {
				checked = time.Now()
				if home, herr := d.atHome(pin); herr == nil {
					r, err = home, nil
				}
			}
		}
		if d.ctx.Err() != nil {
			return
		}
		wait := d.opt.poll
		if err == nil {
			misses, told = 0, ""
			if known.UDN != r.udn && r.udn != "" {
				known = seen{d.cfg.Host, r.udn}
				if err := saveJSON(d.cfg.Dir, seenFile, known); err != nil {
					d.logf("cannot remember the television: %v", err)
				}
			}
			d.present(r)
		} else {
			misses++
			wait = min(d.opt.retryMin<<min(misses-1, 10), d.opt.retryMax)
			clear := errors.Is(err, errCertChanged) || errors.Is(err, errCertRefused) || errors.Is(err, errNeedCert)
			if clear && told != err.Error() {
				told = err.Error()
				d.logf("UPnP: %v", err)
			}
			if misses >= 2 { // one lost answer is not an absence
				d.absent()
			}
		}
		select {
		case <-d.ctx.Done():
		case <-d.pollKick:
			// A burst of failures should not become a burst of checks.
			d.sleep(d.opt.retryMin / 4)
		case <-time.After(wait):
		}
	}
}

// atHome looks for the set at the configured address.
func (d *Driver) atHome(pin string) (*renderer, error) {
	r, err := findRenderer(d.ctx, d.http, d.cfg.Host, d.opt.upnpPorts)
	if err != nil {
		return nil, err
	}
	r.home = true
	return r, d.accept(r, pin)
}

// accept decides whether a renderer may be used: its volume must answer, and after
// a pairing its address must be able to prove it is the set that was paired.
func (d *Driver) accept(r *renderer, pin string) error {
	if _, err := r.volume(d.ctx, d.http); err != nil {
		return err
	}
	if pin != "" {
		host, _, err := net.SplitHostPort(r.addr)
		if err != nil {
			return err
		}
		if err := prove(d.ctx, d.cfg, d.opt, host, pin); err != nil {
			return err
		}
	}
	r.proved = pin
	return nil
}

// present records a renderer that may be used, and its address.
func (d *Driver) present(r *renderer) {
	host, _, err := net.SplitHostPort(r.addr)
	if err != nil {
		return
	}
	news := false
	d.change(func() {
		if d.rend != r {
			news = true
			d.heard()
		}
		if d.host != host {
			d.logf("the television is now at another address")
		}
		d.rend, d.host = r, host
		d.offer()
	})
	if news {
		d.logf("UPnP answers")
		poke(d.wake)
	}
}

// absent forgets the renderer, and with it any address that was not configured.
func (d *Driver) absent() {
	gone := false
	d.change(func() {
		gone = d.rend != nil
		d.rend, d.host = nil, d.cfg.Host
		d.heard()
	})
	if gone {
		d.logf("UPnP does not answer")
	}
}

// find looks for our set by its device id anywhere on the local network.
func (d *Driver) find(udn, pin string) *renderer {
	if d.opt.search == nil {
		return nil
	}
	for _, loc := range d.opt.search(d.ctx) {
		if r, err := describe(d.ctx, d.http, loc); err == nil && r.udn == udn && d.accept(r, pin) == nil {
			return r
		}
	}
	return nil
}

// mqttLoop keeps the remote service connected whenever there is a pairing.
func (d *Driver) mqttLoop() {
	if d.cfg.Cert == "" || d.cfg.Key == "" {
		return // volume only
	}
	files := []string{filepath.Join(d.cfg.Dir, pairingFile), d.cfg.Cert, d.cfg.Key}
	var (
		fails, refusals int
		told            string
		renewAfter      time.Time
	)
	tell := func(err error) { // say each thing once, not every few seconds
		if s := err.Error(); s != told {
			told = s
			d.logf("remote service: %v", err)
		}
	}
	for d.ctx.Err() == nil {
		version := stamp(files...)
		p, err := loadPairing(d.cfg.Dir)
		if err != nil {
			d.change(func() { d.paired = false })
			tell(errors.New("not paired yet; run pair-tv"))
			d.untilChanged(files, version, false)
			continue
		}
		d.change(func() { d.paired = true })

		started := time.Now()
		err = d.session(p, files, version, &renewAfter)
		if d.ctx.Err() != nil {
			return
		}
		if err == nil { // a planned end: new tokens are due or the files changed
			fails, refusals = 0, 0
			continue
		}
		if time.Since(started) > d.opt.retryMax {
			fails, refusals = 0, 0
		}
		tell(err)
		var no refusedError
		switch {
		case errors.As(err, &no):
			if refusals++; refusals <= len(d.opt.refused) {
				d.waitWake(d.opt.refused[refusals-1])
				continue
			}
			tell(errors.New("the television no longer accepts this pairing; run pair-tv again"))
			d.untilChanged(files, version, true)
			refusals = 0
		case errors.Is(err, tv.ErrAway):
			d.waitWake(min(d.opt.retryMin<<min(fails, 10), d.opt.retryMax))
			fails++
		default: // a certificate problem: retrying cannot help
			d.untilChanged(files, version, true)
		}
	}
}

// session signs in and serves one connection. nil means it ended on purpose.
func (d *Driver) session(p pairing, files []string, version string, renewAfter *time.Time) error {
	d.mu.Lock()
	host := d.host
	d.mu.Unlock()
	now := d.opt.now()
	if p.renewDue(now) && now.After(*renewAfter) {
		*renewAfter = now.Add(time.Hour) // whatever happens, not again right away
		if err := renew(d.ctx, d.cfg, d.opt, host, &p); err == nil {
			d.logf("tokens renewed")
			version = stamp(files...)
		} else if errors.Is(err, tv.ErrAway) || errors.Is(err, errCertChanged) || errors.Is(err, errCertRefused) {
			*renewAfter = time.Time{}
			return err
		} else {
			d.logf("tokens not renewed: %v", err) // the old one may still do
		}
	}
	tlsc, err := tlsConfig(d.cfg.Cert, d.cfg.Key, p.CertSHA256, nil)
	if err != nil {
		return err
	}
	spec := d.opt.dialSpec(host, tlsc, p.ClientID, p.User, p.Access)
	spec.onMsg = d.message
	l, err := dial(d.ctx, spec)
	if errors.As(err, new(refusedError)) {
		// The access token may simply be too old. The refresh token lives longer.
		if renew(d.ctx, d.cfg, d.opt, host, &p) != nil {
			return err
		}
		d.logf("tokens renewed")
		version = stamp(files...)
		spec.pass = p.Access
		l, err = dial(d.ctx, spec)
	}
	if err != nil {
		return err
	}
	defer func() {
		d.change(func() { d.link, d.asleep = nil, false })
		l.close()
		poke(d.pollKick)
	}()

	const everyone = "/remoteapp/mobile/broadcast/"
	mine := "/remoteapp/mobile/" + p.ClientID + "/ui_service/data/"
	ctx, cancel := context.WithTimeout(d.ctx, d.opt.replyWait)
	denied, err := l.subscribe(ctx, []string{
		mine + "sourcelist", mine + "applist",
		everyone + "ui_service/state",
		everyone + "platform_service/actions/tvsleep",
		everyone + "platform_service/actions/sourceinsert",
		everyone + "ui_service/actions/applistverchange",
	})
	cancel()
	if err != nil {
		return err
	}
	if denied > 0 {
		d.logf("the television withholds %d of the topics asked for", denied)
	}
	d.change(func() { d.link, d.id = l, p.ClientID })
	d.logf("remote service connected")
	d.ask("sourcelist", "applist")

	tick := time.NewTicker(d.opt.poll)
	defer tick.Stop()
	for asks := 0; ; {
		select {
		case <-d.ctx.Done():
			return nil
		case <-l.done:
			return tv.ErrAway
		case <-tick.C:
			now := d.opt.now()
			if stamp(files...) != version || p.renewDue(now) && now.After(*renewAfter) {
				return nil
			}
			d.mu.Lock()
			missing := !d.asleep && (len(d.sources) == 0 || d.youtube == "")
			d.mu.Unlock()
			if missing && asks < 6 {
				asks++
				d.ask("sourcelist", "applist")
			}
		}
	}
}

// ask requests lists; the answers arrive in message.
func (d *Driver) ask(lists ...string) {
	d.mu.Lock()
	defer d.mu.Unlock()
	for _, what := range lists {
		if d.link != nil {
			d.link.publish(uiTopic(d.id, what), "")
		}
	}
}

// message handles what the set tells us. It runs on the link's reader.
func (d *Driver) message(topic string, payload []byte) {
	switch topic[strings.LastIndexByte(topic, '/')+1:] {
	case "sourcelist":
		if list := parseSources(payload); len(list) > 0 {
			d.change(func() { d.sources = list })
		}
	case "applist":
		if launch, ok := parseYouTube(payload); ok {
			d.change(func() { d.youtube = launch })
		}
		if d.cfg.LauncherApp != "" {
			if launch, ok := parseLaunch(payload, d.cfg.LauncherApp); ok {
				first := false
				d.change(func() {
					first = d.launch == "" && launch != ""
					d.launch = launch
				})
				if first { // the set has just told us where our app is: open it
					d.openLauncher("installed")
				}
			}
		}
	case "sourceinsert":
		d.ask("sourcelist")
	case "applistverchange":
		d.ask("applist")
	case "tvsleep":
		d.change(func() { d.asleep = true })
	case "state":
		var s struct {
			Type string `json:"statetype"`
		}
		if json.Unmarshal(payload, &s) == nil && s.Type != "" {
			// fake_sleep_0 is standby; fake_sleep_1 is already waking up.
			d.change(func() { d.asleep = s.Type == "fake_sleep_0" })
			// remote_launcher is the stock VIDAA home in the foreground: when we
			// are the launcher, that means our app was left, so open it again.
			if s.Type == homeState {
				d.openLauncher("VIDAA home detected")
			}
		}
	}
}

// homeState is the set's foreground state when its own home screen is showing.
const homeState = "remote_launcher"

// openLauncher opens our own app (cfg.LauncherApp) and keeps it foreground. It is
// used for the first launch and whenever the set falls back to its home screen.
// Repeated nudges within opt.relaunch are ignored so a burst does not spam the
// set. It does nothing unless the launcher feature is on and the app is known and
// the remote service is awake. Safe to call from the link's reader.
func (d *Driver) openLauncher(reason string) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.cfg.LauncherApp == "" || d.launch == "" || d.ready(false) != nil {
		return
	}
	if d.opt.relaunch > 0 && !d.relaunch.IsZero() && d.opt.now().Sub(d.relaunch) < d.opt.relaunch {
		return
	}
	d.relaunch = d.opt.now()
	d.logf("launcher: opening %q (%s)", d.cfg.LauncherApp, reason)
	d.send("ui_service", "launchapp", d.launch)
}

// logf keeps lines short: errors can quote what the other side sent, at any length.
func (d *Driver) logf(format string, args ...any) {
	d.cfg.Log.Printf("tv: %.400s", fmt.Sprintf(format, args...))
}

func (d *Driver) sleep(t time.Duration) {
	select {
	case <-d.ctx.Done():
	case <-time.After(t):
	}
}

// waitWake waits, but not longer than it takes the set to come back.
func (d *Driver) waitWake(t time.Duration) {
	select {
	case <-d.ctx.Done():
	case <-d.wake:
	case <-time.After(t):
	}
}

// untilChanged waits for a new pairing or certificate, or if orBack for the set to
// have been away and returned.
func (d *Driver) untilChanged(files []string, version string, orBack bool) {
	select {
	case <-d.wake: // an old signal
	default:
	}
	for d.ctx.Err() == nil && stamp(files...) == version {
		select {
		case <-d.ctx.Done():
		case <-d.wake:
			if orBack {
				return
			}
		case <-time.After(d.opt.poll):
		}
	}
}

func poke(c chan struct{}) {
	select {
	case c <- struct{}{}:
	default:
	}
}
