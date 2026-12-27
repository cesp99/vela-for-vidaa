// Package web is the HTTP side: the two pages, signing in, and the doors to
// the hub. The rules it enforces are under Security in docs/REMOTE.md.
package web

import (
	"context"
	"encoding/json"
	"errors"
	"io/fs"
	"log"
	"math"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/coder/websocket"

	"vela/internal/auth"
	"vela/internal/hub"
)

const (
	cookieName = "vela"
	maxBody    = 4 << 10
)

type Options struct {
	Name    string
	Screens []netip.Addr
	Pages   fs.FS
	Auth    *auth.Auth
	Hub     *hub.Hub
	Log     *log.Logger
}

type Server struct {
	name    string
	screens []netip.Addr
	pages   fs.FS
	auth    *auth.Auth
	hub     *hub.Hub
	log     *log.Logger
	http    *http.Server
}

func New(o Options) *Server {
	s := &Server{name: o.Name, screens: o.Screens, pages: o.Pages, auth: o.Auth, hub: o.Hub, log: o.Log}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /{$}", s.root)
	mux.HandleFunc("GET /remote", func(w http.ResponseWriter, r *http.Request) { s.page(w, r, "remote.html") })
	// Names in assets carry a hash. The icon and manifest for a phone's home
	// screen, in remote, do not.
	mux.HandleFunc("GET /assets/{name}", s.files("assets", "public, max-age=31536000, immutable"))
	mux.HandleFunc("GET /remote/{name}", s.files("remote", "public, max-age=86400"))
	mux.HandleFunc("GET /api/session", s.session)
	mux.HandleFunc("POST /api/setup", s.setup)
	mux.HandleFunc("POST /api/login", s.login)
	mux.HandleFunc("POST /api/logout", s.logout)
	mux.HandleFunc("GET /ws/phone", s.phone)
	mux.HandleFunc("GET /ws/tv", s.tv)
	s.http = &http.Server{
		Handler:           s.check(mux),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       10 * time.Second,
		WriteTimeout:      time.Minute,
		IdleTimeout:       time.Minute,
		MaxHeaderBytes:    8 << 10,
		ErrorLog:          o.Log,
		ConnState:         upgraded,
	}
	return s
}

func (s *Server) Serve(l net.Listener) error {
	err := s.http.Serve(guard(l))
	if errors.Is(err, http.ErrServerClosed) {
		return nil
	}
	return err
}

func (s *Server) Shutdown(ctx context.Context) error { return s.http.Shutdown(ctx) }

// check applies the rules that hold for every request.
func (s *Server) check(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("Content-Security-Policy", nothing)
		h.Set("Vela", "1") // how the launcher knows there is a server to talk to
		h.Set("Cache-Control", "no-store")
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("X-Frame-Options", "DENY")
		h.Set("Referrer-Policy", "same-origin")
		h.Set("Cross-Origin-Resource-Policy", "same-origin")
		// A .local name can be answered by any device on the network, which could
		// then point it here. That is harmless for a phone, whose cookie stays
		// behind, but the TV's socket is opened on its word alone.
		if !hostOK(r.Host, r.URL.Path != "/ws/tv") {
			http.Error(w, "Open this by its address.", http.StatusForbidden)
			return
		}
		// Browsers always say where a POST or a WebSocket comes from, so one
		// that does not say is refused too.
		ws := strings.HasPrefix(r.URL.Path, "/ws/")
		if (ws || r.Method != http.MethodGet && r.Method != http.MethodHead) && !sameOrigin(r) {
			http.Error(w, "Not from another page.", http.StatusForbidden)
			return
		}
		next.ServeHTTP(w, r)
	})
}

var (
	localName = regexp.MustCompile(`^[a-z0-9]([a-z0-9.-]*[a-z0-9])?\.local$`)
	portOnly  = regexp.MustCompile(`^[0-9]{1,5}$`)
)

// hostOK accepts an IP address, localhost or, if names are allowed, a .local
// one, with or without a port. No page on the internet can have such a name, so
// none can pose as us.
func hostOK(host string, names bool) bool {
	name := host
	if h, port, err := net.SplitHostPort(host); err == nil {
		if !portOnly.MatchString(port) {
			return false
		}
		name = h
	} else if n := len(host); n > 2 && host[0] == '[' && host[n-1] == ']' {
		name = host[1 : n-1]
	}
	if a, err := netip.ParseAddr(name); err == nil {
		return a.Zone() == ""
	}
	name = strings.ToLower(name)
	return name == "localhost" || names && localName.MatchString(name)
}

func sameOrigin(r *http.Request) bool {
	o, err := url.Parse(r.Header.Get("Origin"))
	return err == nil && (o.Scheme == "http" || o.Scheme == "https") && strings.EqualFold(o.Host, r.Host)
}

// isScreen: the TV's own browser, or an address named with --screen. When a
// machine connects to itself both ends have the same address, whichever it is.
func (s *Server) isScreen(r *http.Request) bool {
	from := addrOf(r.RemoteAddr)
	if from.IsLoopback() || slices.Contains(s.screens, from) {
		return true
	}
	local, _ := r.Context().Value(http.LocalAddrContextKey).(net.Addr)
	return local != nil && from.IsValid() && from == addrOf(local.String())
}

