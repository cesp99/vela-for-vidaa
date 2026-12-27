package hisense

import (
	"bytes"
	"context"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
	"time"
)

const (
	descriptionPath = "/MediaServer/rendererdevicedesc.xml"
	renderingPrefix = "urn:schemas-upnp-org:service:RenderingControl:"
	ssdpGroup       = "239.255.255.250:1900"
)

// renderer is the set as a UPnP media player: the one service that needs no pairing.
type renderer struct {
	addr      string // host:port, always from an address we chose or that answered us
	home      bool   // found at the configured address
	proved    string // the pinned certificate seen at this address, if there is one
	control   string // path of RenderingControl; empty if it has none
	service   string
	udn       string
	transport int           // transport_protocol, 0 if not stated
	clockSkew time.Duration // the set's clock minus ours
}

type xmlDevice struct {
	UDN         string `xml:"UDN"`
	Description string `xml:"modelDescription"`
	Services    []struct {
		Type    string `xml:"serviceType"`
		Control string `xml:"controlURL"`
	} `xml:"serviceList>service"`
	Devices []xmlDevice `xml:"deviceList>device"`
}

func newHTTP(wait time.Duration) *http.Client {
	return &http.Client{
		Timeout: wait,
		// The television is always spoken to directly: no proxy, no redirects.
		Transport: &http.Transport{DisableKeepAlives: true},
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
}

// findRenderer looks at the addresses these sets are known to use.
func findRenderer(ctx context.Context, hc *http.Client, host string, ports []int) (*renderer, error) {
	var last error
	for _, port := range ports {
		r, err := describe(ctx, hc, "http://"+net.JoinHostPort(host, strconv.Itoa(port))+descriptionPath)
		if err == nil {
			return r, nil
		}
		last = err
	}
	return nil, last
}

func describe(ctx context.Context, hc *http.Client, location string) (*renderer, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, location, nil)
	if err != nil {
		return nil, err
	}
	res, err := hc.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("description: HTTP %d", res.StatusCode)
	}
	var doc struct {
		Device xmlDevice `xml:"device"`
	}
	if err := decodeXML(io.LimitReader(res.Body, 256<<10), &doc); err != nil {
		return nil, err
	}
	r := &renderer{addr: req.URL.Host, udn: strings.TrimSpace(doc.Device.UDN)}
	if t, err := http.ParseTime(res.Header.Get("Date")); err == nil {
		r.clockSkew = time.Until(t).Round(time.Second)
	}
	// modelDescription carries lines like transport_protocol=3290.
	for _, f := range strings.Fields(doc.Device.Description) {
		if v, ok := strings.CutPrefix(f, "transport_protocol="); ok {
			r.transport, _ = strconv.Atoi(v)
		}
	}
	r.takeService(doc.Device, req.URL)
	return r, nil
}

func (r *renderer) takeService(d xmlDevice, base *url.URL) {
	for _, s := range d.Services {
		typ := strings.TrimSpace(s.Type)
		version, ok := strings.CutPrefix(typ, renderingPrefix)
		if n, err := strconv.Atoi(version); r.control != "" || !ok || err != nil || n < 1 {
			continue // the type goes into our requests, so it has to be exactly this
		}
		if u, err := base.Parse(strings.TrimSpace(s.Control)); err == nil {
			if path, ok := plainPath(u); ok {
				r.control, r.service = path, typ
			}
		}
	}
	for _, sub := range d.Devices {
		r.takeService(sub, base)
	}
}

// plainPath is the only part of an address in the set's answers that is used: the
// escaped path, starting with "/". Scheme, user, host, query and fragment are the
// set's claims about where to go, and it does not get to say that.
func plainPath(u *url.URL) (string, bool) {
	p := u.EscapedPath()
	return p, u.Opaque == "" && strings.HasPrefix(p, "/")
}

// call performs one RenderingControl action and returns the named answer.
func (r *renderer) call(ctx context.Context, hc *http.Client, action, args, answer string) (string, error) {
	if r.control == "" {
		return "", errors.New("the renderer has no volume control")
	}
	body := `<?xml version="1.0" encoding="utf-8"?>` +
		`<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body>` +
		`<u:` + action + ` xmlns:u="` + r.service + `"><InstanceID>0</InstanceID><Channel>Master</Channel>` + args +
		`</u:` + action + `></s:Body></s:Envelope>`
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, "http://"+r.addr+r.control, strings.NewReader(body))
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", `text/xml; charset="utf-8"`)
	req.Header["SOAPACTION"] = []string{`"` + r.service + "#" + action + `"`} // some renderers mind the capitals
	res, err := hc.Do(req)
	if err != nil {
		return "", err
	}
	defer res.Body.Close()
	b, err := io.ReadAll(io.LimitReader(res.Body, 64<<10))
	if err != nil {
		return "", err
	}
	if res.StatusCode != http.StatusOK {
		return "", fmt.Errorf("%s: HTTP %d, UPnP error %.40q", action, res.StatusCode, xmlText(b, "errorCode"))
	}
	return xmlText(b, answer), nil
}

