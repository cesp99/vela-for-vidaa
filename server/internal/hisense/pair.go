package hisense

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"vela/internal/tv"
)

var (
	errWrongPIN  = errors.New("hisense: the television did not accept those digits; run the pairing again for a new code")
	errPINClosed = errors.New("hisense: the television closed the code before it was entered (it waits about half a minute); run the pairing again")
)

// Pair runs the one-time pairing. The set shows four digits; pin asks for them.
func Pair(ctx context.Context, cfg Config, pin func() (string, error)) error {
	return pair(ctx, cfg, defaults(), pin)
}

type event struct{ topic, payload string }

func pair(ctx context.Context, cfg Config, opt options, pin func() (string, error)) error {
	if cfg.Host == "" {
		return errors.New("hisense: no television address given")
	}
	if cfg.Cert == "" || cfg.Key == "" {
		return errors.New("hisense: pairing needs a client certificate and its key (--tv-cert, --tv-key); see docs/HISENSE.md")
	}

	// What is already known about this set. A certificate pinned earlier stays pinned.
	var old pairing
	loadJSON(filepath.Join(cfg.Dir, pairingFile), &old)
	var fingerprint string
	tlsc, err := tlsConfig(cfg.Cert, cfg.Key, old.CertSHA256, &fingerprint)
	if err != nil {
		return err
	}

	// The login is made from the time, and it is the set's clock that counts. Its
	// description also says which generation of login it wants. Both are optional.
	now, modern := opt.now(), true
	if r, err := findRenderer(ctx, newHTTP(opt.httpWait), cfg.Host, opt.upnpPorts); err == nil {
		now = now.Add(r.clockSkew)
		modern = r.transport == 0 || r.transport >= modernFrom
	}
	identity, err := newIdentity()
	if err != nil {
		return err
	}
	p := pairing{ClientID: clientID(identity)}
	user, pass := firstLogin(modern, now.Unix())
	p.User = user

	events := make(chan event, 64)
	spec := opt.dialSpec(cfg.Host, tlsc, p.ClientID, p.User, pass)
	spec.onMsg = func(topic string, payload []byte) {
		select {
		case events <- event{topic[strings.LastIndexByte(topic, '/')+1:], string(payload)}:
		default:
		}
	}
	l, err := dial(ctx, spec)
	if err != nil {
		var no refusedError
		if errors.As(err, &no) {
			return fmt.Errorf("%w. Usual causes: the certificate is not the one from the current VIDAA app, "+
				"or the television's clock is wrong", err)
		}
		if errors.Is(err, errCertChanged) {
			return fmt.Errorf("%w. If the set was reset or updated and you trust it, delete %s and pair again",
				err, filepath.Join(cfg.Dir, pairingFile))
		}
		return err
	}
	defer l.close()

	mine := "/remoteapp/mobile/" + p.ClientID + "/"
	sub, cancel := context.WithTimeout(ctx, opt.replyWait)
	_, err = l.subscribe(sub, []string{
		mine + "ui_service/data/authentication",
		mine + "ui_service/data/authenticationcode",
		mine + "ui_service/data/authenticationcodeclose",
		mine + "ui_service/data/authenticationcodetoast",
		mine + "ui_service/data/vidaa_app_connect",
		mine + "platform_service/data/tokenissuance",
		mine + "platform_service/data/gettoken",
	})
	cancel()
	if err != nil {
		return err
	}

	// next waits for one of the named events. The set may send others in between.
	next := func(wait time.Duration, want ...string) (event, error) {
		t := time.NewTimer(wait)
		defer t.Stop()
		for {
			select {
			case e := <-events:
				for _, w := range want {
					if e.topic == w {
						return e, nil
					}
				}
			case <-t.C:
				return event{}, context.DeadlineExceeded
			case <-l.done:
				return event{}, fmt.Errorf("hisense: the connection to the television dropped: %w", tv.ErrAway)
			case <-ctx.Done():
				return event{}, ctx.Err()
			}
		}
	}

	// Ask once: asking again changes the code on the screen.
	l.publish(uiTopic(p.ClientID, "vidaa_app_connect"), `{"app_version":2,"connect_result":0,"device_type":"Mobile App"}`)
	e, err := next(opt.replyWait, "authentication", "authenticationcodetoast", "vidaa_app_connect")
	if err == nil && e.topic == "authenticationcodetoast" {
		return errors.New("hisense: the television is busy with another remote; close the VIDAA app on your phone and try again")
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return errors.New("hisense: the television showed no code. Close the VIDAA app on any phone, and check that " +
			"its smart services terms are accepted in the television's settings, then try again")
	}
	if err != nil {
		return err
	}

	type answer struct {
		pin string
		err error
	}
	typed := make(chan answer, 1)
	go func() { // may outlive us if it is waiting on a keyboard
		s, err := pin()
		typed <- answer{strings.TrimSpace(s), err}
	}()
	var code int
	for waiting := true; waiting; {
		select {
		case a := <-typed:
			if a.err != nil {
				return a.err
			}
			n, err := strconv.Atoi(a.pin)
			if err != nil || len(a.pin) != 4 || n < 0 {
				return errors.New("hisense: the code is four digits")
			}
			code, waiting = n, false
		case e := <-events:
			if e.topic == "authenticationcodeclose" {
				return errPINClosed
			}
		case <-l.done:
			return fmt.Errorf("hisense: the connection to the television dropped: %w", tv.ErrAway)
		case <-ctx.Done():
			return ctx.Err()
		}
	}

	l.publish(uiTopic(p.ClientID, "authenticationcode"), fmt.Sprintf(`{"authNum":%d}`, code))
	e, err = next(opt.replyWait, "authenticationcode", "authenticationcodeclose")
	switch {
	case errors.Is(err, context.DeadlineExceeded):
		return errors.New("hisense: the television did not react to the code; run the pairing again")
	case err != nil:
		return err
	case e.topic == "authenticationcodeclose":
		return errPINClosed
	}
	var res struct {
		Result looseInt `json:"result"`
	}
	if json.Unmarshal([]byte(e.payload), &res) != nil || res.Result != 1 {
		return errWrongPIN
	}

	l.publish(tokenTopic(p.ClientID), `{"refreshtoken":""}`)
	l.publish(uiTopic(p.ClientID, "authenticationcodeclose"), "")
	for {
		e, err = next(opt.replyWait, "tokenissuance", "gettoken")
		if errors.Is(err, context.DeadlineExceeded) {
			return errors.New("hisense: the code was accepted, but the television issued no token. " +
				"This firmware uses a scheme this driver does not know")
		}
		if err != nil {
			return err
		}
		if p.takeTokens(e.payload, opt.now()) {
			break
		}
	}
	p.CertSHA256 = fingerprint
	l.close()

	// Prove that the tokens open the door before calling it done.
	spec.pass, spec.onMsg = p.Access, func(string, []byte) {}
	check, err := dial(ctx, spec)
	if err != nil {
		return fmt.Errorf("hisense: paired, but signing in with the new token failed: %w", err)
	}
	check.close()
	return saveJSON(cfg.Dir, pairingFile, p)
}

