package hisense

import (
	"bufio"
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"io"
	"log"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

// fakeTV is a television made of real sockets on 127.0.0.1: a TLS MQTT broker
// that wants a client certificate, a timed login, a PIN and tokens, and a UPnP
// renderer. The renderer behaves like a real 43A5FE, including that
// it swallows the first change. The broker checks what real sets are reported to
// check (the login vector is in the unit test).
type fakeTV struct {
	t        *testing.T
	ca       *x509.CertPool
	cert     tls.Certificate
	http     *httptest.Server
	mqttPort int
	skew     time.Duration // the set's clock is off by this much

	mu        sync.Mutex
	ln        net.Listener
	conns     map[*fakeConn]bool
	pin       string            // on screen; empty when no dialog is open
	allowed   map[string]string // client id -> user name at pairing
	access    string
	refresh   string
	serial    int
	logins    int // CONNECTs seen
	refusals  int
	got       []string // "topic-tail payload" of every command
	silent    bool     // stop answering anything, sockets stay open
	noPIN     bool
	volume    int
	muted     bool
	sets      int           // SetVolume requests
	swallow   int           // this many changes are accepted and do nothing
	lag       time.Duration // before each answer
	onSwallow func()        // called with mu held
	moves     []move        // volume changes that took
	deaf      bool          // swallow every change
	noUPnP    bool
	broken    bool   // describes itself, but volume calls fail
	control   string // the controlURL it claims
	udn       string
	transport int
	sources   string
}

type move struct {
	at time.Time
	to int
}

type fakeConn struct {
	net.Conn
	wmu  sync.Mutex
	id   string
	user string
	auth bool // signed in with an access token
	subs map[string]bool
}

const (
	appList = `[{"url":"netflix","name":"Netflix","urlType":37,"storeType":0,"appId":"1","isunInstalled":false},
		{"url":"youtube_kids","name":"YouTube Kids","urlType":37,"storeType":0,"appId":"38"},
		{"url":"youtube","name":"YouTube","urlType":37,"storeType":0,"appId":"3","from":""}]`
	// HDMI 1 is "4" here and "3" elsewhere; an owner may name HDMI 3 "TV".
	sourceList = `[{"sourceid":"0","sourcename":"TV","displayname":"TV Channels"},
		{"sourceid":"1","sourcename":"AV","displayname":"AV"},
		{"sourceid":"4","sourcename":"HDMI1","displayname":"HDMI 1"},
		{"sourceid":"5","sourcename":"HDMI2","displayname":"Console"},
		{"sourceid":"6","sourcename":"HDMI3","displayname":"TV"}]`
)

func newFakeTV(t *testing.T) (*fakeTV, Config, options) {
	t.Helper()
	dir := t.TempDir()
	caCert, caKey := makeCert(t, "RemoteCA", nil, nil)
	tvCert, tvKey := makeCert(t, "127.0.0.1", caCert, caKey)
	phCert, phKey := makeCert(t, "phone", caCert, caKey)
	pool := x509.NewCertPool()
	pool.AddCert(caCert)
	f := &fakeTV{
		t: t, ca: pool, cert: tls.Certificate{Certificate: [][]byte{tvCert.Raw}, PrivateKey: tvKey},
		conns: map[*fakeConn]bool{}, allowed: map[string]string{}, volume: 20,
		udn: "uuid:the-tv", transport: 3290, sources: sourceList, control: "/upnp/control/mingusrcr", swallow: 1,
	}
	f.http = httptest.NewServer(http.HandlerFunc(f.serveUPnP))
	f.listen()
	t.Cleanup(func() { f.off(); f.http.Close() })

	cfg := Config{
		Host: "127.0.0.1", Dir: filepath.Join(dir, "state"),
		Cert: writeCert(t, dir, "client", phCert, phKey), Key: filepath.Join(dir, "client.key"),
		Log: log.New(testLog{t}, "", 0),
	}
	_, port, _ := net.SplitHostPort(f.http.Listener.Addr().String())
	up, _ := strconv.Atoi(port)
	opt := options{
		mqttPort: f.mqttPort, upnpPorts: []int{up},
		dialWait: 2 * time.Second, httpWait: time.Second, replyWait: time.Second,
		ping: 100 * time.Millisecond, pong: 200 * time.Millisecond, poll: 30 * time.Millisecond,
		retryMin: 10 * time.Millisecond, retryMax: 50 * time.Millisecond,
		refused: []time.Duration{20 * time.Millisecond, 20 * time.Millisecond},
		step:    15 * time.Millisecond, recheck: 50 * time.Millisecond,
		look: 5 * time.Millisecond, again: 30 * time.Millisecond,
		patience: 100 * time.Millisecond, rest: 150 * time.Millisecond, stale: time.Second,
		now: time.Now, // search stays nil: tests never look at the network
	}
	return f, cfg, opt
}

type testLog struct{ t *testing.T }

func (l testLog) Write(b []byte) (int, error) { l.t.Logf("%s", bytes.TrimSpace(b)); return len(b), nil }

func makeCert(t *testing.T, name string, parent *x509.Certificate, parentKey *ecdsa.PrivateKey) (*x509.Certificate, *ecdsa.PrivateKey) {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	serial, _ := rand.Int(rand.Reader, big.NewInt(1<<60))
	tpl := &x509.Certificate{
		SerialNumber: serial, Subject: pkix.Name{CommonName: name},
		NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(24 * time.Hour),
		IsCA: parent == nil, BasicConstraintsValid: true,
		KeyUsage:    x509.KeyUsageDigitalSignature | x509.KeyUsageCertSign,
		ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth, x509.ExtKeyUsageServerAuth},
	}
	if parent == nil {
		parent, parentKey = tpl, key
	}
	der, err := x509.CreateCertificate(rand.Reader, tpl, parent, &key.PublicKey, parentKey)
	if err != nil {
		t.Fatal(err)
	}
	c, err := x509.ParseCertificate(der)
	if err != nil {
		t.Fatal(err)
	}
	return c, key
}