func (r *renderer) volume(ctx context.Context, hc *http.Client) (int, error) {
	s, err := r.call(ctx, hc, "GetVolume", "", "CurrentVolume")
	if err != nil {
		return 0, err
	}
	v, err := strconv.Atoi(s)
	if err != nil {
		return 0, fmt.Errorf("GetVolume: %.40q is not a number", s)
	}
	return v, nil
}

func (r *renderer) setVolume(ctx context.Context, hc *http.Client, v int) error {
	_, err := r.call(ctx, hc, "SetVolume", "<DesiredVolume>"+strconv.Itoa(v)+"</DesiredVolume>", "")
	return err
}

// muted returns 1 or 0.
func (r *renderer) muted(ctx context.Context, hc *http.Client) (int, error) {
	s, err := r.call(ctx, hc, "GetMute", "", "CurrentMute")
	switch strings.ToLower(s) {
	case "1", "true", "yes":
		return 1, err
	case "0", "false", "no":
		return 0, err
	}
	if err == nil {
		err = errors.New("GetMute: no usable answer")
	}
	return 0, err
}

func (r *renderer) setMute(ctx context.Context, hc *http.Client, v int) error {
	_, err := r.call(ctx, hc, "SetMute", "<DesiredMute>"+strconv.Itoa(v)+"</DesiredMute>", "")
	return err
}

func decodeXML(rd io.Reader, v any) error {
	d := xml.NewDecoder(rd)
	d.Strict = false
	d.CharsetReader = func(_ string, in io.Reader) (io.Reader, error) { return in, nil }
	return d.Decode(v)
}

// xmlText returns the text of the first element with this local name.
func xmlText(b []byte, name string) string {
	d := xml.NewDecoder(bytes.NewReader(b))
	d.Strict = false
	d.CharsetReader = func(_ string, in io.Reader) (io.Reader, error) { return in, nil }
	for {
		t, err := d.Token()
		if err != nil {
			return ""
		}
		if s, ok := t.(xml.StartElement); ok && s.Name.Local == name {
			var text string
			if d.DecodeElement(&text, &s) != nil {
				return ""
			}
			return strings.TrimSpace(text)
		}
	}
}

// atHome: where our television can be, this machine included.
func atHome(a netip.Addr) bool {
	return a.IsPrivate() || a.IsLinkLocalUnicast() || a.IsLoopback()
}

// ssdpSearch asks the network which media renderers there are and returns where
// each describes itself. Used only to find our set again under a new address.
func ssdpSearch(ctx context.Context, group string, wait time.Duration) []string {
	to, err := net.ResolveUDPAddr("udp4", group)
	if err != nil {
		return nil
	}
	c, err := net.ListenUDP("udp4", nil)
	if err != nil {
		return nil
	}
	defer c.Close()
	defer context.AfterFunc(ctx, func() { c.Close() })()
	msg := "M-SEARCH * HTTP/1.1\r\nHOST: " + ssdpGroup + "\r\nMAN: \"ssdp:discover\"\r\nMX: 1\r\n" +
		"ST: urn:schemas-upnp-org:device:MediaRenderer:1\r\n\r\n"
	for range 2 {
		c.WriteToUDP([]byte(msg), to)
	}
	c.SetReadDeadline(time.Now().Add(wait))
	var found []string
	known := map[string]bool{}
	buf := make([]byte, 4096)
	for len(found) < 32 {
		n, from, err := c.ReadFromUDP(buf)
		if err != nil {
			break
		}
		if !atHome(from.AddrPort().Addr().Unmap()) {
			continue
		}
		for line := range strings.SplitSeq(string(buf[:n]), "\r\n") {
			k, v, _ := strings.Cut(line, ":")
			if !strings.EqualFold(strings.TrimSpace(k), "LOCATION") {
				continue
			}
			u, err := url.Parse(strings.TrimSpace(v))
			if err != nil || u.Scheme != "http" || u.Hostname() != from.IP.String() {
				continue // a device may only speak for itself
			}
			path, ok := plainPath(u)
			port := u.Port()
			if port == "" {
				port = "80"
			}
			loc := "http://" + net.JoinHostPort(from.IP.String(), port) + path
			if ok && !known[loc] {
				known[loc] = true
				found = append(found, loc)
			}
		}
	}
	return found
}
