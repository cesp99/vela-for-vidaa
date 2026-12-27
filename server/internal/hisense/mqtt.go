package hisense

import (
	"bufio"
	"context"
	"crypto/sha256"
	"crypto/tls"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net"
	"strings"
	"sync"
	"time"

	"vela/internal/tv"
)

// The part of MQTT 3.1.1 this service needs: CONNECT, SUBSCRIBE, PUBLISH at
// QoS 0 and PINGREQ, over TLS.

const (
	pktConnect    = 0x10
	pktConnack    = 0x20
	pktPublish    = 0x30
	pktSubscribe  = 0x82
	pktSuback     = 0x90
	pktPingreq    = 0xC0
	pktPingresp   = 0xD0
	pktDisconnect = 0xE0

	maxPacket = 4 << 20 // an app list with icons is the largest thing a set sends
)

var (
	errCertChanged = errors.New("hisense: the television presented a different certificate from the one seen at pairing; refusing to talk to it")
	errNeedCert    = errors.New("hisense: this television is paired, so --tv-cert and --tv-key are needed to recognise it, for volume too")
	errCertRefused = errors.New("hisense: the television refused our client certificate; see docs/HISENSE.md for which one it wants")
)

// refusedError is the set answering CONNECT with "no".
type refusedError struct{ code byte }

func (e refusedError) Error() string {
	return fmt.Sprintf("hisense: the television refused the login (code %d)", e.code)
}

// tlsConfig presents the client certificate and checks the set's own. The set
// signs for itself and names 127.0.0.1, so the usual checks cannot pass; instead
// its exact certificate is compared with the pinned one. With no pin yet, got
// receives the fingerprint to pin. Nothing is sent before this check.
func tlsConfig(certFile, keyFile, pin string, got *string) (*tls.Config, error) {
	pair, err := tls.LoadX509KeyPair(certFile, keyFile)
	if err != nil {
		return nil, fmt.Errorf("hisense: client certificate: %w", err)
	}
	return &tls.Config{
		MinVersion: tls.VersionTLS12,
		// Always offer it, even if the set's list of accepted issuers is odd.
		GetClientCertificate: func(*tls.CertificateRequestInfo) (*tls.Certificate, error) { return &pair, nil },
		InsecureSkipVerify:   true, // replaced by VerifyConnection
		VerifyConnection: func(cs tls.ConnectionState) error {
			if len(cs.PeerCertificates) == 0 {
				return errors.New("hisense: the television presented no certificate")
			}
			sum := sha256.Sum256(cs.PeerCertificates[0].Raw)
			fp := hex.EncodeToString(sum[:])
			if pin != "" && fp != pin {
				return errCertChanged
			}
			if got != nil {
				*got = fp
			}
			return nil
		},
	}, nil
}

// prove checks that the set with the pinned certificate is at this address. The
// handshake has to finish: anyone can show a certificate, only its owner can use it.
// Nothing is said beyond that, so the set shows no notice.
func prove(ctx context.Context, cfg Config, opt options, host, pin string) error {
	if cfg.Cert == "" || cfg.Key == "" {
		return errNeedCert
	}
	t, err := tlsConfig(cfg.Cert, cfg.Key, pin, nil)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, opt.dialWait)
	defer cancel()
	conn, err := (&tls.Dialer{Config: t}).DialContext(ctx, "tcp", opt.hostPort(host))
	if err != nil {
		return dialError(err)
	}
	return conn.Close()
}

// link is one live connection to the set's remote service.
type link struct {
	conn     net.Conn
	out      chan []byte
	nudge    chan struct{}
	pong     chan struct{}
	suback   chan []byte
	done     chan struct{}
	once     sync.Once
	wg       sync.WaitGroup
	onMsg    func(topic string, payload []byte)
	pingEach time.Duration
	pongWait time.Duration
	subID    uint16
}

type dialSpec struct {
	addr             string
	tls              *tls.Config
	id, user, pass   string
	wait, ping, pong time.Duration
	onMsg            func(topic string, payload []byte) // called in order; must not block
}

func dial(ctx context.Context, s dialSpec) (*link, error) {
	ctx, cancel := context.WithTimeout(ctx, s.wait)
	defer cancel()
	d := tls.Dialer{Config: s.tls}
	conn, err := d.DialContext(ctx, "tcp", s.addr)
	if err != nil {
		return nil, dialError(err)
	}
	stop := context.AfterFunc(ctx, func() { conn.Close() })
	defer stop()

	var p []byte
	p = appendString(p, "MQTT")
	p = append(p, 4, 0xC2) // 3.1.1; user name, password, clean session
	p = binary.BigEndian.AppendUint16(p, uint16(max(s.ping*3/time.Second, 10)))
	p = appendString(p, s.id)
	p = appendString(p, s.user)
	p = appendString(p, s.pass)
	br := bufio.NewReader(conn)
	kind, body := byte(0), []byte(nil)
	if _, err = conn.Write(packet(pktConnect, p)); err == nil {
		kind, body, err = readPacket(br)
	}
	if err != nil {
		conn.Close()
		return nil, dialError(err)
	}
	if kind != pktConnack || len(body) < 2 {
		conn.Close()
		return nil, errors.New("hisense: unexpected answer to the login")
	}
	if body[1] != 0 {
		conn.Close()
		return nil, refusedError{body[1]}
	}
	l := &link{
		conn: conn, onMsg: s.onMsg, pingEach: s.ping, pongWait: s.pong,
		out: make(chan []byte, 64), nudge: make(chan struct{}, 1), pong: make(chan struct{}, 1),
		suback: make(chan []byte, 1), done: make(chan struct{}),
	}
	l.wg.Add(2)
	go l.read(br)
	go l.write()
	return l, nil
}