func writeCert(t *testing.T, dir, name string, c *x509.Certificate, k *ecdsa.PrivateKey) string {
	t.Helper()
	der, err := x509.MarshalPKCS8PrivateKey(k)
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, name+".pem")
	os.WriteFile(path, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: c.Raw}), 0o600)
	os.WriteFile(filepath.Join(dir, name+".key"), pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der}), 0o600)
	return path
}

// ---- power ----

func (f *fakeTV) listen() {
	f.mu.Lock()
	cert := f.cert
	addr := "127.0.0.1:" + strconv.Itoa(f.mqttPort)
	f.mu.Unlock()
	ln, err := tls.Listen("tcp", addr, &tls.Config{
		Certificates: []tls.Certificate{cert}, ClientAuth: tls.RequireAndVerifyClientCert, ClientCAs: f.ca,
		MaxVersion: tls.VersionTLS12,
	})
	if err != nil {
		f.t.Fatal(err)
	}
	f.mu.Lock()
	f.ln, f.mqttPort = ln, ln.Addr().(*net.TCPAddr).Port
	f.mu.Unlock()
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go f.serveMQTT(c)
		}
	}()
}

// off: both services vanish.
func (f *fakeTV) off() {
	f.mu.Lock()
	f.ln.Close()
	f.noUPnP = true
	for c := range f.conns {
		c.Close()
	}
	f.mu.Unlock()
}

func (f *fakeTV) on() {
	f.mu.Lock()
	f.noUPnP, f.silent = false, false
	f.mu.Unlock()
	f.listen()
}

// ---- MQTT ----

func (f *fakeTV) serveMQTT(nc net.Conn) {
	defer nc.Close()
	c := &fakeConn{Conn: nc, subs: map[string]bool{}}
	br := bufio.NewReader(nc)
	kind, body, err := readPacket(br)
	if err != nil || kind != pktConnect {
		return
	}
	proto, rest, _ := cutString(body)
	if proto != "MQTT" || rest[0] != 4 || rest[1] != 0xC2 {
		f.t.Errorf("bad CONNECT header %q %v", proto, rest[:2])
		return
	}
	id, rest, _ := cutString(rest[4:])
	user, rest, _ := cutString(rest)
	pass, _, _ := cutString(rest)
	code := f.login(c, id, user, pass)
	c.write(pktConnack, []byte{0, code})
	if code != 0 {
		return
	}
	f.mu.Lock()
	for other := range f.conns { // same name: the newcomer wins
		if other.id == id {
			other.Close()
		}
	}
	c.id = id
	f.conns[c] = true
	f.mu.Unlock()
	defer func() { f.mu.Lock(); delete(f.conns, c); f.mu.Unlock() }()

	for {
		kind, body, err := readPacket(br)
		if err != nil {
			return
		}
		f.mu.Lock()
		silent := f.silent
		f.mu.Unlock()
		if silent {
			continue
		}
		switch kind {
		case pktSubscribe:
			ack := append([]byte{}, body[:2]...)
			for rest := body[2:]; len(rest) > 0; {
				var topic string
				topic, rest, _ = cutString(rest)
				rest = rest[1:]
				if strings.ContainsAny(topic, "#+") {
					ack = append(ack, 0x80)
					continue
				}
				f.mu.Lock()
				c.subs[topic] = true
				f.mu.Unlock()
				ack = append(ack, 0)
			}
			c.write(pktSuback, ack)
		case pktPingreq:
			c.write(pktPingresp, nil)
		case pktPublish:
			topic, payload, _ := cutString(body)
			f.command(c, topic, string(payload))
		case pktDisconnect:
			return
		}
	}
}