func (s *Server) root(w http.ResponseWriter, r *http.Request) {
	if s.isScreen(r) {
		s.page(w, r, "index.html")
		return
	}
	http.Redirect(w, r, "/remote", http.StatusFound) // the browser keeps the code after #
}

// who finds the session of a request. Cookies ignore ports, so another program
// on the same address may have set one with our name: every one gets a try.
func (s *Server) who(r *http.Request) (token, id string, ok bool) {
	from := addrOf(r.RemoteAddr)
	for _, c := range r.CookiesNamed(cookieName) {
		if id, ok := s.auth.Session(from, c.Value); ok {
			return c.Value, id, true
		}
	}
	return "", "", false
}

func setCookie(w http.ResponseWriter, value string, life time.Duration) {
	c := &http.Cookie{Name: cookieName, Value: value, Path: "/", HttpOnly: true, SameSite: http.SameSiteStrictMode, MaxAge: int(life / time.Second)}
	if value == "" {
		c.MaxAge = -1
	}
	http.SetCookie(w, c)
}

func (s *Server) session(w http.ResponseWriter, r *http.Request) {
	token, _, in := s.who(r)
	if in {
		setCookie(w, token, auth.SessionLife) // 180 days from the last use, not the first
	}
	reply(w, http.StatusOK, map[string]any{"signedIn": in, "needsSetup": s.auth.NeedsSetup(), "name": s.name})
}

func (s *Server) setup(w http.ResponseWriter, r *http.Request) {
	var b struct{ Code, Password string }
	if !body(w, r, &b) {
		return
	}
	t, err := s.auth.Setup(addrOf(r.RemoteAddr), b.Code, b.Password, phoneName(r.UserAgent()))
	s.signedIn(w, r, t, err)
}

func (s *Server) login(w http.ResponseWriter, r *http.Request) {
	var b struct{ Password string }
	if !body(w, r, &b) {
		return
	}
	t, err := s.auth.Login(addrOf(r.RemoteAddr), b.Password, phoneName(r.UserAgent()))
	s.signedIn(w, r, t, err)
}

func (s *Server) signedIn(w http.ResponseWriter, r *http.Request, t string, err error) {
	defer s.hub.Refresh() // a new phone, or a new code after wrong guesses
	var locked auth.Locked
	switch {
	case err == nil:
		if _, id, ok := s.who(r); ok {
			s.auth.Forget(id) // the same phone again: do not list it twice
		}
		setCookie(w, t, auth.SessionLife)
		w.WriteHeader(http.StatusNoContent)
	case errors.As(err, &locked):
		sec := int(math.Ceil(locked.Retry.Seconds()))
		w.Header().Set("Retry-After", strconv.Itoa(sec))
		reply(w, http.StatusTooManyRequests, map[string]int{"retry": sec})
	case errors.Is(err, auth.ErrWrong):
		w.WriteHeader(http.StatusForbidden)
	case errors.Is(err, auth.ErrSetUp), errors.Is(err, auth.ErrNotSetUp):
		w.WriteHeader(http.StatusConflict)
	case errors.Is(err, auth.ErrWeak):
		w.WriteHeader(http.StatusUnprocessableEntity)
	default:
		s.log.Printf("could not save: %v", err)
		w.WriteHeader(http.StatusInternalServerError)
	}
}

func (s *Server) logout(w http.ResponseWriter, r *http.Request) {
	for _, id, ok := s.who(r); ok; _, id, ok = s.who(r) {
		s.auth.Forget(id)
	}
	s.hub.Refresh()
	setCookie(w, "", 0)
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) phone(w http.ResponseWriter, r *http.Request) {
	_, id, ok := s.who(r)
	if !ok {
		http.Error(w, "Not signed in.", http.StatusUnauthorized)
		return
	}
	if c, err := websocket.Accept(w, r, nil); err == nil {
		s.hub.ServePhone(context.WithoutCancel(r.Context()), c, id)
	}
}

func (s *Server) tv(w http.ResponseWriter, r *http.Request) {
	if !s.isScreen(r) {
		http.Error(w, "Only for the TV.", http.StatusForbidden)
		return
	}
	if c, err := websocket.Accept(w, r, nil); err == nil {
		s.hub.ServeTV(context.WithoutCancel(r.Context()), c)
	}
}

func body(w http.ResponseWriter, r *http.Request, v any) bool {
	err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxBody)).Decode(v)
	var big *http.MaxBytesError
	switch {
	case err == nil:
		return true
	case errors.As(err, &big):
		w.WriteHeader(http.StatusRequestEntityTooLarge)
	default:
		w.WriteHeader(http.StatusBadRequest)
	}
	return false
}

func reply(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(v)
}

// phoneName is only ever one of these words, never anything the phone sent.
func phoneName(agent string) string {
	for _, n := range [][2]string{
		{"iPhone", "iPhone"}, {"iPad", "iPad"}, {"iPod", "iPod"},
		{"CrOS", "Chromebook"}, {"Windows", "Windows PC"}, {"Macintosh", "Mac"},
	} {
		if strings.Contains(agent, n[0]) {
			return n[1]
		}
	}
	switch {
	case strings.Contains(agent, "Android") && strings.Contains(agent, "Mobile"):
		return "Android phone"
	case strings.Contains(agent, "Android"):
		return "Android tablet"
	case strings.Contains(agent, "Linux"):
		return "Linux PC"
	}
	return "Phone"
}