// dialError sorts failures into "the certificate is wrong", which no retry will
// fix, and "the set is away".
func dialError(err error) error {
	var op *net.OpError
	switch {
	case errors.Is(err, errCertChanged):
		return errCertChanged
	case errors.As(err, &op) && op.Op == "remote error":
		// A TLS alert from the set, for example "unknown certificate authority".
		if strings.Contains(err.Error(), "certificate") || strings.Contains(err.Error(), "handshake failure") {
			return fmt.Errorf("%w (%v)", errCertRefused, op.Err)
		}
	}
	return fmt.Errorf("%w: %v", tv.ErrAway, err)
}

// close says goodbye and waits for both goroutines. Not to be called from onMsg.
func (l *link) close() {
	select {
	case <-l.done:
	default:
		l.conn.SetWriteDeadline(time.Now().Add(500 * time.Millisecond))
		l.conn.Write(packet(pktDisconnect, nil))
	}
	l.drop()
	l.wg.Wait()
}

func (l *link) drop() {
	l.once.Do(func() {
		close(l.done)
		l.conn.Close()
	})
}

// publish hands over one message and returns at once.
func (l *link) publish(topic, payload string) error {
	p := appendString(nil, topic)
	select {
	case <-l.done:
		return tv.ErrAway
	default:
	}
	select {
	case l.out <- packet(pktPublish, append(p, payload...)):
		return nil
	default:
		return tv.ErrAway // the set stopped reading
	}
}

// check asks for a sign of life now instead of at the next regular ping, so a set
// that vanished is noticed within seconds of the key press it swallowed.
func (l *link) check() {
	select {
	case l.nudge <- struct{}{}:
	default:
	}
}

// subscribe asks for exact topics (many sets refuse wildcards) and returns how
// many the set turned down. One caller at a time.
func (l *link) subscribe(ctx context.Context, topics []string) (refused int, err error) {
	l.subID++
	p := binary.BigEndian.AppendUint16(nil, l.subID)
	for _, t := range topics {
		p = append(appendString(p, t), 0)
	}
	select {
	case l.out <- packet(pktSubscribe, p):
	case <-l.done:
		return 0, tv.ErrAway
	}
	select {
	case body := <-l.suback:
		if len(body) > 2 {
			for _, code := range body[2:] {
				if code >= 0x80 {
					refused++
				}
			}
		}
		return refused, nil
	case <-l.done:
		return 0, tv.ErrAway
	case <-ctx.Done():
		return 0, tv.ErrAway
	}
}

func (l *link) write() {
	defer l.wg.Done()
	defer l.drop()
	tick := time.NewTicker(l.pingEach)
	defer tick.Stop()
	var overdue <-chan time.Time
	send := func(b []byte) bool {
		l.conn.SetWriteDeadline(time.Now().Add(l.pongWait))
		_, err := l.conn.Write(b)
		return err == nil
	}
	for {
		ping := false
		select {
		case <-l.done:
			return
		case b := <-l.out:
			if !send(b) {
				return
			}
		case <-tick.C:
			ping = true
		case <-l.nudge:
			ping = true
		case <-l.pong:
			overdue = nil
		case <-overdue:
			return
		}
		if ping && overdue == nil {
			if !send(packet(pktPingreq, nil)) {
				return
			}
			overdue = time.After(l.pongWait)
		}
	}
}

func (l *link) read(br *bufio.Reader) {
	defer l.wg.Done()
	defer l.drop()
	for {
		kind, body, err := readPacket(br)
		if err != nil {
			return
		}
		switch kind & 0xF0 {
		case pktPublish:
			topic, rest, ok := cutString(body)
			if !ok {
				return
			}
			if qos := kind >> 1 & 3; qos > 0 { // we only ever ask for QoS 0
				if len(rest) < 2 {
					return
				}
				rest = rest[2:]
			}
			l.onMsg(topic, rest)
		case pktSuback:
			select {
			case l.suback <- body:
			default:
			}
		case pktPingresp:
			select {
			case l.pong <- struct{}{}:
			default:
			}
		}
	}
}

func packet(kind byte, body []byte) []byte {
	p := append(make([]byte, 0, len(body)+5), kind)
	n := len(body)
	for {
		b := byte(n & 0x7F)
		n >>= 7
		if n > 0 {
			b |= 0x80
		}
		p = append(p, b)
		if n == 0 {
			return append(p, body...)
		}
	}
}

func readPacket(br *bufio.Reader) (kind byte, body []byte, err error) {
	if kind, err = br.ReadByte(); err != nil {
		return 0, nil, err
	}
	n, shift := 0, 0
	for {
		b, err := br.ReadByte()
		if err != nil {
			return 0, nil, err
		}
		n |= int(b&0x7F) << shift
		if b < 0x80 {
			break
		}
		if shift += 7; shift > 21 {
			return 0, nil, errors.New("hisense: malformed packet")
		}
	}
	if n > maxPacket {
		return 0, nil, errors.New("hisense: oversized packet")
	}
	body = make([]byte, n)
	_, err = io.ReadFull(br, body)
	return kind, body, err
}

func appendString(b []byte, s string) []byte {
	return append(binary.BigEndian.AppendUint16(b, uint16(len(s))), s...)
}

func cutString(b []byte) (s string, rest []byte, ok bool) {
	if len(b) < 2 {
		return "", nil, false
	}
	n := int(binary.BigEndian.Uint16(b))
	if len(b) < 2+n {
		return "", nil, false
	}
	return string(b[2 : 2+n]), b[2+n:], true
}