func (f *fakeTV) login(c *fakeConn, id, user, pass string) byte {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.logins++
	c.user = user
	no := func() byte { f.refusals++; return 5 }
	name, _, ok := strings.Cut(id, "$")
	if !ok || id != clientID(name) || strings.Count(name, ":") != 5 {
		return 2
	}
	if was, known := f.allowed[id]; known && user == was && pass != "" && (pass == f.access || pass == f.refresh) {
		c.auth = pass == f.access
		return 0
	}
	// A timed login, by the set's own clock, two minutes either way.
	masked, err := strconv.ParseInt(strings.TrimPrefix(user, "his$"), 10, 64)
	if err != nil {
		return no()
	}
	at := masked ^ timeMask
	if d := at - time.Now().Add(f.skew).Unix(); d < -120 || d > 120 {
		return no()
	}
	if _, want := firstLogin(true, at); want != pass {
		return no()
	}
	return 0
}

func (f *fakeTV) command(c *fakeConn, topic, payload string) {
	parts := strings.Split(topic, "/") // "", remoteapp, tv, service, client, actions|data, name
	if len(parts) != 7 || parts[4] != c.id {
		f.t.Errorf("bad topic %q", topic)
		return
	}
	name := parts[6]
	mine := "/remoteapp/mobile/" + c.id + "/"
	f.mu.Lock()
	f.got = append(f.got, strings.TrimSpace(name+" "+payload))
	pin, user := f.pin, f.allowed[c.id]
	f.mu.Unlock()

	switch name {
	case "vidaa_app_connect":
		f.mu.Lock()
		silent := f.noPIN
		if !silent {
			f.pin = "0427"
		}
		f.mu.Unlock()
		if !silent {
			f.send(mine+"ui_service/data/authentication", "")
		}
	case "authenticationcode":
		var a struct {
			Num json.Number `json:"authNum"`
		}
		json.Unmarshal([]byte(payload), &a)
		want, _ := strconv.Atoi(pin)
		if pin == "" || a.Num.String() != strconv.Itoa(want) || strings.Contains(payload, `:"`) {
			f.send(mine+"ui_service/data/authenticationcode", `{"result":100,"info":"illegal authNum!!"}`)
			return
		}
		f.mu.Lock()
		f.pin, f.allowed[c.id] = "", c.user
		f.mu.Unlock()
		f.send(mine+"ui_service/data/authenticationcode", `{"result":1,"info":""}`)
	case "gettoken":
		var a struct {
			Refresh string `json:"refreshtoken"`
		}
		json.Unmarshal([]byte(payload), &a)
		f.mu.Lock()
		if user == "" || a.Refresh != "" && a.Refresh != f.refresh {
			f.mu.Unlock()
			return
		}
		f.serial++
		f.access, f.refresh = fmt.Sprintf("access-%d", f.serial), fmt.Sprintf("refresh-%d", f.serial)
		answer := fmt.Sprintf(`{"accesstoken":%q,"accesstoken_duration_day":2,"refreshtoken":%q,"refreshtoken_duration_day":"30"}`, f.access, f.refresh)
		f.mu.Unlock()
		f.send(mine+"platform_service/data/tokenissuance", answer)
	case "sourcelist":
		f.mu.Lock()
		s := f.sources
		f.mu.Unlock()
		f.send(mine+"ui_service/data/sourcelist", s)
	case "applist":
		f.send(mine+"ui_service/data/applist", appList)
	}
}

// send publishes to whoever subscribed to exactly this topic.
func (f *fakeTV) send(topic, payload string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	for c := range f.conns {
		if c.subs[topic] {
			c.write(pktPublish, append(appendString(nil, topic), payload...))
		}
	}
}

func (c *fakeConn) write(kind byte, body []byte) {
	c.wmu.Lock()
	defer c.wmu.Unlock()
	c.SetWriteDeadline(time.Now().Add(time.Second))
	c.Write(packet(kind, body))
}