// takeTokens reads a tokenissuance message into p.
func (p *pairing) takeTokens(payload string, now time.Time) bool {
	var t struct {
		Access      string   `json:"accesstoken"`
		AccessDays  looseInt `json:"accesstoken_duration_day"`
		Refresh     string   `json:"refreshtoken"`
		RefreshDays looseInt `json:"refreshtoken_duration_day"`
	}
	if json.Unmarshal([]byte(payload), &t) != nil || t.Access == "" {
		return false
	}
	p.Access, p.Issued = t.Access, now.Unix()
	p.AccessDays = max(int(t.AccessDays), 1)
	if t.Refresh != "" {
		p.Refresh, p.RefreshDays = t.Refresh, int(t.RefreshDays)
	}
	return true
}

// renew trades the refresh token for new tokens, over a short connection of its
// own, and stores them.
func renew(ctx context.Context, cfg Config, opt options, host string, p *pairing) error {
	if p.Refresh == "" {
		return errors.New("hisense: no refresh token")
	}
	tlsc, err := tlsConfig(cfg.Cert, cfg.Key, p.CertSHA256, nil)
	if err != nil {
		return err
	}
	got := make(chan string, 4)
	spec := opt.dialSpec(host, tlsc, p.ClientID, p.User, p.Refresh)
	spec.onMsg = func(_ string, payload []byte) {
		select {
		case got <- string(payload):
		default:
		}
	}
	l, err := dial(ctx, spec)
	if err != nil {
		return err
	}
	defer l.close()
	ctx, cancel := context.WithTimeout(ctx, opt.replyWait)
	defer cancel()
	mine := "/remoteapp/mobile/" + p.ClientID + "/platform_service/data/"
	if _, err := l.subscribe(ctx, []string{mine + "tokenissuance", mine + "gettoken"}); err != nil {
		return err
	}
	ask, _ := json.Marshal(map[string]string{"refreshtoken": p.Refresh})
	l.publish(tokenTopic(p.ClientID), string(ask))
	for {
		select {
		case payload := <-got:
			next := *p
			if !next.takeTokens(payload, opt.now()) {
				continue
			}
			// Someone may have paired again meanwhile; theirs wins.
			if cur, err := loadPairing(cfg.Dir); err == nil && cur.ClientID != p.ClientID {
				return errors.New("hisense: paired again elsewhere")
			}
			*p = next
			return saveJSON(cfg.Dir, pairingFile, next)
		case <-l.done:
			return tv.ErrAway
		case <-ctx.Done():
			return errors.New("hisense: the television did not renew the token")
		}
	}
}

func uiTopic(id, action string) string {
	return "/remoteapp/tv/ui_service/" + id + "/actions/" + action
}
func tokenTopic(id string) string { return "/remoteapp/tv/platform_service/" + id + "/data/gettoken" }

func (o options) hostPort(host string) string {
	return net.JoinHostPort(host, strconv.Itoa(o.mqttPort))
}

// looseInt reads a number the set may send as 1 or "1".
type looseInt int

func (n *looseInt) UnmarshalJSON(b []byte) error {
	v, err := strconv.Atoi(strings.Trim(string(b), `"`))
	if err != nil {
		v = 0
	}
	*n = looseInt(v)
	return nil
}