// ---- UPnP ----

func (f *fakeTV) serveUPnP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	lag := f.lag
	f.mu.Unlock()
	time.Sleep(lag)
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.noUPnP {
		panic(http.ErrAbortHandler)
	}
	if r.Method == http.MethodGet && r.URL.Path == descriptionPath {
		w.Header().Set("Date", time.Now().Add(f.skew).UTC().Format(http.TimeFormat))
		fmt.Fprintf(w, `<?xml version="1.0"?><root xmlns="urn:schemas-upnp-org:device-1-0"><device>
<deviceType>urn:schemas-upnp-org:device:MediaRenderer:1</deviceType><manufacturer>SmartTV</manufacturer>
<modelName>Renderer</modelName><UDN>%s</UDN>
<modelDescription>#CAP#
mac=020000000001
macWifi=020000000001
macEthernet=020000000002
ip=127.0.0.1
region=0
transport_protocol=%d
platform=1
voice=2
brand=his
vidaa_support=1
</modelDescription><serviceList>
<service><serviceType>urn:schemas-upnp-org:service:AVTransport:1</serviceType><controlURL>/upnp/control/avt</controlURL></service>
<service><serviceType>urn:schemas-upnp-org:service:RenderingControl:1</serviceType><SCPDURL>/MediaServer/rc.xml</SCPDURL><controlURL>%s</controlURL></service>
</serviceList></device></root>`, f.udn, f.transport, f.control)
		return
	}
	body, _ := io.ReadAll(r.Body)
	const svc = "urn:schemas-upnp-org:service:RenderingControl:1"
	action := strings.TrimPrefix(strings.Trim(r.Header.Get("SOAPACTION"), `"`), svc+"#")
	if f.broken || r.URL.Path != "/upnp/control/mingusrcr" || !bytes.Contains(body, []byte("<Channel>Master</Channel>")) {
		w.WriteHeader(500)
		return
	}
	out := ""
	took := true
	if strings.HasPrefix(action, "Set") && (f.deaf || f.swallow > 0) {
		took = false
		f.swallow = max(f.swallow-1, 0)
		if f.onSwallow != nil {
			f.onSwallow()
		}
	}
	switch action {
	case "GetVolume":
		out = fmt.Sprintf("<CurrentVolume>%d</CurrentVolume>", f.volume)
	case "SetVolume":
		f.sets++
		if took {
			f.volume, _ = strconv.Atoi(xmlText(body, "DesiredVolume"))
			f.moves = append(f.moves, move{time.Now(), f.volume})
		}
	case "GetMute":
		out = map[bool]string{true: "<CurrentMute>1</CurrentMute>", false: "<CurrentMute>0</CurrentMute>"}[f.muted]
	case "SetMute":
		if took {
			f.muted = xmlText(body, "DesiredMute") == "1"
		}
	default:
		w.WriteHeader(500)
		return
	}
	fmt.Fprintf(w, `<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><u:%sResponse xmlns:u="%s">%s</u:%sResponse></s:Body></s:Envelope>`,
		action, svc, out, action)
}

// newImpostor is a renderer at another address that repeats the television's id.
func newImpostor(t *testing.T, udn string) (*fakeTV, string) {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.3:0")
	if err != nil {
		t.Skip("no second loopback address here")
	}
	f := &fakeTV{t: t, udn: udn, transport: 3290, volume: 50, control: "/upnp/control/mingusrcr"}
	s := httptest.NewUnstartedServer(http.HandlerFunc(f.serveUPnP))
	s.Listener.Close()
	s.Listener = ln
	s.Start()
	t.Cleanup(s.Close)
	return f, s.URL + descriptionPath
}

// ---- helpers ----

func (f *fakeTV) with(fn func()) { f.mu.Lock(); defer f.mu.Unlock(); fn() }

func (f *fakeTV) commands(name string) (out []string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	for _, g := range f.got {
		if k, v, _ := strings.Cut(g, " "); k == name {
			out = append(out, v)
		}
	}
	return out
}

func (f *fakeTV) pair(cfg Config, opt options, digits string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	return pair(ctx, cfg, opt, func() (string, error) { return digits, nil })
}

func eventually(t *testing.T, what string, ok func() bool) {
	t.Helper()
	for end := time.Now().Add(4 * time.Second); time.Now().Before(end); time.Sleep(3 * time.Millisecond) {
		if ok() {
			return
		}
	}
	t.Fatalf("never happened: %s", what)
}
